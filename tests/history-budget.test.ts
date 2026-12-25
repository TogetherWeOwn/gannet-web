// The history check has a budget of work, so that a crowded history can't hold up the computers page and its Stop
// button. spend() stops the work that it is told about. Twice, a loop did work that no one counted, and no type can see
// that. So this runs two histories that take seconds. The member's takes minutes if the search forgets to count its
// longest loop, and the owner's if the check reads every job again for each snapshot.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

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
