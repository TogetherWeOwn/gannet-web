import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DAY, fitsTimeline, requireAgreement } from '../src/lib/server/computer-view.ts';
import { allowance, type WorkMeter } from '../src/lib/server/work-budget.ts';

function countedProxy<T>(items: T[]) {
	let reads = 0;
	const proxy = new Proxy(items, {
		get(target, prop, receiver) {
			if (typeof prop === 'string' && /^\d+$/.test(prop)) reads++;
			return Reflect.get(target, prop, receiver);
		}
	});
	return { proxy, reads: () => reads };
}

let allowanceVerified = false;

test('allowance counts work and stops at the limit across every collection, chain and box operation', () => {
	const cases: [string, (work: ReturnType<typeof allowance>) => number, number][] = [
		['list iterator', (w) => { for (const x of w.list([1, 2, 3, 4])) void x; return 4; }, 3],
		['list reversed', (w) => { for (const x of w.list([1, 2, 3, 4]).reversed()) void x; return 4; }, 3],
		['list from', (w) => { for (const x of w.list([1, 2, 3, 4]).from(1)) void x; return 3; }, 2],
		['list map', (w) => { w.list([1, 2, 3]).map((x) => x + 1); return 3; }, 2],
		['list filter', (w) => { w.list([1, 2, 3]).filter((x) => x > 1); return 3; }, 2],
		['list some', (w) => { w.list([1, 2, 3]).some((x) => x === 1); return 3; }, 2],
		['list every', (w) => { w.list([1, 2, 3]).every((x) => x > 0); return 3; }, 2],
		['list find', (w) => { w.list([1, 2, 3]).find((x) => x === 1); return 3; }, 2],
		['list findIndex', (w) => { w.list([1, 2, 3]).findIndex((x) => x === 1); return 3; }, 2],
		['list sorted', (w) => { w.list([3, 1, 2]).sorted((a, b) => a - b); return 3; }, 2],
		['list at', (w) => { w.list([1, 2, 3]).at(0); return 1; }, 0],
		['numbers below', (w) => { w.numbers([1, 3, 5]).below(4); return 1; }, 0],
		['numbers slice', (w) => { w.numbers([1, 2, 3, 4, 5]).slice(1, 4); return 3; }, 2],
		['mutable push/sort/remove/reversed', (w) => {
			const m = w.mutable<number>();
			m.push(3); m.push(1); m.push(2);
			assert.equal(m.length, 3);
			m.sort((a, b) => a - b);
			m.remove(2);
			assert.equal(m.length, 2);
			for (const x of m.reversed()) void x;
			for (const x of m.seal().reversed()) void x;
			return 3 + 3 + 3 + 2 + 2;
		}, 12],
		['chain walk', (w) => {
			const c = w.chain<{ from: number }>();
			c.set(2, { from: 1 });
			c.set(1, { from: 0 });
			c.set(0, { from: 2 });
			let visited = 0;
			for (const _ of c.walk(2, (x) => x.from)) visited++;
			assert.equal(visited, 3);
			return 3;
		}, 2],
		['boxes start', (w) => { w.boxes(10).start([0], [1], [[0]], [[1]]); return 10; }, 9],
		['boxes split', (w) => {
			const b = w.boxes(10);
			const initial = b.start([0], [1], [[0, 0]], [[0, 5]]);
			b.split(initial, 0, 1, 3);
			return 20;
		}, 19],
		['boxes plan', (w) => {
			const b = w.boxes(10);
			const initial = b.start([0], [1], [[0, 0]], [[0, 5]]);
			b.plan(initial).finish();
			return 20;
		}, 19]
	];

	for (const [name, run, tooSmall] of cases) {
		const meter: WorkMeter = { steps: 0 };
		const full = allowance(100, meter);
		const expected = full.allow(100, () => run(full));
		assert.equal(meter.steps, expected, `${name}: counted steps must match expected work`);
		const tight = allowance(tooSmall);
		assert.equal(tight.allow(tooSmall, () => run(tight)), undefined, `${name}: must stop when budget is exceeded`);
	}

	const outer = allowance(10);
	assert.equal(outer.allow(2, () => { outer.list([1, 2, 3]).some(() => true); return true; }), undefined);
	assert.equal(outer.left(), true);
	assert.equal(outer.allow(10, () => { outer.exhaust(); return true; }), undefined);
	assert.equal(outer.left(), false);
	assert.throws(() => outer.allow(10, () => { throw new Error('keep'); }), /keep/);
	allowanceVerified = true;
});

test("an owner's long history does not scan every job for each snapshot", () => {
	const bought = 1000000, many = 2000, as_of = bought + 2 * DAY + 60 * many;
	const receipts = (at: number) => [{ sequence: at, status: 'held' }, { sequence: at + 1, status: 'settled' }];
	const job = (id: string, start: number, at: number) => ({
		id, size: 'default' as const, state: 'removed' as const, start, stop: start + 1, expires: start + 1, receipts: receipts(at)
	});
	const storage = Array.from({ length: many }, (_, i) => ({
		id: 's' + i, snapshot: 's' + i, size: 'default' as const, receipts: receipts(3 + 2 * i)
	}));
	const runs = countedProxy([
		job('first', bought, 1),
		...Array.from({ length: many }, (_, i) => job('j' + i, bought + DAY + 60 * i, 3 + 2 * (many + i)))
	]);
	const meter: WorkMeter = { steps: 0 };
	assert.equal(fitsTimeline({ complete: true, as_of, runs: runs.proxy, storage, snapshots: [] }, undefined, meter), true);
	assert.ok(meter.steps < 500000, `Expected linear work for ${many} jobs and snapshots, counted ${meter.steps}. Do not scan every job for each snapshot.`);
	assert.ok(runs.reads() < 100000, `Expected linear reads of runs, saw ${runs.reads()}. Do not scan every job for each snapshot.`);
});

test('requireAgreement does not scan storage or runs for each snapshot', () => {
	const bought = 1000000, many = 2000, as_of = bought + 100;
	const receipts = (at: number) => [{ sequence: at, status: 'held' }, { sequence: at + 1, status: 'settled' }];
	const firstJob = {
		id: 'first', size: 'default' as const, state: 'removed' as const,
		start: bought, stop: bought + 1, expires: bought + 1, receipts: receipts(1)
	};

	const storageUnpaid = countedProxy(Array.from({ length: many }, (_, i) => ({
		id: 's' + i, snapshot: 's' + i, size: 'default' as const, receipts: receipts(3 + 2 * i)
	})));
	const unpaidSnapshots = Array.from({ length: many }, (_, i) => ({
		id: 'u' + i, name: 'u' + i, size: 'default' as const, expires: 0, paid: false
	}));
	const unpaidMeter: WorkMeter = { steps: 0 };
	assert.equal(requireAgreement({
		complete: true, as_of, active: 0, retry_at: null,
		runs: [firstJob], storage: storageUnpaid.proxy, snapshots: unpaidSnapshots
	}, unpaidMeter), true);
	assert.ok(unpaidMeter.steps < 500000, `Expected linear work for unpaid snapshots, counted ${unpaidMeter.steps}. Use a Set instead of scanning storage per snapshot.`);
	assert.ok(storageUnpaid.reads() < 100000, `Expected linear reads of storage, saw ${storageUnpaid.reads()}. Use a Set instead of scanning storage per snapshot.`);

	const refusedRuns = countedProxy([
		...Array.from({ length: many }, (_, i) => ({
			id: 'r' + i, size: 'default' as const, state: 'refused' as const,
			start: null, stop: null, expires: bought + 3600,
			receipts: [{ sequence: 3 + 2 * i, status: 'held' }, { sequence: 4 + 2 * i, status: 'released' }]
		})),
		firstJob
	]);
	const paidStorage = Array.from({ length: many }, (_, i) => ({
		id: 'p' + i, snapshot: 'p' + i, size: 'default' as const, receipts: receipts(3 + 2 * (many + i))
	}));
	const paidSnapshots = Array.from({ length: many }, (_, i) => ({
		id: 'p' + i, name: 'p' + i, size: 'default' as const, expires: bought + 1 + DAY, paid: true
	}));
	const ownerMeter: WorkMeter = { steps: 0 };
	assert.equal(requireAgreement({
		complete: true, as_of, active: 0, retry_at: null,
		runs: refusedRuns.proxy, storage: paidStorage, snapshots: paidSnapshots
	}, ownerMeter), true);
	assert.ok(ownerMeter.steps < 500000, `Expected linear work for owner snapshots, counted ${ownerMeter.steps}. Use a Set instead of scanning runs per snapshot.`);
	assert.ok(refusedRuns.reads() < 100000, `Expected linear reads of runs, saw ${refusedRuns.reads()}. Use a Set instead of scanning runs per snapshot.`);
});

test('timeline preparation does not scan all events per event', () => {
	const bought = 1000000, many = 1000, as_of = bought + 10 * many + 10;
	const runs = Array.from({ length: many }, (_, i) => {
		const start = bought + 10 * i;
		return {
			id: 'j' + i, size: 'default' as const, state: 'removed' as const,
			start, stop: start + 1, expires: start + 10,
			receipts: [
				{ sequence: 1 + 3 * i, status: 'held' },
				{ sequence: 2 + 3 * i, status: 'pending' },
				{ sequence: 3 + 3 * i, status: 'settled' }
			]
		};
	});
	const meter: WorkMeter = { steps: 0 };
	assert.equal(fitsTimeline({ complete: true, as_of, runs, storage: [], snapshots: [] }, undefined, meter), true);
	assert.ok(meter.steps < 200000, `Expected linear event preparation for ${many} lost-stop jobs, counted ${meter.steps}.`);
});

test('a crowded history stops at the work budget and saved splitting histories stay bounded', () => {
	assert.ok(allowanceVerified, 'allowance() must enforce its budget before running crowded history search.');
	const bought = 1000000, days = 12000, as_of = bought + days * DAY;
	const receipts = (at: number) => [{ sequence: at, status: 'held' }, { sequence: at + 1, status: 'settled' }];
	const storage = Array.from({ length: 5 }, (_, i) => ({
		id: 's' + i, snapshot: 's' + i, size: 'default' as const, receipts: receipts(1 + 2 * i)
	}));
	const runs = Array.from({ length: 4000 }, (_, i) => {
		const start = bought + Math.floor((i + 1) * days * DAY / 4001);
		return {
			id: 'j' + i, size: 'default' as const, state: 'removed' as const,
			start, stop: start + 1, expires: start + 1, receipts: receipts(11 + (i + 1) * 34)
		};
	});
	const snapshots = storage.map(({ id, size }) => ({ id, name: id, size, expires: as_of + 10, paid: true }));
	const crowdedMeter: WorkMeter = { steps: 0 };
	const result = fitsTimeline({ complete: false, as_of, runs, storage, snapshots }, undefined, crowdedMeter);
	assert.ok(result === true || result === undefined);
	assert.ok(crowdedMeter.steps > 240000000 && crowdedMeter.steps <= 240100000, `Expected crowded history to stop at MOST_STEPS, counted ${crowdedMeter.steps}.`);

	const restart = JSON.parse(readFileSync(new URL('./support/restart-history.json', import.meta.url), 'utf8'));
	const restartMeter: WorkMeter = { steps: 0 };
	assert.equal(fitsTimeline(restart, undefined, restartMeter), true);
	assert.ok(restartMeter.steps > 0 && restartMeter.steps < 240000000);
});
