import { openapi } from '@gannet/contract';
import { coveredStartFee, sameAmount, verifyComputerFees } from '../computer-fee.ts';
import { createClient, headline, type Amount, type MachineSize } from '../contract.ts';
import { MACHINE_SIZE } from '../format.ts';
import { allowance, type Allowance, type Box, type Counted, type CountedNumbers, type Plan, type WorkMeter } from './work-budget.ts';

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

const distinct = (values: Counted<unknown>) => {
	const seen = new Set<unknown>();
	return values.every(value => !seen.has(value) && (seen.add(value), true));
};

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

// What a command adds about one receipt: a time it came before, or the snapshot it used.
export type Use = { before?: number; snapshot?: string };
type Used = Use & { sequence: number };
type Records = Omit<Facts, 'active' | 'retry_at'>;
type MeteredRecords = {
	complete: boolean;
	as_of: number;
	runs: Counted<Facts['runs'][number]>;
	storage: Counted<Facts['storage'][number]>;
	snapshots: Counted<Facts['snapshots'][number]>;
};
type MeteredFacts = MeteredRecords & { active: number; retry_at: number | null };

const meterRecords = (work: Allowance, { complete, as_of, runs, storage, snapshots }: Records): MeteredRecords => ({
	complete, as_of, runs: work.list(runs), storage: work.list(storage), snapshots: work.list(snapshots)
});

// Core's account writer keeps these facts true together, in the part of the account a member can
// see too. One valid record proves nothing in a view where another contradicts it. Returns whether one
// timeline fits them all.
export function requireAgreement(facts: Facts, meter?: WorkMeter) {
	const work = allowance(MOST_STEPS, meter);
	return work.allow(MOST_STEPS, () => agreement(work, { ...meterRecords(work, facts), active: facts.active, retry_at: facts.retry_at }));
}

function agreement(work: Allowance, { complete, as_of, active, retry_at, runs, storage, snapshots }: MeteredFacts) {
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
	const sizes = new Map<string, MachineSize>();
	for (const s of snapshots) sizes.set(s.id, s.size);
	const days = new Map<string, Facts['storage'][number]>();
	const named = new Set<string>();
	for (const d of storage) {
		days.set(d.id, d);
		named.add(d.id);
		named.add(d.snapshot);
	}
	for (const day of storage) {
		requireValid((sizes.get(day.snapshot) ?? day.size) === day.size);
		sizes.set(day.snapshot, day.size);
		// The first paid day carries the snapshot's own ID.
		const first = days.get(day.snapshot);
		requireValid(!first || first.snapshot === first.id);
	}
	requireValid(!runs.some(r => sizes.has(r.id)));
	const started = new Set<MachineSize>();
	for (const r of runs) if (r.start !== null) started.add(r.size);
	for (const { id, size, paid, expires } of snapshots) {
		// Whoever sees a paid snapshot bought its first day or is an owner.
		if (paid) requireValid(as_of < expires && days.get(id)?.snapshot === id);
		else requireValid(!named.has(id));
		requireValid(!complete || started.has(size));
	}
	return timeline(work, { complete, as_of, runs, storage, snapshots });
}

const latestOf = (...times: number[]) => times.reduce((a, b) => (a > b ? a : b));

// One ledger numbers every receipt in the order Core wrote them. So one clock that never runs backwards
// must fit all of them, whichever row they are in, and every paid day that a member can't see. Only a
// whole history that fits proves that. Returns true for one, false when none can fit, and nothing when the
// search runs out first.
export function fitsTimeline(facts: Records, use?: Used, meter?: WorkMeter) {
	const work = allowance(MOST_STEPS, meter);
	return work.allow(MOST_STEPS, () => timeline(work, meterRecords(work, facts), use));
}

function timeline(work: Allowance, { complete, as_of, runs, storage, snapshots }: MeteredRecords, use?: Used) {
	// Core charges a paid day in one step. It also refuses a job, or reports its start missing, as it opens it.
	if (!storage.every(r => r.receipts[1]?.sequence === opened(r) + 1)) return false;
	if (!runs.every(r => r.start !== null || r.receipts[1]?.sequence === opened(r) + 1)) return false;
	const anytime = { opens: '', snapshot: '', earliest: 0, latest: as_of, commanded: false, lastCommand: as_of, notes: '', answers: '', later: 0 };
	const built = work.mutable<typeof anytime & { sequence: number }>();
	for (const { id, snapshot, receipts } of storage) {
		for (let i = 0; i < receipts.length; i++) {
			built.push({ ...anytime, sequence: receipts[i].sequence, ...(i === 0 && { opens: id, snapshot, commanded: true }) });
		}
	}
	for (const { id, start, stop, expires, began = start, receipts } of runs) {
		for (let i = 0; i < receipts.length; i++) {
			const { sequence, status } = receipts[i];
			built.push({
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
			});
		}
	}
	// The reply comes after everything.
	built.push({ ...anytime, sequence: Infinity });
	built.sort((a, b) => a.sequence - b.sequence);
	const events = built.seal();
	if (!distinct(events.map(e => e.sequence))) return false;

	// Core numbers the two receipts of a paid day together, and sells none while a job awaits reconciliation.
	// So this many days that a member can't see fit in front of each event.
	const waiting = new Set<string>();
	const room: number[] = [];
	let prevSequence = 0;
	for (const { sequence, opens, notes, answers } of events) {
		const free = sequence - prevSequence - 1;
		prevSequence = sequence;
		room.push(complete || waiting.size ? 0 : free === Infinity ? free : (free - free % 2) / 2);
		// Nothing new is admitted then either.
		if (opens && waiting.size) return false;
		if (notes) waiting.add(notes);
		waiting.delete(answers);
	}

	// Core takes no command after the first job still open here has run out. That holds for a visible command, an
	// unseen day, and the moment Core noted a missing answer, because it ends every overdue job then too.
	const obeys: number[] = [];
	for (const e of events) obeys.push(e.lastCommand);
	let rev = obeys.length;
	for (const _e of events.reversed()) if (--rev + 1 < obeys.length && obeys[rev + 1] < obeys[rev]) obeys[rev] = obeys[rev + 1];
	const noted = new Map<string, number>();
	let eventIndex = 0;
	for (const { notes } of events) {
		if (notes && !noted.has(notes)) noted.set(notes, eventIndex);
		eventIndex++;
	}
	const asked: number[] = [];
	for (const e of events) asked.push(noted.get(e.answers) ?? -1);

	const latest: number[] = [];
	for (const e of events) latest.push(e.latest);
	const limit = (event: number, time: number) => { if (time < latest[event]) latest[event] = time; };
	eventIndex = 0;
	for (const { commanded } of events) {
		if (commanded) limit(eventIndex, obeys[eventIndex + 1]);
		if (asked[eventIndex] >= 0) limit(asked[eventIndex], obeys[eventIndex + 1]);
		eventIndex++;
	}
	const used = use ? events.findIndex(e => e.sequence === use.sequence) : -1;
	if (use?.before !== undefined) limit(used, use.before - 1);

	// Core pays a snapshot for one day from its purchase. A renewal adds a day, only during the last paid one.
	// Snapshots go in ledger order, so the order of the rows can't change the search.
	const idSet = new Set<string>();
	for (const d of storage.sorted((a, b) => opened(a) - opened(b))) idSet.add(d.snapshot);
	const ids = work.list([...idSet]);
	const ends = new Map<string, number>();
	for (const s of snapshots) ends.set(s.id, s.expires);
	const firsts = new Map<string, History>();
	for (const d of storage) firsts.set(d.id, d);
	const opens = new Map<string, number>();
	const ownedRaw = new Map<string, number[]>();
	for (const id of ids) ownedRaw.set(id, []);
	eventIndex = 0;
	for (const e of events) {
		if (!opens.has(e.opens)) opens.set(e.opens, eventIndex);
		ownedRaw.get(e.snapshot)?.push(eventIndex);
		eventIndex++;
	}
	const owned = new Map<string, CountedNumbers>();
	for (const id of ids) owned.set(id, work.numbers(ownedRaw.get(id)!));
	const gapIndices: number[] = [];
	eventIndex = 0;
	for (const _e of events) {
		if (room[eventIndex] > 0) gapIndices.push(eventIndex);
		eventIndex++;
	}
	const gaps = work.numbers(gapIndices);
	// A snapshot can be bought until a day after the last job of its size that Core kept stopped. So for each size,
	// keep that time for the jobs opened so far, in ledger order. A job that a later one took over no longer counts
	// from then. Only a command names such a job, so there are few of them, and they are checked one by one.
	const jobs = runs.filter(r => r.state !== 'refused');
	const taken = jobs.filter(r => Boolean(r.takenBy));
	const sourceRaw = new Map<MachineSize, { at: number[]; until: number[] }>();
	for (const r of jobs.filter(r => !r.takenBy).sorted((a, b) => opened(a) - opened(b))) {
		const { at, until } = sourceRaw.get(r.size) ?? sourceRaw.set(r.size, { at: [], until: [] }).get(r.size)!;
		until.push(latestOf(until[at.length - 1] ?? 0, (r.stop ?? as_of) + DAY));
		at.push(opened(r));
	}
	const sources = new Map<MachineSize, { at: CountedNumbers; until: number[] }>();
	for (const [k, { at, until }] of sourceRaw) sources.set(k, { at: work.numbers(at), until });
	const boughtBy = (first: History) => {
		const entry = sources.get(first.size);
		const time = opened(first);
		let best = entry ? (entry.until[entry.at.below(time) - 1] ?? 0) : 0;
		if (taken.length) {
			for (const r of taken) {
				if (r.size === first.size && opened(r) < time && r.takenBy! >= time) best = latestOf(best, (r.stop ?? as_of) + DAY);
			}
		}
		return best;
	};
	const shapes = ids.map(id => {
		const end = ends.get(id), bought = opens.get(id) ?? -1, days = owned.get(id)!;
		const first = firsts.get(id);
		// Someone bought it from a job that Core still kept. An owner sees that job.
		if (complete && first) limit(bought, boughtBy(first) - 1);
		let lastDay = -1;
		for (const e of days) if (e !== bought) lastDay = e;
		const last = end !== undefined ? events.length - 1 : latestOf(lastDay, use?.snapshot === id ? used : -1);
		const gapsFrom = gaps.below(bought + 1);
		return { end, bought, days, last, gapsFrom, gapsTo: latestOf(gapsFrom, gaps.below(last + 1)) };
	});
	// A box of the search below holds this many numbers. A view too big for one stays unproved. Count them before
	// anything is built for each snapshot, because that grows the same way.
	let gapCells = 0;
	for (const { gapsFrom, gapsTo } of shapes) gapCells += gapsTo - gapsFrom + 1;
	const cells = 2 * (events.length + ids.length) + 2 * gapCells;
	if (cells > MOST_BOX) return;
	const lives = shapes.map(({ end, bought, days, last, gapsFrom, gapsTo }, i) => {
		const open = gaps.slice(gapsFrom, gapsTo);
		const openShown: number[] = [];
		for (const gap of open) openShown.push(days.below(gap));
		const at = (event: number) => {
			const shown = days.below(event);
			return {
				key: open.below(event + 1), shown,
				renews: event !== bought && shown < days.length && days.at(shown) === event ? 1 : 0
			};
		};
		const marks = new Set<number>([0, last + 1]);
		for (const e of days) { marks.add(e); marks.add(e + 1); }
		for (const e of open) marks.add(e);
		const starts = work.numbers([...marks].filter(e => e < events.length).sort((a, b) => a - b));
		const parts = starts.map((from, j) => ({ from, to: (j + 1 < starts.length ? starts.at(j + 1) : events.length) - 1, ...at(from) }));
		const finalShown = parts.at(parts.length - 1).shown;
		const spans = work.mutable<{ from: number; to: number; key: number; shown: number; longest: number }>();
		return { end, bought, purchase: events.length + i, last, open, openShown, parts, finalShown, at, spans };
	});

	// If a history needs fewer or more unseen days of this life by this gap, they are on two sides of count.
	type Cut = { life: number; key: number; count: number };
	const boxes = work.boxes(cells);
	// With the counts fixed, each round settles one more step between a purchase and an event. After this many,
	// the times only push each other on.
	const ROUNDS = 2 * lives.length + 3;
	const whole = (time: number) => (time - ((time % DAY) + DAY) % DAY) / DAY;
	// Core sells the last of these days no sooner than this long after the purchase.
	const sold = (days: number) => latestOf(0, days - 2) * DAY;

	// Two events that a snapshot's paid time reaches are at most two days further apart than the days sold between them.
	// So note how many could be sold between the first event after one gap and the last event before another.
	// Skip those that the known times allow anyway.
	const spans = work.mutable<{ from: number; to: number; days: number }>();
	const soonest: number[] = [];
	for (const e of events) {
		const earliest = latestOf(0, e.earliest);
		soonest.push(soonest.length && soonest[soonest.length - 1] > earliest ? soonest[soonest.length - 1] : earliest);
	}
	let from = 0;
	for (const _e of events) {
		if (!from || room[from]) {
			let to = from, days = 0;
			for (const _e2 of events.from(from)) {
				if (days * DAY >= latest[to] - soonest[from]) break;
				if (spans.length >= MOST_BOX) return;
				if ((to + 1 === events.length || room[to + 1]) && (days + 1) * DAY <= latest[to] - soonest[from]) spans.push({ from, to, days });
				days += room[++to] ?? 0;
			}
		}
		from++;
	}
	// A snapshot needs only the spans within its paid time.
	let held = 0;
	const spanStartsRaw: number[] = [];
	for (const s of spans) spanStartsRaw.push(s.from);
	const starts = work.numbers(spanStartsRaw);
	for (const { bought, last, at, spans: within } of lives) {
		for (const { from, to, days } of spans.from(starts.below(bought + 1))) {
			if (from > last) break;
			if (++held > MOST_BOX) return;
			if (to > last) continue;
			const start = at(from), length = days + at(to).shown - start.shown + 2 - start.renews;
			within.push({ from, to, key: start.key, shown: start.shown, longest: length * DAY - 1 });
		}
	}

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
			changed = false;
			// These limits only save work, so they needn't be the tightest.
			if (++round > ROUNDS) return true;
			let i = 0;
			for (const { later } of events) {
				if (i) raise(low, i, low[i - 1]);
				if (asked[i] >= 0) raise(low, i, low[asked[i]] + later);
				i++;
			}
			i = events.length;
			for (const { later } of events.reversed()) {
				if (--i === 0) break;
				lower(high, i - 1, high[i]);
				if (asked[i] >= 0) lower(high, asked[i], high[i] - later);
			}
			let life = 0;
			for (const { end, bought, purchase, last, open, parts, finalShown, spans: within } of lives) {
				const few = least[life], many = most[life], all = open.length;
				if (bought >= 0) {
					raise(low, purchase, low[bought]);
					raise(low, bought, low[purchase]);
					lower(high, purchase, high[bought]);
					lower(high, bought, high[purchase]);
				}
				if (end !== undefined) {
					raise(few, all, -whole(high[purchase] - end) - finalShown);
					lower(many, all, whole(end - low[purchase]) - finalShown);
					raise(low, purchase, end - (finalShown + many[all]) * DAY);
					lower(high, purchase, end - (finalShown + few[all]) * DAY);
				}
				let key = 0;
				for (const gap of open) {
					key++;
					raise(few, key, few[key - 1]);
					lower(many, key, many[key - 1] + room[gap]);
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
				key = all;
				for (const gap of open.reversed()) {
					lower(many, key - 1, many[key]);
					raise(few, key - 1, few[key] - room[gap]);
					key--;
				}
				for (const { from, to, key, shown, longest } of within) {
					if (shown + few[key] <= 0) continue;
					raise(low, from, low[to] - longest);
					lower(high, to, high[from] + longest);
				}
				if (few.some((count, key) => count > many[key])) return false;
				life++;
			}
			if (low.some((time, i) => time > high[i])) return false;
		}
		return true;
	}

	// Finds a gap for every unseen day that this box can't do without, and returns how many of each snapshot's
	// come before each of its gaps. People tend to renew late in a paid day, so each day goes as late as it can. The
	// day that has to come last goes last, so if this finds no room, there is none.
	function place(box: Box): Plan | undefined {
		const { low, least, most } = box;
		const open = (gap: number) => ((low[gap - 1] ?? 0) <= obeys[gap] ? room[gap] : 0);
		// Each unseen day that the box needs is one entry below. More than a box holds is more than any search can track.
		let needed = 0, life = 0;
		for (const { open: kept } of lives) needed += least[life++][kept.length];
		if (needed > MOST_BOX) work.exhaust();
		const days = work.mutable<{ life: number; kept: CountedNumbers; from: number; to: number; starts: number }>();
		life = 0;
		for (const { purchase, open: kept, openShown } of lives) {
			for (let n = 0; n < least[life][kept.length]; n++) {
				let from = -1, to = -1, fromShown = 0, i = 0;
				for (const gap of kept) {
					if (open(gap) >= 1 && most[life][i + 1] > n && least[life][i] <= n && low[purchase] + sold(openShown[i] + n + 1) <= obeys[gap]) {
						if (from < 0) { from = gap; fromShown = openShown[i]; }
						to = gap;
					}
					i++;
				}
				if (from < 0) return;
				days.push({ life, kept, from, to, starts: low[purchase] + sold(fromShown + n + 1) });
			}
			life++;
		}
		days.sort((a, b) => b.from - a.from || b.starts - a.starts);
		const plan = boxes.plan(box);
		for (const gap of gaps.reversed()) {
			let taken = 0;
			for (const day of days.filter(d => d.to >= gap)) {
				if (++taken > open(gap)) break;
				plan.counts[day.life][day.kept.below(gap) + 1]++;
				days.remove(day);
			}
			if (days.some(d => d.from >= gap)) return;
		}
		return plan.finish();
	}

	// With these unseen days, every time is bounded only by another one or by a fixed one. So give each thing its
	// earliest time. If nothing is too late, that is a whole history. Otherwise return what it took to get there.
	function date({ low, high }: Box, { counts: planned }: Plan): Counted<Cut> | undefined {
		type Reason = { to: number; from: number; by: number; cuts: Cut[] };
		const times = [...low];
		const reasons = work.mutable<Reason>();
		const why = work.chain<Reason>();
		const limits = work.mutable<{ at: number; time: number; cuts: Cut[] }>();
		for (let at = 0; at < high.length; at++) limits.push({ at, time: high[at], cuts: [] });
		let i = 0;
		for (const { later } of events) {
			if (i) reasons.push({ to: i, from: i - 1, by: 0, cuts: [] });
			if (asked[i] >= 0) reasons.push({ to: i, from: asked[i], by: later, cuts: [] });
			i++;
		}
		let life = 0;
		for (const { end, bought, purchase, last, open, openShown, parts, finalShown } of lives) {
			const counts = planned[life], cut = (count: number, key: number) => ({ life, key, count });
			if (bought >= 0) {
				reasons.push({ to: purchase, from: bought, by: 0, cuts: [] });
				reasons.push({ to: bought, from: purchase, by: 0, cuts: [] });
			}
			for (const { from, to, key, shown, renews } of parts) {
				const unseen = counts[key], days = shown + unseen;
				if (!days) reasons.push({ to: purchase, from: to, by: 0, cuts: [cut(1, key)] });
				else {
					const by = sold(days + renews);
					reasons.push({ to: from, from: purchase, by, cuts: [cut(by ? unseen : 1 - shown, key)] });
					if (to <= last) reasons.push({ to: purchase, from: to, by: 1 - days * DAY, cuts: [cut(unseen + 1, key)] });
				}
			}
			let gapIndex = 0;
			for (const gap of open) {
				const unseen = counts[gapIndex + 1];
				if (unseen > counts[gapIndex]) {
					const cuts = [cut(unseen, gapIndex + 1), cut(unseen, gapIndex)];
					limits.push({ at: purchase, time: obeys[gap] - sold(openShown[gapIndex] + unseen), cuts });
					if (gap) limits.push({ at: gap - 1, time: obeys[gap], cuts });
				}
				gapIndex++;
			}
			if (end !== undefined) {
				const unseen = counts[open.length], days = finalShown + unseen;
				limits.push({ at: purchase, time: end - days * DAY, cuts: [cut(unseen, open.length)] });
				if (times[purchase] < end - days * DAY) {
					times[purchase] = end - days * DAY;
					why.set(purchase, { to: purchase, from: -1, by: 0, cuts: [cut(unseen + 1, open.length)] });
				}
			}
			life++;
		}
		const explain = (at: number, initial: Cut[]) => {
			const out = [...initial];
			for (const reason of why.walk(at, r => r.from)) out.push(...reason.cuts);
			return work.list(out);
		};
		for (let round = 0, moved = -1; ; round++, moved = -1) {
			for (const reason of reasons) {
				const { to, from, by } = reason;
				if (times[from] + by <= times[to]) continue;
				times[to] = times[from] + by;
				why.set(to, reason);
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
		const lowStart = [...soonest], highStart = [...latest], openLeast: number[][] = [], openMost: number[][] = [];
		for (const { open } of lives) {
			lowStart.push(0);
			highStart.push(as_of);
			openLeast.push(Array(open.length + 1).fill(0));
			const most = Array(open.length + 1).fill(Infinity);
			most[0] = 0;
			openMost.push(most);
		}
		const queue: Box[] = [boxes.start(lowStart, highStart, openLeast, openMost)];
		while (queue.length) {
			// The two parts of a cut add two boxes.
			if ((queue.length + 2) * cells > MOST_CELLS) return;
			const box = queue.pop()!;
			const plan = narrow(box) ? place(box) : undefined;
			if (!plan) continue;
			const cuts = date(box, plan)?.filter(({ life, key, count }) => box.least[life][key] < count && count <= box.most[life][key]);
			if (!cuts) return true;
			if (!cuts.length) continue;
			// The first search takes the first cut. Later ones pick cuts by a seeded draw, so one bad
			// choice can't sink every try, and the same rows still always give the same answer.
			seed = (seed * 48271) % 2147483647;
			const { life, key, count } = cuts.at(attempt ? seed % cuts.length : 0);
			const [fewer, more] = boxes.split(box, life, key, count);
			queue.push(...(plan.counts[life][key] < count ? [fewer, more] : [more, fewer]));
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
	for (let attempt = 0; work.left(); attempt++) {
		const fits = work.allow(luby(attempt + 1) * (MOST_STEPS / 64), () => search(attempt));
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
			wallet: role === 'owner' ? amount(balance.wallet) : null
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
