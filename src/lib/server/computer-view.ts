import { openapi } from '@gannet/contract';
import { coveredStartFee, sameAmount, verifyComputerFees } from '../computer-fee.ts';
import { createClient, headline, type Amount, type MachineSize } from '../contract.ts';
import { MACHINE_SIZE } from '../format.ts';

const amountPattern = new RegExp((openapi.components.schemas.Amount as { pattern: string }).pattern);

function requireValid(value: unknown): asserts value {
	if (!value) throw new Error('Invalid computer reply');
}

export function object(value: unknown) {
	requireValid(value && typeof value === 'object' && !Array.isArray(value));
	return value as Record<string, unknown>;
}

export function rows(value: unknown) {
	requireValid(Array.isArray(value));
	return value.map(object);
}

export function count(value: unknown) {
	requireValid(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
	return value;
}

function instant(value: unknown) {
	const seconds = count(value);
	requireValid(seconds <= 8640000000000);
	return seconds;
}

function flag(value: unknown) {
	requireValid(typeof value === 'boolean');
	return value;
}

export function amount(value: unknown): Amount {
	requireValid(typeof value === 'string' && amountPattern.test(value));
	return value;
}

export function size(value: unknown): MachineSize {
	requireValid(typeof value === 'string' && Object.hasOwn(MACHINE_SIZE, value));
	return value as MachineSize;
}

export function identifier(value: unknown) {
	requireValid(typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value));
	return value;
}

type RunState = 'running' | 'pending' | 'kept' | 'removed' | 'refused';

function runState(value: unknown): RunState {
	requireValid(value === 'running' || value === 'pending' || value === 'kept' || value === 'removed' || value === 'refused');
	return value;
}

export const DAY = 86400;
const LONGEST_JOB = 7 * DAY;
const MOST_PLANS = 5000;

const distinct = (values: unknown[]) => new Set(values).size === values.length;

type History = { id: string; size: MachineSize; receipts: { sequence: number; status: string }[] };
type Facts = {
	// An owner sees every record. A member doesn't see what others bought, even for their own snapshot.
	complete: boolean;
	as_of: number;
	active: number;
	retry_at: number | null;
	// Only a command can tell when a job without a start began, or which job took over a stopped machine.
	// takenBy is that job's first sequence.
	runs: (History & { state: RunState; start: number | null; stop: number | null; expires: number; began?: number; takenBy?: number })[];
	storage: (History & { snapshot: string })[];
	snapshots: { id: string; name: string; size: MachineSize; expires: number; paid: boolean }[];
};

export const opened = ({ receipts }: Pick<History, 'receipts'>) => receipts[0].sequence;

// Core's account writer keeps these facts true together, in the part of the account a member can
// see too. One valid record proves nothing in a view where another contradicts it.
function requireAgreement(facts: Facts) {
	const { complete, as_of, active, retry_at, runs, storage, snapshots } = facts;
	requireValid(runs.filter(r => r.state === 'running' || r.state === 'pending').length <= active);
	requireValid(retry_at === null || (as_of < retry_at && retry_at <= as_of + DAY));
	for (const { state, start, stop, expires } of runs) {
		requireValid(start === null || expires <= start + LONGEST_JOB);
		if (state === 'running') requireValid(start !== null && stop === null && as_of < expires);
		else if (state === 'pending') requireValid(stop === null);
		else if (state === 'refused') requireValid(start === null && stop === null);
		else requireValid(start !== null && stop !== null && stop <= expires && (state === 'removed' || as_of < stop + DAY));
	}

	requireValid(distinct(snapshots.map(s => s.id)) && distinct(snapshots.map(s => s.name)));
	const sizes = new Map(snapshots.map(s => [s.id, s.size]));
	const days = new Map(storage.map(d => [d.id, d]));
	for (const day of storage) {
		requireValid((sizes.get(day.snapshot) ?? day.size) === day.size);
		sizes.set(day.snapshot, day.size);
		// The first paid day carries the snapshot's own ID.
		const first = days.get(day.snapshot);
		requireValid(!first || first.snapshot === first.id);
	}
	requireValid(!runs.some(r => sizes.has(r.id)));
	for (const { id, size, paid, expires } of snapshots) {
		// Whoever sees a paid snapshot bought its first day or is an owner. Core renews it only in its last day.
		if (paid) requireValid(as_of < expires && expires <= as_of + 2 * DAY && days.get(id)?.snapshot === id);
		else requireValid(!storage.some(d => d.id === id || d.snapshot === id));
		requireValid(!complete || runs.some(r => r.start !== null && r.size === size));
	}
	requireValid(fitsTimeline(facts));
}

// What a command adds about one receipt: a time it came before, or the snapshot it used.
export type Use = { before?: number; snapshot?: string };

const latestOf = (...times: number[]) => times.reduce((a, b) => (a > b ? a : b));

// One ledger numbers every receipt in the order Core wrote them. So one clock that never runs
// backwards must fit all of them, whichever row they are in. Give each receipt the earliest time it
// allows. If that is too late for any receipt, only a later purchase or an unseen renewal can help.
export function fitsTimeline({ complete, as_of, runs, storage, snapshots }: Omit<Facts, 'active' | 'retry_at'>, use?: Use & { sequence: number }) {
	// Core charges a paid day in one step. It also refuses a job, or reports its start missing, as it opens it.
	if (![...storage, ...runs.filter(r => r.start === null)].every(r => r.receipts[1]?.sequence === opened(r) + 1)) return false;
	const anytime = { opens: '', snapshot: '', earliest: 0, latest: as_of, commanded: false, lastCommand: as_of, notes: '', answers: '', later: 0 };
	const events = [
		...storage.flatMap(({ id, snapshot, receipts }) => receipts.map(({ sequence }, i) => ({
			...anytime, sequence, ...(i === 0 && { opens: id, snapshot, commanded: true })
		}))),
		...runs.flatMap(({ id, start, stop, expires, began = start, receipts }) => receipts.map(({ sequence, status }, i) => ({
			...anytime, sequence,
			// A job starts as it opens. Without a start, its time limit bounds when it opened.
			...(i === 0 && { opens: id, commanded: true, earliest: began ?? expires - LONGEST_JOB, latest: began ?? expires - 1 }),
			// Core ends an overdue job before it obeys any command.
			...(i === 1 && { lastCommand: expires - 1 }),
			// Only a command or a lost stop ends a job early. Core settles the one at once and notes the other by then.
			...(i === 1 && stop !== null && stop < expires && { latest: stop, commanded: status === 'settled' }),
			...(status === 'settled' && stop !== null && { earliest: stop }),
			// Core reports a start as missing only if it can't answer within that second.
			...(i === 2 && status === 'released' && { later: 1 }),
			...(status === 'pending' ? { notes: id } : receipts[i - 1]?.status === 'pending' && { answers: id })
		})))
	].sort((a, b) => a.sequence - b.sequence);
	if (!distinct(events.map(e => e.sequence))) return false;

	// The jobs must fit without any paid day, and then with each snapshot alone. That is quick to settle, and it
	// finds most contradictions even in a view with too many plans to try below.
	const names = [...new Set(storage.map(d => d.snapshot))];
	const parts = names.length > 1 ? names.map(id => storage.filter(d => d.snapshot === id)) : names.map(() => []);
	if (!parts.every(days => fitsTimeline({ complete, as_of, runs, storage: days, snapshots }, use))) return false;

	// Core pays a snapshot for one day from its purchase. A renewal adds a day, only during the last paid one.
	const lives = names.map(id => {
		const end = snapshots.find(s => s.id === id)?.expires;
		const days = storage.filter(d => d.snapshot === id);
		// Someone bought it from a job that Core still kept. An owner sees that job.
		const first = days.find(d => d.id === id);
		const sources = runs.filter(r => first && r.state !== 'refused' && r.size === first.size
			&& opened(r) < opened(first) && !(r.takenBy && r.takenBy < opened(first)));
		const before = complete ? latestOf(0, ...sources.map(r => (r.stop ?? as_of) + DAY)) : as_of + 1;
		const lastUse = latestOf(...days.map(opened), ...(use?.snapshot === id ? [use.sequence] : []));
		return { id, end, before, first, lastUse, seen: days.length };
	});
	type Life = (typeof lives)[number];

	// Core numbers the two receipts of a paid day together, and sells none while a job awaits reconciliation.
	// So this many days that a member can't see fit in front of each event.
	const waiting = new Set<string>();
	const room: number[] = [];
	for (const [i, { sequence, opens, notes, answers }] of events.entries()) {
		room.push(complete || waiting.size ? 0 : (sequence - (events[i - 1]?.sequence ?? 0) - 1) / 2);
		// Nothing new is admitted then either.
		if (opens && waiting.size) return false;
		if (notes) waiting.add(notes);
		waiting.delete(answers);
	}

	// The snapshots that need a purchase no earlier than some time, and the ones that got an unseen day in front of each event.
	type Plan = { purchases: Map<string, number>; unseen: string[][] };
	// Why a plan fails: this snapshot needs one more day in front of this event, or a purchase at this time.
	type Need = { life: Life; event: number; purchase?: number };
	// Gives everything in the plan its earliest time.
	function walk({ purchases, unseen }: Plan): boolean | Need {
		const paid = new Map<string, { bought: number; until: number }>(), noted = new Map<string, number>();
		let clock = 0, command = 0;
		const nextDay = ({ id, end }: Life) => {
			const last = paid.get(id);
			if (last) return latestOf(clock, last.until - DAY);
			const time = latestOf(clock, purchases.get(id) ?? 0);
			// The purchase is a whole number of days before a listed expiry.
			return time + (end === undefined ? 0 : (end - time) % DAY);
		};
		const pay = ({ id }: Life) => {
			const { bought, until } = paid.get(id) ?? { bought: clock, until: clock };
			paid.set(id, { bought, until: until + DAY });
		};
		const daysOf = ({ id, seen }: Life) => unseen.flat().filter(other => other === id).length + seen;
		for (const [i, event] of events.entries()) {
			const days = lives.flatMap(life => unseen[i].filter(id => id === life.id).map(() => life));
			while (days.length) {
				const life = days.reduce((a, b) => (nextDay(b) < nextDay(a) ? b : a));
				days.splice(days.indexOf(life), 1);
				clock = command = nextDay(life);
				pay(life);
			}

			const life = lives.find(l => l.id === event.snapshot);
			const first = event.opens === event.snapshot;
			if (command > event.lastCommand) return false;
			const asked = noted.get(event.answers) ?? 0;
			clock = latestOf(clock, event.earliest, asked + event.later);
			if (life && !first && !paid.has(life.id)) return { life, event: i };
			if (life) clock = nextDay(life);
			// No plan can pay for more days than the listed expiry has.
			if (life && first && life.end !== undefined && clock + daysOf(life) * DAY > life.end) return false;
			if (clock > event.latest || clock > as_of || (life && first && clock >= life.before)) return false;
			if (event.sequence === use?.sequence && use.before !== undefined && clock >= use.before) return false;
			const over = lives.flatMap(l => {
				const last = paid.get(l.id);
				const lasting = last && (l.end === undefined ? event.sequence <= l.lastUse : last.until < l.end);
				return lasting && clock >= last.until ? [{ life: l, ...last }] : [];
			});
			if (over.length) {
				// To start with the one that ended first takes the fewest plans.
				const { life, bought, until } = over.reduce((a, b) => (b.until < a.until ? b : a));
				return { life, event: i, purchase: bought + clock - until + 1 };
			}
			if (life) pay(life);
			if (event.notes) noted.set(event.notes, clock);
			// Core ended every overdue job when it noted this one, before it could look again for the answer.
			if (noted.delete(event.answers)) command = latestOf(command, asked);
			if (event.commanded) command = clock;
		}
		for (const life of lives) {
			const { end } = life, { bought, until } = paid.get(life.id)!;
			if (end === undefined || until === end) continue;
			// Others can have renewed a snapshot since the last receipt that a member sees.
			if (complete || waiting.size) return { life, event: events.length - 1, purchase: bought + end - until };
		}
		return true;
	}
	// More days or a later purchase never make anything else earlier. So these are all the ways to go on.
	function* improve({ purchases, unseen }: Plan, { life, event, purchase }: Need): Generator<Plan> {
		// Days before the first visible one can't help an unseen purchase. A later purchase does the same.
		const from = life.first || unseen.some(ids => ids.includes(life.id)) ? events.findIndex(e => e.snapshot === life.id) : -1;
		for (let i = event; i > from; i--) {
			if (unseen[i].length + 1 <= room[i]) yield { purchases, unseen: unseen.map((ids, j) => (i === j ? [...ids, life.id].sort() : ids)) };
		}
		if (purchase !== undefined) yield { purchases: new Map(purchases).set(life.id, purchase), unseen };
	}

	const plans = [[{ purchases: new Map(), unseen: events.map(() => []) }].values() as Iterator<Plan>];
	const tried = new Set<string>();
	while (plans.length) {
		const { value: plan, done } = plans[plans.length - 1].next();
		if (done) plans.pop();
		else {
			const key = JSON.stringify([[...plan.purchases], plan.unseen]);
			if (tried.has(key)) continue;
			// A large view can allow more plans than are worth trying. Then Web can't call it a contradiction.
			if (tried.size === MOST_PLANS) return !complete;
			tried.add(key);
			const need = walk(plan);
			if (need === true) return true;
			if (need) plans.push(improve(plan, need));
		}
	}
	return false;
}

// Core embeds rc.4 histories in a compact JSON envelope. Reject lossy numbers and duplicate
// keys before re-encoding each history for the generated client's ordering and identity checks.
export async function computerView(text: string, account: string, role: 'owner' | 'member' = 'owner', expectedUser?: string) {
	const data = object(JSON.parse(text));
	requireValid(JSON.stringify(data) === text && data.contract === 'gannet.computers.v1' && data.account === account);
	if (expectedUser !== undefined) requireValid(data.user === expectedUser);
	const balance = object(data.balance);
	const starts = object(data.starts);
	const seen = new Set<string>();
	async function history(row: Record<string, unknown>, machine?: MachineSize) {
		const id = identifier(row.id);
		requireValid(!seen.has(id));
		seen.add(id);
		const receipts = await createClient({
			baseUrl: 'https://embedded.invalid',
			fetch: async () => Response.json(row.receipts)
		}).listReceipts(id);
		const { item } = receipts[0];
		requireValid(item.kind === 'machine');
		const billed = machine ?? item.size;
		requireValid(receipts.every(r => r.account === account && r.item.kind === 'machine' && r.item.size === billed));
		const last = receipts[receipts.length - 1];
		const fee = amount(row.fee);
		const fixed = await verifyComputerFees(receipts);
		const settlement = receipts.find(r => r.status === 'settled');
		if (!machine) {
			requireValid(fixed?.kind === 'snapshot_day' && sameAmount(fixed.amount, fee));
		} else if (settlement) {
			requireValid(fixed ? fixed.kind === 'start' && sameAmount(fixed.amount, fee) : sameAmount(fee, '0.000000000000'));
			const seconds = instant(row.stop) - instant(row.start);
			const { lines } = settlement;
			requireValid(seconds === 0 ? lines.length === 0 : lines.length === 1 && lines[0].quantity === seconds);
		} else {
			requireValid(coveredStartFee(last, fee));
		}
		return {
			id,
			fee,
			size: billed,
			status: last.status,
			receipts: receipts.map(r => ({ sequence: r.sequence, event: r.event, status: r.status, ...headline(r) }))
		};
	}
	const runs = await Promise.all(rows(data.runs).map(async row => {
		const state: RunState = runState(row.state);
		const machine = size(row.size);
		const result = await history(row, machine);
		if (state === 'pending') requireValid(data.blocked && result.status === 'pending');
		if (state === 'running') requireValid(result.status === 'held');
		if (state === 'refused') requireValid(result.status === 'released' || result.status === 'denied');
		if (state === 'kept' || state === 'removed') requireValid(result.status === 'settled' || result.status === 'corrected');
		return {
			...result, state, expires: instant(row.expires),
			start: row.start === null ? null : instant(row.start),
			stop: row.stop === null ? null : instant(row.stop)
		} as const;
	}));
	const storage = await Promise.all(rows(data.storage).map(async row => ({
		...await history(row), snapshot: identifier(row.snapshot)
	})));
	const snapshots = rows(data.snapshots).map(row => ({
		id: identifier(row.id), name: identifier(row.name), size: size(row.size), expires: instant(row.expires), paid: flag(row.paid)
	}));
	const as_of = instant(data.as_of);
	const active = count(data.active);
	const retry_at = data.retry_at === null ? null : instant(data.retry_at);
	requireAgreement({ complete: role === 'owner', as_of, active, retry_at, runs, storage, snapshots });
	return {
		account, as_of,
		balance: {
			spendable: amount(balance.spendable), held: amount(balance.held),
			monthly: role === 'owner' ? amount(balance.monthly) : null,
			wallet: role === 'owner' ? amount(balance.wallet) : null
		},
		active, limit: count(data.limit), saved_slots: count(data.saved_slots),
		starts: { per_minute: count(starts.per_minute), per_hour: count(starts.per_hour), per_day: count(starts.per_day) },
		sizes: rows(data.sizes).map(row => ({ size: size(row.size), hourly: amount(row.hourly) })),
		next_fee: data.next_fee === null ? null : amount(data.next_fee),
		retry_at,
		snapshot_fee: amount(data.snapshot_fee), extra_day: amount(data.extra_day),
		blocked: flag(data.blocked), runs, storage, snapshots
	};
}
