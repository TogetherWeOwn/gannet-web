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
