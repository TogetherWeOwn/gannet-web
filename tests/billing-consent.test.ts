import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as page from '../src/routes/account/billing/+page.server.ts';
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
