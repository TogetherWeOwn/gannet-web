// Runs main's check and this branch's check on the same histories, and compares the answers and the counted steps.
// 344 cases are saved months, restarts, lost stops, synthetic accounts and fixtures. 255 are saved months with random cuts.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { computerFixture, fixtureView } from '../src/lib/server/test/computers.ts';
import { accounts } from '../tests/support/accounts.ts';

const dir = 'src/lib/server/', read = name => JSON.parse(readFileSync(`tests/support/${name}.json`, 'utf8'));
const sha = text => createHash('sha256').update(text).digest('hex');
const close = (facts, from, by) => {
	const moved = rows => rows.map(r => ({ ...r, receipts: r.receipts.map(x => (x.sequence < from ? x : { ...x, sequence: x.sequence - by })) }));
	return { ...facts, runs: moved(facts.runs), storage: moved(facts.storage) };
};
const month = read('crowded-month'), restart = read('restart-history'), core = 'acct_fixture', cases = [];

const { start: startReceipts, snapshot_day: dayReceipts } = read('paid-computers'), { as_of: now } = fixtureView();
const refusedResume = await computerFixture('refused', { request: 'two', action: { op: 'resume', source: 'machine2', seconds: 3600, max_fee: '0.000000000000' } }).json();
const histories = (receipts, request, size, at) => receipts.map((r, i) => {
	const [kind, digest] = r.event.split(':');
	const event = digest ? `${kind}:${sha(request).slice(0, 32)}` : request;
	return { ...r, account: core, request, event, sequence: typeof at === 'number' ? at + i : at[i], item: { ...r.item, size } };
});
const paidJob = (id, changes = {}, size = 'default', at = 15) => ({
	id, size, state: 'kept', start: now - 1, stop: now, expires: now - 1 + 3600, fee: '0.150000000000', receipts: histories(startReceipts, id, size, at), ...changes
});
const ranFor = (seconds, cost) => paidJob('five', {
	state: 'removed', start: now - 2000, stop: now - 2000 + seconds, expires: now - 2000 + seconds, fee: '0.000000000000',
	receipts: histories([startReceipts[0], {
		...startReceipts[1], computer_fee: undefined, lines: [{ ...startReceipts[1].lines[0], quantity: seconds, amount: cost }],
		charged: { monthly: '0.000000000000', wallet: cost, total: cost }
	}], 'five', 'default', [9, 16])
}, 'default', 0);
const lost = at => paidJob('three', {
	start: now - 5, stop: now - 4,
	receipts: histories([startReceipts[0], {
		...startReceipts[0], status: 'pending', reason: 'usage_unknown', disputed: startReceipts[0].held, held: undefined, event: 'vm-pending:b'
	}, startReceipts[1]], 'three', 'default', at)
});
const missing = () => {
	const [run] = refusedResume.runs, [open, released] = run.receipts;
	return { ...run, expires: 3600, receipts: [open, { ...fixtureView('two', true).runs[0].receipts[1], sequence: 10 }, { ...released, sequence: 11 }] };
};
const shuffled = (rows, seed) => {
	const out = [...rows];
	for (let i = out.length - 1; i > 0; i--) {
		seed = (seed * 48271) % 2147483647;
		const j = seed % (i + 1);
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
};
const orders = view => [
	view, { ...view, storage: view.storage.toReversed() },
	{ ...view, runs: view.runs.toReversed(), storage: view.storage.toReversed(), snapshots: view.snapshots.toReversed() },
	...[1, 2, 3].map(seed => ({ ...view, storage: shuffled(view.storage, seed), runs: shuffled(view.runs, seed + 3), snapshots: shuffled(view.snapshots, seed + 6) }))
];
const crowdedMonth = (from, by) => {
	const facts = close(month, from, by), costs = { 1: '0.000027777777', 60: '0.001666666666', 3600: '0.100000000000', 86400: '2.400000000000' };
	const runs = facts.runs.map(r => {
		const at = r.receipts.map(x => x.sequence);
		const like = r.state === 'refused' ? missing() : at.length === 3 ? lost(at) : ranFor(r.stop - r.start, costs[r.stop - r.start]);
		const receipts = like.receipts.map(x => (r.state === 'refused' && x.status !== 'held' ? { ...x, event: 'vm-' + x.status + ':b' } : x));
		return { ...r, fee: like.fee, receipts: histories(receipts, r.id, r.size, at) };
	});
	return {
		...fixtureView(), limit: 10, as_of: facts.as_of, runs, snapshots: facts.snapshots,
		storage: facts.storage.map(d => ({ id: d.id, snapshot: d.snapshot, fee: '0.080000000000', receipts: histories(dayReceipts, d.id, d.size, d.receipts[0].sequence) }))
	};
};
const page = (view, account, role) => async check => {
	try {
		const v = await check.computerView(JSON.stringify(view), account, role);
		return { ok: true, limited: v.limited, hash: sha(JSON.stringify(v)).slice(0, 16) };
	} catch (error) {
		return { ok: false, err: error.message };
	}
};
const add = (name, run) => cases.push({ set: 'saved', name, run });

const sweep = by => Array.from({ length: 40 }, (_, i) => [`sweep_${20 + i * 7}_${by}`, 20 + i * 7, by]);
for (const [label, from, by] of [['base', Infinity, 0], ['close_19_4', 19, 4], ['close_246_2', 246, 2], ['close_169_10', 169, 10], ['close_98_2', 98, 2], ...sweep(2), ...sweep(4)]) {
	const view = crowdedMonth(from, by);
	for (const [i, variant] of (label.startsWith('sweep_') ? [view] : orders(view)).entries())
		for (const role of ['member', 'owner']) add(`month:${label}:ord${i}:${role}`, page(variant, core, role));
}
for (const [i, variant] of orders(restart).entries()) add(`restart:ord${i}`, check => String(check.fitsTimeline(variant)));
for (let by = 2; by <= 20; by += 2) add(`restart:shrink40_${by}`, check => String(check.fitsTimeline(close(restart, 40, by))));
for (const pending of [true, false]) {
	const fixture = fixtureView('a', pending), history = read('lost-stop').slice(0, pending ? 2 : 3);
	add(`lost-stop:pending=${pending}`, page({
		...fixture, account: 'acct_lost', as_of: pending ? 15 : 80, balance: history.at(-1).balance, active: pending ? 1 : 0,
		runs: [{ ...fixture.runs[0], state: pending ? 'pending' : 'kept', start: 4, stop: pending ? null : 40, expires: 3604, receipts: history }]
	}, 'acct_lost', 'owner'));
}
for (const seed of [1, 2, 3, 4, 5]) for (const a of accounts(seed)) {
	add(`acc:s${seed}:${a.id}:full`, page(a.computers('synthetic-user'), a.id, a.role));
	add(`acc:s${seed}:${a.id}:jobs`, page(a.openJobs('synthetic-user'), a.id, a.role));
}
for (const [label, view] of [['base', fixtureView()], ['one', fixtureView('one')], ['one-pending', fixtureView('one', true)]])
	for (const role of ['owner', 'member']) add(`fixture:${label}:${role}`, page(view, core, role));

// The same draws as the review of de3364c: twelve seeds, and this many kept months for each.
for (const [i, tried] of [18, 21, 23, 28, 22, 21, 20, 18, 24, 16, 13, 31].entries()) {
	let s = (i + 1) * 104729 + 7;
	const random = () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
	const int = (a, b) => a + Math.floor(random() * (b - a + 1));
	for (let n = 0; n < tried;) {
		const cuts = [];
		let facts = month;
		for (let k = int(1, 3); k--;) {
			const cut = [int(15, 300), 2 * int(1, 2)];
			cuts.push(cut);
			facts = close(facts, ...cut);
		}
		const at = [...facts.runs, ...facts.storage].flatMap(r => r.receipts.map(x => x.sequence)).sort((a, b) => a - b);
		if (at.some((x, j) => j && x <= at[j - 1])) continue;
		n++;
		const full = { active: 0, retry_at: null, ...facts, active: facts.runs.filter(r => r.state === 'running' || r.state === 'pending').length };
		cases.push({ set: 'cut', name: JSON.stringify(cuts), run: check => { try { return String(check.requireAgreement(full)); } catch { return 'threw'; } } });
	}
}

const part = process.argv[2];
if (part === undefined) {
	const metered = (text, name) => {
		const out = text.replace('\nfunction requireAgreement(', '\nexport function requireAgreement(').replace('\t\tspend(work: number) {\n', '\t\tspend(work: number) {\n\t\t\t(globalThis as any).steps += work;\n');
		if (!out.includes('(globalThis as any).steps')) throw new Error(`${name}: spend() not found`);
		writeFileSync(dir + name, out);
	};
	metered(readFileSync(process.env.MAIN_VIEW, 'utf8'), 'zz-main.ts');
	metered(readFileSync(dir + 'computer-view.ts', 'utf8'), 'zz-branch.ts');
	const rows = [];
	await Promise.all([0, 1, 2, 3].map(i => new Promise((done, fail) => {
		const child = spawn('node', [process.argv[1], String(i)], { stdio: ['ignore', 'pipe', 'inherit'] });
		let out = '';
		child.stdout.on('data', d => out += d);
		child.on('close', code => { if (code) fail(new Error(`part ${i} exit ${code}`)); rows.push(...out.trim().split('\n').map(l => JSON.parse(l))); done(); });
	})));
	rows.sort((a, b) => a.i - b.i);
	const same = r => JSON.stringify(r.main) === JSON.stringify(r.branch) && r.mainSteps === r.branchSteps;
	for (const set of ['saved', 'cut']) {
		const all = rows.filter(r => r.set === set);
		console.log(`${set}: ${all.length} cases, ${all.filter(r => !same(r)).length} differ, ${all.filter(r => r.mainSteps > 0).length} counted steps`);
	}
	for (const r of rows.filter(r => !same(r))) console.log('DIFFERS', JSON.stringify(r));
	console.log('digest of the saved answers:', sha(JSON.stringify(Object.fromEntries(rows.filter(r => r.set === 'saved').map(r => [r.name, r.branch])))));
	for (const r of rows.filter(r => r.set === 'cut')) console.log('CUT', r.name, r.main, r.mainSteps, r.branch, r.branchSteps);
	for (const name of ['zz-main.ts', 'zz-branch.ts']) rmSync(dir + name);
	console.log('Proof run only. This commit is not for merging.');
	process.exitCode = 1;
} else {
	const main = await import(`../${dir}zz-main.ts`), branch = await import(`../${dir}zz-branch.ts`);
	for (const [i, { set, name, run }] of cases.entries()) {
		if (i % 4 !== Number(part)) continue;
		globalThis.steps = 0;
		const a = await run(main), mainSteps = globalThis.steps;
		globalThis.steps = 0;
		const b = await run(branch), branchSteps = globalThis.steps;
		console.log(JSON.stringify({ i, set, name, main: a, mainSteps, branch: b, branchSteps }));
	}
}
