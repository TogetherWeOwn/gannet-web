import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { makeOwner } from './support/billing-owner.ts';
import view from './support/billing.json' with { type: 'json' };

const account = view.account;
const by = 'owner';
const ticket = randomBytes(32).toString('hex');
const digest = createHash('sha256').update(ticket).digest('hex');
const session = ticket + '.' + account;
const zero = '0.000000000000';

test('the private integration routes owner billing to the membership gateway', () => {
	const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
	const { services, workers_dev, preview_urls } = config.env.integration;
	const targets = new Map<string, string>();
	for (const { binding, service } of services) targets.set(binding, service);
	assert.deepEqual([workers_dev, preview_urls], [false, false]);
	assert.equal(targets.get('GATEWAY'), 'gannet-gateway-integration');
	assert.equal(targets.get('GANNET_BILLING'), targets.get('GATEWAY'));
});

function owner(fetch: (request: Request) => Promise<Response>, selected = session) {
	const grant = { user: by, expires: Date.now() + 60_000, accounts: [{ id: account, generation: '0' }] };
	const env = {
		GANNET_BILLING: { fetch }, GANNET_BILLING_KEY: randomBytes(32).toString('hex'),
		GANNET_ACCESS: JSON.stringify({ [digest]: grant })
	};
	return makeOwner({ env, session: selected, account, by });
}

test('the paired driver uses the owner form, binds the quote and retries one reference after an unknown result', async () => {
	const amount = '200.000000000000';
	const purchase = { kind: 'topup' as const, amount };
	const quote = { bill: amount, due: amount, grant: '204.000000000000', offset: zero, reclaim: zero };
	const key = crypto.randomUUID();
	const checkout = {
		op: 'checkout' as const, purchase, key, expected_due: quote.due, expected_offset: quote.offset,
		expected_grant: quote.grant, expected_reclaim: quote.reclaim
	};
	const requests: unknown[] = [];
	const nonces = new Set<string>();
	const run = owner(async request => {
		nonces.add(request.headers.get('x-gannet-nonce')!);
		requests.push(await request.json());
		if (requests.length === 1) return Response.json({ ...view, quote });
		if (requests.length === 2) throw new Error('Dropped acknowledgement');
		return Response.json({
			...view, quote: null, stock: { ...view.stock, revision: 3 },
			invoices: [{ key, kind: 'topup', state: 'pending', due: amount, grant: zero, refund: zero, settled: false }]
		});
	});
	assert.deepEqual(await run({ op: 'quote', purchase }), { quote, revision: 2 });
	await assert.rejects(run(checkout, 2), /503/);
	assert.deepEqual(await run(checkout, 2), { accepted: 'checkout', key });
	const snapshot = await run({ op: 'view' });
	assert.ok('invoices' in snapshot && snapshot.invoices);
	assert.deepEqual(snapshot.invoices.map(i => [i.key, i.state, i.grant]), [[key, 'pending', zero]]);
	assert.equal(snapshot.wallet, view.wallet);
	const caller = { by, generation: '0' };
	const attempt = { ...caller, action: checkout, expected_revision: 2 };
	assert.deepEqual(requests, [
		{ ...caller, action: { op: 'quote', purchase } }, attempt, attempt, { ...caller, action: { op: 'view' } }
	]);
	assert.equal(nonces.size, 4);
});

test('the paired driver rejects a mismatched session and malformed credit before showing a balance', async () => {
	let reads = 0;
	const send = async () => {
		reads++;
		return Response.json({ ...view, quote: null, monthly: '0.5' });
	};
	await assert.rejects(owner(send, session + '.other')({ op: 'view' }), /unavailable/);
	assert.equal(reads, 0);
	await assert.rejects(owner(send)({ op: 'view' }), /unavailable/);
	assert.equal(reads, 1);
});

test('the paired subscription form keeps the selected tier and exact seat count', async () => {
	const purchase = { kind: 'subscribe' as const, tier: 'usd100' as const, seats: 1 };
	const quote = { bill: '100.000000000000', due: '100.000000000000', grant: '105.000000000000', offset: zero, reclaim: zero };
	const requests: unknown[] = [];
	const run = owner(async request => {
		requests.push(await request.json());
		return Response.json({ ...view, tier: null, monthly: zero, seats: 0, invoices: [], quote });
	});
	assert.deepEqual(await run({ op: 'quote', purchase }), { quote, revision: 2 });
	assert.deepEqual(requests, [{ by, generation: '0', action: { op: 'quote', purchase } }]);
});
