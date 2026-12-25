// The history check has a budget of work, so that a crowded history can't hold up the computers page and its Stop
// button. spend() stops the work that it is told about. Twice, a loop did work that no one counted, and no type can see
// that. So this runs two histories that take seconds. The member's takes minutes if the search forgets to count its
// longest loop, and the owner's if the check reads every job again for each snapshot.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { test } from 'node:test';
import { allowance, DAY, fitsTimeline } from '../src/lib/server/computer-view.ts';

const CPU_SECONDS = 60;
// A member keeps five snapshots for 12000 days and runs 4000 short jobs. Someone else renewed each snapshot every day.
// The member sees only gaps for those days, with room for 16 of them before each job and 15 to put there.
const crowded = `
	const DAY = 86400, bought = 1000000, days = 12000, as_of = bought + days * DAY;
	const receipts = at => [{ sequence: at, status: 'held' }, { sequence: at + 1, status: 'settled' }];
	const storage = Array.from({ length: 5 }, (_, i) => ({ id: 's' + i, snapshot: 's' + i, size: 'default', receipts: receipts(1 + 2 * i) }));
	const runs = Array.from({ length: 4000 }, (_, i) => {
		const start = bought + Math.floor((i + 1) * days * DAY / 4001);
		return { id: 'j' + i, size: 'default', state: 'removed', start, stop: start + 1, expires: start + 1, receipts: receipts(11 + (i + 1) * 34) };
	});
	const snapshots = storage.map(({ id, size }) => ({ id, name: id, size, expires: as_of + 10, paid: true }));
	console.log(String(fitsTimeline({ complete: false, as_of, runs, storage, snapshots })));`;
// An owner saves 200000 snapshots of one job for a day each, then runs 200000 short jobs, one a minute. An owner sees
// every record, so the check looks for the job that each snapshot was bought from.
const long = `
	const DAY = 86400, bought = 1000000, many = 200000, as_of = bought + 2 * DAY + 60 * many;
	const receipts = at => [{ sequence: at, status: 'held' }, { sequence: at + 1, status: 'settled' }];
	const job = (id, start, at) => ({ id, size: 'default', state: 'removed', start, stop: start + 1, expires: start + 1, receipts: receipts(at) });
	const storage = Array.from({ length: many }, (_, i) => ({ id: 's' + i, snapshot: 's' + i, size: 'default', receipts: receipts(3 + 2 * i) }));
	const runs = [job('first', bought, 1), ...Array.from({ length: many }, (_, i) => job('j' + i, bought + DAY + 60 * i, 3 + 2 * (many + i)))];
	console.log(String(fitsTimeline({ complete: true, as_of, runs, storage, snapshots: [] })));`;

for (const [name, history, fix] of [
	['a crowded history stops at the work budget', crowded, 'Pass the work of every loop in timeline() to spend().'],
	["an owner's long history does not read every job for each snapshot", long, 'Do not go through every job for each snapshot.']
]) test(name, () => {
	const view = JSON.stringify(new URL('../src/lib/server/computer-view.ts', import.meta.url).href);
	const child = spawnSync('/bin/sh', ['-c', `ulimit -c 0 && ulimit -t ${CPU_SECONDS} && exec "$0" "$@"`, process.execPath, '--input-type=module', '-e',
		`const { fitsTimeline } = await import(${view});${history}`], { encoding: 'utf8' });
	assert.equal(child.signal, null, `The check ran for more than ${CPU_SECONDS} s. ${fix}`);
	assert.equal(child.status, 0, child.stderr.slice(-2000));
	// This history can happen. The check may run out before it finds that, but must not rule it out.
	assert.match(child.stdout, /^(true|undefined)$/m);
});

// A sequence at or after each cut's first number goes down by its second, so fewer unseen days fit in front of it.
const saved = (name: string, ...cuts: [number, number][]): Parameters<typeof fitsTimeline>[0] =>
	JSON.parse(readFileSync(new URL(`./support/${name}.json`, import.meta.url), 'utf8'), (key, value) =>
		key === 'sequence' ? cuts.reduce((at, [from, by]) => (at < from ? at : at - by), value) : value);

// A loop or a copy that stops counting its work changes these steps, even when it is too fast for the CPU limit. More
// steps can change an answer too: the shortened month must be ruled out before the budget ends.
for (const [name, history, fits, steps] of [
	['a restart history', saved('restart-history'), true, 2908753],
	['a crowded month', saved('crowded-month'), true, 8707675],
	['a shortened month that cannot happen', saved('crowded-month', [40, 2], [88, 4]), false, 88680889]
] as const) test(`${name} takes the same steps to the same answer`, () => {
	const work = allowance();
	assert.equal(fitsTimeline(history, undefined, work), fits);
	assert.equal(work.spent(), steps, 'The check no longer counts the same work. Change this number only if the work itself changed.');
});

// An owner has as many refused jobs, snapshots of the first job, snapshots with no paid day, and jobs with a lost stop.
const owner = (many: number) => {
	const size = 'default' as const, bought = 1000000, as_of = bought + 100 + 10 * many;
	const each = <T>(row: (i: number) => T) => Array.from({ length: many }, (_, i) => row(i));
	const receipts = (at: number, ...statuses: string[]) => statuses.map((status, i) => ({ sequence: at + i, status }));
	const job = (id: string, start: number, expires: number, history: ReturnType<typeof receipts>) =>
		({ id, size, state: 'removed' as const, start, stop: start + 1, expires, receipts: history });
	return {
		complete: true, as_of, active: 0, retry_at: null,
		runs: [
			...each(i => ({ id: 'r' + i, size, state: 'refused' as const, start: null, stop: null, expires: bought + 3600, receipts: receipts(3 + 2 * i, 'held', 'released') })),
			job('first', bought, bought + 1, receipts(1, 'held', 'settled')),
			...each(i => job('l' + i, bought + 10 * (i + 1), bought + 10 * (i + 2), receipts(3 + 4 * many + 3 * i, 'held', 'pending', 'settled')))
		],
		storage: each(i => ({ id: 's' + i, snapshot: 's' + i, size, receipts: receipts(3 + 2 * (many + i), 'held', 'settled') })),
		snapshots: [
			...each(i => ({ id: 's' + i, name: 's' + i, size, expires: bought + 1 + DAY, paid: true })),
			...each(i => ({ id: 'u' + i, name: 'u' + i, size, expires: 0, paid: false }))
		]
	};
};

test('no part of the check runs again over every record for each record', async () => {
	const session = new Session();
	session.connect();
	await session.post('Profiler.enable');
	await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
	// V8 counts the runs of each block only in code that it compiles from here on, so load the check again.
	const { requireAgreement }: typeof import('../src/lib/server/computer-view.ts') =
		await import(new URL('../src/lib/server/computer-view.ts?counted', import.meta.url).href);
	const busiest = async (many: number) => {
		const facts = owner(many);
		await session.post('Profiler.takePreciseCoverage');
		assert.equal(requireAgreement(facts), true);
		const { result } = await session.post('Profiler.takePreciseCoverage');
		return Math.max(...result.filter(s => s.url.includes('/src/lib/')).flatMap(s => s.functions.flatMap(f => f.ranges.map(r => r.count))));
	};
	const once = await busiest(1000), twice = await busiest(2000);
	session.disconnect();
	assert.ok(once > 1000, `V8 counted only ${once} runs.`);
	assert.ok(twice < 3 * once, `Twice the records ran one block ${twice} times instead of ${once}. Look records up in a Map or a Set.`);
});
