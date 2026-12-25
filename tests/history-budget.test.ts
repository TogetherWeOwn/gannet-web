import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { requireAgreement } from '../src/lib/server/computer-view.ts';

const CPU_SECONDS = 60;
const viewUrl = new URL('../src/lib/server/computer-view.ts', import.meta.url).href;
const monthUrl = new URL('./support/crowded-month.json', import.meta.url).href;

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

const long = `
	const DAY = 86400, bought = 1000000, many = 200000, as_of = bought + 2 * DAY + 60 * many;
	const receipts = at => [{ sequence: at, status: 'held' }, { sequence: at + 1, status: 'settled' }];
	const job = (id, start, at) => ({ id, size: 'default', state: 'removed', start, stop: start + 1, expires: start + 1, receipts: receipts(at) });
	const storage = Array.from({ length: many }, (_, i) => ({ id: 's' + i, snapshot: 's' + i, size: 'default', receipts: receipts(3 + 2 * i) }));
	const runs = [job('first', bought, 1), ...Array.from({ length: many }, (_, i) => job('j' + i, bought + DAY + 60 * i, 3 + 2 * (many + i)))];
	console.log(String(fitsTimeline({ complete: true, as_of, runs, storage, snapshots: [] })));`;

const agreementLong = `
	const DAY = 86400, bought = 1000000, snaps = 100000, refCount = 70000, lostCount = 50000, as_of = bought + 2 * lostCount + 10;
	const pair = at => [{ sequence: at, status: 'held' }, { sequence: at + 1, status: 'settled' }];
	const first = { id: 'first', size: 'default', state: 'removed', start: bought, stop: bought + 1, expires: bought + 1, receipts: pair(1) };
	const refused = Array.from({ length: refCount }, (_, i) => ({
		id: 'r' + i, size: 'default', state: 'refused', start: null, stop: null, expires: bought + 10,
		receipts: [{ sequence: 3 + 2 * i, status: 'held' }, { sequence: 4 + 2 * i, status: 'released' }]
	}));
	const lostBase = 3 + 2 * refCount;
	const lost = Array.from({ length: lostCount }, (_, i) => {
		const start = bought + 2 + 2 * i;
		return {
			id: 'j' + i, size: 'default', state: 'removed', start, stop: start + 1, expires: start + 10,
			receipts: [
				{ sequence: lostBase + 3 * i, status: 'held' },
				{ sequence: lostBase + 3 * i + 1, status: 'pending' },
				{ sequence: lostBase + 3 * i + 2, status: 'settled' }
			]
		};
	});
	const storageBase = lostBase + 3 * lostCount;
	const storage = Array.from({ length: snaps }, (_, i) => ({ id: 'p' + i, snapshot: 'p' + i, size: 'default', receipts: pair(storageBase + 2 * i) }));
	const snapshots = [
		...Array.from({ length: snaps }, (_, i) => ({ id: 'p' + i, name: 'p' + i, size: 'default', expires: as_of + DAY, paid: true })),
		...Array.from({ length: snaps }, (_, i) => ({ id: 'u' + i, name: 'u' + i, size: 'default', expires: 0, paid: false }))
	];
	console.log(String(requireAgreement({ complete: true, as_of, active: 0, retry_at: null, runs: [...refused, first, ...lost], storage, snapshots })));`;

const wideSearch = `
	const { readFileSync } = await import('node:fs');
	const DAY = 86400, month = JSON.parse(readFileSync(new URL(${JSON.stringify(monthUrl)}), 'utf8'));
	const close = { from: 98, by: 2 }, K1 = 7500, K2 = 12000, tShift = (K2 + 200) * DAY;
	const prefixRuns = Array.from({ length: K1 }, (_, i) => ({
		id: 'pre_r' + i, size: 'default', state: 'refused', start: null, stop: null, expires: 100 * DAY + 1,
		receipts: [{ sequence: 5 + 4 * i, status: 'held' }, { sequence: 6 + 4 * i, status: 'released' }]
	}));
	const b = 5 + 4 * K1;
	const preAnchor = {
		id: 'pre_anchor', size: 'default', state: 'removed',
		start: 101 * DAY - 10, stop: 101 * DAY - 9, expires: 101 * DAY - 9,
		receipts: [{ sequence: b + 2, status: 'held' }, { sequence: b + 3, status: 'settled' }]
	};
	const preStorage = [
		{ id: 'pre_s', snapshot: 'pre_s', size: 'default', receipts: [{ sequence: 1, status: 'held' }, { sequence: 2, status: 'settled' }] },
		...Array.from({ length: K2 }, (_, i) => ({
			id: 'pre_d' + i, snapshot: 'pre_s', size: 'default',
			receipts: [{ sequence: b + 4 + 2 * i, status: 'held' }, { sequence: b + 5 + 2 * i, status: 'settled' }]
		}))
	];
	const sShift = b + 4 + 2 * K2 + 10;
	const mapSeq = s => sShift + (s < close.from ? s : s - close.by);
	const mRuns = month.runs.map(r => ({
		...r,
		start: r.start === null ? null : r.start + tShift,
		stop: r.stop === null ? null : r.stop + tShift,
		expires: r.expires + tShift,
		receipts: r.receipts.map(x => ({ ...x, sequence: mapSeq(x.sequence) }))
	}));
	const mStorage = month.storage.map(r => ({
		...r,
		receipts: r.receipts.map(x => ({ ...x, sequence: mapSeq(x.sequence) }))
	}));
	const mSnaps = month.snapshots.map(s => ({ ...s, expires: s.expires + tShift }));
	console.log(String(fitsTimeline({
		complete: false, as_of: month.as_of + tShift,
		runs: [...prefixRuns, preAnchor, ...mRuns],
		storage: [...preStorage, ...mStorage],
		snapshots: mSnaps
	})));`;

for (const [name, history, fix] of [
	['a crowded history stops at the work budget', crowded, 'Pass the work of every loop in timeline() to spend().'],
	["an owner's long history does not read every job for each snapshot", long, 'Do not go through every job for each snapshot.'],
	['requireAgreement does not scan quadratically across snapshots, storage, runs, or lost-stop events', agreementLong, 'Keep requireAgreement() and timeline() setup linear in runs, storage, snapshots, and events.'],
	['a wide splitting history stops at the work budget', wideSearch, 'Pass the work of every loop in narrow(), place(), and date() to spend().']
]) test(name, () => {
	const child = spawnSync('/bin/sh', ['-c', `ulimit -c 0 && ulimit -t ${CPU_SECONDS} && exec "$0" "$@"`, process.execPath, '--input-type=module', '-e',
		`const { fitsTimeline, requireAgreement } = await import(${JSON.stringify(viewUrl)});${history}`], { encoding: 'utf8' });
	assert.equal(child.signal, null, `The check ran for more than ${CPU_SECONDS} s. ${fix}`);
	assert.equal(child.status, 0, child.stderr.slice(-2000));
	assert.match(child.stdout, /^(true|undefined)$/m);
});

type AgreementFacts = Parameters<typeof requireAgreement>[0];

test('squeezed crowded months keep their rejection instead of running out of budget', () => {
	const base: Omit<AgreementFacts, 'active' | 'retry_at'> = JSON.parse(readFileSync(new URL(monthUrl), 'utf8'));
	const closeRows = <T extends { receipts: { sequence: number; status: string }[] }>(rows: T[], from: number, by: number): T[] =>
		rows.map((row) => ({
			...row,
			receipts: row.receipts.map((r) => (r.sequence < from ? r : { ...r, sequence: r.sequence - by }))
		}));
	const squeeze = (cuts: [number, number][]): AgreementFacts => {
		let { runs, storage } = base;
		for (const [from, by] of cuts) {
			runs = closeRows(runs, from, by);
			storage = closeRows(storage, from, by);
		}
		const active = runs.filter((r) => r.state === 'running' || r.state === 'pending').length;
		return { ...base, runs, storage, active, retry_at: null };
	};
	for (const cuts of [
		[[40, 2], [88, 4]],
		[[144, 4], [40, 2], [263, 4]],
		[[27, 2], [192, 2], [90, 4]],
		[[136, 4], [283, 2], [234, 2]],
		[[80, 2], [117, 2]],
		[[218, 2], [86, 4]]
	] as [number, number][][]) {
		assert.equal(requireAgreement(squeeze(cuts)), false, `Expected rejection for cuts ${JSON.stringify(cuts)}`);
	}
});
