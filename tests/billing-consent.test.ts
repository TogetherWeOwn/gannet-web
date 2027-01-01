import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as page from '../src/routes/account/billing/+page.server.ts';
import type { Attempt } from '../src/lib/billing.ts';
import { list, sealed, type Fields } from './support/billing-browser.ts';
import { histories, kinds, start, steps, type End, type What } from './support/billing-buyer.ts';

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
	test(`a tick for another ${what} that Core did not record is asked for again when its request ${end === 'moved' ? 'was refused' : 'was lost'}`, async () => {
		const { here, core, orders, tries, judge } = start(page);
		await tries(what, 'the same');
		const [{ key }] = orders, second = await tries(what, 'another', end);
		assert.deepEqual([second.asked, second.bought], [[key], 0]);
		if (end === 'lost before Core') core.pay(key);
		await here.send(null);
		// The owner saw the confirmation of the first one, and the second one was never made. So this buys it, with a tick of its own.
		assert.deepEqual(await tries(what, 'the same'), { asked: [key], status: 200, bought: 1 });
		const again = await tries(what, 'the same');
		assert.deepEqual([again.asked.toSorted(), again.status, again.bought], [orders.map((order) => order.key).sort(), 409, 0]);
		assert.deepEqual([orders.length, judge()], [2, []]);
	});
}

// The other purchase is a top-up as well, so its order is the last one of the kind. The page has to name the order of the same amount too.
const amounts: ['topup' | 'small', 'topup' | 'small'][] = [['topup', 'small'], ['small', 'topup']], written = { topup: '$200 top-up', small: '$50 top-up' };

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
		assert.deepEqual([plain.status, plain.sent, plain.data.reference, orders.length], [409, [], `${lost.key}, ${small.key}`, 2]);
		for (let n = 1; n <= 2; n++) assert.deepEqual([(await here.send({ ...form, another: 'yes' })).status, orders.length], [200, 3]);
	}
});

test('each quote names every top-up, those of its own amount first', async () => {
	const { here, core } = start(page), bought: { key: string; amount: string }[] = [];
	for (const amount of ['200.00', '50.00', '200.01', '50.00', '10000.00', '200.00', '200.01', '200.00', '50.00', '50.00']) {
		const { form, beside } = await here.quote(...usd(amount)), alike = bought.filter((order) => order.amount === amount);
		assert.deepEqual(beside, [...alike, ...bought.filter((order) => !alike.includes(order))].map(({ key }) => key), amount);
		assert.equal((await here.send({ ...form, another: 'yes' })).status, 200);
		core.pay(form.key);
		bought.push({ key: form.key, amount });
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
	assert.deepEqual(await named(), [first.key, repeat.key, small.key]);
	core.pay(first.key);
	assert.deepEqual(await named(), [first.key, repeat.key, small.key]);
	// A refunded order is no purchase to repeat.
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
	assert.deepEqual((await here.quote('topup', { amount: '200.00' })).beside, [first.key, second.key]);
	assert.deepEqual((await here.quote('add_seats', { seats: '1' })).beside, [second.key]);
});

test('a retry of a checkout that this build sent needs no list and no tick, so a page of another build can send it too', async () => {
	const { here, core, orders, tries } = start(page);
	await tries('topup', 'the same');
	core.pay(orders[0].key);
	await tries('topup', 'another', 'lost before Core');
	const { retry, seals } = (await here.send(null)).page, { action: { purchase, ...action }, revision } = retry as Attempt;
	const form = Object.fromEntries(Object.entries({ ...purchase, ...action, revision }).map(([name, value]) => [name, String(value)]));
	assert.deepEqual([(await here.send(form)).status, orders.map(({ key }) => key)], [200, [orders[0].key, action.key]]);
	// Core has it now, so the browser no longer keeps it. A second copy from this build is still the same purchase. One without the seal is not sent.
	assert.deepEqual([(await here.send({ ...form, [list]: '', seal: (seals as Fields)[action.key] })).status, orders.length], [200, 2]);
	assert.deepEqual([(await here.send({ ...form, [list]: '' })).status, orders.length], [409, 2]);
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
		assert.deepEqual((await here.quote(...topup)).beside, [orders[0].key, one.form.key]);
	}
});

test('an order that is refunded, or for seats and declined, is no longer named, and the one before it still is', async () => {
	for (const [what, end] of [['topup', 'refund'], ['seat', 'refund'], ['seat', 'decline']] as [What, 'refund' | 'decline'][]) {
		const { core, orders, tries, judge } = start(page);
		await tries(what, 'the same');
		core.pay(orders[0].key);
		await tries(what, 'another');
		if (end === 'refund') core.pay(orders[1].key);
		core[end](orders[1].key);
		assert.deepEqual(await tries(what, 1), { asked: [orders[0].key], status: 409, bought: 0 }, `${what} ${end}`);
		assert.deepEqual(await tries(what, 2), { asked: [orders[0].key], status: 200, bought: 1 }, `${what} ${end}`);
		assert.deepEqual(judge(), []);
	}
});

// Stories about purchases that can be made more than once. `wants` is what the owner wants in the end, and it is written before any page is read.
// The first purchase is made and its confirmation is lost. The next ones are made on purpose and confirmed. Then the owner, who never learned of
// the first one, tries it again. That is not another wish. Only the last step of each test is one more on purpose.
const lost: Record<string, { first: What; then: What[]; wants: Fields[] }> = {
	'one seat before two': { first: 'seat', then: ['pair'], wants: [{ kind: 'add_seats', seats: '1' }, { kind: 'add_seats', seats: '2' }] },
	'two seats before one': { first: 'pair', then: ['seat'], wants: [{ kind: 'add_seats', seats: '2' }, { kind: 'add_seats', seats: '1' }] },
	'one seat before one more': { first: 'seat', then: ['seat'], wants: [{ kind: 'add_seats', seats: '1' }, { kind: 'add_seats', seats: '1' }] },
	'one removed seat before two': { first: 'removal', then: ['removals'], wants: [{ kind: 'remove_seats', seats: '1' }, { kind: 'remove_seats', seats: '2' }] },
	'a $200 top-up before another one': { first: 'topup', then: ['topup'], wants: [{ kind: 'topup', amount: '200' }, { kind: 'topup', amount: '200' }] },
	'a $200 top-up before two more and one for $50': {
		first: 'topup', then: ['topup', 'small', 'topup'],
		wants: [{ kind: 'topup', amount: '200' }, { kind: 'topup', amount: '200' }, { kind: 'topup', amount: '50' }, { kind: 'topup', amount: '200' }]
	},
	'an upgrade before another one': { first: 'upgrade', then: ['upgrade'], wants: [{ kind: 'upgrade', tier: 'usd100' }, { kind: 'upgrade', tier: 'usd100' }] },
	'a subscription before another one': { first: 'subscription', then: ['subscription'], wants: [{ kind: 'subscribe', tier: 'usd20', seats: '1' }, { kind: 'subscribe', tier: 'usd20', seats: '1' }] }
};
// What Core has, in the words of `wants`. An answer of Core has no number of seats, so this comes from its own records.
const has = ({ core: { state } }: ReturnType<typeof start>) => state.orders.map(({ key }) => Object.fromEntries(Object.entries(state.bought.get(key)!).map(([name, value]) => [name, String(name === 'amount' ? parseFloat(value) : value)])));

for (const [name, { first, then, wants }] of Object.entries(lost)) test(`${name}, lost and then forgotten: the owner can find it, stop, or buy exactly one more`, async () => {
	const owner = start(page), { here, core, orders, tries, judge } = owner, pay = () => { for (const { key, state } of orders) if (state === 'pending') core.pay(key); };
	assert.equal((await tries(first, 'the same', 'gone')).bought, 1);
	pay();
	for (const what of then) { assert.equal((await tries(what, 'another')).bought, 1); pay(); }
	assert.deepEqual(has(owner), wants);
	// Every order of the kind is there with its price, state and reference. The one that the owner cannot explain is the lost one.
	const before = core.view().invoices.filter(({ kind }) => kind === wants[0].kind).map(({ key }) => key), again = await tries(first, 1);
	assert.deepEqual([again.asked.toSorted(), again.status, again.bought], [before.toSorted(), 409, 0]);
	assert.deepEqual(has(owner), wants);
	const { page: left } = await here.send(null);
	assert.deepEqual([left.retry, has(owner)], [null, wants]);
	assert.equal((await tries(first, 'another')).bought, 1);
	assert.deepEqual(has(owner), [...wants, wants[0]]);
	assert.deepEqual(judge(), []);
});

test('a long history hides no order, and one tick buys once', async () => {
	const { here, core, orders } = start(page), [kind, more] = kinds.topup, count = 400;
	for (let n = 0; n < count; n++) orders.push({ key: `order-${n}`, kind: n % 8 ? 'topup' : 'add_seats', state: 'paid', due: `${n % 2 ? 200 : 75}.000000000000` });
	core.state.revision += count;
	const { form, beside } = await here.quote(kind, more), alike = orders.filter(({ due }) => due.startsWith('200')).map(({ key }) => key);
	// The orders that this purchase may repeat come first.
	assert.deepEqual(beside.slice(0, alike.length), alike);
	assert.deepEqual(beside.toSorted(), orders.filter((order) => order.kind === 'topup').map(({ key }) => key).sort());
	assert.deepEqual([(await here.send(form)).status, orders.length], [409, count]);
	for (let n = 1; n <= 2; n++) assert.deepEqual([(await here.send({ ...form, another: 'yes' })).status, orders.length], [200, count + 1]);
	assert.ok(new URLSearchParams(form).toString().length < 50 * count);
	// No answer stores the orders in the browser, so a long history cannot make a request too large.
	assert.ok([...here.held].join().length < 1000);
});

test('a tick counts only with the whole list of its own quote', async () => {
	const { here, core, orders, tries } = start(page);
	for (const what of ['topup', 'topup', 'small'] as What[]) { await tries(what, 'another'); core.pay(orders.at(-1)!.key); }
	const old = (await here.quote('topup', { amount: '200.00' })).form;
	await tries('seat', 'another');
	core.pay(orders.at(-1)!.key);
	const { form } = await here.quote('topup', { amount: '200.00' }), other = (await here.quote('topup', { amount: '75.00' })).form, named = form[list].split(',');
	assert.equal(named.length, 3);
	const { [list]: _, ...bare } = form, { seal: __, ...unsealed } = form;
	const said: Record<string, Fields> = {
		'no list': bare, 'an empty list': { ...form, [list]: '' }, 'no proof of the list': unsealed, 'an empty list without a proof': { ...unsealed, [list]: '' },
		...Object.fromEntries(named.map((key, n) => [`a list without order ${n + 1}`, { ...form, [list]: named.filter((name) => name !== key).join() }])),
		'the list of an older quote': { ...form, [list]: old[list], seal: old.seal ?? '' }, 'an older quote with the new revision': { ...old, revision: form.revision },
		'the list of another amount': { ...form, seal: other.seal ?? '' }, 'a made-up proof': { ...form, seal: 'A'.repeat(43) },
		'a proof for another account': sealed(form, { account: 'team-two' }), 'a proof for another owner': sealed(form, { by: 'owner-two' }), 'a proof with another key': sealed(form, { key: 'x'.repeat(32) })
	};
	for (const [how, fields] of Object.entries(said)) {
		const { status, sent } = await here.send({ ...fields, another: 'yes' });
		assert.deepEqual([status, sent, orders.length], [409, [], 4], how);
	}
	// The older quote is whole, and Core has moved on since.
	assert.deepEqual([(await here.send({ ...old, another: 'yes' })).status, orders.length], [409, 4]);
	assert.deepEqual([(await here.send({ ...form, another: 'no' })).status, orders.length], [409, 4]);
	assert.deepEqual([(await here.send({ ...form, another: 'yes' })).status, orders.length], [200, 5]);
});

// Whatever is lost, refused, paid, refunded or cleared in between, Core must not sell one wish twice, and must not sell beside an order of the same
// kind that the page left out.
test('no history of two steps sells a wish twice, or sells beside an order that the owner was not asked about', async () => {
	const { count, bad } = await histories(page, 2);
	assert.equal(count, Object.keys(steps).length ** 2);
	assert.deepEqual(bad, []);
});
