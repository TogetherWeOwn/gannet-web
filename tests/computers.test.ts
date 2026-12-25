import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { computerView, fitsTimeline } from '../src/lib/server/computer-view.ts';
import { command, computers, intent, type Command } from '../src/lib/server/computers.ts';
import { computerFixture, fixtureView } from '../src/lib/server/test/computers.ts';
import { Directory, seed } from '../src/lib/server/test/identity.ts';

const directory = new Directory();
const { users, teams } = seed(directory, 'scope');
const session = directory.signIn(users.ana)!;
const access = directory.switchTo(session, teams.first);
assert.ok(access && access !== 'not_found');
const owner = access;
const core = 'acct_fixture';
const key = `gnt.${core}.${'a'.repeat(24)}.${'b'.repeat(64)}`;
const binding = { account: teams.first, user: users.ana, core, key };

test('signed-in account, user and scoped key must all match before dispatch', async () => {
	const sent: Request[] = [];
	const service = { fetch: async (req: Request) => {
		sent.push(req);
		return Response.json({ ...fixtureView('one'), user: users.ana, supplier_secret: 'redact' });
	} };
	const call = (keys: unknown[]) => computers({ env: { GATEWAY: service, GANNET_COMPUTER_KEYS: JSON.stringify(keys) } }, owner,
		{ request: 'one', action: { op: 'create', size: 'default', max_fee: '0.000000000000', seconds: 3600 } });
	for (const wrong of [
		[], [binding, binding], [{ ...binding, user: users.fay }], [{ ...binding, account: teams.second }],
		[{ ...binding, core: 'acct_other' }], [{ ...binding, key: key.replace(core, 'acct_other') }]
	]) assert.notEqual((await call(wrong)).state, 'ready');
	assert.equal(sent.length, 0);
	const result = await call([binding]);
	assert.equal(result.state, 'ready');
	assert.equal(sent.length, 1);
	assert.equal(sent[0].url, 'https://gateway.internal/v1/computers?max_bytes=4194304');
	assert.equal(sent[0].headers.get('authorization'), 'Bearer ' + key);
	assert.deepEqual(await sent[0].json(), { expected_user: users.ana, request: 'one', action: { op: 'create', size: 'default', max_fee: '0.000000000000', seconds: 3600 } });
	assert.doesNotMatch(JSON.stringify(result), /gnt\.|redact|supplier_secret/);
});

test('computer reads and writes never follow a redirect with the machine key', async () => {
	const requests: Request[] = [];
	const service = { fetch: async (req: Request) => {
		requests.push(req);
		return Response.redirect('https://outside.invalid/', 307);
	} };
	const platform = { env: { GATEWAY: service, GANNET_COMPUTER_KEYS: JSON.stringify([binding]) } };
	assert.deepEqual(await computers(platform, owner), { state: 'unknown' });
	assert.deepEqual(await computers(platform, owner, { request: 'stop', action: { op: 'stop', source: 'one' } }), { state: 'unknown' });
	assert.deepEqual(requests.map(r => [r.method, r.redirect]), [['GET', 'manual'], ['POST', 'manual']]);
});

test('withhold the entire view on cross-account, stale, duplicate, incomplete or damaged data', async () => {
	const text = JSON.stringify(fixtureView('job', true));
	const member = await computerView(text, core, 'member');
	assert(!member.limited);
	assert.equal(member.balance.wallet, null);
	assert.equal(member.balance.monthly, null);
	assert.equal(member.runs[0].receipts[1].amount, '0.100000000000');
	assert.equal(member.runs[0].status, 'pending');
	await assert.rejects(computerView(text, core, 'member', users.ben));
	await assert.rejects(computerView(text.replace('"quantity":7200', '"quantity":11'), core));
	const damage = JSON.parse(text);
	damage.runs[1].fee = '0.150000000000';
	await assert.rejects(computerView(JSON.stringify(damage), core));
	const stale = JSON.parse(text);
	stale.runs[0].receipts.pop();
	for (const damaged of [
		text.replace(core, 'wrong'), text.replace('"account":"acct_fixture"', '"account":"wrong","account":"acct_fixture"'),
		text.replace('"blocked":true', '"blocked":false'), text.replace('"sequence":9', '"sequence":9.000000000000001'),
		text.replace('"wallet":"0.700000000000"', '"wallet":0.7'), text.replace('"sequence":10', '"sequence":9'),
		text.replace('"request":"job"', '"request":"other"'), text.replace('"item":', '"account":"wrong","item":'),
		JSON.stringify(stale), JSON.stringify({ ...fixtureView('job', true), account: 'wrong' })
	]) await assert.rejects(computerView(damaged, core));
});

test('an owner reads the amount under review beside a spendable balance of zero, and a member reads the zero alone', async () => {
	const view = fixtureView(), zero = '0.000000000000', disputed = '200.000000000000';
	const text = JSON.stringify({ ...view, balance: { ...view.balance, spendable: zero, disputed } });
	const read = async (role: 'owner' | 'member', reply = text) => {
		const view = await computerView(reply, core, role);
		assert(!view.limited);
		const { spendable, disputed } = view.balance;
		return { spendable, disputed };
	};
	assert.deepEqual(await read('owner'), { spendable: zero, disputed });
	assert.deepEqual(await read('member'), { spendable: zero, disputed: null });
	// Core before this field, and every account without a review.
	assert.equal((await read('owner', JSON.stringify(view))).disputed, null);
	await assert.rejects(read('owner', text.replace('"200.000000000000"', '200')));
});

const kept = 'machine2';
const snapshot = { id: 'snap', name: 'build_1', size: 'default', expires: 0, paid: false };
const create = { request: 'one', action: { op: 'create', size: 'default', max_fee: '0.000000000000', seconds: 3600 } } as const;
const stop = { request: 'two', action: { op: 'stop', source: 'one' } } as const;
const remove = { request: 'two', action: { op: 'remove', source: kept } } as const;
const save = { request: 'snap', action: { op: 'snapshot', source: kept, name: 'build_1', max_fee: '0.000000000000' } } as const;
const discard = { request: 'two', action: { op: 'delete_snapshot', source: 'snap' } } as const;
const removed = (view: ReturnType<typeof fixtureView>) => ({ ...view, runs: view.runs.map(r => r.id === kept ? { ...r, state: 'removed' } : r) });

const reordered = (view: any) => ({ ...view, runs: view.runs.toReversed(), storage: view.storage.toReversed(), snapshots: view.snapshots.toReversed() });
// The same rows in other orders: reversed, and shuffled with fixed seeds.
const shuffled = <T,>(rows: T[], seed: number) => {
	const out = [...rows];
	for (let i = out.length - 1; i > 0; i--) {
		seed = (seed * 48271) % 2147483647;
		const j = seed % (i + 1);
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
};
const orders = (view: any) => [
	view, { ...view, storage: view.storage.toReversed() }, reordered(view),
	...[1, 2, 3].map(seed => ({ ...view, storage: shuffled(view.storage, seed), runs: shuffled(view.runs, seed + 3), snapshots: shuffled(view.snapshots, seed + 6) }))
];

async function act(input: Parameters<typeof computers>[2], view: object, role: 'owner' | 'member' = 'owner') {
	let sent = 0;
	const service = { fetch: async () => {
		sent++;
		return Response.json({ ...view, user: users.ana });
	} };
	const { state } = await computers({ env: { GATEWAY: service, GANNET_COMPUTER_KEYS: JSON.stringify([binding]) } }, { ...owner, role }, input);
	assert.equal(sent, 1, 'a command is sent once, confirmed or not');
	return state;
}

for (const [name, input, done, stale] of [
	['create', create, fixtureView('one'), fixtureView()],
	['stop', stop, fixtureView('one', true), fixtureView('one')],
	['stop of a missing job', stop, fixtureView('one', true), fixtureView()],
	['remove', remove, removed(fixtureView()), fixtureView()],
	['snapshot', save, { ...fixtureView(), snapshots: [snapshot] }, fixtureView()],
	['delete snapshot', discard, fixtureView(), { ...fixtureView(), snapshots: [snapshot] }]
] as const) {
	test(`${name}: a valid view without the change is not a confirmation`, async () => {
		assert.equal(await act(input, done), 'ready');
		assert.equal(await act(undefined, stale), 'ready', 'the same view is a valid status read');
		assert.equal(await act(input, stale), 'unknown');
	});
}

// Real Rust receipts of a $0.15 start and an $0.08 snapshot day, moved to this account, request and size.
const { start: startReceipts, snapshot_day: dayReceipts } = JSON.parse(readFileSync(new URL('./support/paid-computers.json', import.meta.url), 'utf8'));
// One account ledger numbers every receipt, so each history gets its own sequences after the fixture's.
const order: Record<string, number> = { saved: 11, snap: 13, two: 15, three: 17 };
const histories = (receipts: any[], request: string, size: string, at: number | number[] = order[request]) => receipts.map((r, i) => {
	const [kind, digest] = r.event.split(':');
	const event = digest ? `${kind}:${createHash('sha256').update(request).digest('hex').slice(0, 32)}` : request;
	return { ...r, account: core, request, event, sequence: typeof at === 'number' ? at + i : at[i], item: { ...r.item, size } };
});
const { as_of: now } = fixtureView();
// The fixture's kept machine ran to its limit. A customer stopped this one two minutes earlier.
const stoppedEarly = (view: any) => ({ ...view, runs: view.runs.map((r: any) => r.id === kept ? { ...r, expires: r.expires + 120 } : r) });
// Core never charges a start fee for a resumed machine.
const resumed = (changes: object = {}, size = 'default', at?: number | number[]) => {
	const { receipts, ...job } = paidJob('two', { fee: '0.000000000000', ...changes }, size, at) as any;
	const [{ held, ...open }, { computer_fee, charged, ...settled }] = receipts;
	const wallet = settled.lines[0].amount;
	return { ...job, receipts: [{ ...open, held }, { ...settled, charged: { monthly: '0.000000000000', wallet, total: wallet } }] };
};
const paidJob = (id: string, changes: object = {}, size = 'default', at?: number | number[]) => ({
	id, size, state: 'kept', start: now - 1, stop: now, expires: now - 1 + 3600, fee: '0.150000000000', receipts: histories(startReceipts, id, size, at), ...changes
});
const day = (id: string, snapshot: string, size = 'default', at?: number | number[]) => ({ id, snapshot, fee: '0.080000000000', receipts: histories(dayReceipts, id, size, at) });
const world = ({ runs = [] as object[], ...changes }) => ({ ...fixtureView(), ...changes, runs: [...runs, ...fixtureView().runs] });
const gone = (view: ReturnType<typeof world>) => ({ ...view, runs: view.runs.map((r: any) => r.id === kept ? { ...r, state: 'removed' } : r) });
const one = (changes: object, pending = false) => {
	const [run, ...rest] = fixtureView('one', pending).runs;
	return { ...fixtureView('one', pending), runs: [{ ...run, ...changes }, ...rest] };
};
const sized = (size: string) => one({ size, receipts: fixtureView('one').runs[0].receipts.map(r => ({ ...r, item: { ...r.item, size } })) });
// Core pays a snapshot for one day from its purchase and adds a day with each renewal. It is bought
// here after the kept machine's settlement, so at the earliest when that machine stopped.
const DAY = 86400;
const until = (expires: number) => ({ ...snapshot, id: 'saved', paid: true, expires });
const held = until(now - 2000 + DAY);
const refusedResume: any = await computerFixture('refused', { request: 'two', action: { op: 'resume', source: kept, seconds: 3600, max_fee: '0.000000000000' } }).json();

const fee = '0.150000000000';
const price = '0.080000000000';
const begin = (op: 'create' | 'fork' | 'resume', changes: object = {}) => ({
	request: 'two', action: { op, ...(op === 'create' ? { size: 'default' } : { source: kept }), seconds: 3600, max_fee: fee, ...changes }
}) as Command;
const buy = (changes: object = {}) => ({ request: 'snap', action: { ...save.action, max_fee: price, ...changes } }) as Command;
const extend = (changes: object = {}) => ({ request: 'two', action: { op: 'renew', source: 'saved', max_fee: price, ...changes } }) as Command;
const bought = { snapshots: [{ ...snapshot, paid: true, expires: now + 86400 }], storage: [day('snap', 'snap')] };
const awaitingStop = (() => {
	const view = fixtureView('one', true);
	const [run, ...rest] = view.runs;
	return { ...view, runs: [{ ...run, receipts: run.receipts.map((r, i) => ({ ...r, sequence: [9, 12][i] })) }, ...rest] };
})();
// Core has not found this job's start. Its limit of an hour says it began five seconds ago.
const unfound = { ...fixtureView('two', true).runs[0], start: null, expires: now - 5 + 3600 };
// This job's stop was first lost, then found.
const lost = (at: number[]) => paidJob('three', {
	start: now - 5, stop: now - 4,
	receipts: histories([startReceipts[0], { ...startReceipts[0], status: 'pending', reason: 'usage_unknown', disputed: startReceipts[0].held, held: undefined, event: 'vm-pending:b' }, startReceipts[1]], 'three', 'default', at)
});
// The fixture with room between its ledger sequences.
const spaced = { ...fixtureView(), runs: fixtureView().runs.map(r => ({ ...r, receipts: r.receipts.map(x => ({ ...x, sequence: x.sequence * 10 })) })) };
// Core refused this job or hasn't found its start. The reply shows only when its hour would end.
const hiding = (began: number, { refused = false, at = [9, 10], ...changes }: any = {}) => {
	const view: any = refused ? refusedResume : fixtureView('two', true);
	const [run, ...rest] = view.runs;
	return {
		...view, ...changes,
		runs: [{ ...run, start: null, expires: began + 3600, receipts: run.receipts.map((r: any, i: number) => ({ ...r, sequence: at[i] })) }, ...changes.runs ?? rest]
	};
};
const extended = { snapshots: [until(now - 2000 + 2 * DAY)], storage: [day('saved', 'saved'), day('two', 'saved')] };
// A job of one second. A purchase between its two receipts can only have been made in that second.
const second = (id: string, start: number, at: number | number[]) => paidJob(id, { state: 'removed', start, stop: start + 1, expires: start + 1 }, 'default', at);
// Three paid days need more than one real day, so the first two came before the kept machine.
const renewed = {
	...fixtureView(), runs: [...fixtureView().runs.filter(r => r.id === kept), second('four', now - 90001, 1)],
	snapshots: [until(now - 90000 + 3 * DAY)], storage: [day('saved', 'saved', 'default', 3), day('two', 'saved', 'default', 5), day('three', 'saved', 'default', 11)]
};
const buying = second('four', now, [9, 13]);
const later = (at: number, storage: object[], expires?: number) => ({
	...fixtureView(), as_of: at + 1, runs: [buying, second('five', at, [14, 17])], storage, snapshots: expires === undefined ? [] : [until(expires)]
});
const removedAll = fixtureView().runs.map(r => ({ ...r, state: 'removed' }));
const startedAt = (start: number) => ({
	...fixtureView(), as_of: start + 1, runs: [buying, paidJob('two', { start, stop: start + 1, expires: start + 3600 })], storage: [day('saved', 'saved')]
});
const savedAt = (at: number) => ({
	...fixtureView(), as_of: now + DAY + 1, runs: [second('four', now, 1)], snapshots: [{ ...snapshot, paid: true, expires: at + DAY }], storage: [day('snap', 'snap')]
});

for (const [name, input, view] of [
	['a large computer', { ...create, action: { ...create.action, size: 'large' } }, sized('large')],
	['a job whose start Core still has to find', create, { ...one({ start: null }, true), as_of: now + 11 }],
	['a start at exactly the authorized fee', begin('create'), world({ runs: [paidJob('two')] })],
	['a start below the authorized fee', begin('create', { max_fee: '0.200000000000' }), world({ runs: [paidJob('two')] })],
	['a fee authorized with padding', begin('create', { max_fee: '000.150000000000' }), world({ runs: [paidJob('two')] })],
	['a replay after the job was removed', begin('create'), world({ runs: [paidJob('two', { state: 'removed' })] })],
	['a fork', begin('fork'), world({ runs: [paidJob('two')] })],
	['a fork replayed after its source was removed', begin('fork'), gone(world({ runs: [paidJob('two')] }))],
	['a resumed machine', begin('resume'), gone(world({ runs: [resumed()] }))],
	['a resume the supplier refused, source kept', begin('resume', { max_fee: '0.000000000000' }), refusedResume],
	['a start from a snapshot', begin('resume', { source: 'saved' }), world({ runs: [paidJob('two')], snapshots: [held], storage: [day('saved', 'saved')] })],
	['a start from a paid snapshot that has since expired', begin('resume', { source: 'saved' }), world({ runs: [paidJob('two')], storage: [day('saved', 'saved')] })],
	['a stop replayed after removal', { request: 'two', action: { op: 'stop', source: kept } }, stoppedEarly(gone(world({})))],
	['a paid snapshot at exactly the authorized fee', buy(), world(bought)],
	['an included snapshot under a higher authorized fee', buy(), world({ snapshots: [snapshot] })],
	['a renewal at exactly the authorized fee', extend(), world(extended)],
	['a renewal replayed after the snapshot was deleted', extend(), world({ storage: extended.storage })],
	['a renewal replayed after another renewal', extend(), renewed],
	['a renewal replayed after another renewal and deletion', extend(), { ...renewed, snapshots: [] }],
	['a snapshot replayed after its source was removed', save, gone(world({ snapshots: [snapshot] }))],
	['a paid snapshot replayed after its source was removed', buy(), gone(world(bought))],
	['a paid snapshot replayed while its source awaits a stop', buy({ source: 'one' }), {
		...awaitingStop, storage: [day('snap', 'snap', 'default', 10)], snapshots: bought.snapshots
	}],
	['a start from an included snapshot', begin('resume', { source: 'snap' }), world({ runs: [paidJob('two')], snapshots: [snapshot] })],
	['a start replayed after its snapshot was renewed and deleted', begin('resume', { source: 'saved' }), world({ runs: [paidJob('two')], storage: [day('three', 'saved'), day('saved', 'saved')] })],
	['a fork replayed after its source stopped', begin('fork', { source: 'three' }), world({ runs: [paidJob('two'), paidJob('three', { start: now - 5, stop: now - 4, expires: now }, 'default', 13)] })],
	['a renewal of a snapshot bought the second the machine stopped', extend(), world({ ...extended, snapshots: [until(now - 2800 + 2 * DAY)] })],
	['a job beside a renewed snapshot', begin('create'), { ...world({ ...extended, storage: [day('saved', 'saved'), day('more', 'saved', 'default', 13)] }), runs: [paidJob('two'), ...fixtureView().runs] }],
	['a renewal in the last second of the paid day', extend(), later(now + DAY - 1, extended.storage, now + 2 * DAY)],
	['the same after the snapshot was deleted', extend(), later(now + DAY - 1, extended.storage)],
	['a renewal a day and an hour after the settlement before the purchase', extend(), { ...fixtureView(), as_of: now - 2800 + DAY + 3601, runs: [...removedAll, second('five', now - 2800 + DAY + 3600, [14, 17])], storage: extended.storage }],
	['a start in the last second of the paid day', begin('resume', { source: 'saved' }), startedAt(now + DAY - 1)],
	['a paid snapshot bought in the last second before its source was removed', buy({ source: 'four' }), savedAt(now + DAY)],
	['a renewal that keeps the snapshot for two full days', extend(), world({ ...extended, snapshots: [until(now + 2 * DAY)] })],
	['a job started the second another stopped', begin('create'), world({ runs: [paidJob('two'), paidJob('three', { start: now - 2, stop: now - 1 }, 'default', 13)] })],
	['a job started the second another was about to stop', begin('create'), world({ runs: [paidJob('two', {}, 'default', [15, 17]), paidJob('three', { start: now - 2, stop: now - 1 }, 'default', [13, 16])] })],
	['a job opened after a lost stop was found', begin('create'), world({ runs: [paidJob('two'), lost([11, 12, 13])] })],
	['a job that ran for a full week', { request: 'two', action: { op: 'stop', source: 'machine80' } }, { ...fixtureView(), runs: fixtureView().runs.map(r => r.id === 'machine80' ? { ...r, expires: now - 299000 + 604800 } : r) }],
	['a stop still unconfirmed after the time limit', { request: 'two', action: { op: 'stop', source: 'one' } }, { ...fixtureView('one', true), as_of: now + 90000, runs: gone(fixtureView('one', true) as any).runs }],
	['a stop in the last second before removal', { request: 'two', action: { op: 'stop', source: kept } }, stoppedEarly({ ...fixtureView(), as_of: now - 2800 + 86399 })],
	['a computer beside a retry time a full day away', create, { ...fixtureView('one'), retry_at: now + 86400 }]
] as [string, Command, object][]) {
	test(`${name} is confirmed`, async () => {
		assert.equal(await act(input, view), 'ready');
		assert.equal(await act(input, reordered(view)), 'ready', 'the order of the rows means nothing');
	});
}

for (const [name, input, view] of [
	['a large computer answered with default', { ...create, action: { ...create.action, size: 'large' } }, fixtureView('one')],
	['a default computer answered with large', create, sized('large')],
	['a start above the authorized fee by the smallest unit', begin('create', { max_fee: '0.149999999999' }), world({ runs: [paidJob('two')] })],
	['a paid start when none was authorized', begin('create', { max_fee: '0.000000000000' }), world({ runs: [paidJob('two')] })],
	['a longer time limit', create, one({ expires: now + 3601 })],
	['a shorter time limit', create, one({ expires: now + 3599 })],
	['a longer time limit before the start is known', create, one({ start: null, expires: now + 3612 }, true)],
	['a fork of another size', begin('fork'), world({ runs: [paidJob('two', {}, 'large')] })],
	['a fork above the authorized fee', begin('fork', { max_fee: '0.149999999999' }), world({ runs: [paidJob('two')] })],
	['a fork without its source', begin('fork', { source: 'missing' }), world({ runs: [paidJob('two')] })],
	['a resume that left its source kept', begin('resume'), world({ runs: [resumed()] })],
	['a resume of another size', begin('resume'), gone(world({ runs: [resumed({}, 'large')] }))],
	['a resume that was charged a start fee', begin('resume'), gone(world({ runs: [paidJob('two')] }))],
	['a start from a snapshot of another size', begin('resume', { source: 'saved' }), world({ runs: [paidJob('two')], snapshots: [{ ...held, size: 'large' }], storage: [day('saved', 'saved', 'large')] })],
	['a start from a snapshot the view never shows', begin('resume', { source: 'saved' }), world({ runs: [paidJob('two')] })],
	['a stop answered with a refused job', { request: 'three', action: { op: 'stop', source: 'two' } }, refusedResume],
	['snapshot build_1 answered with build_2', save, world({ snapshots: [{ ...snapshot, name: 'build_2' }] })],
	['a snapshot of another size', save, world({ snapshots: [{ ...snapshot, size: 'large' }] })],
	['a snapshot listed under two names', save, world({ snapshots: [snapshot, { ...snapshot, name: 'build_2' }] })],
	['a paid snapshot above the authorized fee', buy({ max_fee: '0.079999999999' }), world(bought)],
	['a paid snapshot without its receipt', buy(), world({ snapshots: bought.snapshots })],
	['a paid snapshot whose receipt names another', buy(), world({ ...bought, storage: [day('snap', 'saved')] })],
	['an included snapshot with a charge', buy(), world({ ...bought, snapshots: [snapshot] })],
	['a snapshot charge without the snapshot', buy(), world({ storage: bought.storage })],
	['a renewal receipt for another snapshot', extend(), world({ ...extended, storage: [day('saved', 'saved'), day('two', 'other')] })],
	['a renewal above the authorized fee by the smallest unit', extend({ max_fee: '0.079999999999' }), world(extended)],
	['a renewal of an included snapshot', extend(), world({ ...extended, snapshots: [{ ...extended.snapshots[0], paid: false }] })],
	['a renewal billed at another size', extend(), world({ ...extended, storage: [day('two', 'saved', 'large')] })],
	['a renewal without its receipt', extend(), world({ snapshots: [held], storage: [day('saved', 'saved')] })],
	['a snapshot of a refused job that never started', { ...save, action: { ...save.action, source: 'two' } }, { ...refusedResume, snapshots: [snapshot] }],
	['a paid snapshot of a refused job that never started', buy({ source: 'two' }), { ...refusedResume, ...bought }],
	['a snapshot of a job whose start is unknown', { ...save, action: { ...save.action, source: 'one' } }, { ...one({ start: null }, true), snapshots: [snapshot] }],
	['a paid snapshot bought before its source job', buy(), world({ ...bought, storage: [day('snap', 'snap', 'default', 3)] })],
	['a paid snapshot bought while its source awaited a stop', buy({ source: 'one' }), { ...fixtureView('one', true), ...bought }],
	['a fork of a job opened later in the same second', begin('fork', { source: 'three' }), world({ runs: [paidJob('two', {}, 'default', [15, 19]), paidJob('three')] })],
	['a fork from before its source started', begin('fork', { source: 'three' }), { ...fixtureView('two', true), runs: [unfound, paidJob('three', { start: now - 4, stop: now - 3 }, 'default', 3)] }],
	['a fork of a job that expired first', begin('fork', { source: 'three' }), { ...fixtureView(), runs: [paidJob('two'), paidJob('three', { start: now - 86402, stop: now - 86401, expires: now, state: 'removed' }, 'default', 13)] }],
	['a fork of a refused job', { ...begin('fork', { source: 'two' }), request: 'three' }, { ...refusedResume, runs: [paidJob('three'), ...refusedResume.runs] }],
	['a resume recorded before its source settled', begin('resume', { source: 'three' }), world({ runs: [resumed({}, 'default', [14, 16]), paidJob('three', { state: 'removed', start: now - 2, stop: now - 1, expires: now }, 'default', [13, 15])] })],
	['a resume that began before its source stopped', begin('resume', { source: 'three' }), { ...fixtureView('two', true), runs: [unfound, paidJob('three', { state: 'removed', start: now - 4, stop: now - 3 }, 'default', 3)] }],
	['a start from a snapshot bought later', begin('resume', { source: 'saved' }), world({ runs: [paidJob('two')], storage: [day('saved', 'saved', 'default', 17)] })],
	['a start from a snapshot known only by a renewal', begin('resume', { source: 'saved' }), world({ runs: [paidJob('two')], storage: [day('three', 'saved')] })],
	['a start from a paid snapshot that had expired', begin('resume', { source: 'saved' }), startedAt(now + DAY)],
	['a paid snapshot of a machine already removed', buy({ source: 'four' }), savedAt(now + DAY + 1)],
	['a renewal recorded before the first paid day', extend(), world({ ...extended, storage: [day('two', 'saved', 'default', 9), day('saved', 'saved')] })],
	['a renewal of a snapshot whose first receipt is itself a renewal', extend(), world({ storage: [day('saved', 'snap'), day('two', 'saved')] })],
	...[[0, 1], [1, 0]].flatMap(([a, b]) => {
		const billed = [day('saved', 'saved', 'large'), day('two', 'saved')];
		const resized = [day('saved', 'saved'), day('three', 'saved', 'large')];
		return [
			[`a renewal after deletion at another size than the first paid day, row ${a} first`, extend(), world({ storage: [billed[a], billed[b]] })],
			[`a start from a snapshot billed at two sizes, row ${a} first`, begin('resume', { source: 'saved' }), world({ runs: [paidJob('two')], storage: [resized[a], resized[b]] })]
		] as [string, Command, object][];
	})
] as [string, Command, object][]) {
	test(`${name} is never confirmed`, async () => assert.equal(await act(input, view), 'unknown'));
}

// Each reply still holds the record that confirms the command. Another record contradicts it.
const started = world({ runs: [paidJob('two')] });
for (const [name, input, view] of [
	['two records share a ledger sequence', begin('create'), world({ runs: [paidJob('two', {}, 'default', 7)] })],
	['a running job is not counted as active', create, { ...fixtureView('one'), active: 0 }],
	['a running job has no start', create, one({ start: null })],
	['a running job has already stopped', create, one({ stop: now })],
	['a running job is past its time limit', create, { ...fixtureView('one'), as_of: now + 3600 }],
	['a refused job has a start', begin('resume', { max_fee: '0.000000000000' }), { ...refusedResume, runs: refusedResume.runs.map((r: any) => r.id === 'two' ? { ...r, start: now } : r) }],
	['a job stopped after its time limit', begin('create'), world({ runs: [paidJob('two'), paidJob('three', { expires: now - 1 })] })],
	['a job opened while another awaited reconciliation', begin('create'), { ...fixtureView('one', true), runs: [paidJob('two'), ...fixtureView('one', true).runs] }],
	['a paid snapshot has no receipt', begin('create'), { ...started, snapshots: [held] }],
	['an included snapshot was charged', begin('create'), { ...started, snapshots: [{ ...held, paid: false }], storage: [day('saved', 'saved')] }],
	['a listed snapshot has another size than its receipt', begin('create'), { ...started, snapshots: [held], storage: [day('saved', 'saved', 'large')] }],
	['a paid snapshot is listed after it expired', begin('create'), { ...started, snapshots: [{ ...held, expires: now }], storage: [day('saved', 'saved')] }],
	['two snapshots share a name', save, world({ snapshots: [snapshot, { ...snapshot, id: 'other' }] })],
	['a snapshot shares the ID of a job', save, world({ snapshots: [snapshot, { ...snapshot, id: kept, name: 'other' }] })],
	['the new job starts after the view was taken', create, one({ start: now + 3600, expires: now + 7200 })],
	['the new job starts one second after the view was taken', create, one({ start: now + 1, expires: now + 3601 })],
	['another job starts after the view was taken', save, { ...one({ start: now + 1 }), snapshots: [snapshot] }],
	['a job stops after the view was taken', begin('create'), world({ runs: [paidJob('two', { start: now, stop: now + 1, expires: now + 3600 })] })],
	['a job whose start is unknown can only have started later', stop, one({ start: null, expires: now + 11 + 604801 }, true)],
	['a refused job can only have been requested later', { ...save, request: 'snap' }, { ...refusedResume, snapshots: [snapshot], runs: refusedResume.runs.map((r: any) => r.id === 'two' ? { ...r, expires: now + 604801 } : r) }],
	['a job had no time to run', stop, one({ expires: now }, true)],
	['a job may run for more than a week', create, one({ start: now - 1, expires: now + 604800 })],
	['a stopped machine was kept for a full day', { request: 'two', action: { op: 'stop', source: kept } }, stoppedEarly({ ...fixtureView(), as_of: now - 2800 + 86400 })],
	['a job opened before a lost stop was found', begin('create'), world({ runs: [paidJob('two'), lost([11, 12, 17])] })],
	['two paid days share their ledger sequences', begin('create'), { ...started, storage: [day('saved', 'saved'), day('other', 'other', 'default', 11)] }],
	['a later job started earlier', begin('create'), world({ runs: [paidJob('two'), paidJob('three', { start: now - 3, stop: now - 2 })] })],
	['a job started before an earlier settlement could be recorded', begin('create'), world({ runs: [paidJob('two'), paidJob('three', { start: now - 2801, stop: now - 2800 }, 'default', 9)] })],
	['a job opened while one past its time limit still ran', begin('create'), world({ runs: [paidJob('two'), paidJob('three', { start: now - 2, stop: now - 1, expires: now - 1 }, 'default', [13, 17])] })],
	['a job opened after another stopped but before that was recorded', begin('create'), world({ runs: [paidJob('two'), paidJob('three', { start: now - 3, stop: now - 2 }, 'default', [13, 17])] })],
	['another renewal came before the first paid day', begin('create'), { ...world({ ...extended, storage: [day('saved', 'saved'), day('more', 'saved', 'default', 9)] }), runs: [paidJob('two'), ...fixtureView().runs] }],
	['the renewal came before the first paid day', extend(), world({ ...extended, storage: [day('two', 'saved', 'default', 9), day('saved', 'saved')] })],
	['a deleted snapshot was renewed before its first paid day', begin('create'), { ...started, storage: [day('three', 'saved', 'default', 9), day('saved', 'saved')] }],
	['a renewal was itself renewed', begin('create'), { ...started, storage: [day('saved', 'other'), day('three', 'saved')] }],
	['a paid day closed after another record opened', begin('create'), { ...started, storage: [day('saved', 'saved', 'default', [13, 17])] }],
	['a snapshot is paid for more than two days ahead', extend(), world({ ...extended, snapshots: [until(now + 2 * DAY + 1)] })],
	['two paid days end a second before the first could', extend(), world({ ...extended, snapshots: [until(now - 2800 + 2 * DAY - 1)] })],
	['three paid days were bought within hours', extend(), world({ snapshots: [until(now + 2 * DAY)], storage: [...extended.storage, day('three', 'saved', 'default', 13)] })],
	['three paid days of a deleted snapshot were bought within hours', extend(), world({ storage: [...extended.storage, day('three', 'saved', 'default', 13)] })],
	['one paid day lasts for two', begin('create'), { ...started, snapshots: [until(now - 2000 + 2 * DAY)], storage: [day('saved', 'saved')] }],
	['two paid days last for one', extend(), world({ ...extended, snapshots: [held] })],
	['one paid day ended before the settlement in front of it', save, world({ snapshots: [snapshot, { ...until(now - 2801 + DAY), name: 'other' }], storage: [day('saved', 'saved')] })],
	['a snapshot was bought after a later job started', begin('create'), { ...started, snapshots: [until(now + DAY)], storage: [day('saved', 'saved')] }],
	['a snapshot was renewed the second it expired', extend(), later(now + DAY, extended.storage, now + 2 * DAY)],
	['a deleted snapshot was renewed the second it expired', extend(), later(now + DAY, extended.storage)],
	['a renewal has no first paid day', extend(), world({ storage: [day('two', 'saved')] })],
	['a job stopped early, but a later stop was recorded first', begin('create'), world({ runs: [paidJob('two', {}, 'default', [15, 16]), paidJob('three', { start: now - 2, stop: now - 1 }, 'default', [13, 17])] })],
	['a job stopped early, but another job\'s later end was recorded before its lost stop', begin('create'), {
		...spaced, runs: [paidJob('two', {}, 'default', 90), { ...lost([72, 85, 86]), start: now - 2900, stop: now - 2899 }, ...spaced.runs]
	}],
	['a job was stopped while one past its time limit still ran', begin('create'), world({ runs: [paidJob('two', { start: now - 2, stop: now - 1 }, 'default', [13, 16]), second('three', now - 2, [11, 17])] })],
	['a lost stop was answered before another job that had ended by its notice', begin('create'), {
		...fixtureView(), as_of: now + 2, runs: [second('four', now, [11, 14]), second('five', now, [12, 19]), { ...lost([13, 15, 16]), start: now, stop: now + 1, expires: now + 1 }, paidJob('two', { start: now + 1, stop: now + 2 }, 'default', [20, 21]), ...fixtureView().runs]
	}],
	['another record came between a hidden start and the notice of it', save, { ...one({ start: null, receipts: fixtureView('one', true).runs[0].receipts.map((r, i) => ({ ...r, sequence: [9, 13][i] })) }, true), snapshots: [snapshot, { ...until(now + DAY), name: 'other' }], storage: [day('saved', 'saved')] }],
	['a paid snapshot came before every job', begin('create'), { ...started, storage: [day('saved', 'saved', 'default', 3)] }],
	['a paid snapshot of a size that no job had', begin('create'), { ...started, storage: [day('saved', 'saved', 'large')] }],
	['a paid snapshot was made from a machine already removed', save, { ...savedAt(now + DAY + 1), snapshots: [{ ...until(now + 2 * DAY + 1), id: 'two', name: 'other' }, snapshot], storage: [day('two', 'two')] }],
	['an included snapshot of a size that no job had', begin('create'), { ...started, snapshots: [{ ...snapshot, size: 'large' }] }],
	['a start could be retried already', create, { ...fixtureView('one'), retry_at: now }],
	['a start has to wait for more than a day', create, { ...fixtureView('one'), retry_at: now + 86401 }]
] as [string, Command, object][]) {
	test(`${name}: the whole reply is withheld`, async () => {
		for (const reply of [view, reordered(view)]) {
			assert.equal(await act(input, reply), 'unknown');
			assert.equal(await act(undefined, reply), 'unknown');
		}
	});
}

// Each of these replies is a valid read. The command adds what the reply leaves out, such as how long a
// job may run, and with it only the first reply of each pair has a history in Core.
const without = { max_fee: '0.000000000000' };
const bare = fixtureView().runs;
const after = { refused: true, at: [11, 12] };
const bySnapshot = begin('resume', { source: 'saved' });
const boughtAt = (at: number) => ({ at: [13, 14], snapshots: [until(at + DAY)], storage: [day('saved', 'saved')] });
const inPaidTime = (began: number, refused: boolean, at = [16, 17]) => hiding(began, {
	refused, at, as_of: now + DAY + 5, runs: [buying], storage: [day('saved', 'saved')]
});
const ranFor = (seconds: number, cost: string) => paidJob('five', {
	state: 'removed', start: now - 2000, stop: now - 2000 + seconds, expires: now - 2000 + seconds, fee: '0.000000000000',
	receipts: histories([startReceipts[0], {
		...startReceipts[1], computer_fee: undefined, lines: [{ ...startReceipts[1].lines[0], quantity: seconds, amount: cost }],
		charged: { monthly: '0.000000000000', wallet: cost, total: cost }
	}], 'five', 'default', [9, 16])
}, 'default', 0);
// This job ran for 25 hours. The lost stop of another one was found after it ended.
const longest = ranFor(90000, '2.500000000000');
const foundLate = (stop: number) => ({
	...fixtureView(), as_of: now + 2 * DAY, runs: [longest, { ...lost([11, 12, 17]), state: 'removed', start: stop - 1, stop }]
});
const stopLost = (expires: number) => {
	const { receipts } = lost([86, 99, 100]);
	return {
		...spaced, active: 1, blocked: true,
		runs: [{ ...paidJob('three', { start: now - 10, stop: null, expires, state: 'pending' }), receipts: receipts.slice(0, 2) }, second('four', now - 6, [87, 95]), ...spaced.runs]
	};
};
// Core couldn't find this job at first and later learned that it had never started.
const missing = (began: number) => {
	const [run, ...rest] = refusedResume.runs, [open, released] = run.receipts;
	const pending = { ...fixtureView('two', true).runs[0].receipts[1], sequence: 10 };
	return { ...refusedResume, runs: [{ ...run, expires: began + 3600, receipts: [open, pending, { ...released, sequence: 11 }] }, ...rest] };
};
const madeBefore = (at: number) => ({ ...missing(now - 5), runs: [missing(now - 5).runs[0], second('four', now - 10, [1, 2])], storage: [day('saved', 'saved', 'default', at)] });
const twoKept = (at: number) => ({ ...savedAt(at), runs: [...savedAt(at).runs, second('five', now + 10, [3, 4])] });
const run = (source: string, op: string) => ({ request: 'two', action: { op, source } }) as Command;
for (const [name, input, possible, impossible] of [
	['a hidden start no earlier than the settlement before it', begin('create'), hiding(now - 2800), hiding(now - 2801)],
	['a refused start no earlier than the settlement before it', begin('create'), hiding(now - 2800, { refused: true }), hiding(now - 2801, { refused: true })],
	['a hidden fork no earlier than another job\'s settlement', begin('fork', { source: 'machine80' }), hiding(now - 2800), hiding(now - 2801)],
	['a refused fork no earlier than another job\'s settlement', begin('fork', { source: 'machine80' }), hiding(now - 2800, { refused: true }), hiding(now - 2801, { refused: true })],
	['a hidden resume no earlier than another job\'s settlement', begin('resume', { source: 'machine80', ...without }), hiding(now - 2800), hiding(now - 2801)],
	['a refused resume no earlier than another job\'s settlement', begin('resume', { source: 'machine80', ...without }), hiding(now - 2800, { refused: true }), hiding(now - 2801, { refused: true })],
	['a hidden start from a snapshot no earlier than its purchase', bySnapshot, hiding(now - 1000, boughtAt(now - 1000)), hiding(now - 1001, boughtAt(now - 1000))],
	['a refused start from a snapshot no earlier than its purchase', bySnapshot, hiding(now - 1000, { refused: true, ...boughtAt(now - 1000) }), hiding(now - 1001, { refused: true, ...boughtAt(now - 1000) })],
	['a hidden start from a snapshot in its paid time', bySnapshot, inPaidTime(now + DAY - 1, false), inPaidTime(now + DAY, false)],
	['a refused start from a snapshot in its paid time', bySnapshot, inPaidTime(now + DAY - 1, true), inPaidTime(now + DAY, true)],
	['a refused start no later than the job after it', begin('create'), hiding(now - 1, { refused: true, runs: [paidJob('three', {}, 'default', 13), ...bare] }), hiding(now, { refused: true, runs: [paidJob('three', {}, 'default', 13), ...bare] })],
	['a refused start no later than the paid day after it', begin('create'), hiding(now - 2000, { refused: true, snapshots: [held], storage: [day('saved', 'saved')] }), hiding(now - 1999, { refused: true, snapshots: [held], storage: [day('saved', 'saved')] })],
	['a hidden start no later than the stop after it', begin('create'), hiding(now, { at: [90, 91], runs: [paidJob('three', {}, 'default', [85, 95]), ...spaced.runs] }), hiding(now + 1, { at: [90, 91], runs: [paidJob('three', {}, 'default', [85, 95]), ...spaced.runs] })],
	['a refused start before the end of a job that still ran', begin('create'), hiding(now - 2, { ...after, runs: [second('three', now - 2, [9, 13]), ...bare] }), hiding(now - 1, { ...after, runs: [second('three', now - 2, [9, 13]), ...bare] })],
	['a hidden start no later than the view', begin('create'), hiding(now + 11), hiding(now + 12)],
	['a refused fork less than a day after its source stopped', begin('fork'), hiding(now - 2800 + DAY - 1, { refused: true, as_of: now + DAY, runs: removedAll }), hiding(now - 2800 + DAY, { refused: true, as_of: now + DAY, runs: removedAll })],
	['a hidden resume less than a day after its source stopped', begin('resume', without), hiding(now - 2800 + DAY - 1, { as_of: now + DAY, runs: removedAll }), hiding(now - 2800 + DAY, { as_of: now + DAY, runs: removedAll })],
	['a start from a snapshot bought before it', bySnapshot, world({ runs: [paidJob('two')], storage: [day('saved', 'saved')] }), world({ runs: [paidJob('two')], storage: [day('saved', 'saved', 'default', 17)] })],
	['a snapshot of a machine that was still kept, with another one beside it', buy({ source: 'four' }), twoKept(now + DAY), twoKept(now + DAY + 1)],
	['a start from an included snapshot needs an earlier job', begin('resume', { source: 'snap' }), world({ runs: [paidJob('two')], snapshots: [snapshot] }), { ...fixtureView(), runs: [paidJob('two', {}, 'default', 1), paidJob('three', { start: now, expires: now + 60, stop: null, state: 'running' })].map(r => r.id === 'three' ? { ...r, receipts: r.receipts.slice(0, 1) } : r), active: 1, snapshots: [snapshot] }],
	['a resumed machine has no start fee', begin('resume'), gone(world({ runs: [resumed()] })), gone(world({ runs: [paidJob('two')] }))],
	['a resume keeps its source only if it was refused at once', begin('resume', without), refusedResume, missing(now - 5)],
	['a snapshot made before a resume took over its only source', begin('resume', { source: 'four', ...without }), madeBefore(3), madeBefore(13)],
	['a start first reported missing is refused at least a second later', begin('create'), missing(now - 1), missing(now)],
	['a stop before the time limit', run(kept, 'stop'), { ...fixtureView(), runs: bare.map(r => r.id === kept ? { ...r, expires: r.expires + 1 } : r) }, fixtureView()],
	['a lost stop before the time limit', run('three', 'stop'), stopLost(now - 4), stopLost(now - 5)],
	['a removal less than a day after the stop', run('three', 'remove'), foundLate(now - 2000 + 90000 - DAY + 1), foundLate(now - 2000 + 90000 - DAY)],
	['a stop whose ID no record has', run(kept, 'stop'), stoppedEarly(fixtureView()), stoppedEarly(world({ runs: [paidJob('two')] }))],
	['a removal whose ID no record has', run(kept, 'remove'), gone(world({})), gone(world({ storage: [day('two', 'two')] }))],
	['a deletion whose ID no record has', run('saved', 'delete_snapshot'), fixtureView(), world({ snapshots: [{ ...snapshot, id: 'two' }] })],
	['a deletion of something that can be a snapshot', run('saved', 'delete_snapshot'), world({ storage: [day('saved', 'saved')] }), world({ runs: [paidJob('saved')] })],
	['a deletion of a snapshot, not of its renewal', run('three', 'delete_snapshot'), world({ storage: [day('three', 'three')] }), world({ storage: [day('saved', 'saved'), day('three', 'saved', 'default', 13)] })]
] as [string, Command, object, object][]) {
	test(`${name}: the command is confirmed only then`, async () => {
		for (const role of ['owner', 'member'] as const) for (const order of [(v: object) => v, reordered]) {
			assert.equal(await act(undefined, order(possible), role), 'ready');
			assert.equal(await act(undefined, order(impossible), role), 'ready', 'the reply alone is a valid read');
			assert.equal(await act(input, order(possible), role), 'ready');
			// A member may not see the renewal or the job that explains it.
			if (role === 'owner' || !/in its paid time|needs an earlier job|took over its only source/.test(name)) assert.equal(await act(input, order(impossible), role), 'unknown');
		}
	});
}

test('a member may have started from a snapshot that an owner renewed unseen', async () => {
	for (const refused of [true, false]) for (const order of [(v: object) => v, reordered]) {
		assert.equal(await act(bySnapshot, order(inPaidTime(now + DAY, refused)), 'member'), 'ready');
		// The renewal needs two numbers before the start. Without the command, the start may have come sooner.
		assert.equal(await act(bySnapshot, order(inPaidTime(now + DAY, refused, [15, 16])), 'member'), 'unknown');
		assert.equal(await act(undefined, order(inPaidTime(now + DAY, refused, [15, 16])), 'member'), 'ready');
		// Nobody can have started from it before it was bought.
		assert.equal(await act(bySnapshot, order(hiding(now - 1001, { refused, ...boughtAt(now - 1000) })), 'member'), 'unknown');
	}
});

// Core renews nothing while a job awaits reconciliation, so a job that a member sees can rule out the unseen
// renewals that a paid time would need.
const firstDay = [day('saved', 'saved', 'default', 5)];
const renewedBy = (last: number) => ({ snapshots: [until(last + 2 * DAY)], storage: firstDay });
for (const input of [begin('create'), begin('fork', { source: 'machine80' }), bySnapshot] as Command[]) {
	test(`a hidden ${input.action.op} after the last unseen renewal: a member's command is confirmed only then`, async () => {
		for (const order of [(v: object) => v, reordered]) {
			const reply = (last: number) => order(hiding(now - 1000, { at: [90, 91], runs: spaced.runs, ...renewedBy(last) }));
			assert.equal(await act(input, reply(now - 1000), 'member'), 'ready');
			assert.equal(await act(undefined, reply(now - 999), 'member'), 'ready', 'the reply alone is a valid read');
			assert.equal(await act(input, reply(now - 999), 'member'), 'unknown');
		}
	});
}
const waiting = (id: string, start: number, expires: number, at: number[]) => ({
	...paidJob(id, { start, stop: null, expires, state: 'pending' }), receipts: histories(lost([1, 2, 3]).receipts.slice(0, 2), id, 'default', at)
});
const unanswered = (last: number, ...others: object[]) => ({
	...spaced, active: 2, blocked: true, ...renewedBy(last), runs: [waiting('three', now - 2000, now - 999, [90, 94]), ...others, ...spaced.runs]
});
const limitedLater = waiting('two', now - 2000, now - 1, [91, 95]);
// The lost job ended a second after it started. Core learned of it only after the long one had ended.
const unsettled = (start: number, long: object, changes: object) => ({
	...fixtureView(), as_of: now + 3 * DAY, storage: firstDay, ...changes,
	runs: [long, { ...lost([12, 13, 17]), state: 'removed', start, stop: start + 1, expires: start + 1 }]
});
const thenWaiting = (view: any) => ({ ...view, active: 1, blocked: true, runs: [waiting('two', view.as_of - 9, view.as_of - 5, [22, 23]), ...view.runs] });
const twoDays = ranFor(180000, '5.000000000000');
for (const [name, input, possible, impossible] of [
	['a job that still awaits its stop', undefined, unanswered(now - 1000), unanswered(now - 999)],
	['two jobs that still await their stops', undefined, unanswered(now - 1000, limitedLater), unanswered(now - 999, limitedLater)],
	['a job that awaited its stop for a whole paid day, if the snapshot came first', undefined,
		unsettled(now, longest, { snapshots: [until(now + 1600 + 3 * DAY)], storage: [day('saved', 'saved', 'default', 19)] }), unsettled(now, longest, { snapshots: [until(now + 1600 + 3 * DAY)] })],
	['a job that awaited its stop for a whole paid day, with another one waiting now', undefined,
		thenWaiting(unsettled(now, longest, { snapshots: [until(now + 1601 + 3 * DAY)] })), thenWaiting(unsettled(now, longest, { snapshots: [until(now + 1600 + 3 * DAY)] }))],
	['a job that awaited its stop for a whole paid day', undefined,
		unsettled(now, longest, { snapshots: [until(now + 1601 + 3 * DAY)] }), unsettled(now, longest, { snapshots: [until(now + 1600 + 3 * DAY)] })],
	['a job that awaited its stop for two days, with the snapshot since deleted', extend(),
		unsettled(now + 5201, twoDays, { storage: [...firstDay, day('two', 'saved', 'default', 19)] }), unsettled(now + 5200, twoDays, { storage: [...firstDay, day('two', 'saved', 'default', 19)] })]
] as [string, Command | undefined, object, object][]) {
	test(`no unseen renewal during ${name}`, async () => {
		for (const order of [(v: object) => v, reordered]) {
			assert.equal(await act(input, order(possible), 'member'), 'ready');
			for (const command of [input, undefined]) assert.equal(await act(command, order(impossible), 'member'), 'unknown');
		}
	});
}

// An owner sees every paid day. A member doesn't see one that an owner bought for them.
// Core numbers the hold and the settlement of each day one after the other. So an unseen day needs two unused
// numbers in a row, at a time when Core sold that day.
const secondDay = (shift: number) => ({
	...later(now + DAY + 5, [day('saved', 'saved'), day('two', 'saved', 'default', 15 + shift)], now + 3 * DAY),
	runs: [buying, second('five', now + DAY + 5, [14 + shift, 17 + shift])]
});
const hidden = secondDay(2);
const other = { ...until(0), id: 'more', name: 'more' };
const deleted = (view: any) => ({ ...view, snapshots: [] });
// Two snapshots were bought in one second and both lasted beyond the second job, a day later.
const both = (at: number, ends = [now + 3 * DAY, now + 3 * DAY]) => ({
	...later(now + DAY + 5, [day('saved', 'saved'), day('more', 'more', 'default', 13)]), runs: [second('four', now, [9, 15]), second('five', now + DAY + 5, [at, at + 1])],
	snapshots: [until(ends[0]), { ...other, expires: ends[1] }]
});
// The unused numbers between the purchase and the later job, with a one-second job among them.
const around = (start: number, at: number[], next: number) => ({
	...later(now + DAY + 5, [day('saved', 'saved')], now + 3 * DAY),
	runs: [buying, second('six', start, at), second('five', now + DAY + 5, [next, next + 1])]
});
// The snapshot needed an unseen day before the later job. With the visible renewal after it, that makes three.
const endingOn = (days: number) => ({
	...later(now + DAY + 5, [day('saved', 'saved'), day('two', 'saved', 'default', 18)], now + days * DAY), runs: [buying, second('five', now + DAY + 5, [16, 17])]
});
const replayed = (next: number, changes = {}) => ({
	...later(now + DAY + 5, [day('saved', 'saved'), day('two', 'saved', 'default', next + 1)]), runs: [buying, second('five', now + DAY + 5, [next, next + 3])], ...changes
});
// Both snapshots need another day before the last job, unless the second one was bought a day after it could have been.
const oneForTwo = (at: number) => ({
	...later(now + 2 * DAY + 5, [day('saved', 'saved'), day('two', 'saved', 'default', 14), day('more', 'more', 'default', 16)]),
	runs: [buying, second('five', now + 2 * DAY + 5, [at, at + 1])], snapshots: [until(now + 3 * DAY), { ...other, expires: now + 3 * DAY + 10 }]
});
// Someone bought one snapshot and renewed the other in the same gap. Three days of the first one are visible after it.
const purchaseToo = (at: number) => ({
	...later(now + 2 * DAY + 5, [day('saved', 'saved', 'default', 2), day('two', 'saved', 'default', 5), ...[0, 2, 4].map(i => day('gone' + i, 'gone', 'default', at + i))], now + 3 * DAY),
	runs: [second('four', now, [1, 4]), second('five', now + 2 * DAY + 5, [at + 6, at + 7])]
});
// A ledger without gaps, unless a step leaves numbers free: a one-second job, a paid day, or unused numbers.
type Step = { job: number } | { day: string; of: string } | { free: number };
const ledger = (steps: Step[], as_of: number, ends: Record<string, number> = {}) => {
	let next = 1;
	const runs: object[] = [], storage: object[] = [];
	for (const step of steps) {
		if ('job' in step) runs.push(second('job' + runs.length, step.job, next));
		else if ('day' in step) storage.push(day(step.day, step.of, 'default', next));
		next += 'free' in step ? step.free : 2;
	}
	return {
		...fixtureView(), as_of, runs, storage, snapshots: Object.entries(ends).map(([id, end]) => ({ ...until(end), id, name: id }))
	};
};
// Someone bought and renewed this snapshot in one second. So it was still paid for more than a day later.
const boughtAndRenewed = (free: number) => ledger([
	{ job: now }, { free }, { job: now + 1 }, { job: now + DAY + 3600 }, { day: 'two', of: 'saved' }, { job: now + DAY + 3601 }
], now + DAY + 3603);
// Core settled two overdue jobs at once, and someone else's between them. It sold nothing then, and nothing after the last job.
const settledTogether = (at: number) => ({
	...later(now + 20, [day('saved', 'saved')], now + 2 * DAY), active: 1, blocked: true,
	runs: [buying, second('six', now + 5, [14, 16]), second('five', now + 5, [15, 19]), waiting('two', now + 10, now + 12, [at, at + 1])]
});
for (const [name, input, possible, impossible] of [
	['between two others', extend(), hidden, secondDay(1)],
	['with no number at all', extend(), hidden, secondDay(0)],
	['between two others, with the snapshot since deleted', extend(), deleted(hidden), deleted(secondDay(1))],
	['for each of two snapshots', undefined, both(20), both(19)],
	['for each of two snapshots that end on different days', undefined, both(20, [now + 2 * DAY, now + 3 * DAY]), both(18, [now + 2 * DAY, now + 3 * DAY])],
	['in one gap, not in two halves', undefined, around(now + 5, [14, 17], 20), around(now + 5, [15, 17], 19)],
	['before the paid time ended', undefined, around(now + DAY - 1, [14, 17], 20), around(now + DAY, [14, 17], 20)],
	['after the purchase', undefined, around(now + 5, [14, 17], 20), { ...around(now + 5, [14, 16], 17), runs: [second('four', now, [7, 13]), second('six', now + 5, [14, 16]), second('five', now + DAY + 5, [17, 18])] }],
	['and counts towards the listed expiry', undefined, endingOn(3), endingOn(2)],
	['before a replay long after the snapshot expired', extend(), replayed(16, { as_of: now + 9 * DAY }), replayed(15, { as_of: now + 9 * DAY })],
	['when another snapshot was bought a day later than it could have been', undefined, oneForTwo(20), oneForTwo(19)],
	['after two overdue jobs, not between their settlements', undefined, settledTogether(22), settledTogether(20)],
	['for a purchase and another snapshot\'s renewal a day later', undefined, purchaseToo(11), purchaseToo(10)],
	['for an unseen purchase and a renewal in one second, which last two days', extend(), boughtAndRenewed(4), boughtAndRenewed(3)],
	['for a purchase that is itself unseen', extend(), { ...fixtureView(), storage: [day('two', 'saved', 'default', 11)] }, { ...fixtureView(), storage: [day('two', 'saved', 'default', 10)] }]
] as [string, Command | undefined, object, object][]) {
	test(`an unseen day has two numbers in a row ${name}`, async () => {
		for (const command of [input, undefined]) {
			for (const view of orders(possible)) assert.equal(await act(command, view, 'member'), 'ready');
			for (const view of orders(impossible)) assert.equal(await act(command, view, 'member'), 'unknown');
		}
	});
}
// Each snapshot needs another day before the last job. Each pair of unused numbers has a job of its own after it.
const crowd = (snapshots: number, pairs: number) => {
	const ids = Array.from({ length: snapshots }, (_, i) => 'disk' + i), from = 11 + 2 * snapshots;
	return {
		...later(now + DAY + 5, ids.map((id, i) => day(id, id, 'default', 11 + 2 * i))), snapshots: ids.map(id => ({ ...until(now + 3 * DAY), id, name: id })),
		runs: [second('four', now, [9, from]), ...Array.from({ length: pairs }, (_, i) => second('job' + i, i === pairs - 1 ? now + DAY + 5 : now + 5 + i, [from + 3 + 4 * i, from + 4 + 4 * i]))]
	};
};
// One snapshot lasted nine days. Someone else renewed it between jobs that ran every eight hours.
const nineDays = (...more: object[]) => ({
	...later(now + 8 * DAY, [day('saved', 'saved')], now + 9 * DAY), as_of: now + 8 * DAY + 2,
	runs: [buying, ...Array.from({ length: 24 }, (_, i) => second('job' + i, now + (i + 1) * DAY / 3, [20 + 10 * i, 21 + 10 * i])), ...more]
});
test('a member view is withheld only if Web can rule out every way to fit the unseen days', async () => {
	assert.equal(await act(undefined, crowd(4, 4), 'member'), 'ready');
	assert.equal(await act(undefined, crowd(4, 3), 'member'), 'unknown');
	// A contradiction between the jobs, or with one snapshot, shows however many ways there are for the rest.
	const large = crowd(12, 12);
	assert.equal(await act(undefined, { ...large, runs: [...large.runs, second('early', now + DAY + 4, [90, 91])] }, 'member'), 'unknown');
	assert.equal(await act(undefined, { ...large, storage: [...large.storage, ...[93, 95, 97].map(i => day('gone' + i, 'gone93', 'default', i))] }, 'member'), 'unknown');
	assert.equal(await act(undefined, nineDays(), 'member'), 'ready');
	assert.equal(await act(undefined, nineDays(second('early', now + 8 * DAY - 1, [300, 301])), 'member'), 'unknown');
	// Twelve snapshots each need a day, and eleven fit.
	assert.equal(await act(undefined, crowd(12, 11), 'member'), 'unknown');
});
const named = (name: string, length: number) => Array.from({ length }, (_, i) => name + i);
const ending = (names: string[], end: number) => Object.fromEntries(names.map(id => [id, end]));
const buys = (names: string[]) => names.map(id => ({ day: id, of: id }));
// Unused numbers in lots, each with a job of its own after it.
const lots = (from: number, size: number, amount: number) => Array.from({ length: amount }, (_, i) => [{ free: size }, { job: from + i }]).flat();
// Ten snapshots were bought every six hours. Each needs another day before its first one ended. A job ran a
// second after that. So the first ten can only use the first lots, the next ten the first two, and so on.
const waves = (...pairs: [number, number, number]) => {
	const [a, b, c] = ['a', 'b', 'c'].map(name => named(name, 10)), six = DAY / 4;
	return ledger([
		{ job: now - 1 }, ...buys(a), { job: now + 1 }, { job: now + six - 1 }, ...buys(b), { job: now + six + 1 }, { job: now + 2 * six - 1 }, ...buys(c), { job: now + 2 * six + 1 },
		...lots(now + 3 * six, 2, pairs[0]), { job: now + DAY + 1 }, ...lots(now + DAY + 5, 2, pairs[1]), { job: now + DAY + six + 1 },
		...lots(now + DAY + six + 5, 2, pairs[2]), { job: now + DAY + 2 * six + 1 }, { day: 'two', of: 'a0' }
	], now + DAY + 2 * six + 3, { ...ending(a, now + 2 * DAY), a0: now + 3 * DAY, ...ending(b, now + 2 * DAY + six), ...ending(c, now + 2 * DAY + 2 * six) });
};
// Ten snapshots need one day each. The unused numbers come in lots of this size.
const fragments = (size: number, amount: number) => {
	const ids = named('disk', 10);
	return ledger([
		{ job: now - 1 }, ...buys(ids), { job: now + 1 }, ...lots(now + 5, size, amount), { job: now + DAY + 1 }, { day: 'two', of: 'disk0' }
	], now + DAY + 3, { ...ending(ids, now + 2 * DAY), disk0: now + 3 * DAY });
};
// Others renewed twelve snapshots on each of thirty days, in one lot a day. Four of them have since been deleted.
const month = (lot = 24) => {
	const ids = named('disk', 12);
	return ledger([
		{ job: now - 1 }, ...buys(ids), { job: now + 1 },
		...Array.from({ length: 30 }, (_, i) => [{ free: i === 15 ? lot : 24 }, { job: now + (i + 1) * DAY - 5 }]).flat(),
		{ job: now + 30 * DAY + 1 }, ...ids.slice(0, 4).map((of, i) => ({ day: i ? 'last' + i : 'two', of }))
	], now + 30 * DAY + 5, ending(ids.slice(4), now + 31 * DAY));
};
const squeezed = (snapshots: number, pairs: number) => {
	const view = crowd(snapshots, pairs);
	return { ...view, storage: [...view.storage, day('two', 'disk0', 'default', 12 + 2 * snapshots + 4 * pairs)] };
};
for (const [name, source, possible, impossible] of [
	...[[8, 7], [10, 9], [12, 11], [40, 39]].map(([n, pairs]) => [`${n} snapshots need a day and ${pairs} fit`, 'disk0', squeezed(n, n), squeezed(n, pairs)]),
	['the first ten need more than the first lots', 'a0', waves(10, 10, 10), waves(9, 40, 40)],
	['the first twenty need more than the first two lots', 'a0', waves(12, 8, 10), waves(12, 7, 40)],
	['all thirty need more than there is', 'a0', waves(15, 10, 5), waves(15, 10, 4)],
	['one unused number at a time holds no day', 'disk0', fragments(2, 10), fragments(1, 40)],
	['three unused numbers hold one day', 'disk0', fragments(3, 10), fragments(3, 9)],
	['twelve snapshots for a month, with one day too few', 'disk0', month(), month(22)]
] as [string, string, object, object][]) {
	test(`members' snapshots compete for unseen days: ${name}`, async () => {
		for (const command of [extend({ source }), undefined]) {
			for (const view of orders(possible)) assert.equal(await act(command, view, 'member'), 'ready');
			for (const view of orders(impossible)) assert.equal(await act(command, view, 'member'), 'unknown');
		}
	});
}
// A random search found these three. No first guess at the unseen days fits the first two. One needs more days, one fewer.
const sparse = [ledger([
	{ free: 4 }, { day: 'x', of: 'x' }, { free: 2 }, { day: 'y', of: 'y' }, { free: 2 }, { day: 'z', of: 'z' }, { day: 'two', of: 'x' }
], now, { x: now + 66401, y: now + 66400, z: now + 66401 }), ledger([
	{ free: 6 }, { day: 'x', of: 'x' }, { free: 9 }, { day: 'y', of: 'y' }, { free: 8 }, { day: 'c', of: 'y' }, { free: 11 }, { day: 'd', of: 'x' }
], now, { x: now + 40064, y: now + 147064 })];
// Every simple count fits this one, so it takes a long search to rule it out.
const stubborn = () => ledger([
	{ free: 2 }, { day: 'r', of: 'r' }, { free: 2 }, { day: 's', of: 's' }, { free: 19 }, { day: 't', of: 't' }, { free: 2 }, { day: 'd', of: 's' },
	{ free: 8 }, { day: 'u', of: 'u' }, { free: 2 }, { day: 'f', of: 'r' }, { free: 4 }, { day: 'v', of: 'v' }, { free: 8 }, { job: now }, { free: 4 },
	{ day: 'w', of: 'w' }, { free: 2 }, { day: 'x', of: 'x' }, { free: 12 }, { job: now + 176397 }, { free: 14 }, { job: now + 259137 }
], now + 305536, { r: now + 345723, s: now + 432724, t: now + 345660, u: now + 345598, v: now + 345599, w: now + 431999, x: now + 345599 });
test('a member view needs a whole history, however long it takes to find or rule out', async () => {
	for (const view of sparse.flatMap(orders)) assert.equal(await act(undefined, view, 'member'), 'ready');
	for (const view of orders(stubborn())) assert.equal(await act(undefined, view, 'member'), 'unknown');
});
for (const [name, input, view] of [
	['an unseen renewal', begin('create'), { ...started, snapshots: [until(now - 2000 + 2 * DAY)], storage: [day('saved', 'saved')] }],
	['an unseen renewal, the snapshot bought the second the machine stopped', save, world({ snapshots: [snapshot, { ...until(now - 2800 + 2 * DAY), name: 'other' }], storage: [day('saved', 'saved')] })],
	['an unseen renewal between two others', extend(), hidden],
	['the same after the snapshot was deleted', extend(), { ...hidden, snapshots: [] }],
	['a renewal whose first paid day is unseen', extend(), world({ storage: [day('two', 'saved')] })],
	['a job beside such a renewal', begin('create'), { ...started, storage: [day('three', 'saved', 'default', 11)] }]
] as [string, Command, object][]) {
	test(`${name}: possible for a member, not for an owner`, async () => {
		for (const reply of [view, reordered(view)]) for (const command of [input, undefined]) {
			assert.equal(await act(command, reply, 'member'), 'ready');
			assert.equal(await act(command, reply), 'unknown');
		}
	});
}
for (const [name, input, view] of [
	['an unseen renewal can\'t move the purchase before the settlement in front of it', begin('create'), { ...started, snapshots: [until(now - 2801 + 2 * DAY)], storage: [day('saved', 'saved')] }],
	['an unseen renewal can\'t be paid for more than two days ahead', save, world({ snapshots: [snapshot, { ...until(now + 3 * DAY), name: 'other' }], storage: [day('saved', 'saved')] })],
	['two visible days end a second before the first could', extend(), world({ ...extended, snapshots: [until(now - 2801 + 2 * DAY)] })],
	['two visible days last for one', extend(), world({ ...extended, snapshots: [held] })],
	['three visible days were bought within hours', extend(), world({ storage: [...extended.storage, day('three', 'saved', 'default', 13)] })],
	['three visible renewals were bought within hours', extend(), world({ storage: [day('two', 'saved'), day('three', 'saved', 'default', 11), day('more', 'saved', 'default', 13)] })],
	['two visible renewals were bought in one paid day', extend(), { ...hidden, as_of: now + DAY + 9, runs: [...hidden.runs, second('six', now + DAY + 8, [18, 21])], storage: [...hidden.storage, day('three', 'saved', 'default', 19)] }],
	['two visible renewals in one paid day, with an unseen one after them', extend(), {
		...hidden, as_of: now + 2 * DAY + 1, snapshots: [until(now + 4 * DAY)],
		runs: [...hidden.runs, second('six', now + DAY + 8, [18, 21])], storage: [...hidden.storage, day('three', 'saved', 'default', 19)]
	}],
	['a visible renewal came before the visible purchase', begin('create'), { ...started, storage: [day('three', 'saved', 'default', 9), day('saved', 'saved')] }],
	['a visible renewal was itself renewed', begin('create'), { ...started, storage: [day('saved', 'other'), day('three', 'saved')] }]
] as [string, Command, object][]) {
	test(`${name}: withheld from a member too`, async () => {
		for (const reply of [view, reordered(view)]) for (const command of [input, undefined]) for (const role of ['owner', 'member'] as const) {
			assert.equal(await act(command, reply, role), 'unknown');
		}
	});
}

test('fees compare by value, so padding the contract allows is not damage', async () => {
	const view = fixtureView();
	const padded = { ...view, runs: view.runs.map(r => ({ ...r, fee: '00' + r.fee })) };
	const result = await computerView(JSON.stringify(padded), core);
	assert(!result.limited);
	assert.deepEqual(result.runs.map(r => r.fee), ['000.000000000000', '000.000000000000']);
	const { start, snapshot_day } = JSON.parse(readFileSync(new URL('./support/paid-computers.json', import.meta.url), 'utf8'));
	const reply = (startFee: string, dayFee: string) => computerView(JSON.stringify({
		...view, account: start[0].account, as_of: 1,
		runs: [{ ...view.runs[0], id: start[0].request, start: 0, stop: 1, expires: 3600, fee: startFee, receipts: start }],
		storage: [{ id: snapshot_day[0].request, snapshot: snapshot_day[0].request, fee: dayFee, receipts: snapshot_day }]
	}), start[0].account);
	await reply('0.150000000000', '0.080000000000');
	await reply('000.150000000000', '000.080000000000');
	await assert.rejects(reply('0.150000000001', '0.080000000000'));
	await assert.rejects(reply('0.150000000000', '000.080000000001'));
});

test('unknown job states and mismatched receipts withhold the entire service reply', async () => {
	for (const state of ['future', 'constructor', '__proto__', null, 2, 'kept', 'removed', 'refused', 'pending']) {
		const view = fixtureView('active');
		const runs = [{ ...view.runs[0], state }, ...view.runs.slice(1)];
		const service = { fetch: async () => Response.json({ ...view, runs, user: users.ana }) };
		const result = await computers({ env: { GATEWAY: service, GANNET_COMPUTER_KEYS: JSON.stringify([binding]) } }, owner);
		assert.deepEqual(result, { state: 'unknown' });
	}
});

test('same intent retries the same request and stale account or session changes invalidate it', async () => {
	const stamp = await intent(owner, 'one');
	assert.equal(await intent(owner, 'one'), stamp);
	assert.notEqual(await intent(owner, 'two'), stamp);
	assert.notEqual(await intent({ ...owner, session: 'new' }, 'one'), stamp);
	assert.notEqual(await intent({ ...owner, account: { ...owner.account, id: teams.second } }, 'one'), stamp);
});

test('only allow listed controls, preserving the approved fee text as a ceiling', () => {
	const fields = new FormData();
	for (const [k, v] of Object.entries({
		op: 'fork', request: 'one', source: 'two', max_fee: '0.150000000000', seconds: '3600', account: 'other', fault: 'lost-stop'
	})) fields.set(k, v);
	assert.deepEqual(command(fields), { request: 'one', action: { op: 'fork', source: 'two', max_fee: '0.150000000000', seconds: 3600 } });
	for (const seconds of ['1', '604800']) {
		fields.set('seconds', seconds);
		assert.equal(command(fields).action.op, 'fork');
	}
	for (const seconds of ['0', '01', '1e2', '-1', '1.0', '604801', '9007199254740993']) {
		fields.set('seconds', seconds);
		assert.throws(() => command(fields));
	}
	fields.set('op', 'snapshot');
	fields.set('name', 'work_1');
	fields.set('max_fee', '0.080000000000');
	assert.deepEqual(command(fields).action, { op: 'snapshot', source: 'two', name: 'work_1', max_fee: '0.080000000000' });
	fields.set('op', 'reconcile');
	assert.throws(() => command(fields));
});

test('the paired Core lost-stop history reconciles once at the supplier timestamp', async () => {
	const { readFileSync } = await import('node:fs');
	const receipts = JSON.parse(readFileSync(new URL('./support/lost-stop.json', import.meta.url), 'utf8'));
	for (const pending of [true, false]) {
		const fixture = fixtureView('a', pending);
		const history = receipts.slice(0, pending ? 2 : 3);
		const reply = {
			...fixture, account: 'acct_lost', as_of: pending ? 15 : 80, balance: history.at(-1).balance, active: pending ? 1 : 0,
			runs: [{ ...fixture.runs[0], state: pending ? 'pending' : 'kept', start: 4, stop: pending ? null : 40, expires: 3604, receipts: history }]
		};
		const result = await computerView(JSON.stringify(reply), 'acct_lost');
		assert(!result.limited);
		assert.equal(result.balance.spendable, pending ? '20.900000000000' : '20.999000000000');
		assert.equal(result.runs[0].receipts.at(-1)?.amount, pending ? '0.100000000000' : '0.001000000000');
	}
});

// A month of a member's jobs and snapshots. Others renewed many of the snapshots unseen. It is a real history of
// Core's rules, generated forward one second at a time, so a member must see its balance and renewal.
// Closing the unseen numbers before a receipt moves it and every later one down, as if those numbers never existed.
const crowdedMonth = (close = { from: Infinity, by: 0 }) => {
	const month = JSON.parse(readFileSync(new URL('./support/crowded-month.json', import.meta.url), 'utf8'));
	const moved = (rows: any[]) => rows.map(r => ({ ...r, receipts: r.receipts.map((x: any) => (x.sequence < close.from ? x : { ...x, sequence: x.sequence - close.by })) }));
	month.runs = moved(month.runs);
	month.storage = moved(month.storage);
	const costs: Record<number, string> = { 1: '0.000027777777', 60: '0.001666666666', 3600: '0.100000000000', 86400: '2.400000000000' };
	const runs = month.runs.map((r: any) => {
		const at = r.receipts.map((x: any) => x.sequence);
		const like = r.state === 'refused' ? missing(0).runs[0] : at.length === 3 ? lost(at) : ranFor(r.stop - r.start, costs[r.stop - r.start]);
		const receipts = like.receipts.map((x: any) => (r.state === 'refused' && x.status !== 'held' ? { ...x, event: 'vm-' + x.status + ':b' } : x));
		return { ...r, fee: like.fee, receipts: histories(receipts, r.id, r.size, at) };
	});
	return {
		...fixtureView(), limit: 10, as_of: month.as_of, runs, snapshots: month.snapshots,
		storage: month.storage.map((d: any) => day(d.id, d.snapshot, d.size, d.receipts[0].sequence))
	};
};
// What a member's browser gets for a status read, and then for a command, from the built routes.
const routeEnv: Record<string, unknown> = { GANNET_COMPUTER_KEYS: JSON.stringify([binding]) };
async function browse(view: object, input: Command) {
	if (!(globalThis as any).gannetEnv) {
		(globalThis as any).gannetEnv = routeEnv;
		const { registerHooks } = await import('node:module');
		registerHooks({ resolve: (spec, context, next) => spec === 'cloudflare:workers'
			? { shortCircuit: true, url: 'data:text/javascript,export const env = globalThis.gannetEnv' } : next(spec, context) });
	}
	let sends = 0;
	routeEnv.GATEWAY = { fetch: async (req: Request) => {
		if (req.method === 'POST') sends++;
		return Response.json({ ...view, user: users.ana });
	} };
	const { load, actions } = await import('../src/routes/account/computers/+page.server.ts');
	const locals = { access: { ...owner, role: 'member' } } as any;
	const read: any = await load({ locals, url: new URL('https://web.example/account/computers') } as any);
	const body = new URLSearchParams({ request: input.request, intent: await intent(locals.access, input.request), ...input.action as any });
	const answer: any = await actions.default({ request: new Request('https://web.example/account/computers', { method: 'POST', body }), locals } as any).catch(e => e);
	return { balance: !!read.view?.balance, status: answer.status, request: !!answer.data?.message?.includes('No confirmation for request ' + input.request), sends };
}

test('one history gives one answer in every row order: a crowded month that fits', async () => {
	const renew = { ...extend({ source: 'd63' }), request: 'd108' } as Command;
	for (const view of orders(crowdedMonth())) {
		assert.deepEqual(await browse(view, renew), { balance: true, status: 303, request: false, sends: 1 });
	}
});
// Fewer unseen numbers that still leave room. A search that never starts again misses the first. A search that
// numbers snapshots in row order misses the second in one of the orders.
test('one history gives one answer in every row order: crowded months that just fit', async () => {
	const renew = { ...extend({ source: 'd63' }), request: 'd108' } as Command;
	for (const close of [{ from: 19, by: 4 }, { from: 246, by: 2 }]) for (const view of orders(crowdedMonth(close))) {
		assert.deepEqual(await browse(view, renew), { balance: true, status: 303, request: false, sends: 1 });
	}
});
// Ten fewer unseen numbers before 169 leave no room for the days others bought, and the search proves it.
test('one history gives one answer in every row order: a crowded month with no room', async () => {
	const renew = { ...extend({ source: 'd63' }), request: 'd108' } as Command;
	for (const view of orders(crowdedMonth({ from: 169, by: 10 }))) {
		assert.deepEqual(await browse(view, renew), { balance: false, status: 503, request: true, sends: 1 });
	}
});
// The reviewer's history: paid snapshots of one day each, bought one after another while a machine runs. An owner
// sees every record. A member sees every number between the first and the last. Extra days on the last snapshot
// fit only if others renewed it unseen after the last record.
const paidWhileRunning = (n: number, { deleted = false, stopped = false, extra = 0 } = {}) => {
	// Long histories buy faster from a bigger wallet, so the machine still runs and the wallet stays positive.
	const [step, top] = n > 300 ? [n > 1000 ? 2 : 3, 1990 + 8 * n] : [10, 1990], end = now + n * step;
	const cash = (cents: number) => (cents / 100).toFixed(12);
	const balance = (bought: number, held = 10) => ({ monthly: cash(0), wallet: cash(top - 8 * bought), held: cash(held), spendable: cash(top - 8 * bought) });
	const view = fixtureView('one', stopped);
	const machine = { ...view.runs[0], receipts: view.runs[0].receipts.map((r, i) => ({ ...r, sequence: i ? 10 + 2 * n : 9, recorded_at_ms: (i ? end + 2 : now) * 1000, balance: balance(i && n) })) };
	const storage = Array.from({ length: n }, (_, i) => {
		const paid = day('disk' + (i + 1), 'disk' + (i + 1), 'default', 10 + 2 * i);
		return { ...paid, receipts: paid.receipts.map((r: any, j: number) => ({ ...r, recorded_at_ms: (now + step * (i + 1)) * 1000, balance: balance(i + 1, j ? 10 : 18) })) };
	});
	const last = { ...snapshot, id: 'disk' + n, paid: true, expires: end + DAY + extra };
	return {
		...view, as_of: end + (stopped ? 3 : 1), saved_slots: 1, snapshot_fee: price, balance: balance(n), runs: [machine], storage,
		snapshots: [{ ...snapshot, name: 'included' }, ...(deleted ? [] : [last])]
	};
};
test('a long history keeps its balance, its running job and Stop, before and after a deletion', async () => {
	for (const n of [203, 204, 1000]) {
		assert.deepEqual(await browse(paidWhileRunning(n), { ...buy({ source: 'one' }), request: 'disk' + n }), { balance: true, status: 303, request: false, sends: 1 });
		assert.deepEqual(await browse(paidWhileRunning(n, { stopped: true }), stop), { balance: true, status: 303, request: false, sends: 1 });
		for (const role of ['owner', 'member'] as const) {
			const view = await computerView(JSON.stringify(paidWhileRunning(n)), core, role);
			assert(!view.limited);
			assert.equal(view.runs.find(r => r.state === 'running')?.id, 'one', `${n} ${role}`);
			for (const deleted of [false, true]) for (const view of orders(paidWhileRunning(n, { deleted }))) {
				assert.equal(await act(undefined, view, role), 'ready', `${n} ${role} ${deleted}`);
			}
		}
	}
});
// A day more than an owner saw can only be the member's unseen renewal. Two more can't fit before the reply.
test('a long history is still withheld when its days can\'t fit', async () => {
	for (const n of [204, 1000]) {
		assert.equal(await act(undefined, paidWhileRunning(n, { extra: DAY }), 'owner'), 'unknown');
		assert.equal(await act(undefined, paidWhileRunning(n, { extra: DAY }), 'member'), 'ready');
		for (const role of ['owner', 'member'] as const) assert.equal(await act(undefined, paidWhileRunning(n, { extra: 2 * DAY }), role), 'unknown');
	}
});
// Many paid snapshots, each bought between records of others that a member sees only as gaps. Every gap could
// hold days that others renewed unseen, more than one search can track. An owner sees no gaps.
const crowdedGaps = (n: number, { stopped = false, runs = [] as object[] } = {}) => {
	const view = paidWhileRunning(n, { stopped });
	const spread = (rows: any[]) => rows.map(r => ({ ...r, receipts: r.receipts.map((x: any) => ({ ...x, sequence: x.sequence < 10 ? x.sequence : 2 * x.sequence - 10 - (x.sequence % 2) })) }));
	const kept = view.storage.map((d, i) => ({ ...snapshot, id: d.id, name: 'keep_' + i, paid: true, expires: d.receipts[0].recorded_at_ms / 1000 + DAY }));
	return { ...view, runs: [...spread(view.runs), ...runs], storage: spread(view.storage), snapshots: [view.snapshots[0], ...kept] };
};
test('a history too uncertain to check keeps its running jobs and Stop, and nothing else', async () => {
	const view = crowdedGaps(320);
	assert.equal((await computerView(JSON.stringify(view), core, 'owner')).limited, false);
	assert.deepEqual(await computerView(JSON.stringify(view), core, 'member'), {
		account: core, as_of: view.as_of, limited: true, runs: [{ id: 'one', size: 'default', start: now, expires: now + 3600 }]
	});
	// Core takes the stop. Without a whole history, Web confirms neither it nor a purchase.
	assert.deepEqual(await browse(crowdedGaps(320, { stopped: true }), stop), { balance: false, status: 503, request: true, sends: 1 });
	assert.deepEqual(await browse(view, { ...buy({ source: 'one' }), request: 'disk320' }), { balance: false, status: 503, request: true, sends: 1 });
	// A job that began before an earlier one contradicts the jobs alone, so nothing is shown.
	const contradicted = crowdedGaps(320, { runs: [second('late', now - 100, [1300, 1301])] });
	for (const role of ['owner', 'member'] as const) assert.equal(await act(undefined, contradicted, role), 'unknown');
});
// A stopped job is a claim about money, so a limited view leaves it out with every other job that isn't running.
test('a limited view lists only the jobs that Core reports as running', async () => {
	const view = crowdedGaps(320, { runs: [second('early', now - 10, [5, 6])] });
	assert.equal((await computerView(JSON.stringify(view), core, 'owner')).limited, false);
	assert.deepEqual((await computerView(JSON.stringify(view), core, 'member')).runs, [{ id: 'one', size: 'default', start: now, expires: now + 3600 }]);
});
// Two fewer before 98 is a month the search can neither fit nor rule out in its budget, so it is unproved.
test('one history gives one answer in every row order: a crowded month the search can\'t settle', async () => {
	const renew = { ...extend({ source: 'd63' }), request: 'd108' } as Command;
	for (const view of orders(crowdedMonth({ from: 98, by: 2 }))) {
		assert.deepEqual(await browse(view, renew), { balance: false, status: 503, request: true, sends: 1 });
	}
	// Running out is not a contradiction, so the member keeps the limited view rather than losing it.
	assert.equal((await computerView(JSON.stringify(crowdedMonth({ from: 98, by: 2 })), core, 'member')).limited, true);
});
// A valid crowded history where the first search spends its budget on cuts that don't matter. Only a search that
// starts again with other cuts fits it in time.
test('a search that gets stuck starts again and still fits a valid history', () => {
	const history = JSON.parse(readFileSync(new URL('./support/restart-history.json', import.meta.url), 'utf8'));
	for (const facts of orders(history)) assert.equal(fitsTimeline(facts), true);
});
// Runs a module in a Node with a Worker's 64 MB heap and no core file, for at most a minute, and returns the lines
// it prints.
const inWorkerHeap = (code: string) => {
	const view = JSON.stringify(new URL('../src/lib/server/computer-view.ts', import.meta.url).href);
	const child = spawnSync('/bin/sh', ['-c', 'ulimit -c 0 && exec "$0" "$@"', process.execPath, '--max-old-space-size=64', '--input-type=module', '-e',
		`import { readFileSync } from 'node:fs';\nconst { computerView, fitsTimeline } = await import(${view});\n${code}`], { encoding: 'utf8', timeout: 60000 });
	assert.equal(child.status, 0, child.stderr.slice(-2000));
	return child.stdout.trim().split('\n').map(line => JSON.parse(line));
};
// 1200 snapshots between gaps are far more than one search can track for a member. A Worker has a small heap, so
// Web must find that out before it builds anything that grows with the gaps. Then the running job keeps its Stop.
test('a history too big to check keeps its running job and Stop in a 64 MB heap', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'gannet-view-'));
	const file = join(dir, 'view.json');
	writeFileSync(file, JSON.stringify(crowdedGaps(1200)));
	const lines = inWorkerHeap(`const text = readFileSync(${JSON.stringify(file)}, 'utf8');
		for (const role of ['owner', 'member']) {
			const view = await computerView(text, ${JSON.stringify(core)}, role);
			const running = view.runs.filter(r => view.limited || r.state === 'running');
			console.log(JSON.stringify({ role, limited: view.limited, balance: !!view.balance, running: view.limited ? running : running.map(r => r.id) }));
		}`);
	rmSync(dir, { recursive: true });
	assert.deepEqual(lines, [
		{ role: 'owner', limited: false, balance: true, running: ['one'] },
		{ role: 'member', limited: true, balance: false, running: [{ id: 'one', size: 'default', start: now, expires: now + 3600 }] }
	]);
	assert.deepEqual(await browse(crowdedGaps(1200, { stopped: true }), stop), { balance: false, status: 503, request: true, sends: 1 });
});
// Other lists that grow before the search: a snapshot renewed thousands of times between others' numbers over
// fifty years, ten more that each keep nearly every span of those renewals, and sixty snapshots bought back to back
// before a job ran out and kept for 20000 days, so others renewed each unseen. None may outgrow the heap.
test('what the search prepares stays within a 64 MB heap', () => {
	const lines = inWorkerHeap(`const DAY = 86400, end = 50 * 365 * DAY, row = (id, snapshot, at) => ({ id, snapshot, size: 'default', receipts: [{ sequence: at, status: 'held' }, { sequence: at + 1, status: 'settled' }] });
		const listed = ids => ids.map(id => ({ id, name: id, size: 'default', expires: end + 10, paid: true }));
		const renewals = (n, from) => Array.from({ length: n }, (_, i) => row(i ? 'r' + i : 'x', 'x', from + 4 * i));
		console.log(JSON.stringify(String(fitsTimeline({ complete: false, as_of: end, runs: [], storage: renewals(6000, 1), snapshots: listed(['x']) }))));
		const first = Array.from({ length: 10 }, (_, i) => row('s' + i, 's' + i, 1 + 2 * i));
		console.log(JSON.stringify(String(fitsTimeline({ complete: false, as_of: end, runs: [], storage: [...first, ...renewals(400, 21)], snapshots: listed([...first.map(d => d.id), 'x']) }))));
		const t = 1000000, kept = Array.from({ length: 60 }, (_, i) => row('s' + i, 's' + i, 2 + 2 * i));
		const job = { id: 'j', size: 'default', state: 'removed', start: t, stop: t + 100, expires: t + 100, receipts: [{ sequence: 1, status: 'held' }, { sequence: 122, status: 'settled' }] };
		console.log(JSON.stringify(String(fitsTimeline({ complete: false, as_of: t + 20000 * DAY, runs: [job], storage: kept,
			snapshots: kept.map(d => ({ id: d.id, name: d.id, size: 'default', expires: t + 20000 * DAY + 10, paid: true })) }))));`);
	assert.deepEqual(lines, ['undefined', 'undefined', 'undefined']);
});
// An owner's snapshot was bought from a job of its size that Core kept, opened before it, within a day of its stop.
const owned = (runs: object[], storage: object[]) => fitsTimeline({ complete: true, as_of: 300000, runs, snapshots: [], storage } as any);
const keptJob = (id: string, size: string, start: number, stop: number, at: number[], takenBy?: number) =>
	({ id, size, state: 'removed', start, stop, expires: stop, takenBy, receipts: [{ sequence: at[0], status: 'held' }, { sequence: at[1], status: 'settled' }] });
const paidDay = (at: number) => ({ id: 'd', snapshot: 'd', size: 'default', receipts: [{ sequence: at, status: 'held' }, { sequence: at + 1, status: 'settled' }] });
test('an owner\'s snapshot may come from any earlier job of its size, not only the last one', () => {
	// The last default job stopped two days before the purchase, but an earlier one still ran then.
	const runs = [keptJob('a', 'default', 1000, 260200, [1, 8]), keptJob('b', 'default', 2000, 2100, [2, 3]), keptJob('c', 'large', 175000, 175001, [4, 5])];
	assert.equal(owned(runs, [paidDay(6)]), true);
	assert.equal(owned(runs.slice(1), [paidDay(6)]), false);
});
test('an owner\'s snapshot needs a job opened before it, even one that a later job took over', () => {
	assert.equal(owned([keptJob('a', 'default', 500, 600, [3, 4], 10)], [paidDay(1)]), false);
	assert.equal(owned([keptJob('a', 'default', 500, 600, [1, 2], 10)], [paidDay(3)]), true);
});
