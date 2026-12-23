import './support/paused-build.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, core, hold, type Fields } from './support/billing-browser.ts';
import { read } from './support/billing-page.ts';
import upgrade from './support/billing.json' with { type: 'json' };

const paused = await import('../src/routes/account/billing/+page.server.ts');
(globalThis as { __GANNET_PURCHASES_PAUSED__?: boolean }).__GANNET_PURCHASES_PAUSED__ = false;
const selling = await import('./support/selling-build.ts');

// One browser and one Core, read with one of the two builds. Purchases are always made with the selling build.
function owner(build: 'selling' | 'paused') {
	const here = core(), sells = browser(selling, here), reads = build === 'selling' ? sells : browser(paused, here, {}, sells.held);
	// This owner wants each purchase besides the ones before it.
	return {
		core: here, sells, reads,
		async buy(kind: string, more: Fields) { const { form } = await sells.quote(kind, more); assert.equal((await sells.send({ ...form, another: 'yes' })).status, 200); return form; },
		async page() { return read((await reads.send(null)).page); }
	};
}
const plans: [string, Fields][] = [['add_seats', { seats: '1' }], ['upgrade', { tier: 'usd100' }], ['subscribe', { tier: 'usd20', seats: '1' }]];
const topup: [string, Fields] = ['topup', { amount: '200.00' }];
const builds = ['selling', 'paused'] as const;
const payable = /can still be paid/i;

for (const build of builds) {
	test(`the ${build} build does not say that an open order for a plan or seats can still be paid`, async () => {
		for (const [kind, more] of plans) {
			const { core, buy, page } = owner(build), { key } = await buy(kind, more), start = core.state.now, seen = new Set<string>();
			for (const after of [0, hold - 1, hold, 20 * hold]) {
				core.state.now = start + after;
				const { text, part } = await page();
				assert.doesNotMatch(text, payable, kind);
				assert.match(part('late') ?? '', /cannot tell whether it is too late to pay .* too late gives no plan, seats or credit, and all spending stops/, kind);
				seen.add(text.replace(/Updated .*? UTC/, ''));
			}
			// Core does not say when an order ends. The page reads the same on both sides of that moment, and names no limit of its own.
			assert.equal(seen.size, 1);
			assert.doesNotMatch([...seen][0], /minutes|expired/i);
			// This is what the advice is about.
			core.pay(key);
			assert.equal(core.state.orders[0].state, 'review');
		}
	});

	test(`the ${build} build has no such warning for a top-up, because billing takes its payment at any time`, async () => {
		const { core, buy, page } = owner(build), { key } = await buy(...topup);
		core.state.now += 100 * hold;
		assert.equal((await page()).part('late'), null);
		core.pay(key);
		assert.equal(core.state.orders[0].state, 'paid');
	});

	test(`the ${build} build says what a payment that bought nothing means, and promises no release`, async () => {
		const { core, buy, page } = owner(build), { key } = await buy('add_seats', { seats: '1' });
		core.state.now += hold;
		core.pay(key);
		const { text, buttons } = await page();
		assert.match(text, /Billing recorded the payment of invoice .*, but gave no plan, seats or credit for it/);
		assert.match(text, /ends such a review only after a full refund.*cannot start or promise one/);
		assert.doesNotMatch(text, /Spending resumes|check the records again/);
		assert.ok(text.includes(key));
		assert.ok(!buttons.some((label) => label.startsWith('Preview')));
	});

	test(`the ${build} build does not offer to cancel while a plan invoice waits or after the term`, async () => {
		const { core, buy, page } = owner(build), offer = /cancel at renewal\./;
		if (build === 'paused') assert.match((await page()).part('paused')!, offer);
		const { key } = await buy('add_seats', { seats: '1' }), waits = await page();
		assert.doesNotMatch(waits.part('paused') ?? '', offer);
		if (build === 'paused') assert.match(waits.part('paused')!, /You can still turn off auto-reload\./);
		core.pay(key);
		if (build === 'paused') assert.match((await page()).part('paused')!, offer);
		core.renew('renewal-1');
		const { part, buttons } = await page();
		assert.doesNotMatch(part('paused') ?? '', offer);
		assert.ok(!buttons.includes('Cancel at renewal'));
		assert.ok(buttons.includes('Disable auto-reload'));
	});

	test(`the ${build} build says that spending stopped when the paid term ended, and that a top-up does not start it`, async () => {
		const { core, page } = owner(build);
		core.state.now = upgrade.renew_at_ms - 1;
		assert.equal((await page()).part('ended'), null);
		core.state.now++;
		// The term is over as soon as the clock of Core says so, also before the invoice for the next one is there.
		assert.match((await page()).part('ended') ?? '', /^Spending is stopped/);
		core.renew('renewal-1');
		const { text, part, buttons } = await page();
		assert.match(part('ended') ?? '', /renewal-1.*A top-up adds credit to the wallet but does not start spending again/);
		assert.match(part('late') ?? '', /cannot tell whether it is too late/);
		assert.doesNotMatch(text, payable);
		assert.deepEqual(buttons.filter((label) => label.startsWith('Preview')), build === 'paused' ? [] : ['Preview top-up']);
		// A payment in time starts the next term. Nothing of this is left then.
		core.pay('renewal-1');
		core.state.now = upgrade.as_of_ms;
		assert.equal((await page()).part('ended'), null);
	});

	test(`the ${build} build keeps the reference of a confirmed checkout while billing cannot be read`, async () => {
		for (const [kind, more] of [...plans.slice(0, 1), topup]) {
			const { core, sells, reads } = owner(build), { form } = await sells.quote(kind, more);
			// The paused build sells nothing, but it confirms the retry of a checkout that got no answer.
			if (build === 'paused') await sells.send(form, { fate: 'lost before Core' });
			const { status, data, page } = await reads.send(form, { reads: false });
			assert.deepEqual([status, page.state, core.state.orders.length], [200, 'unavailable', 1]);
			const shows = (text: string | null) => { assert.match(text ?? '', new RegExp(`Billing recorded checkout ${form.key}`)); assert.match(text ?? '', /Do not buy it again/); };
			shows(read(page, data).part('settled'));
			// Each refresh fails too. Then one works, and the order waits for its payment.
			for (let n = 0; n < 3; n++) shows(read((await reads.send(null, { reads: false })).page).part('settled'));
			const back = read((await reads.send(null)).page);
			assert.match(back.part('unpaid') ?? '', new RegExp(`do not buy it again.*Reference ${form.key}`));
			assert.equal(back.part('settled'), null);
			// Once it is paid, the page still says what became of it, because nobody has sent a form from such a page yet.
			core.pay(form.key);
			const paid = read((await reads.send(null)).page);
			assert.match(paid.part('settled') ?? '', new RegExp(form.key));
			assert.deepEqual([...new Set(paid.fields('settled'))], [form.key]);
			// The reference is only shown. It opens no retry, and the same form buys nothing more.
			assert.ok(!back.buttons.includes('Retry this checkout'));
			await reads.send(form);
			assert.deepEqual(core.state.orders.map(({ key }) => key), [form.key]);
			// The next form comes from a page that showed it, so it goes.
			await reads.send({ op: 'quote', kind: 'topup', amount: '50.00' });
			assert.equal((await reads.send(null)).page.settled, null);
		}
	});
}

test('only a payment that bought nothing and was not returned is said to need a full refund', async () => {
	const { page } = await owner('selling').reads.send(null), billing = page.billing as { invoices: Fields[] }, zero = '0.000000000000', some = '10.000000000000';
	const shows = (...invoices: object[]) => read({ ...page, billing: { ...billing, review: true, invoices: invoices.map((extra, n) => ({ ...billing.invoices[0], key: `order-${n}`, disputed: some, ...extra })) } }).text;
	const unused = { state: 'review', grant: zero, refund: zero }, refund = /only after a full refund/, unexplained = /records do not explain/;
	assert.match(shows(unused), refund);
	assert.doesNotMatch(shows(unused), unexplained);
	for (const other of [{ ...unused, grant: some }, { ...unused, refund: some }, { ...unused, state: 'paid' }]) {
		assert.doesNotMatch(shows(other), refund);
		assert.match(shows(other), unexplained);
		const both = shows(unused, other);
		assert.match(both, /payment of invoice order-0, but gave/);
		assert.match(both, /records do not explain the other payments/);
		assert.doesNotMatch(both, /payment of invoice order-1, but gave/);
	}
	// A reading that names no invoice leaves nothing else to say.
	assert.match(shows({ disputed: null }), unexplained);
});

test('a page that shows the answer to a checkout names it once', async () => {
	const { sells } = owner('selling'), { form } = await sells.quote(...topup), { data, page } = await sells.send(form), { text, part } = read(page, data);
	assert.match(text, /Checkout recorded/);
	assert.deepEqual([part('settled'), part('unpaid')], [null, null]);
});

test('an account without an open order, a review or an ended term has none of these notices', async () => {
	for (const build of builds) {
		const { part, text } = await owner(build).page();
		assert.deepEqual(['late', 'ended', 'settled', 'unpaid'].map(part), [null, null, null, null]);
		assert.doesNotMatch(text, payable);
	}
});
