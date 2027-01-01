import './support/paused-build.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, core, cores, hold, type Fields } from './support/billing-browser.ts';
import { read } from './support/billing-page.ts';
import upgrade from './support/billing.json' with { type: 'json' };

const paused = await import('../src/routes/account/billing/+page.server.ts');
(globalThis as { __GANNET_PURCHASES_PAUSED__?: boolean }).__GANNET_PURCHASES_PAUSED__ = false;
const selling = await import('./support/selling-build.ts');

// One browser and one Core, read with one of the two builds. Purchases are always made with the selling build.
function owner(build: 'selling' | 'paused', here = core()) {
	here.state.price = '10.000000000000';
	const sells = browser(selling, here), reads = build === 'selling' ? sells : browser(paused, here, {}, sells.held);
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
const RETRY = 'Retry this checkout';
// What the page says before a payment for a plan or seats. It names no rule as certain, because Core's answer says none.
const warns = /cannot tell whether billing still accepts the payment .* can come too late.* in time can be lost too, if the account changed after the order.* gives no plan, seats or credit for it, and all spending stops for a review/;
const times = (text: string, word: string) => text.split(word).length - 1;

// A request that is on its way while others are. It carries the cookies of the moment it was sent, and its answer changes the browser's when it arrives.
async function sent(here: ReturnType<typeof browser>, page: typeof paused, ...request: Parameters<ReturnType<typeof browser>['send']>) {
	const before = new Map(here.held), own = new Map(before), answer = await browser(page, here.core, {}, own).send(...request);
	return { ...answer, arrive() {
		for (const name of before.keys()) if (!own.has(name)) here.held.delete(name);
		for (const [name, value] of own) if (before.get(name) !== value) here.held.set(name, value);
	} };
}

for (const build of builds) {
	test(`the ${build} build does not say that an open order for a plan or seats can still be paid`, async () => {
		for (const [kind, more] of plans) {
			const { core, buy, page } = owner(build), { key } = await buy(kind, more), start = core.state.now, seen = new Set<string>();
			for (const after of [0, hold - 1, hold, 20 * hold]) {
				core.state.now = start + after;
				const { text, part } = await page();
				assert.doesNotMatch(text, payable, kind);
				assert.match(part('late') ?? '', warns, kind);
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

	test(`the ${build} build has no such warning for a top-up, because its payment has no time limit`, async () => {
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
		assert.match(text, /A full refund ends the review of an invoice that gave nothing\. A partial refund does not\. This page cannot start or promise one\./);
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
		assert.match(part('late') ?? '', warns);
		assert.doesNotMatch(text, payable);
		assert.deepEqual(buttons.filter((label) => label.startsWith('Preview')), build === 'paused' ? [] : ['Preview top-up']);
		// An accepted payment starts the next term, on the same clock. Nothing of this is left until that term ends too.
		core.pay('renewal-1');
		const paid = await page();
		assert.deepEqual(['ended', 'late'].map(paid.part), [null, null]);
		assert.equal(paid.buttons.includes('Cancel at renewal'), true);
		core.state.now = core.state.renews;
		assert.match((await page()).part('ended') ?? '', /^Spending is stopped/);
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

for (const build of builds) {
	const page = build === 'selling' ? selling : paused;

	test(`the ${build} build shows a confirmed checkout once when a copy of it got no answer, and keeps the retry of another one`, async () => {
		for (const other of [false, true]) for (const order of [[0, 1], [1, 0]]) {
			const { core, sells, reads } = owner(build), { form } = await sells.quote('add_seats', { seats: '1' }), beside = other && (await sells.quote(...topup)).form;
			// The paused build confirms only a checkout that the selling build sent. The selling build sends the other one at the same time, from another tab.
			const early = [beside && await sent(sells, selling, beside, { fate: 'lost before Core', reads: false }), build === 'paused' && await sent(sells, selling, form, { fate: 'lost before Core', reads: false })];
			const arrive = () => { for (const answer of early) if (answer) answer.arrive(); };
			if (build === 'paused') arrive();
			const lost = await sent(reads, page, form, { fate: 'lost after Core', reads: false }), confirmed = await sent(reads, page, form, { reads: false });
			assert.deepEqual([lost.status, confirmed.status, core.state.orders.length], [503, 200, 1]);
			for (const i of order) [lost, confirmed][i].arrive();
			if (build === 'selling') arrive();
			assert.deepEqual(['gannet_checkout_', 'gannet_settled_'].map((name) => [...reads.held.keys()].some((held) => held.startsWith(name))), [true, true]);

			const retries = beside ? [beside.key] : [];
			const shows = ({ text, part, buttons, fields }: ReturnType<typeof read>) => {
				assert.equal(times(text, form.key), 1);
				assert.match(part('settled') ?? '', new RegExp(`Billing recorded checkout ${form.key}.*Do not buy it again`));
				assert.deepEqual([buttons.filter((label) => label === RETRY).length, fields('key')], [retries.length, retries]);
				assert.equal(part('unresolved')?.includes(form.key) ?? false, false);
			};
			for (let n = 0; n < 2; n++) shows(read((await reads.send(null, { reads: false })).page));
			// A form from that page has shown the news, so it goes. The copy without an answer does not come back as a retry.
			await reads.send({ op: 'quote', kind: 'topup', amount: '50.00' }, { reads: false });
			const next = read((await reads.send(null, { reads: false })).page);
			assert.deepEqual([times(next.text, form.key), next.fields('key')], [0, retries]);
			// The same form once more buys nothing more.
			await reads.send(form);
			assert.deepEqual(core.state.orders.map(({ key }) => key), [form.key]);
		}
	});

	test(`the ${build} build does not offer to cancel while credit is held`, async () => {
		const { core, sells, reads, page: look } = owner(build), offer = /cancel at renewal[.]/, { form } = await sells.quote(...topup);
		// The notice of an open checkout, on both builds, and the notice of the paused build.
		await sells.send(form, { fate: 'lost before Core' });
		const notices = async () => { const { part } = await look(); return [part('unresolved'), ...(build === 'paused' ? [part('paused')] : [])].map((text) => text ?? ''); };
		for (const text of await notices()) assert.match(text, offer);
		core.state.held = '3.000000000000';
		for (const text of await notices()) { assert.doesNotMatch(text, offer); assert.match(text, /turn off auto-reload/); }
		// Core refuses it, and nothing changes.
		const { revision } = core.state;
		assert.equal((await reads.send({ op: 'cancel', key: form.key.replace(/^./, (c) => c === 'a' ? 'b' : 'a'), revision: String(revision) })).status, 409);
		assert.deepEqual([core.state.cancel, core.state.revision], [false, revision]);
		core.state.held = '0.000000000000';
		for (const text of await notices()) assert.match(text, offer);
	});

	test(`the ${build} build says before a payment that one in time can be lost too, and that is what happens`, async () => {
		const changes: [string, Fields, (state: ReturnType<typeof core>['state']) => void][] = [
			['upgrade', { tier: 'usd100' }, (state) => { state.used = true; }], ['upgrade', { tier: 'usd100' }, (state) => { state.held = '3.000000000000'; }], ['add_seats', { seats: '1' }, (state) => { state.held = '3.000000000000'; }]
		];
		for (const [kind, more, change] of changes) {
			const said = [];
			for (const rules of Object.values(cores)) {
				const { core: here, buy, page } = owner(build, core(rules)), { key } = await buy(kind, more);
				change(here.state);
				const { part } = await page();
				assert.match(part('late') ?? '', warns);
				said.push(part('late'));
				here.pay(key);
				assert.equal(here.state.orders[0].state, kind === 'add_seats' && rules.seatsDuringHold ? 'paid' : 'review');
			}
			assert.equal(said[0], said[1]);
		}
	});

	test(`the ${build} build does not tell the owner to leave a renewal unpaid, because a later payment can count`, async () => {
		for (const [name, rules] of Object.entries(cores)) {
			const { core: here, page } = owner(build, core(rules));
			here.renew('renewal-1');
			here.state.now += hold;
			const { part } = await page();
			assert.match(part('late') ?? '', /Do not pay one that has waited unless you know that billing still accepts it/);
			assert.match(part('ended') ?? '', /starts again when billing accepts a payment for the next term, or records the end of the plan/);
			assert.doesNotMatch(part('ended')!, /in time/);
			here.pay('renewal-1');
			const after = await page();
			assert.deepEqual([here.state.orders[0].state, after.part('ended')], [rules.lateRenewal ? 'paid' : 'review', null], name);
		}
	});

	test(`the ${build} build says during a review not to pay an open invoice, also not one for a top-up`, async () => {
		const { core, buy, page } = owner(build), open = /Do not pay an open invoice while billing is under review, also not one for a top-up\. Billing can take that payment under review too and give nothing for it\./;
		const wallet = await buy(...topup), seat = await buy('add_seats', { seats: '1' });
		assert.doesNotMatch((await page()).text, open);
		core.state.now += hold;
		core.pay(seat.key);
		assert.match((await page()).text, open);
		core.pay(wallet.key);
		const { text } = await page();
		assert.deepEqual(core.state.orders.map(({ state }) => state), ['review', 'review']);
		// The advice for other times is to pay a new order at once. It does not stand beside this one.
		const other = owner(build), { key } = await other.buy('add_seats', { seats: '1' });
		assert.match((await other.page()).text, /pay a new order at once/);
		other.core.state.now += hold;
		other.core.pay(key);
		other.core.renew('renewal-1');
		const both = await other.page();
		assert.match(both.text, open);
		assert.deepEqual([both.part('late'), /at once/.test(both.text)], [null, false]);
		assert.doesNotMatch(text, open);
		for (const { key } of [wallet, seat]) assert.match(text, new RegExp(`payment of invoice ${key}, but gave no plan, seats or credit for it`));
	});

	test(`the ${build} build says before a retry that a payment can give nothing`, async () => {
		for (const [kind, more] of [plans[0], topup]) {
			const { sells, reads } = owner(build), { form } = await sells.quote(kind, more);
			await sells.send(form, { fate: 'lost before Core' });
			for (const readable of [true, false]) {
				const text = read((await reads.send(null, { reads: readable })).page).part('unresolved') ?? '';
				assert.match(text, kind === 'topup' ? /The wallet gets .* only if billing accepts its payment\. While an order is under review, a payment can give nothing\./
					: /change only if billing accepts its payment\. One that comes too late, or after the account changed, can give nothing and stop all spending for a review\./);
			}
		}
	});

	test(`the ${build} build still says that a payment bought nothing after some of it went back`, async () => {
		const { core, buy, page } = owner(build), { key } = await buy('add_seats', { seats: '1' });
		core.state.now += hold;
		core.pay(key);
		core.returnPart(key, '1.000000000000');
		const { text } = await page();
		assert.match(text, new RegExp(`payment of invoice ${key}, but gave no plan, seats or credit for it\\. \\$1\\.00 of it went back`));
		assert.match(text, /A full refund ends the review of an invoice that gave nothing\. A partial refund does not\./);
		assert.doesNotMatch(text, /records do not explain/);
		core.refund(key);
		assert.equal((await page()).part('review'), null);
	});
}

test('each payment under review has its own reason, and a purchase that gave something gets no guess', async () => {
	const { page } = await owner('selling').reads.send(null), billing = page.billing as { invoices: Fields[] }, zero = '0.000000000000', some = '10.000000000000';
	const shows = (...invoices: object[]) => read({ ...page, billing: { ...billing, review: true, invoices: invoices.map((extra, n) => ({ ...billing.invoices[0], key: `order-${n}`, disputed: some, ...extra })) } }).text;
	const says = {
		nothing: (n: number) => new RegExp(`payment of invoice order-${n}, but gave no plan, seats or credit`), unexplained: (n: number) => new RegExp(`records do not explain invoice order-${n} yet`),
		unknown: (n: number) => new RegExp(`Invoice order-${n} gave what it was for, and is under review now\\. This page cannot tell what ends that\\.`)
	}, refund = /A full refund ends the review of an invoice that gave nothing/;
	const cases: [object, keyof typeof says][] = [
		[{ state: 'review', grant: zero, refund: zero }, 'nothing'], [{ state: 'review', grant: zero, refund: some }, 'nothing'],
		[{ state: 'review', grant: some, refund: some }, 'unknown'], [{ state: 'review', grant: some, refund: '20.000000000000' }, 'unknown'],
		[{ state: 'paid', grant: some, refund: zero }, 'unexplained'], [{ state: 'pending', grant: zero, refund: some }, 'unexplained'], [{ state: 'refunded', grant: some, refund: some }, 'unexplained']
	];
	for (const [first, one] of cases) for (const [second, two] of cases) {
		const text = shows(first, second);
		for (const [n, right] of [one, two].entries()) for (const [name, about] of Object.entries(says)) assert.equal(about(n).test(text), name === right, `${n} ${name} in ${text}`);
		assert.equal(refund.test(text), [one, two].includes('nothing'));
	}
	// Billing refuses a refund of nothing, so none can end the review of an invoice with nothing due.
	const free = shows({ state: 'review', grant: zero, refund: zero, due: zero, disputed: zero });
	assert.deepEqual([says.nothing(0).test(free), refund.test(free)], [true, false]);
	// A reading that names no invoice leaves nothing else to say.
	assert.match(shows({ disputed: null }), /records do not explain a payment yet/);
});

test('a quote says that an accepted payment changes the account, not the confirmation', async () => {
	const says = { plan: /change only if billing accepts its payment\. One that comes too late, or after the account changed, can give nothing and stop all spending for a review\./, wallet: /The wallet gets .* only if billing accepts its payment\. While an order is under review, a payment can give nothing\./ };
	for (const [kind, more] of [...plans, topup, ['remove_seats', { seats: '1' }] as const]) {
		const { data, page } = await owner('selling').sells.send({ op: 'quote', kind, ...more }), { text } = read(page, data);
		assert.match(text, /No real money moves/);
		assert.deepEqual([says.plan.test(text), says.wallet.test(text), /Credit and seats change only after confirmation/.test(text)], [kind !== 'topup' && kind !== 'remove_seats', kind === 'topup', kind === 'remove_seats'], kind);
	}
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
