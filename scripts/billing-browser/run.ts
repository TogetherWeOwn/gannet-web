// On a disposable hosted runner only, with egress denied and no remote bindings.
// From Web run GANNET_CORE=/absolute/path/to/core node scripts/billing-browser/run.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Locator, type Page } from '@playwright/test';
import type { BillingBindings } from '../../src/lib/server/billing-wire.ts';
import { fixtures, serve, team, type Grants } from './app.ts';

type Price = { cents: number; grant: number; fee: number; tier?: string };
type Plan = Price & { tier: string };
type Sale = { link: object; event: { id: string }; balance: { status: string } };
type Order = { key: string; row: Price; sale: Sale };
type Scenario = ReturnType<typeof team> & { page: Page; account: string; plan: Plan; orders: Order[] };
type Expected = { paid: boolean; topup?: boolean; pending?: number; cancel?: boolean; ended?: boolean };

const core = process.env.GANNET_CORE;
assert(core && isAbsolute(core));
const tests = join(core, 'crates/gateway/test');
assert(readFileSync('src/lib/server/billing-wire.ts').equals(readFileSync(join(tests, 'web/billing-wire.ts'))));
const { runtime } = await import(pathToFileURL(join(tests, 'stripe-runtime.mjs')).href);
const { makeSale, delivery } = await import(pathToFileURL(join(tests, 'stripe-fixtures.mjs')).href);

const origin = 'http://127.0.0.1:4173';
const billing = origin + '/account/billing';
const plans = [
	[2000, 2000, 88], [10000, 10500, 320], [25000, 26800, 755],
	[50000, 54500, 1480], [100000, 111000, 2930], [200000, 225000, 5830]
].map(([cents, grant, fee]) => ({ cents, grant, fee, tier: 'usd' + cents / 100 }));
const wallet = { cents: 20000, grant: 20400, fee: 610 };
const usd = (cents: number) => (BigInt(cents) / 100n) + '.' + String(cents % 100).padStart(2, '0') + '0000000000';
const display = (cents: number) => '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
const pico = (cents: number) => String(BigInt(cents) * 10000000000n);
const rt = runtime(plans.map(p => p.tier), plans.map(p => 'team_' + p.tier));
const env: BillingBindings = {};

async function click(page: Page, name: string) {
	const [response] = await Promise.all([
		page.waitForNavigation(), page.getByRole('button', { name, exact: true }).click()
	]);
	assert(response);
	assert.equal(response.status(), 200, name + ' HTTP ' + response.status());
}

async function signIn(page: Page, user: string) {
	await page.goto(origin + '/signin');
	await page.getByLabel('Fictional user ID').fill(user);
	await click(page, 'Sign in');
	assert.equal(await page.getByTestId('user').innerText(), 'Fictional ' + user);
	assert.equal(await page.getByTestId('account').innerText(), 'Fictional team');
	const cookies = await page.context().cookies();
	assert(cookies.some(c => c.name === 'gannet_session' && c.httpOnly && c.sameSite === 'Lax'));
}

async function facts(root: Locator) {
	await root.waitFor({ state: 'visible' });
	return root.locator('dt').evaluateAll(labels => Object.fromEntries(labels.map(label => {
		const value = label.nextElementSibling;
		if (!(label instanceof HTMLElement && value instanceof HTMLElement)) throw new Error('Missing billing fact');
		return [label.innerText, [value.innerText.trim(), value.querySelector('data')?.value]] as const;
	})));
}

async function compare(c: Scenario, stage: string, { paid, topup = false, pending = 0, cancel = false, ended = false }: Expected) {
	const { page, account, plan, calls, orders } = c;
	const before = calls.length;
	const response = await page.goto(billing);
	assert(response);
	assert.equal(response.status(), 200);
	assert.equal(response.headers()['cache-control'], 'no-store');
	assert.match(response.headers().vary, /cookie/i);
	const root = page.getByTestId('billing');
	const dom = await facts(root);
	assert(calls.length > before);
	const v = calls.at(-1)?.view;
	assert(v);
	assert.equal(v.account, account);
	const ledger = await rt.system(account, 'ledger/state');
	const cash = await rt.system(account, 'billing/report');
	const monthly = paid && !ended ? plan.grant : 0;
	const credit = topup ? wallet.grant : 0;
	const seats = Number(paid && !ended);
	const gross = (paid ? plan.cents : 0) + (topup ? wallet.cents : 0);
	const fees = (paid ? plan.fee : 0) + (topup ? wallet.fee : 0);
	const entries = Number(paid) + Number(topup) + Number(ended);
	for (const [label, cents] of Object.entries({
		Monthly: monthly, Wallet: credit, Held: 0, 'Total credit owed': monthly + credit, 'Invoice credit': 0
	})) assert.deepEqual(dom[label], [display(cents), usd(cents)], stage + ' ' + label);
	assert.equal(dom.Plan[0], seats ? display(plan.cents) + ' per seat' : 'No subscription');
	assert.equal(dom['Paid seats'][0], String(seats));
	assert.equal(dom.Members[0], '1');
	assert.equal(dom['Paid bursts'][0], 'Off');
	assert.equal('Ends' in dom, cancel);
	assert.equal('Renews' in dom, !!seats && !cancel);
	assert.equal(v.renew_at_ms !== null, !!seats);
	if (seats) {
		assert(v.renew_at_ms !== null);
		const date = new Intl.DateTimeFormat('en-GB', {
			timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
		}).format(v.renew_at_ms);
		assert.equal(dom[cancel ? 'Ends' : 'Renews'][0], date + ' UTC');
	}
	assert.deepEqual([v.monthly, v.wallet, v.liability, v.tier, v.cancel_at_end, v.seats, v.stock.units],
		[usd(monthly), usd(credit), usd(monthly + credit), seats ? plan.tier : null, cancel,
			ended ? 1 : seats, Number(orders.length > 0 && !ended)]);
	assert.deepEqual([ledger.balance.monthly, ledger.balance.wallet, ledger.entries.length],
		[usd(monthly), usd(credit), entries]);
	assert.deepEqual([cash.gross, cash.fees, cash.refunds, cash.net_pico, cash.pending_net, cash.suspense_pico],
		[usd(gross), usd(fees), usd(0), pico(gross - fees), usd(pending), '0']);
	assert.equal(v.invoices.length, orders.length);
	assert.equal(await page.locator('tbody tr').count(), orders.length);
	for (const { key, row } of orders) {
		const invoice: (typeof v.invoices)[number] | undefined = v.invoices.find(i => i.key === key);
		const credited = row.tier ? paid : topup;
		const settled = credited && !(pending && row === orders.at(-1)?.row);
		assert(invoice);
		assert.deepEqual([invoice.state, invoice.settled, invoice.due, invoice.grant, invoice.refund],
			[credited ? 'paid' : 'pending', settled, usd(row.cents), usd(credited ? row.grant : 0), usd(0)]);
		const cells = page.locator('tbody tr').filter({ hasText: key }).locator('td');
		const payment = settled ? 'Paid' : credited ? 'Paid · Settlement pending' : 'Awaiting payment';
		assert.deepEqual((await cells.allInnerTexts()).map(s => s.trim()), [
			row.tier ? 'Subscription' : 'Wallet top-up', payment, display(row.cents), display(credited ? row.grant : 0), '$0.00'
		]);
	}
	console.log(JSON.stringify({
		tier: plan.tier, stage, monthly: dom.Monthly[0], wallet: dom.Wallet[0], owed: dom['Total credit owed'][0],
		seats: dom['Paid seats'][0], term: dom.Ends ? 'ends' : dom.Renews ? 'renews' : 'none',
		ledger: [ledger.balance.monthly, ledger.balance.wallet, ledger.entries.length], units: v.stock.units,
		cash: [cash.gross, cash.fees, cash.net_pico, cash.pending_net], invoices: v.invoices.length
	}));
	if (process.env.M7_PROOF && ['reopened', 'ending', 'ended'].includes(stage)) {
		await root.screenshot({ path: join(process.env.M7_PROOF, plan.tier + '-' + stage + '.png') });
	}
	return v;
}

async function purchase(c: Scenario, row: Price) {
	const { page, orders, account } = c;
	const kind = row.tier ? 'subscription' : 'top-up';
	if (row.tier) await page.getByLabel('Monthly plan').selectOption(row.tier);
	else await page.getByLabel('Top-up in USD').fill('200.00');
	await click(page, 'Preview ' + kind);
	const quote = await facts(page.getByTestId('quote'));
	assert.deepEqual(quote['Due now'], [display(row.cents), usd(row.cents)]);
	assert.deepEqual(quote['Credit to add'], [display(row.grant), usd(row.grant)]);
	await click(page, 'Confirm test checkout');
	const key = await page.locator('[role=status] code').innerText();
	const sale: Sale = makeSale({ ...row, account, key, tag: account + '_' + orders.length });
	orders.push({ key, row, sale });
	const notice = (type: string, suffix: string) => delivery(sale, type, sale.event.id + '_' + suffix);
	rt.publish(sale);
	await rt.system(account, 'billing/stripe-link', sale.link);
	await rt.send(sale.event, 401, { change: true });
	await rt.send(notice('checkout.session.completed', 'checkout'), 200, { rotate: true });
	await compare(c, kind + '-checkout', { paid: !row.tier });
	await Promise.all([
		rt.send(sale.event, 200, { drop: true }), rt.send(notice('payment_intent.succeeded', 'intent'))
	]);
	const paid = { paid: true, topup: !row.tier };
	await compare(c, kind + '-race', { ...paid, pending: row.cents - row.fee });
	sale.balance.status = 'available';
	await rt.send(notice('charge.updated', 'settled'));
	await compare(c, kind + '-settled', paid);
}

async function replay(orders: Order[], stage: string) {
	for (const { sale } of orders) {
		await rt.send(sale.event);
		await rt.send(delivery(sale, 'invoice.paid', sale.event.id + '_' + stage));
	}
}

async function accessControls(c: Scenario) {
	const { page, account, directory, calls, plan } = c;
	const valid = env.GANNET_ACCESS;
	assert(valid);
	const [[hash, grant]] = Object.entries(JSON.parse(valid) as Grants);
	const submit = async (by: string, expected: number) => {
		const response = await page.request.post(billing, {
			headers: { origin }, form: { account, by, op: 'quote', kind: 'topup', amount: '200' }
		});
		assert.equal(response.status(), expected);
		assert(!(await response.text()).includes('data-testid="quote"'));
	};
	for (const [reason, change] of [
		['expired', { expires: Date.now() - 1 }],
		['wrong-account', { accounts: [{ id: 'another_team', generation: '0' }] }],
		['wrong-user', { user: 'reader' }]
	] as const) {
		const before = calls.length;
		env.GANNET_ACCESS = JSON.stringify({ [hash]: { ...grant, ...change } });
		await page.goto(billing);
		assert.match(await page.getByRole('alert').innerText(), /Billing is unavailable/);
		assert.equal(await page.locator('data, tbody tr').count(), 0);
		await submit('owner', 503);
		assert.equal(calls.length, before);
		console.log(plan.tier, reason, 'unavailable, quote 503, Worker calls 0');
	}
	env.GANNET_ACCESS = valid;
	await rt.system(account, 'recover', { user: 'owner' });
	const before = calls.length;
	await page.goto(billing);
	assert.match(await page.getByRole('alert').innerText(), /Billing is unavailable/);
	assert.equal(await page.locator('data, tbody tr').count(), 0);
	assert.equal(calls[before].status, 401);
	await submit('owner', 409);
	assert(calls.slice(before).every(call => call.status === 401));
	assert.equal(directory.apply({ type: 'access_recovered', user: 'owner' }), 'applied');
	await page.goto(billing);
	assert.equal(page.url(), origin + '/signin?ended=1');
	await page.getByTestId('ended').waitFor();
	assert(!(await page.context().cookies()).some(c => c.name === 'gannet_session'));
	const count = calls.length;
	await signIn(page, 'reader');
	assert.equal(await page.getByRole('link', { name: 'Billing' }).count(), 0);
	assert.equal((await page.goto(billing))?.status(), 404);
	assert.equal(await page.locator('data, tbody tr').count(), 0);
	await submit('reader', 404);
	assert.equal(calls.length, count);
	console.log(plan.tier, 'Rust recovery 401, stale quote 409, directory ended cookie removed, member GET/POST 404');
}

async function exercise(page: Page, plan: Plan) {
	const account = 'team_' + plan.tier;
	const c: Scenario = { page, account, plan, orders: [], ...team(rt, env, account) };
	await rt.system(account, 'create', { kind: 'team', owner: 'owner', name: 'Fictional team' });
	await page.goto(billing);
	assert.equal(page.url(), origin + '/signin');
	await signIn(page, 'owner');
	await compare(c, 'signed-in', { paid: false });
	await purchase(c, plan);
	await purchase(c, wallet);
	const active = { paid: true, topup: true };
	await rt.reopen();
	await replay(c.orders, 'reopened');
	await compare(c, 'reopened', active);
	await page.locator('summary').filter({ hasText: 'Cancel subscription' }).click();
	await click(page, 'Cancel at renewal');
	assert.match(await page.getByRole('status').innerText(), /Billing settings updated/);
	await rt.reopen();
	await replay(c.orders, 'cancelled');
	const v = await compare(c, 'ending', { ...active, cancel: true });
	assert.equal((await rt.system('billing', 'capacity/inventory', { seats: 1 })).reserved, 1);
	const boundary = { op: 'boundary', key: crypto.randomUUID(), end_ms: v.renew_at_ms };
	for (let i = 0; i < 2; i++) {
		await rt.system(account, 'billing/event', {
			delivery: crypto.randomUUID(), account, event: boundary, currency: 'USD',
			price_version: '2026-12-18', clock_ms: boundary.end_ms
		});
	}
	await rt.reopen();
	await replay(c.orders, 'late');
	await compare(c, 'ended', { ...active, ended: true });
	assert.equal((await rt.system('billing', 'capacity/inventory', { seats: 1 })).reserved, 0);
	await accessControls(c);
	const ledger = await rt.system(account, 'ledger/state');
	assert.deepEqual([ledger.entries.length, ledger.balance.monthly, ledger.balance.wallet], [3, usd(0), usd(wallet.grant)]);
}

let server, browser;
try {
	server = await serve(env);
	await rt.start();
	await rt.system('billing', 'capacity/inventory', { seats: 1 });
	browser = await chromium.launch({ channel: 'chrome' });
	console.log('Paired browser', browser.version());
	for (const plan of plans) {
		const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, locale: 'en-US' });
		page.setDefaultTimeout(8000);
		const errors: string[] = [];
		page.on('pageerror', () => errors.push('client error'));
		page.on('request', request => {
			if (new URL(request.url()).origin !== origin) errors.push('non-loopback request');
		});
		await exercise(page, plan);
		assert.deepEqual(errors, []);
		await page.close();
		console.log(plan.tier, 'complete, capacity 1 to 0, page errors 0, external requests 0');
	}
} finally {
	await browser?.close();
	await server?.close();
	delete fixtures.fixtureIdentity;
	await rt.close();
}
