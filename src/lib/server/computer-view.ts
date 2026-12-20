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
		requireValid(!first || (first.snapshot === first.id && opened(first) <= opened(day)));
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
// allows. If that is too late for any receipt, no other choice fits either.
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
			...(i === 1 && start === null && { latest: began ?? expires - 1 }),
			// Only a command or a lost stop ends a job early. Core settles the one at once and notes the other by then.
			...(i === 1 && stop !== null && stop < expires && { latest: stop, commanded: status === 'settled' }),
			...(status === 'settled' && stop !== null && { earliest: stop }),
			// Core reports a start as missing only if it can't answer within that second.
			...(i === 2 && status === 'released' && { later: 1 }),
			...(status === 'pending' ? { notes: id } : receipts[i - 1]?.status === 'pending' && { answers: id })
		})))
	].sort((a, b) => a.sequence - b.sequence);
	if (!distinct(events.map(e => e.sequence))) return false;
	// The last time Core can have accepted anything before each event.
	const lastBefore = new Map<number, number>();
	events.reduceRight((time, e) => {
		for (const limit of [e.latest, e.lastCommand]) if (limit < time) time = limit;
		lastBefore.set(e.sequence, time);
		return time;
	}, as_of);

	// Core pays a snapshot for one day from its purchase. A renewal adds a day, only during the last paid
	// one. So the listed expiry and the number of days give the purchase time, if every day is visible.
	const never = as_of + 3 * DAY;
	const paid = new Map([...new Set(storage.map(d => d.snapshot))].map(id => {
		const end = snapshots.find(s => s.id === id)?.expires;
		const days = storage.filter(d => d.snapshot === id);
		// Someone bought it from a job that Core still kept. An owner sees that job.
		const first = days.find(d => d.id === id);
		const sources = runs.filter(r => first && r.state !== 'refused' && r.size === first.size
			&& opened(r) < opened(first) && !(r.takenBy && r.takenBy < opened(first)));
		const before = complete ? latestOf(0, ...sources.map(r => (r.stop ?? as_of) + DAY)) : as_of + 1;
		return [id, { end, before, bought: complete && end !== undefined ? end - days.length * DAY : 0, until: 0, ends: never }];
	}));
	// A late renewal can show that a snapshot was bought later. Then start again from that time. Each
	// pass settles a purchase, unless the purchases push each other forever.
	for (let passes = storage.length; passes >= 0; passes--) {
		let clock = 0, command = 0, moved = false;
		const noted = new Map<string, number>();
		for (const life of paid.values()) Object.assign(life, { until: 0, ends: never });
		// Core renews nothing while a job awaits reconciliation. A whole paid day of that ends a snapshot, even
		// for a member who can't see the renewals. With no expiry listed, assume the latest day that fits.
		let blocked = 0;
		const unblock = (time: number) => {
			for (const life of paid.values()) {
				const end = blocked + DAY + (life.end === undefined ? DAY : 1 + (life.end - blocked - 1) % DAY);
				if (life.until && end <= time && end < life.ends) life.ends = end;
			}
		};
		for (const event of events) {
			const life = paid.get(event.snapshot);
			const first = event.opens === event.snapshot;
			if (command > event.lastCommand) return false;
			const asked = noted.get(event.answers) ?? 0;
			clock = latestOf(clock, event.earliest, asked + event.later, life ? (first ? life.bought : life.until - DAY) : 0);
			// Without every day, the purchase is still a whole number of days before the expiry.
			if (life?.end !== undefined && first) clock += (life.end - clock) % DAY;
			if (clock > event.latest || clock > as_of || (life && first && clock >= life.before)) return false;
			const used = event.sequence === use?.sequence ? use : undefined;
			if (used?.before !== undefined && clock >= used.before) return false;
			if (life && first) life.bought = life.until = clock;
			const needed = first ? undefined : life ?? paid.get(used?.snapshot ?? '');
			if (needed && clock >= needed.ends) return false;
			if (needed && clock >= needed.until) {
				// No visible day pays for this time. Either the purchase was later or someone else paid.
				if (complete) {
					needed.bought += clock - needed.until + 1;
					moved = true;
				}
				needed.until = clock + 1 + (needed.end === undefined ? 0 : (needed.end - clock - 1) % DAY);
			}
			if (life) life.until += DAY;
			// Nothing new is admitted while a job awaits reconciliation.
			if (event.opens && noted.size) return false;
			if (event.notes) {
				if (!noted.size) blocked = lastBefore.get(event.sequence)!;
				noted.set(event.notes, clock);
			}
			// Core ended every overdue job when it noted this one, before it could look again for the answer.
			if (noted.delete(event.answers)) {
				command = latestOf(command, asked);
				if (!noted.size) unblock(clock);
			}
			if (event.commanded) command = clock;
		}
		if (noted.size) unblock(never);
		if ([...paid.values()].some(({ end, until, ends }) => end !== undefined && (until > end || end > ends))) return false;
		if (!moved) return true;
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
