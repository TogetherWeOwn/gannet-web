import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { test } from 'node:test';
import { readBilling } from '../src/lib/server/billing.ts';
import { actions, load } from '../src/routes/account/billing/+page.server.ts';
import upgrade from './support/billing.json' with { type: 'json' };
import { outcome } from './support/core.ts';

const key = '00000000-0000-4000-8000-000000000001';
const account = { core: upgrade.account, id: 'team-one' };
const user = { id: 'owner-one' };
const ticket = 'e'.repeat(64);
const digest = createHash('sha256').update(ticket).digest('hex');
const grant = { user: user.id, expires: Date.now() + 60_000, accounts: [{ id: account.core, generation: '7' }] };
const testKey = 'synthetic-only-billing-test-vector';
const view = { ...upgrade, quote: null };
const confirmed = {
	expected_due: upgrade.quote.due, expected_offset: upgrade.quote.offset,
	expected_grant: upgrade.quote.grant, expected_reclaim: upgrade.quote.reclaim
};
const url = new URL('https://web.example/account/billing');

function page(reply: (request: Request) => Promise<Response>, fields: Record<string, string> = {}, role = 'owner', entry = grant) {
	const env = { GANNET_ACCESS: JSON.stringify({ [digest]: entry }), GANNET_BILLING_KEY: testKey, GANNET_BILLING: { fetch: reply } };
	const body = new URLSearchParams({ account: account.id, by: user.id, ...fields });
	const request = new Request(url, { method: 'POST', body });
	return { url, request, platform: { env }, locals: { access: { account, user, role, session: ticket + '.' + account.core } } } as never;
}

test('private owner POST signs the exact body, path, caller and account with a new nonce on each retry', async () => {
	const nonces = new Set<string>();
	const reply = async (request: Request) => {
		const body = await request.text();
		const path = new URL(request.url).pathname;
		assert.equal(path, '/system/billing/owner');
		assert.equal(request.method, 'POST');
		assert.equal(request.redirect, 'manual');
		const nonce = request.headers.get('x-gannet-nonce')!;
		nonces.add(nonce);
		assert.equal(request.headers.get('x-gannet-account'), account.core);
		const message = ['gannet-system-v1', 'POST', path, account.core, request.headers.get('x-gannet-time'),
			nonce, createHash('sha256').update(body).digest('hex')].join('\n');
		assert.equal(request.headers.get('x-gannet-signature'), createHmac('sha256', testKey).update(message).digest('hex'));
		assert.deepEqual(JSON.parse(body), {
			by: user.id, generation: '7', expected_revision: 2,
			action: { op: 'checkout', key, purchase: { kind: 'upgrade', tier: 'usd100' }, ...confirmed }
		});
		return Response.json({ ...view, invoices: [{ ...upgrade.invoices[0], key, kind: 'upgrade', state: 'pending',
			due: upgrade.quote.due, grant: '0.000000000000', settled: false }] });
	};
	const fields = { op: 'checkout', kind: 'upgrade', tier: 'usd100', key, revision: '2', ...confirmed };
	for (let i = 0; i < 2; i++) {
		const result = await actions.default(page(reply, fields));
		assert.deepEqual(result, { accepted: 'checkout', key, account: account.id, by: user.id });
	}
	assert.equal(nonces.size, 2);
});

test('a member or a stale tab cannot use an owner command', async () => {
	let calls = 0;
	const send = async () => { calls++; return Response.json(view); };
	const cancel = { op: 'cancel', revision: '2', key };
	for (const entry of [{ ...grant, user: 'other' }, { ...grant, expires: 0 }, { ...grant, accounts: [] }]) {
		assert.deepEqual(await load(page(send, {}, 'owner', entry)), { state: 'unavailable' });
	}
	assert.equal((await outcome(() => load(page(send, {}, 'member')))).status, 404);
	assert.equal((await outcome(() => actions.default(page(send, cancel, 'member')))).status, 404);
	for (const [name, value] of Object.entries({ account: 'different', by: 'different', revision: 'bad', key: '' })) {
		const result = await actions.default(page(send, { ...cancel, [name]: value }));
		assert.ok('status' in result && result.status === 400);
	}
	assert.equal(calls, 0);
});

test('Web forwards only owner settings and exact decimal strings, never fee or grant instructions', async () => {
	let posted: unknown;
	const send = async (request: Request) => { posted = await request.json(); return Response.json(view); };
	const fields = { op: 'configure', revision: '2', key, amount: '15.02', cap: '30.90', grant: '500', fee: '123' };
	await actions.default(page(send, fields));
	assert.deepEqual(posted, { by: user.id, generation: '7', expected_revision: 2,
		action: { op: 'configure', key, amount: '15.020000000000', cap: '30.900000000000' } });
	for (const amount of ['15.001', '-15', '1e3', '1,000', 'NaN']) {
		const result = await actions.default(page(send, { ...fields, amount }));
		assert.ok('status' in result && result.status === 400);
	}
});

test('malformed, incomplete and foreign replies hide balances, invoice IDs and controls', async () => {
	for (const damage of [
		{ account: 'another' }, { contract: 'v0' }, { price_version: 'stale' }, { seats: Number.MAX_SAFE_INTEGER + 1 },
		{ wallet: '9223372.036854775808' }, { held: 0 }, { reload: null }, { invoices: [...view.invoices, ...view.invoices] },
		{ invoices: [{ ...view.invoices[0], state: 'unknown' }] }
	]) {
		const result = await load(page(async () => Response.json({ ...view, ...damage })));
		assert.deepEqual(result, { state: 'unavailable' });
	}
	const reply = await load(page(async () => new Response('private failure', { status: 502 })));
	assert.deepEqual(reply, { state: 'unavailable' });
	const safe = readBilling({ ...view, internal: testKey }, account.core, { op: 'view' });
	assert.equal(JSON.stringify(safe).includes(testKey), false);
});

test('a confirmation missing any quoted amount is refused before it is sent', async () => {
	let calls = 0;
	const send = async () => { calls++; return Response.json(view); };
	for (const name of Object.keys(confirmed)) {
		const { [name as keyof typeof confirmed]: _, ...rest } = confirmed;
		const result = await actions.default(page(send, { op: 'checkout', kind: 'remove_seats', seats: '1', key, revision: '2', ...rest }));
		assert.ok('status' in result && result.status === 400);
		assert.match(result.data.message, /preview it again/);
	}
	assert.equal(calls, 0);
});

test('a credit that fell after the quote asks for a new quote and offers no retry', async () => {
	let sent: unknown;
	const reply = async (request: Request) => {
		sent = await request.json();
		return Response.json({ error: 'billing_conflict' }, { status: 409 });
	};
	const amounts = { expected_due: '0.000000000000', expected_offset: '50.010000000000',
		expected_grant: '0.000000000000', expected_reclaim: '52.520000000000' };
	const result = await actions.default(page(reply, { op: 'checkout', kind: 'remove_seats', seats: '1', key, revision: '2', ...amounts }));
	assert.deepEqual(sent, { by: user.id, generation: '7', expected_revision: 2,
		action: { op: 'checkout', key, purchase: { kind: 'remove_seats', seats: 1 }, ...amounts } });
	assert.ok('status' in result && result.status === 409);
	assert.deepEqual(result.data, { message: 'The quote or account changed. Refresh billing and request a new quote.' });
});

test('one quote binds every amount. An unknown checkout keeps its original reference', async () => {
	const result = await actions.default(page(async () => Response.json(upgrade), { op: 'quote', kind: 'upgrade', tier: 'usd100' }));
	assert.ok('quote' in result && result.quote);
	assert.deepEqual(result.quote, upgrade.quote);
	const unknown = await actions.default(page(async () => { throw new Error(testKey); }, {
		op: 'checkout', kind: 'upgrade', tier: 'usd100', revision: '2', key, ...confirmed
	}));
	assert.ok('status' in unknown && unknown.status === 503 && 'reference' in unknown.data);
	assert.equal(unknown.data.reference, key);
	assert.equal(JSON.stringify(unknown).includes(testKey), false);
});
