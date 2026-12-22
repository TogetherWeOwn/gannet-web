import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as page from '../src/routes/account/billing/+page.server.ts';
import { browser, core, due, id, type Fields } from './support/billing-browser.ts';

const topup = ['topup', { amount: '200.00' }] as const;
const purchases = { topup, 'a removed seat': ['remove_seats', { seats: '1' }], 'an added seat': ['add_seats', { seats: '1' }] } as const;
const keys = (orders: unknown) => (orders as { key: string }[]).map((order) => order.key);

// How a browser can end up without a word about a checkout that Core recorded.
const losses: Record<string, (here: ReturnType<typeof browser>, form: Fields) => Promise<unknown>> = {
	'its cookies are cleared': async ({ held, send }, form) => { await send(form, { fate: 'lost after Core', reads: false }); held.clear(); },
	'its cookie cannot be read': async ({ held, send }, form) => {
		await send(form, { fate: 'lost after Core', reads: false });
		for (const [name, value] of held) held.set(name, value.replace(/expected_grant=[^&]*&/, ''));
	},
	'the answer never arrives': async ({ held, send }, form) => { const before = [...held]; await send(form, { fate: 'lost after Core', reads: false }); held.clear(); for (const [name, value] of before) held.set(name, value); }
};

for (const [what, [kind, more]] of Object.entries(purchases)) for (const [how, lose] of Object.entries(losses)) for (const paid of [false, true]) {
	test(`${what} that Core recorded${paid ? ' and that was paid since' : ''} is shown before another one, when ${how}`, async () => {
		const here = browser(page), { form: a } = await here.quote(kind, more);
		await lose(here, a);
		assert.deepEqual(here.core.state.orders.map((order) => order.key), [a.key]);
		if (paid) here.core.pay(a.key);
		// The owner previews the same purchase again. The page names the order that is there, and a plain confirmation buys nothing.
		const { form: b, beside } = await here.quote(kind, more);
		assert.deepEqual(beside, [a.key]);
		const refused = await here.send(b);
		assert.deepEqual([refused.status, refused.sent, refused.data.reference], [409, [], a.key]);
		assert.equal(here.core.state.orders.length, 1);
		// The owner says that this is another purchase.
		const bought = await here.send({ ...b, another: 'yes' });
		assert.deepEqual([bought.status, here.core.state.orders.map((order) => order.key)], [200, [a.key, b.key]]);
	});
}

test('an order that waits for payment and that this browser was never told about is named on the page', async () => {
	const here = browser(page), { form } = await here.quote(...topup);
	await losses['its cookies are cleared'](here, form);
	const { page: shown } = await here.send(null);
	assert.deepEqual(keys(shown.untold), [form.key]);
	const told = browser(page, here.core), { form: own } = await told.quote(...topup);
	assert.equal((await told.send({ ...own, another: 'yes' })).status, 200);
	assert.deepEqual(keys((await told.send(null)).page.untold), []);
});

test('a second purchase after a clear answer needs no other step', async () => {
	const here = browser(page);
	for (let n = 1; n <= 3; n++) {
		const { form, beside } = await here.quote(...topup);
		assert.deepEqual(beside, []);
		assert.equal((await here.send(form)).status, 200);
		here.core.pay(form.key);
	}
	assert.equal(here.core.state.orders.length, 3);
	// Beside an order that still waits for payment, it does.
	const { form } = await here.quote(...topup);
	await here.send(form);
	assert.deepEqual((await here.quote(...topup)).beside, [form.key]);
});

test('a checkout that a later reading settled is not shown before another one', async () => {
	const here = browser(page), { form } = await here.quote(...topup);
	await here.send(form, { fate: 'lost after Core', reads: false });
	assert.deepEqual((await here.send(null)).page.settled, { key: form.key, recorded: true });
	here.core.pay(form.key);
	assert.deepEqual((await here.quote(...topup)).beside, []);
});

test('a checkout that an earlier build left is compared with the orders of the account before it is sent again', async () => {
	const here = browser(page), { state } = here.core, { form: first } = await here.quote(...topup);
	await here.send(first);
	here.core.pay(first.key);
	const { form } = await here.quote(...topup);
	await here.send(form, { fate: 'lost before Core' });
	// An earlier build made no proof, and kept no list of what it told the owner.
	for (const [name, value] of here.held) if (name.startsWith('gannet_orders_')) here.held.delete(name); else here.held.set(name, value.replace(/&proof=.*/, ''));
	const { page: { retry, beside } } = await here.send(null);
	assert.deepEqual([(retry as { action: { key: string } }).action.key, keys(beside)], [form.key, [first.key]]);
	// Without a reading there is nothing to compare it with.
	assert.equal((await here.send(null, { reads: false })).page.unchecked, true);
	const retried = { ...form, beside: first.key };
	assert.deepEqual([(await here.send(retried)).status, state.orders.length], [409, 1]);
	assert.deepEqual([(await here.send({ ...retried, another: 'yes' })).status, state.orders.length], [200, 2]);
});

test('reloads and orders that failed or were refunded are not shown as earlier purchases', async () => {
	const here = browser(page), { state } = here.core;
	for (const [n, [kind, was]] of [['reload', 'pending'], ['renew', 'pending'], ['reload', 'paid'], ['topup', 'failed'], ['topup', 'refunded'], ['add_seats', 'paid']].entries()) {
		state.orders.push({ key: id(50 + n), kind, state: was, due });
	}
	assert.deepEqual((await here.quote(...topup)).beside, []);
	assert.deepEqual((await here.send(null)).page.untold, []);
});

test('what one owner was told says nothing to another one in the same browser', async () => {
	const shared = core(), one = browser(page, shared), { form } = await one.quote(...topup);
	await one.send(form);
	shared.pay(form.key);
	const two = browser(page, shared, { user: 'owner-two' });
	for (const [name, value] of one.held) two.held.set(name, value);
	assert.deepEqual((await one.quote(...topup)).beside, []);
	assert.deepEqual((await two.quote(...topup)).beside, [form.key]);
});

test('a confirmation from a page of an earlier build is not sent', async () => {
	const here = browser(page), { form: { beside, ...older } } = await here.quote(...topup);
	const { status, sent, data } = await here.send(older);
	assert.deepEqual([beside, status, sent, data.reference], ['', 409, [], older.key]);
});

test('no message says that a change was not sent, because an earlier copy of it can still be on its way', async () => {
	const here = browser(page), { form } = await here.quote(...topup), { form: other } = await here.quote(...topup);
	await here.send(form, { fate: 'lost before Core' });
	for (const fields of [other, { op: 'configure', key: id(8), revision: '2', amount: '10', cap: '50' }, { op: 'downgrade', key: id(8), revision: '2', tier: 'usd20' }]) {
		const { status, sent, data } = await here.send(fields as Fields);
		assert.deepEqual([status, sent], [409, []]);
		assert.doesNotMatch(String(data.message), /not sent|nothing was/i);
		assert.match(String(data.message), /earlier copy/i);
	}
});

test('a setting without an answer is unknown, and the owner is sent to the setting and not to an invoice', async () => {
	for (const fields of [{ op: 'configure', key: id(8), revision: '2', amount: '10', cap: '50' }, { op: 'downgrade', key: id(8), revision: '2', tier: 'usd20' }] as Fields[]) {
		const { status, data } = await browser(page).send(fields, { fate: 'lost after Core' });
		assert.deepEqual([status, data.reference], [503, null]);
		assert.match(String(data.message), /check the setting/);
	}
});

test('an unreadable checkout is mentioned, and one of another owner is not', async () => {
	const here = browser(page), { form } = await here.quote(...topup);
	await here.send(form, { fate: 'lost before Core' });
	const [[name, value]] = here.held;
	for (const [text, unreadable] of [[value, undefined], ['', true], ['x', true], [value.replace(/key=[^&]*/, 'key=x'), true], [value.replace('owner-one', 'owner-two'), undefined]] as const) {
		here.held.set(name, text);
		for (const reads of [true, false]) assert.equal((await here.send(null, { reads })).page.unreadable, unreadable, text.slice(0, 40));
	}
});
