import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as page from '../src/routes/account/billing/+page.server.ts';
import type { Attempt } from '../src/lib/billing.ts';
import { list } from './support/billing-browser.ts';
import { histories, start, steps, type End, type What } from './support/billing-buyer.ts';

// Each case is written as what an owner decides and what happens to the account. The orders that it should give follow from the decisions alone.
const directions: [What, What][] = [['topup', 'seat'], ['seat', 'topup']];

for (const [first, other] of directions) for (const end of ['answered', 'moved', 'lost before Core', 'lost after Core', 'gone'] as End[]) {
	test(`a tick for a ${other} ${end === 'moved' ? 'that Core refused' : `whose request was ${end}`} says nothing about another ${first}`, async () => {
		const { here, core, orders, tries, judge } = start(page);
		// The owner saw no result of the first purchase. It waits for payment, so the quote for the other kind names it, and the owner wants that one besides.
		assert.equal((await tries(first, 'the same')).bought, 1);
		const [{ key }] = orders, beside = await tries(other, 'another', end);
		assert.deepEqual([beside.asked, beside.bought], [[key], end === 'moved' || end === 'lost before Core' ? 0 : 1]);
		for (const order of orders) if (order.state === 'pending') core.pay(order.key);
		await here.send(null);
		// The owner tries the first purchase again.
		const again = await tries(first, 'the same');
		assert.deepEqual([again.asked, again.status, again.bought], [[key], 409, 0]);
		// Now the owner decides on one more, and gets one more.
		const more = await tries(first, 'another');
		assert.deepEqual([more.asked, more.bought], [[key], 1]);
		assert.equal((await tries(first, 'the same')).bought, 0);
		assert.deepEqual(judge(), []);
	});
}

for (const what of ['topup', 'seat'] as What[]) for (const end of ['moved', 'lost before Core'] as End[]) {
	test(`a tick for another ${what} that Core did not record is asked for again`, async () => {
		const { here, core, orders, tries, judge } = start(page);
		await tries(what, 'the same');
		const [{ key }] = orders, second = await tries(what, 'another', end);
		assert.deepEqual([second.asked, second.bought], [[key], 0]);
		if (end === 'lost before Core') core.pay(key);
		await here.send(null);
		assert.deepEqual(await tries(what, 'the same'), { asked: [key], status: 409, bought: 0 });
		assert.deepEqual(await tries(what, 'another'), { asked: [key], status: 200, bought: 1 });
		assert.equal((await tries(what, 'the same')).bought, 0);
		assert.deepEqual([orders.length, judge()], [2, []]);
	});
}

// The other purchase is a top-up as well, so its order is the last one of the kind. The page has to name the order of the same amount too.
const amounts: [What, What][] = [['topup', 'small'], ['small', 'topup']], written = { topup: '$200 top-up', small: '$50 top-up', seat: 'seat' };

for (const [first, other] of amounts) for (const end of ['answered', 'moved', 'lost before Core', 'lost after Core', 'gone'] as End[]) {
	test(`a tick for a ${written[other]} ${end === 'moved' ? 'that Core refused' : `whose request was ${end}`} does not hide a lost ${written[first]}`, async () => {
		const { here, core, orders, tries, judge } = start(page);
		assert.equal((await tries(first, 'the same', 'gone')).bought, 1);
		const [{ key }] = orders, between = await tries(other, 'another', end), kept = end !== 'moved' && end !== 'lost before Core';
		assert.deepEqual([between.asked, between.bought], [[key], kept ? 1 : 0]);
		for (const order of orders) if (order.state === 'pending') core.pay(order.key);
		await here.send(null);
		// The owner forgot the first purchase and tries it again.
		const live = orders.map((order) => order.key);
		assert.deepEqual(await tries(first, 'the same'), { asked: live, status: 409, bought: 0 });
		assert.equal(orders.length, kept ? 2 : 1);
		// Now the owner decides on one more, and gets one more.
		assert.deepEqual(await tries(first, 'another'), { asked: live, status: 200, bought: 1 });
		assert.equal((await tries(first, 'the same')).bought, 0);
		assert.deepEqual([orders.length, judge()], [live.length + 1, []]);
	});
}

const usd = (dollars: string) => ['topup', { amount: dollars }] as const;

test('a lost and paid top-up is named with its amount, state and reference after a top-up of another amount, however the amount is typed', async () => {
	for (const amount of ['200', '200.0', '200.00']) {
		const { here, core, orders } = start(page), { form: lost } = await here.quote(...usd('200.00')), before = [...here.held];
		await here.send(lost);
		here.held.clear();
		for (const [name, value] of before) here.held.set(name, value);
		core.pay(lost.key);
		const { form: small } = await here.quote(...usd('50'));
		assert.equal((await here.send({ ...small, another: 'yes' })).status, 200);
		core.pay(small.key);
		const { data } = await here.send({ op: 'quote', kind: 'topup', amount });
		assert.deepEqual(data.beside, [
			{ key: lost.key, kind: 'topup', state: 'paid', due: '200.000000000000' }, { key: small.key, kind: 'topup', state: 'paid', due: '50.000000000000' }
		]);
		// Without a tick nothing goes to Core. With one there is one order more, also when the same form is sent again.
		const { form } = await here.quote(...usd(amount)), plain = await here.send(form);
		assert.deepEqual([plain.status, plain.sent, plain.data.reference, orders.length], [409, [], lost.key, 2]);
		for (let n = 1; n <= 2; n++) assert.deepEqual([(await here.send({ ...form, another: 'yes' })).status, orders.length], [200, 3]);
	}
});

test('each quote names the last top-up of its amount and the last one of all, whatever was bought in between', async () => {
	const { here, core } = start(page), last = new Map<string, string>();
	let newest: string | undefined;
	for (const amount of ['200.00', '50.00', '200.01', '50.00', '10000.00', '200.00', '200.01', '200.00', '50.00', '50.00']) {
		const { form, beside } = await here.quote(...usd(amount));
		assert.deepEqual(beside, [...new Set([last.get(amount), newest])].filter((key) => key !== undefined), amount);
		assert.equal((await here.send({ ...form, another: 'yes' })).status, 200);
		core.pay(form.key);
		last.set(amount, newest = form.key);
	}
});

test('a top-up between two of one amount hides neither a refund, a decline nor a late payment', async () => {
	const { here, core, orders, tries, judge } = start(page), named = async () => (await here.quote(...usd('200'))).beside;
	await tries('topup', 'the same', 'gone');
	await tries('small', 'another');
	const [first, small] = orders;
	core.pay(small.key);
	// The first order still waits for payment, then it fails, and then its payment comes late.
	assert.deepEqual(await named(), [first.key, small.key]);
	core.decline(first.key);
	assert.deepEqual((await here.send({ op: 'quote', kind: 'topup', amount: '200' })).data.beside, [first, small].map(({ key, kind, due }, n) => ({ key, kind, due, state: n ? 'paid' : 'failed' })));
	await tries('topup', 'another');
	const repeat = orders[2];
	core.pay(repeat.key);
	assert.deepEqual(await named(), [repeat.key]);
	core.pay(first.key);
	assert.deepEqual(await named(), [first.key, repeat.key]);
	// The tick for the repeat goes with it, and a refunded order is no purchase to repeat.
	core.refund(repeat.key);
	assert.deepEqual(await named(), [first.key, small.key]);
	core.refund(first.key);
	assert.deepEqual([await named(), judge()], [[small.key], []]);
});

test('a tick on a quote that another tab has overtaken buys nothing, and the next quote names both orders', async () => {
	for (const late of [false, true]) {
		const { here, core, orders, tries } = start(page);
		await tries('topup', 'the same', 'gone');
		core.pay(orders[0].key);
		const large = await here.quote(...usd('200')), small = await here.quote(...usd('50')), before = [...here.held];
		assert.equal((await here.send({ ...small.form, another: 'yes' })).status, 200);
		core.pay(small.form.key);
		if (late) { here.held.clear(); for (const [name, value] of before) here.held.set(name, value); }
		assert.deepEqual([(await here.send({ ...large.form, another: 'yes' })).status, orders.length], [409, 2]);
		assert.deepEqual((await here.quote(...usd('200'))).beside, [orders[0].key, small.form.key]);
	}
});

test('an order that waits for payment stays on the page after a tick for something else', async () => {
	const { here, orders, tries } = start(page);
	await tries('topup', 'the same');
	await tries('seat', 'another');
	assert.deepEqual(((await here.send(null)).page.unpaid as { key: string }[]).map(({ key }) => key), orders.map(({ key }) => key));
});

test('an order that waits for payment is named before each purchase, also after a tick for it', async () => {
	const { here, core, orders, tries } = start(page);
	await tries('topup', 'the same');
	await tries('topup', 'another');
	const [first, second] = orders;
	for (const [kind, more] of [['topup', { amount: '200.00' }], ['add_seats', { seats: '1' }]] as const) assert.deepEqual((await here.quote(kind, more)).beside.toSorted(), [first.key, second.key].sort());
	core.pay(first.key);
	assert.deepEqual((await here.quote('topup', { amount: '200.00' })).beside, [second.key]);
});

test('a retry of a checkout that this build sent needs no list and no tick, so a page of another build can send it too', async () => {
	const { here, core, orders, tries } = start(page);
	await tries('topup', 'the same');
	core.pay(orders[0].key);
	await tries('topup', 'another', 'lost before Core');
	const { action: { purchase, ...action }, revision } = (await here.send(null)).page.retry as Attempt;
	const form = Object.fromEntries(Object.entries({ ...purchase, ...action, revision }).map(([name, value]) => [name, String(value)]));
	assert.deepEqual([(await here.send(form)).status, orders.map(({ key }) => key)], [200, [orders[0].key, action.key]]);
	assert.deepEqual([(await here.send({ ...form, [list]: '' })).status, orders.length], [200, 2]);
});

test('two tabs with a tick for the same order give one more, whichever answer writes its cookies last', async () => {
	for (const late of [false, true]) {
		const { here, core, orders, tries } = start(page), topup = ['topup', { amount: '200.00' }] as const;
		await tries('topup', 'the same');
		core.pay(orders[0].key);
		const one = await here.quote(...topup), two = await here.quote(...topup), before = [...here.held];
		assert.deepEqual([one.beside, two.beside], [[orders[0].key], [orders[0].key]]);
		assert.equal((await here.send({ ...one.form, another: 'yes' })).status, 200);
		core.pay(one.form.key);
		if (late) { here.held.clear(); for (const [name, value] of before) here.held.set(name, value); }
		assert.deepEqual([(await here.send({ ...two.form, another: 'yes' })).status, orders.length], [409, 2]);
		assert.deepEqual((await here.quote(...topup)).beside, late ? [orders[0].key, one.form.key] : [one.form.key]);
	}
});

test('a tick stops counting when the order that it was given for is refunded or fails', async () => {
	for (const [what, end] of [['topup', 'refund'], ['seat', 'refund'], ['seat', 'decline']] as [What, 'refund' | 'decline'][]) {
		const { core, orders, tries, judge } = start(page);
		await tries(what, 'the same');
		core.pay(orders[0].key);
		await tries(what, 'another');
		if (end === 'refund') core.pay(orders[1].key);
		core[end](orders[1].key);
		assert.deepEqual(await tries(what, 'the same'), { asked: [orders[0].key], status: 409, bought: 0 }, `${what} ${end}`);
		assert.deepEqual(judge(), []);
	}
});

// Whatever is lost, refused, paid, refunded or cleared in between, Core must not sell one wish twice, and must not sell beside an order of the same
// kind that the owner was not asked about.
test('no history of two steps sells a wish twice, or sells beside an order that the owner was not asked about', async () => {
	const { count, bad } = await histories(page, 2);
	assert.equal(count, Object.keys(steps).length ** 2);
	assert.deepEqual(bad, []);
});
