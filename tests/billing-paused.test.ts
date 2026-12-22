import './support/paused-build.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac } from 'node:crypto';
import { browser, core, due, id, sealed, secret, type Fields } from './support/billing-browser.ts';

const zero = '0.000000000000';
const paused = await import('../src/routes/account/billing/+page.server.ts');
// The selling build of the same source, beside it. The build constant is read when a module is loaded.
(globalThis as { __GANNET_PURCHASES_PAUSED__?: boolean }).__GANNET_PURCHASES_PAUSED__ = false;
const selling = await import('./support/selling-build.ts');

const buy = (n: number, revision = '2', shown = ''): Fields => sealed({ op: 'checkout', key: id(n), revision, kind: 'topup', amount: due,
	expected_due: due, expected_offset: zero, expected_grant: '204.000000000000', expected_reclaim: zero, shown });
const shown = ({ key, revision, kind, amount, op, shown: _, seal: __, ...expected }: Fields) => ({ action: { op, key, purchase: { kind, amount }, ...expected }, revision: Number(revision) });
const refusedHere: Record<string, Fields> = {
	'a quote': { op: 'quote', kind: 'topup', amount: '200.00' },
	'a checkout': buy(7),
	'a downgrade': { op: 'downgrade', key: id(7), revision: '2', tier: 'usd20' },
	'a reload amount': { op: 'configure', key: id(7), revision: '2', amount: '10.00', cap: '50.00' }
};
// One browser and one Core, served by one build and then by the other.
function owner(key: string | undefined = secret) {
	const here = core(), sells = browser(selling, here, { key }), pauses = browser(paused, here, { key }, sells.held);
	return { ...pauses, state: here.state, sells };
}

test('a paused build sends no new purchase or plan change', async () => {
	for (const [name, fields] of Object.entries(refusedHere)) {
		const { state, held, send } = owner(), { status, data, sent, page } = await send(fields);
		assert.deepEqual([status, sent, page.paused, state.revision, held.size], [409, [], true, 2, 0], name);
		assert.match(String(data.message), /^New purchases and plan changes are paused/, name);
		// The selling build may still work on an earlier copy of it, so the page does not say that it was never sent.
		assert.doesNotMatch(String(data.message), /not sent/, name);
		assert.equal(data.reference, fields.op === 'checkout' ? fields.key : null, name);
	}
});

test('a paused build offers the checkouts that the selling build left, and records each once', async () => {
	const { state, sells, send } = owner(), a = buy(1);
	await sells.send(a, { fate: 'lost before Core' });
	assert.deepEqual((await send(null)).page.retry, shown(a));
	assert.deepEqual((await send(null, { reads: false })).page.retry, shown(a));
	for (const fields of [...Object.values(refusedHere), { ...a, amount: '10000.000000000000' }]) {
		const { status, data, sent, page } = await send(fields);
		assert.deepEqual([status, sent, data.reference, page.retry], [409, [], a.key, shown(a)]);
	}
	const lost = await send(a, { fate: 'lost before Core' });
	assert.deepEqual([lost.status, lost.sent.length, lost.page.retry], [503, 1, shown(a)]);
	const recorded = await send(a);
	assert.deepEqual([recorded.status, recorded.sent, recorded.page.settled], [200, lost.sent, { key: a.key, recorded: true }]);
	// The same form from an older tab is another purchase now, and is refused without being sent.
	assert.deepEqual([(await send(a)).sent, state.orders.length], [[], 1]);
});

test('a paused build sends both stops, also beside an open checkout', async () => {
	for (const open of [false, true]) for (const op of ['cancel', 'disable']) {
		const { state, sells, send } = owner(), a = buy(1);
		if (open) await sells.send(a, { fate: 'lost before Core' });
		const { status, sent, page } = await send({ op, key: id(9), revision: '2' });
		assert.deepEqual([status, sent.length, op === 'cancel' ? state.cancel : !state.reload], [200, 1, true]);
		assert.deepEqual([page.settled, page.retry, state.orders], [open ? { key: a.key, recorded: false } : null, null, []]);
	}
});

test('a page of the paused build that nobody saw does not hide the order from the selling build', async () => {
	for (const how of ['the answer to the retry', 'the reading that settles it']) {
		const { state, sells, send } = owner(), a = buy(1);
		await sells.send(a, { fate: how === 'the answer to the retry' ? 'lost before Core' : 'lost after Core', reads: false });
		assert.equal((await send(how === 'the answer to the retry' ? a : null)).status, 200, how);
		sells.core.pay(a.key);
		const { form, beside } = await sells.quote('topup', { amount: '200.00' });
		assert.deepEqual([beside, (await sells.send(form)).status, state.orders.length], [[a.key], 409, 1], how);
	}
});

// The browser of the owner is not evidence by itself. Only the selling build can say that it sent a checkout.
const written = (fields: Fields, extra: Fields = {}) => new URLSearchParams({ account: 'team-one', by: 'owner-one', ...fields, ...extra }).toString();
const forgeries: Record<string, (left: string) => string> = {
	'written by hand': () => written(buy(1)),
	'with a made-up proof': () => written(buy(1), { proof: 'A'.repeat(43) }),
	'with an empty proof': () => written(buy(1), { proof: '' }),
	'with another amount': (left) => left.replace('amount=200', 'amount=900'),
	'with another revision': (left) => left.replace('revision=1', 'revision=2'),
	'with the proof of another checkout': (left) => written(buy(1), { proof: new URLSearchParams(left).get('proof') ?? '' })
};
for (const [name, forge] of Object.entries(forgeries)) test(`a paused build does not send a checkout ${name}`, async () => {
	const { state, held, sells, send } = owner();
	state.revision = 1;
	await sells.send(buy(2, '1'), { fate: 'lost before Core' });
	const [[cookie, left]] = held;
	state.revision = 2;
	held.clear();
	held.set(cookie, forge(left));
	const fields = Object.fromEntries(new URLSearchParams(forge(left))), { page } = await send(null);
	assert.equal(page.retry, null);
	const { status, sent } = await send(fields);
	assert.deepEqual([status, sent, state.orders], [409, [], []]);
	// Both stops still work beside it.
	assert.equal((await send({ op: 'disable', key: id(9), revision: '2' })).status, 200);
});

test('a paused build keeps a checkout that it cannot verify, and the selling build offers it again', async () => {
	const { state, held, send, sells } = owner(), a = buy(1);
	held.set('gannet_checkout_team-one+1-x', written(a));
	const { page } = await send(null);
	assert.deepEqual([page.retry, page.unverified], [null, [shown(a)]]);
	const { data } = await send({ ...refusedHere['a quote'] });
	assert.equal(data.reference, a.key);
	assert.deepEqual((await sells.send(null)).page.retry, shown(a));
	assert.equal((await sells.send(a, { fate: 'lost before Core' })).status, 503);
	// Now the selling build has sent it, so the paused build does too.
	assert.deepEqual((await send(null)).page.retry, shown(a));
	assert.equal((await send(a)).status, 200);
	assert.equal(state.orders.length, 1);
});

test('a paused build sends a checkout of the build before this one, and first names an order that its quote could have left out', async () => {
	for (const had of [false, true]) {
		const { state, held, sells, send } = owner(), a = buy(1, had ? '4' : '2');
		if (had) {
			const { form } = await sells.quote('topup', { amount: '200.00' });
			await sells.send(form);
			sells.core.pay(form.key);
		}
		const text = written(a, { shown: '' });
		held.set('gannet_checkout_team-one+1-x', text + '&proof=' + createHmac('sha256', secret).update('gannet-web-checkout-v1\n' + text).digest('base64url'));
		const { page } = await send(null), beside = (page.beside as { key: string }[]).map(({ key }) => key);
		assert.deepEqual([page.retry, beside], [shown(a), had ? [state.orders[0].key] : []]);
		assert.equal((await send(null, { reads: false })).page.unchecked, true);
		const form: Fields = { ...a, shown: beside.join(), seal: (page.seals as Fields)[a.key] };
		if (had) assert.deepEqual([(await send(form)).status, state.orders.length], [409, 1]);
		assert.deepEqual([(await send({ ...form, ...(had && { another: 'yes' }) })).status, state.orders.length], [200, had ? 2 : 1]);
	}
});

test('a paused build settles a recorded checkout by reading, with and without a proof', async () => {
	for (const proof of [true, false]) {
		const { held, send, sells } = owner(), a = buy(1);
		await sells.send(a, { fate: 'lost after Core', reads: false });
		if (!proof) for (const [name] of held) held.set(name, written(a));
		assert.deepEqual((await send(null)).page.settled, { key: a.key, recorded: true });
		assert.equal((await send(null)).page.retry, null);
	}
});

test('without a key, or with another one, nothing is verified', async () => {
	const a = buy(1), here = core(), sells = browser(selling, here);
	await sells.send(a, { fate: 'lost before Core' });
	const rotated = browser(paused, here, { key: 'another-synthetic-billing-test-vector' }, sells.held);
	const { page } = await rotated.send(null);
	assert.deepEqual([page.retry, page.unverified], [null, [shown(a)]]);
	assert.deepEqual([(await rotated.send(a)).status, here.state.orders], [409, []]);
});

test('an earlier build reads what this one saved', async () => {
	const { held, sells } = owner(), a = buy(1);
	await sells.send(a, { fate: 'lost before Core' });
	const [[name, value]] = held, fields = new URLSearchParams(value);
	assert.match(name, /^gannet_checkout_team-one\+\d+-/);
	for (const [field, was] of Object.entries({ account: 'team-one', by: 'owner-one', ...a })) if (field !== 'shown' && field !== 'seal') assert.deepEqual(fields.getAll(field), [was]);
});
