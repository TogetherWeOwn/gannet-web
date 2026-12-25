import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { test } from 'node:test';
import type { Attempt } from '../src/lib/billing.ts';
import * as page from '../src/routes/account/billing/+page.server.ts';
import { browser, core, due, id, list, secret, type Fields } from './support/billing-browser.ts';

const topup = ['topup', { amount: '200.00' }] as const;
const purchases = { topup, 'a removed seat': ['remove_seats', { seats: '1' }], 'an added seat': ['add_seats', { seats: '1' }] } as const;
const keys = (orders: unknown) => (orders as { key: string }[]).map((order) => order.key);

// How an owner can end up without a word about a checkout that Core recorded. In the last two, the browser has every answer and its
// cookies, and nobody saw the page: the connection broke behind the headers, the tab was closed, or the page was loaded in advance.
const losses: Record<string, (here: ReturnType<typeof browser>, form: Fields) => Promise<unknown>> = {
	'its cookies are cleared': async ({ held, send }, form) => { await send(form, { fate: 'lost after Core', reads: false }); held.clear(); },
	'its cookie cannot be read': async ({ held, send }, form) => {
		await send(form, { fate: 'lost after Core', reads: false });
		for (const [name, value] of held) held.set(name, value.replace(/expected_grant=[^&]*&/, ''));
	},
	'the answer never arrives': async ({ held, send }, form) => { const before = [...held]; await send(form, { fate: 'lost after Core', reads: false }); held.clear(); for (const [name, value] of before) held.set(name, value); },
	'nobody sees the page that calls it recorded': async ({ send }, form) => { assert.equal((await send(form)).status, 200); },
	'nobody sees the page that settles it': async ({ send }, form) => { await send(form, { fate: 'lost after Core', reads: false }); await send(null); }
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

test('an order that waits for payment stays on the page, also after the owner chose to buy beside it', async () => {
	const here = browser(page), { form } = await here.quote(...topup);
	await losses['its cookies are cleared'](here, form);
	const { page: shown } = await here.send(null);
	assert.deepEqual(keys(shown.unpaid), [form.key]);
	const { form: own } = await here.quote(...topup);
	assert.equal((await here.send({ ...own, another: 'yes' })).status, 200);
	assert.deepEqual(keys((await here.send(null)).page.unpaid), [form.key, own.key]);
});

test('each quote names every earlier order of the kind, whatever the owner chose before', async () => {
	const here = browser(page), bought: string[] = [];
	for (let n = 1; n <= 5; n++) {
		const { form, beside } = await here.quote(...topup);
		assert.deepEqual(beside, bought);
		assert.equal((await here.send({ ...form, another: 'yes' })).status, 200);
		if (n < 5) here.core.pay(form.key);
		bought.push(form.key);
	}
	assert.deepEqual(here.core.state.orders.map((order) => order.key), bought);
	for (let n = 1; n <= 2; n++) {
		const { form: next, beside } = await here.quote(...topup);
		assert.deepEqual(beside, bought);
		await here.send({ ...next, another: 'yes' }, { fate: 'lost before Core' });
		here.core.state.revision++;
		await here.send(null);
	}
});

test('a payment that arrives after the page said that the order waits does not hide the order', async () => {
	const here = browser(page), { form } = await here.quote(...topup);
	assert.equal((await here.send(form)).status, 200);
	here.core.pay(form.key);
	const { form: again, beside } = await here.quote(...topup);
	assert.deepEqual(beside, [form.key]);
	assert.deepEqual([(await here.send(again)).status, here.core.state.orders.length], [409, 1]);
});

for (const [how, lose] of Object.entries({ 'its owner saw that': async () => {}, 'its answer was lost': losses['its cookies are cleared'] })) {
	test(`a declined top-up is named before another one when ${how}, because a late payment still buys it`, async () => {
		const here = browser(page), { state } = here.core, { form: a } = await here.quote(...topup);
		if (how === 'its owner saw that') await here.send(a); else await lose(here, a);
		here.core.decline(a.key);
		assert.equal((await here.send(null)).page.state, 'owner');
		const { form: b, beside } = await here.quote(...topup);
		assert.deepEqual(beside, [a.key]);
		assert.deepEqual([(await here.send(b)).status, state.orders.length], [409, 1]);
		// The owner wants both. Neither that choice nor a payment takes one of them away.
		assert.deepEqual([(await here.send({ ...b, another: 'yes' })).status, state.orders.length], [200, 2]);
		here.core.pay(b.key);
		assert.deepEqual((await here.quote(...topup)).beside, [a.key, b.key]);
		here.core.pay(a.key);
		assert.deepEqual((await here.quote(...topup)).beside, [a.key, b.key]);
	});
}

test('a top-up that is declined after the owner chose to buy beside it is still named', async () => {
	const here = browser(page), { form: a } = await here.quote(...topup);
	await here.send(a);
	const { form: b } = await here.quote(...topup);
	await here.send({ ...b, another: 'yes' });
	here.core.pay(b.key);
	here.core.decline(a.key);
	assert.deepEqual((await here.quote(...topup)).beside, [a.key, b.key]);
});

test('a retry on a page that could not read billing is still the same checkout after another tab has settled it', async () => {
	const here = browser(page), { form } = await here.quote(...topup), { page: left } = await here.send(form, { fate: 'lost after Core', reads: false });
	assert.deepEqual([left.state, (left.retry as Attempt).action.key], ['unavailable', form.key]);
	assert.deepEqual((await here.send(null)).page.settled, { key: form.key, recorded: true });
	const again = { ...form, [list]: '', seal: (left.seals as Fields)[form.key] };
	assert.deepEqual([(await here.send(again)).status, here.core.state.orders.length], [200, 1]);
	// That page names no orders, so its form cannot buy anything else.
	for (const change of [{ amount: '50.000000000000' }, { revision: '3' }] as Fields[]) assert.deepEqual([(await here.send({ ...again, key: id(9), ...change })).status, here.core.state.orders.length], [409, 1]);
});

test('what became of a checkout stays on the page until the owner sends a form from it', async () => {
	for (const recorded of [true, false]) {
		const here = browser(page), { form } = await here.quote(...topup), settled = { key: form.key, recorded };
		await here.send(form, { fate: recorded ? 'lost after Core' : 'lost before Core', reads: false });
		if (!recorded) here.core.state.revision++;
		// A page loaded in advance, a second tab, a return to the window.
		for (let n = 1; n <= 3; n++) assert.deepEqual((await here.send(null)).page.settled, settled);
		const { beside } = await here.quote(...topup);
		assert.deepEqual([beside, (await here.send(null)).page.settled], [recorded ? [form.key] : [], null]);
	}
});

test('what became of a checkout is shown to its own owner, and not to another one in the same browser', async () => {
	const shared = core(), one = browser(page, shared), two = browser(page, shared, { user: 'owner-two' }), { form } = await one.quote(...topup);
	await one.send(form, { fate: 'lost after Core', reads: false });
	await one.send(null);
	for (const [name, value] of one.held) two.held.set(name, value);
	assert.equal((await two.send(null)).page.settled, null);
	assert.deepEqual((await one.send(null)).page.settled, { key: form.key, recorded: true });
});

test('what an earlier build noted about an order counts for nothing, because it noted answers or ticks for another purchase', async () => {
	const mark = (prefix: string, key: string) => createHash('sha256').update(prefix + 'owner-one\n' + key).digest('hex').slice(0, 10);
	const here = browser(page), { form } = await here.quote(...topup);
	await losses['its cookies are cleared'](here, form);
	here.core.pay(form.key);
	const { form: next } = await here.quote(...topup);
	await here.send({ ...next, another: 'yes' });
	here.core.pay(next.key);
	// The last one kept the checkout that had the box with each order that the box was about.
	for (const noted of [mark('', form.key), mark('chosen\n', form.key), mark('beside\n', next.key) + mark('beside\n', form.key)]) for (const times of [1, 2]) {
		here.held.set('gannet_orders_team-one', noted.repeat(times));
		assert.deepEqual((await here.quote(...topup)).beside, [form.key, next.key]);
	}
});

test('two tabs that hold a quote buy once, and the second one learns of the first order', async () => {
	const here = browser(page), { form: a } = await here.quote(...topup), { form: b } = await here.quote(...topup);
	await here.send(a);
	here.core.pay(a.key);
	assert.deepEqual([(await here.send(b)).status, here.core.state.orders.length], [409, 1]);
	assert.deepEqual((await here.quote(...topup)).beside, [a.key]);
});

// Earlier builds could have left the first order out of the quote of an open checkout. The last two signed `asked=all` and `asked=yes`, the ones before
// them signed a checkout without that field, and the first ones signed nothing.
const bare = (value: string) => value.replace(/&asked=every|&proof=.*/g, '');
const signed = (text: string) => text + '&proof=' + createHmac('sha256', secret).update('gannet-web-checkout-v1\n' + text).digest('base64url');
const left: Record<string, (value: string) => string> = {
	'with a proof that it asked': (value) => signed(bare(value) + '&asked=all'),
	'with an older proof that it asked': (value) => signed(bare(value) + '&asked=yes'),
	'with a proof': (value) => signed(bare(value)),
	'without a proof': bare
};
for (const [how, older] of Object.entries(left)) test(`a checkout that an earlier build left ${how} is compared with the orders of the account before it is sent again`, async () => {
	const here = browser(page), { state } = here.core, { form: first } = await here.quote(...topup);
	await here.send(first);
	here.core.pay(first.key);
	const { form: other } = await here.quote('topup', { amount: '50.00' });
	await here.send({ ...other, another: 'yes' });
	const { form } = await here.quote(...topup);
	await here.send({ ...form, another: 'yes' }, { fate: 'lost before Core' });
	for (const [name, value] of here.held) if (name.startsWith('gannet_checkout_')) here.held.set(name, older(value));
	const { page: { retry, beside } } = await here.send(null);
	assert.deepEqual([(retry as { action: { key: string } }).action.key, keys(beside)], [form.key, [first.key, other.key]]);
	// Without a reading there is nothing to compare it with, so what that page has does not pass for a list.
	const { page: blind } = await here.send(null, { reads: false });
	assert.equal(blind.unchecked, true);
	assert.deepEqual([(await here.send({ ...form, [list]: '', seal: (blind.seals as Fields)[form.key] ?? '', another: 'yes' })).status, state.orders.length], [409, 2]);
	assert.deepEqual([(await here.send(form)).status, state.orders.length], [409, 2]);
	assert.deepEqual([(await here.send({ ...form, another: 'yes' })).status, state.orders.length], [200, 3]);
});

test('reloads, refunded orders and seats whose payment failed are not shown as earlier purchases', async () => {
	const here = browser(page), { state } = here.core;
	for (const [n, [kind, was]] of [['reload', 'pending'], ['renew', 'pending'], ['reload', 'paid'], ['reload', 'failed'], ['topup', 'refunded'], ['add_seats', 'failed']].entries()) {
		state.orders.push({ key: id(50 + n), kind, state: was, due });
	}
	assert.deepEqual((await here.quote(...topup)).beside, []);
	assert.deepEqual((await here.quote(...purchases['an added seat'])).beside, []);
	assert.deepEqual((await here.send(null)).page.unpaid, []);
});

test('the tick of one owner says nothing for another one', async () => {
	const shared = core(), one = browser(page, shared), { form } = await one.quote(...topup);
	await one.send(form);
	shared.pay(form.key);
	const { form: next } = await one.quote(...topup), two = browser(page, shared, { user: 'owner-two' }, one.held);
	assert.deepEqual([(await two.send({ ...next, another: 'yes' })).status, shared.state.orders.length], [409, 1]);
	assert.deepEqual((await two.quote(...topup)).beside, [form.key]);
	assert.deepEqual([(await one.send({ ...next, another: 'yes' })).status, shared.state.orders.length], [200, 2]);
});

test('a confirmation from a page of an earlier build is not sent, whatever orders that page named', async () => {
	const here = browser(page), { form: first } = await here.quote(...topup);
	await here.send(first);
	here.core.pay(first.key);
	const { form } = await here.quote(...topup), older = Object.fromEntries(Object.entries(form).filter(([name]) => name !== list && name !== 'seal'));
	for (const said of [{}, { shown: '' }, { shown: first.key, another: 'yes' }, { beside: '' }, { beside: first.key, another: 'yes' }, { named: '' }, { named: first.key, another: 'yes' }, { earlier: '' }, { earlier: first.key, another: 'yes' }]) {
		const { status, sent, data } = await here.send({ ...older, ...said } as Fields);
		assert.deepEqual([status, sent, data.reference], [409, [], form.key]);
	}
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
