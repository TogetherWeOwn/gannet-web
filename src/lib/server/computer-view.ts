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
const MOST_STEPS = 240000000;
// The numbers that the boxes of one search may hold together, and that one box may hold. A box holds a time for
// each event and purchase, and counts only where a snapshot can have unseen days. Checking its history takes about
// 300 bytes for each of its numbers, so a search fits in 64 MB, half of a Worker's memory.
const MOST_CELLS = 4000000;
const MOST_BOX = 100000;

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
// see too. One valid record proves nothing in a view where another contradicts it. Returns whether one
// timeline fits them all.
export function requireAgreement(facts: Facts) {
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
	const named = new Set(storage.flatMap(d => [d.id, d.snapshot]));
	const started = new Set(runs.filter(r => r.start !== null).map(r => r.size));
	for (const { id, size, paid, expires } of snapshots) {
		// Whoever sees a paid snapshot bought its first day or is an owner.
		if (paid) requireValid(as_of < expires && days.get(id)?.snapshot === id);
		else requireValid(!named.has(id));
		requireValid(!complete || started.has(size));
	}
	return fitsTimeline(facts);
}

// What a command adds about one receipt: a time it came before, or the snapshot it used.
export type Use = { before?: number; snapshot?: string };
type Used = Use & { sequence: number };
type Records = Omit<Facts, 'active' | 'retry_at'>;

// The work that one check may do. spend() is the only way to count work, and it ends the task that goes past its limit.
// So a loop can't count its work and still run on.
export function allowance(most = MOST_STEPS) {
	const out = new Error('Out of work');
	let steps = 0, limit = most;
	return {
		spend(work: number) {
			if ((steps += work) > limit) throw out;
		},
		// Gives a task at most this much more work. A task that runs out returns nothing, because it proves nothing.
		allow<T>(work: number, task: () => T): T | undefined {
			const before = limit;
			if (steps + work < limit) limit = steps + work;
			try {
				return task();
			} catch (error) {
				if (error !== out) throw error;
			} finally {
				limit = before;
			}
		},
		left: () => steps <= most,
		spent: () => steps
	};
}

const latestOf = (...times: number[]) => times.reduce((a, b) => (a > b ? a : b));

// One ledger numbers every receipt in the order Core wrote them. So one clock that never runs backwards
// must fit all of them, whichever row they are in, and every paid day that a member can't see. Only a
// whole history that fits proves that. Returns true for one, false when none can fit, and nothing when the
// search runs out first.
export function fitsTimeline(facts: Records, use?: Used, work = allowance()) {
	return work.allow(MOST_STEPS, () => timeline(work, facts, use));
}

function timeline({ spend, allow, left }: ReturnType<typeof allowance>, { complete, as_of, runs, storage, snapshots }: Records, use?: Used) {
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
		}))),
		// The reply comes after everything.
		{ ...anytime, sequence: Infinity }
	].sort((a, b) => a.sequence - b.sequence);
	if (!distinct(events.map(e => e.sequence))) return false;

	// Core numbers the two receipts of a paid day together, and sells none while a job awaits reconciliation.
	// So this many days that a member can't see fit in front of each event.
	const waiting = new Set<string>();
	const room: number[] = [];
	for (const [i, { sequence, opens, notes, answers }] of events.entries()) {
		const free = sequence - (events[i - 1]?.sequence ?? 0) - 1;
		room.push(complete || waiting.size ? 0 : free === Infinity ? free : (free - free % 2) / 2);
		// Nothing new is admitted then either.
		if (opens && waiting.size) return false;
		if (notes) waiting.add(notes);
		waiting.delete(answers);
	}

	// Core takes no command after the first job still open here has run out. That holds for a visible command, an
	// unseen day, and the moment Core noted a missing answer, because it ends every overdue job then too.
	const obeys = events.map(e => e.lastCommand);
	for (let i = events.length - 2; i >= 0; i--) if (obeys[i + 1] < obeys[i]) obeys[i] = obeys[i + 1];
	const noted = new Map<string, number>();
	for (const [i, { notes }] of events.entries()) if (notes && !noted.has(notes)) noted.set(notes, i);
	const asked = events.map(e => noted.get(e.answers) ?? -1);

	const latest = events.map(e => e.latest);
	const limit = (event: number, time: number) => { if (time < latest[event]) latest[event] = time; };
	for (const [i, { commanded }] of events.entries()) {
		if (commanded) limit(i, obeys[i + 1]);
		if (asked[i] >= 0) limit(asked[i], obeys[i + 1]);
	}
	const used = events.findIndex(e => e.sequence === use?.sequence);
	if (use?.before !== undefined) limit(used, use.before - 1);

	// Core pays a snapshot for one day from its purchase. A renewal adds a day, only during the last paid one.
	// Snapshots go in ledger order, so the order of the rows can't change the search.
	const ids = [...new Set(storage.toSorted((a, b) => opened(a) - opened(b)).map(d => d.snapshot))];
	const ends = new Map(snapshots.map(s => [s.id, s.expires]));
	const firsts = new Map(storage.map(d => [d.id, d]));
	const opens = new Map<string, number>();
	const owned = new Map(ids.map(id => [id, [] as number[]]));
	for (const [i, e] of events.entries()) {
		if (!opens.has(e.opens)) opens.set(e.opens, i);
		owned.get(e.snapshot)?.push(i);
	}
	// Unseen days can only be in the gaps with room.
	const gaps = [...room.keys()].filter(gap => room[gap] > 0);
	// How many of these ascending numbers are less than the value.
	const below = (sorted: number[], value: number) => {
		let low = 0, high = sorted.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (sorted[middle] < value) low = middle + 1;
			else high = middle;
		}
		return low;
	};
	// A snapshot can be bought until a day after the last job of its size that Core kept stopped. So for each size,
	// keep that time for the jobs opened so far, in ledger order. A job that a later one took over no longer counts
	// from then. Only a command names such a job, so there are few of them, and they are checked one by one.
	const jobs = runs.filter(r => r.state !== 'refused');
	const taken = jobs.filter(r => r.takenBy);
	const sources = new Map<MachineSize, { at: number[]; until: number[] }>();
	for (const r of jobs.filter(r => !r.takenBy).toSorted((a, b) => opened(a) - opened(b))) {
		const { at, until } = sources.get(r.size) ?? sources.set(r.size, { at: [], until: [] }).get(r.size)!;
		until.push(latestOf(until[at.length - 1] ?? 0, (r.stop ?? as_of) + DAY));
		at.push(opened(r));
	}
	const boughtBy = (first: History) => {
		const { at, until } = sources.get(first.size) ?? { at: [], until: [] };
		const time = opened(first);
		const still = taken.filter(r => r.size === first.size && opened(r) < time && r.takenBy! >= time);
		return latestOf(until[below(at, time) - 1] ?? 0, ...still.map(r => (r.stop ?? as_of) + DAY));
	};
	// Every loop below spends its work, and every copy the cells it makes.
	spend(2 * events.length);
	const shapes = ids.map(id => {
		const end = ends.get(id), bought = opens.get(id) ?? -1, days = owned.get(id)!;
		const first = firsts.get(id);
		// Someone bought it from a job that Core still kept. An owner sees that job.
		if (complete && first) limit(bought, boughtBy(first) - 1);
		// The last event that its paid time must reach, and the gaps before it where its unseen days can be.
		const last = end !== undefined ? events.length - 1 : latestOf(days.findLast(e => e !== bought) ?? -1, use?.snapshot === id ? used : -1);
		const gapsFrom = below(gaps, bought + 1);
		return { end, bought, days, last, gapsFrom, gapsTo: latestOf(gapsFrom, below(gaps, last + 1)) };
	});
	// A box of the search below holds this many numbers. A view too big for one stays unproved. Count them before
	// anything is built for each snapshot, because that grows the same way.
	const cells = 2 * (events.length + ids.length) + 2 * shapes.reduce((sum, { gapsFrom, gapsTo }) => sum + gapsTo - gapsFrom + 1, 0);
	if (cells > MOST_BOX) return;
	const lives = shapes.map(({ end, bought, days, last, gapsFrom, gapsTo }, i) => {
		const open = gaps.slice(gapsFrom, gapsTo);
		// Its count of unseen days changes only at those gaps, and its visible days only at its own events. So the
		// events between two changes are one part, and the first and the last of them stand for the rest.
		const at = (event: number) => ({
			key: below(open, event + 1), shown: below(days, event), renews: event !== bought && days[below(days, event)] === event ? 1 : 0
		});
		const starts = [...new Set([0, ...days.flatMap(e => [e, e + 1]), ...open, last + 1])].filter(e => e < events.length).sort((a, b) => a - b);
		const parts = starts.map((from, j) => ({ from, to: (starts[j + 1] ?? events.length) - 1, ...at(from) }));
		spend(2 * parts.length);
		return { end, bought, purchase: events.length + i, last, open, parts, at, spans: [] as { from: number; to: number; key: number; shown: number; longest: number }[] };
	});

	// What is still open: the first and the last time that each event and then each purchase can have, and the
	// fewest and the most unseen days that each snapshot can have had before each gap where it can have more.
	type Box = { low: number[]; high: number[]; least: number[][]; most: number[][] };
	// If a history needs fewer or more unseen days of this life by this gap, they are on two sides of count.
	type Cut = { life: number; key: number; count: number };
	// With the counts fixed, each round settles one more step between a purchase and an event. After this many,
	// the times only push each other on.
	const ROUNDS = 2 * lives.length + 3;
	const whole = (time: number) => (time - ((time % DAY) + DAY) % DAY) / DAY;
	// Core sells the last of these days no sooner than this long after the purchase.
	const sold = (days: number) => latestOf(0, days - 2) * DAY;

	// Two events that a snapshot's paid time reaches are at most two days further apart than the days sold between them.
	// So note how many could be sold between the first event after one gap and the last event before another.
	// Skip those that the known times allow anyway.
	const spans: { from: number; to: number; days: number }[] = [];
	const soonest = events.map(e => latestOf(0, e.earliest));
	for (const i of events.keys()) if (soonest[i - 1] > soonest[i]) soonest[i] = soonest[i - 1];
	for (const from of events.keys()) {
		if (from && !room[from]) continue;
		for (let to = from, days = 0; to < events.length && days * DAY < latest[to] - soonest[from]; days += room[++to] ?? 0) {
			spend(1);
			if (spans.length >= MOST_BOX) return;
			if ((to + 1 === events.length || room[to + 1]) && (days + 1) * DAY <= latest[to] - soonest[from]) spans.push({ from, to, days });
		}
	}
	// A snapshot needs only the spans within its paid time.
	let held = 0;
	const starts = spans.map(s => s.from);
	for (const { bought, last, at, spans: within } of lives) {
		for (let s = below(starts, bought + 1); s < spans.length && spans[s].from <= last; s++) {
			const { from, to, days } = spans[s];
			spend(1);
			if (++held > MOST_BOX) return;
			if (to > last) continue;
			const start = at(from), length = days + at(to).shown - start.shown + 2 - start.renews;
			within.push({ from, to, key: start.key, shown: start.shown, longest: length * DAY - 1 });
		}
	}
	// What one round of the narrowing below reads.
	const work = 2 * events.length + lives.reduce((sum, { parts, open, spans: within }) => sum + parts.length + 2 * open.length + within.length, 0);

	// Draws the limits in a box from each other. Returns false if two of them rule each other out.
	function narrow({ low, high, least, most }: Box) {
		let changed = true, round = 0;
		const set = (list: number[], i: number, value: number) => {
			list[i] = value;
			changed = true;
			if (list !== low && list !== high) round = 0;
		};
		const raise = (list: number[], i: number, value: number) => { if (value > list[i]) set(list, i, value); };
		const lower = (list: number[], i: number, value: number) => { if (value < list[i]) set(list, i, value); };
		while (changed) {
			spend(work);
			changed = false;
			// These limits only save work, so they needn't be the tightest.
			if (++round > ROUNDS) return true;
			for (const [i, { later }] of events.entries()) {
				if (i) raise(low, i, low[i - 1]);
				if (asked[i] >= 0) raise(low, i, low[asked[i]] + later);
			}
			for (let i = events.length - 1; i > 0; i--) {
				lower(high, i - 1, high[i]);
				if (asked[i] >= 0) lower(high, asked[i], high[i] - events[i].later);
			}
			for (const [life, { end, bought, purchase, last, open, parts, spans: within }] of lives.entries()) {
				const few = least[life], many = most[life], all = open.length;
				if (bought >= 0) {
					raise(low, purchase, low[bought]);
					raise(low, bought, low[purchase]);
					lower(high, purchase, high[bought]);
					lower(high, bought, high[purchase]);
				}
				if (end !== undefined) {
					const shown = parts[parts.length - 1].shown;
					raise(few, all, -whole(high[purchase] - end) - shown);
					lower(many, all, whole(end - low[purchase]) - shown);
					raise(low, purchase, end - (shown + many[all]) * DAY);
					lower(high, purchase, end - (shown + few[all]) * DAY);
				}
				for (let key = 1; key <= all; key++) {
					raise(few, key, few[key - 1]);
					lower(many, key, many[key - 1] + room[open[key - 1]]);
				}
				for (const { from, to, key, shown, renews } of parts) {
					if (renews) raise(few, key, 1 - shown);
					if (to <= last && low[to] > high[purchase]) raise(few, key, whole(low[to] - high[purchase]) + 1 - shown);
					lower(many, key, (high[from] < low[purchase] ? 0 : whole(high[from] - low[purchase]) + 2 - renews) - shown);
					const fewest = shown + few[key], greatest = shown + many[key];
					if (fewest > 0) {
						raise(low, from, low[purchase] + sold(fewest + renews));
						lower(high, purchase, high[from] - sold(fewest + renews));
					}
					if (greatest <= 0) {
						raise(low, purchase, low[to]);
						lower(high, to, high[purchase]);
					} else if (to <= last) {
						raise(low, purchase, low[to] - greatest * DAY + 1);
						lower(high, to, high[purchase] + greatest * DAY - 1);
					}
				}
				for (let key = all; key > 0; key--) {
					lower(many, key - 1, many[key]);
					raise(few, key - 1, few[key] - room[open[key - 1]]);
				}
				for (const { from, to, key, shown, longest } of within) {
					if (shown + few[key] <= 0) continue;
					raise(low, from, low[to] - longest);
					lower(high, to, high[from] + longest);
				}
				if (few.some((count, key) => count > many[key])) return false;
			}
			if (low.some((time, i) => time > high[i])) return false;
		}
		return true;
	}

	// Finds a gap for every unseen day that this box can't do without, and returns how many of each snapshot's
	// come before each of its gaps. People tend to renew late in a paid day, so each day goes as late as it can. The
	// day that has to come last goes last, so if this finds no room, there is none.
	function place({ low, least, most }: Box) {
		const open = (gap: number) => ((low[gap - 1] ?? 0) <= obeys[gap] ? room[gap] : 0);
		// Each unseen day that the box needs is one entry below. More than a box holds is more than any search can track.
		if (lives.reduce((sum, { open: kept }, life) => sum + least[life][kept.length], 0) > MOST_BOX) spend(Infinity);
		const days: { life: number; from: number; to: number; starts: number }[] = [];
		for (const [life, { purchase, open: kept, at }] of lives.entries()) {
			for (let n = 0; n < least[life][kept.length]; n++) {
				spend(kept.length);
				let from = -1, to = -1;
				for (const [i, gap] of kept.entries()) {
					if (open(gap) < 1 || most[life][i + 1] <= n || least[life][i] > n || low[purchase] + sold(at(gap).shown + n + 1) > obeys[gap]) continue;
					if (from < 0) from = gap;
					to = gap;
				}
				if (from < 0) return;
				days.push({ life, from, to, starts: low[purchase] + sold(at(from).shown + n + 1) });
			}
		}
		days.sort((a, b) => b.from - a.from || b.starts - a.starts);
		const plan = least.map(counts => counts.map(() => 0));
		spend(cells);
		for (const gap of gaps.toReversed()) {
			spend(days.length);
			let taken = 0;
			for (const day of days.filter(d => d.to >= gap)) {
				if (++taken > open(gap)) break;
				spend(days.length);
				plan[day.life][below(lives[day.life].open, gap) + 1]++;
				days.splice(days.indexOf(day), 1);
			}
			if (days.some(d => d.from >= gap)) return;
		}
		for (const counts of plan) for (let key = 1; key < counts.length; key++) counts[key] += counts[key - 1];
		return plan;
	}

	// With these unseen days, every time is bounded only by another one or by a fixed one. So give each thing its
	// earliest time. If nothing is too late, that is a whole history. Otherwise return what it took to get there.
	function date({ low, high }: Box, plan: number[][]): Cut[] | undefined {
		type Reason = { to: number; from: number; by: number; cuts: Cut[] };
		const times = [...low], reasons: Reason[] = [], why: (Reason | undefined)[] = [];
		const limits: { at: number; time: number; cuts: Cut[] }[] = high.map((time, at) => ({ at, time, cuts: [] }));
		for (const [i, { later }] of events.entries()) {
			if (i) reasons.push({ to: i, from: i - 1, by: 0, cuts: [] });
			if (asked[i] >= 0) reasons.push({ to: i, from: asked[i], by: later, cuts: [] });
		}
		for (const [life, { end, bought, purchase, last, open, parts, at }] of lives.entries()) {
			const counts = plan[life], cut = (count: number, key: number) => ({ life, key, count });
			if (bought >= 0) reasons.push({ to: purchase, from: bought, by: 0, cuts: [] }, { to: bought, from: purchase, by: 0, cuts: [] });
			for (const { from, to, key, shown, renews } of parts) {
				const unseen = counts[key], days = shown + unseen;
				if (!days) reasons.push({ to: purchase, from: to, by: 0, cuts: [cut(1, key)] });
				else {
					const by = sold(days + renews);
					reasons.push({ to: from, from: purchase, by, cuts: [cut(by ? unseen : 1 - shown, key)] });
					if (to <= last) reasons.push({ to: purchase, from: to, by: 1 - days * DAY, cuts: [cut(unseen + 1, key)] });
				}
			}
			for (const [i, gap] of open.entries()) {
				const unseen = counts[i + 1];
				if (unseen <= counts[i]) continue;
				const cuts = [cut(unseen, i + 1), cut(unseen, i)];
				limits.push({ at: purchase, time: obeys[gap] - sold(at(gap).shown + unseen), cuts });
				if (gap) limits.push({ at: gap - 1, time: obeys[gap], cuts });
			}
			if (end !== undefined) {
				const unseen = counts[open.length], days = parts[parts.length - 1].shown + unseen;
				limits.push({ at: purchase, time: end - days * DAY, cuts: [cut(unseen, open.length)] });
				if (times[purchase] < end - days * DAY) {
					times[purchase] = end - days * DAY;
					why[purchase] = { to: purchase, from: -1, by: 0, cuts: [cut(unseen + 1, open.length)] };
				}
			}
		}
		spend(reasons.length + limits.length);
		const explain = (at: number, cuts: Cut[]) => {
			const passed = new Set<number>();
			for (let reason = why[at]; reason && !passed.has(reason.to); reason = why[reason.from]) {
				spend(reason.cuts.length + 1);
				passed.add(reason.to);
				cuts = cuts.concat(reason.cuts);
			}
			return cuts;
		};
		for (let round = 0, moved = -1; ; round++, moved = -1) {
			spend(reasons.length + limits.length);
			for (const reason of reasons) {
				const { to, from, by } = reason;
				if (times[from] + by <= times[to]) continue;
				times[to] = times[from] + by;
				why[to] = reason;
				moved = to;
			}
			const late = limits.find(l => times[l.at] > l.time);
			if (late) return explain(late.at, late.cuts);
			if (moved < 0) return;
			if (round > ROUNDS) return explain(moved, []);
		}
	}

	// Tries the likeliest history of a box. If it fails, at least one count that it took for granted is wrong.
	// So cut the box in two at such a count. Each part leaves fewer open, and no history falls between them.
	function search(attempt: number) {
		let seed = attempt + 1;
		const boxes: Box[] = [{
			low: [...soonest, ...lives.map(() => 0)], high: [...latest, ...lives.map(() => as_of)],
			least: lives.map(l => [0, ...l.open.map(() => 0)]), most: lives.map(l => [0, ...l.open.map(() => Infinity)])
		}];
		while (boxes.length) {
			// The two parts of a cut add two boxes.
			if ((boxes.length + 2) * cells > MOST_CELLS) return;
			const box = boxes.pop()!;
			const plan = narrow(box) && place(box);
			if (!plan) continue;
			const cuts = date(box, plan)?.filter(({ life, key, count }) => box.least[life][key] < count && count <= box.most[life][key]);
			if (!cuts) return true;
			if (!cuts.length) continue;
			// The first search takes the first cut. Later ones pick cuts by a seeded draw, so one bad
			// choice can't sink every try, and the same rows still always give the same answer.
			seed = (seed * 48271) % 2147483647;
			const { life, key, count } = cuts[attempt ? seed % cuts.length : 0];
			spend(cells);
			const fewer = { low: [...box.low], high: [...box.high], least: box.least.map(l => [...l]), most: box.most.with(life, box.most[life].with(key, count - 1)) };
			const more = { ...box, least: box.least.with(life, box.least[life].with(key, count)), most: box.most.map(m => [...m]) };
			boxes.push(...(plan[life][key] < count ? [fewer, more] : [more, fewer]));
		}
		return false;
	}
	// A search can spend long on a choice that doesn't matter. So stop it early and start again with other cuts.
	// Tries get budgets in the Luby order 1 1 2 1 1 2 4 ..., in units of MOST_STEPS / 64, until the work runs out.
	// An unfinished search proves nothing either way.
	const luby = (i: number): number => {
		let k = 1;
		while ((1 << k) - 1 < i) k++;
		return (1 << k) - 1 === i ? 1 << (k - 1) : luby(i - (1 << (k - 1)) + 1);
	};
	for (let attempt = 0; left(); attempt++) {
		const fits = allow(luby(attempt + 1) * (MOST_STEPS / 64), () => search(attempt));
		if (fits !== undefined) return fits;
	}
}

// Core embeds rc.4 histories in a compact JSON envelope. Reject lossy numbers and duplicate
// keys before re-encoding each history for the generated client's ordering and identity checks.
// `asked` is the job that a Stop named, or the job before the page that Web asked for. Only a jobs reply needs it.
export async function computerView(text: string, account: string, role: 'owner' | 'member' = 'owner', expectedUser?: string,
	asked: { stop?: string; after?: string | null } = {}) {
	const data = object(JSON.parse(text));
	const short = data.contract === 'gannet.computers.jobs.v1';
	requireValid(JSON.stringify(data) === text && (short || data.contract === 'gannet.computers.v1') && data.account === account);
	if (expectedUser !== undefined) requireValid(data.user === expectedUser);
	const blocked = flag(data.blocked);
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
		if (state === 'pending') requireValid(blocked && result.status === 'pending');
		if (state === 'running') requireValid(result.status === 'held');
		if (state === 'refused') requireValid(result.status === 'released' || result.status === 'denied');
		if (state === 'kept' || state === 'removed') requireValid(result.status === 'settled' || result.status === 'corrected');
		return {
			...result, state, expires: instant(row.expires),
			start: row.start === null ? null : instant(row.start),
			stop: row.stop === null ? null : instant(row.stop)
		} as const;
	}));
	const as_of = instant(data.as_of);
	const active = count(data.active);
	if (short) {
		// Core sends only jobs when the whole view is larger than Web reads. An owner doesn't see the other records
		// then either, so the numbers between these jobs may belong to anything.
		requireValid(requireAgreement({ complete: false, as_of, active, retry_at: null, runs, storage: [], snapshots: [] }));
		const next = data.next === null ? null : identifier(data.next);
		if (asked.stop !== undefined) {
			// Core answers a Stop with the one job that it named.
			requireValid(runs.length === 1 && runs[0].id === asked.stop && next === null);
		} else {
			// A page lists open jobs in ID order after the one that Web named. More can follow only its last job.
			let before = asked.after ?? '';
			for (const { id, state } of runs) {
				requireValid(id > before && (state === 'running' || state === 'pending'));
				before = id;
			}
			requireValid(next === null || (runs.length > 0 && next === before && active > runs.length));
		}
		return { account, as_of, limited: 'jobs' as const, runs, next };
	}
	const balance = object(data.balance);
	const starts = object(data.starts);
	const storage = await Promise.all(rows(data.storage).map(async row => ({
		...await history(row), snapshot: identifier(row.snapshot)
	})));
	const snapshots = rows(data.snapshots).map(row => ({
		id: identifier(row.id), name: identifier(row.name), size: size(row.size), expires: instant(row.expires), paid: flag(row.paid)
	}));
	const retry_at = data.retry_at === null ? null : instant(data.retry_at);
	const complete = role === 'owner';
	const fits = requireAgreement({ complete, as_of, active, retry_at, runs, storage, snapshots });
	const view = {
		account, as_of, limited: false as const,
		balance: {
			spendable: amount(balance.spendable), held: amount(balance.held),
			monthly: role === 'owner' ? amount(balance.monthly) : null,
			wallet: role === 'owner' ? amount(balance.wallet) : null,
			// Only a review has an amount here, and an earlier gateway sends none.
			disputed: role === 'owner' && balance.disputed !== undefined ? amount(balance.disputed) : null
		},
		active, limit: count(data.limit), saved_slots: count(data.saved_slots),
		starts: { per_minute: count(starts.per_minute), per_hour: count(starts.per_hour), per_day: count(starts.per_day) },
		sizes: rows(data.sizes).map(row => ({ size: size(row.size), hourly: amount(row.hourly) })),
		next_fee: data.next_fee === null ? null : amount(data.next_fee),
		retry_at,
		snapshot_fee: amount(data.snapshot_fee), extra_day: amount(data.extra_day),
		blocked, runs, storage, snapshots
	};
	if (fits) return view;
	// The search ran out on a long or crowded history and found no contradiction. If the jobs alone fit, Core's running
	// jobs keep their Stop, which Core alone carries out. Nothing with an amount is shown, and nothing is confirmed.
	requireValid(fits === undefined && fitsTimeline({ complete, as_of, runs, storage: [], snapshots: [] }));
	return { account, as_of, limited: true as const, runs: runs.filter(r => r.state === 'running').map(({ id, size, start, expires }) => ({ id, size, start, expires })) };
}
