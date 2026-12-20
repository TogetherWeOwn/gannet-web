import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { computerView } from '../src/lib/server/computer-view.ts';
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
	assert.equal(sent[0].url, 'https://gateway.internal/v1/computers');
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

const kept = 'machine2';
const snapshot = { id: 'snap', name: 'build_1', size: 'default', expires: 0, paid: false };
const create = { request: 'one', action: { op: 'create', size: 'default', max_fee: '0.000000000000', seconds: 3600 } } as const;
const stop = { request: 'two', action: { op: 'stop', source: 'one' } } as const;
const remove = { request: 'two', action: { op: 'remove', source: kept } } as const;
const save = { request: 'snap', action: { op: 'snapshot', source: kept, name: 'build_1', max_fee: '0.000000000000' } } as const;
const discard = { request: 'two', action: { op: 'delete_snapshot', source: 'snap' } } as const;
const removed = (view: ReturnType<typeof fixtureView>) => ({ ...view, runs: view.runs.map(r => r.id === kept ? { ...r, state: 'removed' } : r) });

const reordered = (view: any) => ({ ...view, runs: view.runs.toReversed(), storage: view.storage.toReversed(), snapshots: view.snapshots.toReversed() });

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
const extended = { snapshots: [until(now - 2000 + 2 * DAY)], storage: [day('saved', 'saved'), day('two', 'saved')] };
// Three paid days need more than one real day, so the first two came before the kept machine.
const renewed = {
	...fixtureView(), runs: fixtureView().runs.filter(r => r.id === kept),
	snapshots: [until(now - 90000 + 3 * DAY)], storage: [day('saved', 'saved', 'default', 1), day('two', 'saved', 'default', 3), day('three', 'saved', 'default', 11)]
};
// A job of one second. A purchase between its two receipts can only have been made in that second.
const second = (id: string, start: number, at: number | number[]) => paidJob(id, { state: 'removed', start, stop: start + 1, expires: start + 1 }, 'default', at);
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
	['a resumed machine', begin('resume'), gone(world({ runs: [paidJob('two')] }))],
	['a resume the supplier refused, source kept', begin('resume', { max_fee: '0.000000000000' }), refusedResume],
	['a start from a snapshot', begin('resume', { source: 'saved' }), world({ runs: [paidJob('two')], snapshots: [held], storage: [day('saved', 'saved')] })],
	['a start from a paid snapshot that has since expired', begin('resume', { source: 'saved' }), world({ runs: [paidJob('two')], storage: [day('saved', 'saved')] })],
	['a stop replayed after removal', { request: 'two', action: { op: 'stop', source: kept } }, gone(world({}))],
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
	['a job started the second another was about to stop', begin('create'), world({ runs: [paidJob('two'), paidJob('three', { start: now - 2, stop: now - 1 }, 'default', [13, 17])] })],
	['a job opened after a lost stop was found', begin('create'), world({ runs: [paidJob('two'), lost([11, 12, 13])] })],
	['a job that ran for a full week', { request: 'two', action: { op: 'stop', source: 'machine80' } }, { ...fixtureView(), runs: fixtureView().runs.map(r => r.id === 'machine80' ? { ...r, expires: now - 299000 + 604800 } : r) }],
	['a stop still unconfirmed after the time limit', { request: 'two', action: { op: 'stop', source: 'one' } }, { ...fixtureView('one', true), as_of: now + 90000, runs: gone(fixtureView('one', true) as any).runs }],
	['a stop in the last second before removal', { request: 'two', action: { op: 'stop', source: kept } }, { ...fixtureView(), as_of: now - 2800 + 86399 }],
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
	['a resume that left its source kept', begin('resume'), world({ runs: [paidJob('two')] })],
	['a resume of another size', begin('resume'), gone(world({ runs: [paidJob('two', {}, 'large')] }))],
	['a resume above the authorized fee', begin('resume', { max_fee: '0.149999999999' }), gone(world({ runs: [paidJob('two')] }))],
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
	['a fork of a job that began later', begin('fork', { source: 'three' }), world({ runs: [paidJob('two'), paidJob('three')] })],
	['a fork from before its source started', begin('fork', { source: 'three' }), { ...fixtureView('two', true), runs: [unfound, paidJob('three', { start: now - 4, stop: now - 3 }, 'default', 3)] }],
	['a fork of a job that expired first', begin('fork', { source: 'three' }), { ...fixtureView(), runs: [paidJob('two'), paidJob('three', { start: now - 86402, stop: now - 86401, expires: now, state: 'removed' }, 'default', 13)] }],
	['a fork of a refused job', { ...begin('fork', { source: 'two' }), request: 'three' }, { ...refusedResume, runs: [paidJob('three'), ...refusedResume.runs] }],
	['a resume recorded before its source settled', begin('resume', { source: 'three' }), world({ runs: [paidJob('two', {}, 'default', [14, 16]), paidJob('three', { state: 'removed', start: now - 2, stop: now - 1, expires: now }, 'default', [13, 15])] })],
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
	['a stopped machine was kept for a full day', { request: 'two', action: { op: 'stop', source: kept } }, { ...fixtureView(), as_of: now - 2800 + 86400 }],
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

// An owner sees every paid day. A member doesn't see one that an owner bought for them.
const hidden = later(now + DAY + 5, extended.storage, now + 3 * DAY);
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
		assert.equal(result.balance.spendable, pending ? '20.900000000000' : '20.999000000000');
		assert.equal(result.runs[0].receipts.at(-1)?.amount, pending ? '0.100000000000' : '0.001000000000');
	}
});
