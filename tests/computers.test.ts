import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computerView } from '../src/lib/server/computer-view.ts';
import { command, computers, intent } from '../src/lib/server/computers.ts';
import { fixtureView } from '../src/lib/server/test/computers.ts';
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

async function act(input: Parameters<typeof computers>[2], view: object) {
	const service = { fetch: async () => Response.json({ ...view, user: users.ana }) };
	return (await computers({ env: { GATEWAY: service, GANNET_COMPUTER_KEYS: JSON.stringify([binding]) } }, owner, input)).state;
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

test('a renewal needs its own receipt, not just the snapshot', async () => {
	const { readFileSync } = await import('node:fs');
	const receipts = JSON.parse(readFileSync(new URL('./support/paid-computers.json', import.meta.url), 'utf8')).snapshot_day;
	const [{ request }] = receipts;
	const view = { ...fixtureView(), snapshots: [{ ...snapshot, paid: true }] };
	const paid = { ...view, storage: [{ id: request, snapshot: 'snap', fee: '0.080000000000', receipts: receipts.map((r: object) => ({ ...r, account: core })) }] };
	const renew = { request, action: { op: 'renew', source: 'snap', max_fee: '0.080000000000' } } as const;
	assert.equal(await act(renew, paid), 'ready');
	assert.equal(await act(renew, view), 'unknown');
});

test('fees compare by value, so padding the contract allows is not damage', async () => {
	const view = fixtureView();
	const padded = { ...view, runs: view.runs.map(r => ({ ...r, fee: '00' + r.fee })) };
	const result = await computerView(JSON.stringify(padded), core);
	assert.deepEqual(result.runs.map(r => r.fee), ['000.000000000000', '000.000000000000']);
	const { readFileSync } = await import('node:fs');
	const { start, snapshot_day } = JSON.parse(readFileSync(new URL('./support/paid-computers.json', import.meta.url), 'utf8'));
	const reply = (startFee: string, dayFee: string) => computerView(JSON.stringify({
		...view, account: start[0].account,
		runs: [{ ...view.runs[0], id: start[0].request, start: 0, stop: 1, fee: startFee, receipts: start }],
		storage: [{ id: snapshot_day[0].request, snapshot: 'extra', fee: dayFee, receipts: snapshot_day }]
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
