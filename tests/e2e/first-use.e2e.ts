// T4 · A developer's first visit, through the generated gannet-core client and the simulated API.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fixtures, version } from '@gannet/contract';
import { parseCatalog, parseQuote, parseReceipts, type Receipt } from '../../src/lib/contract.ts';
import { receiptHref } from '../../src/lib/receipts.ts';

const files: Readonly<Record<string, string>> = fixtures[version];
const catalog = parseCatalog(files['catalog.json']);
const plans = catalog.plans!;
const quote = (tier: string, seats: number) => parseQuote(files[`quotes/${tier}x${seats}.json`]);
// Rust's histories by the request their receipts name, never by file name: receipts/dot.json holds ".".
const histories = new Map(
	Object.keys(files)
		.filter((f) => f.startsWith('receipts/'))
		.map((f) => parseReceipts(files[f]))
		.map((h) => [h[0].request, h] as const)
);
const latest = (request: string) => histories.get(request)!.at(-1)!;
const count = (n: number) => n.toLocaleString('en-US');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A term and its value in a definition list, whatever whitespace the browser puts between them.
const fact = (term: string, value: string) => new RegExp(`${escape(term)}\\s*${escape(value)}`);

async function tabTo(page: Page, target: Locator) {
	for (let i = 0; i < 80; i++) {
		await page.keyboard.press('Tab');
		if (await target.evaluate((el) => el === document.activeElement)) return;
	}
	throw new Error(`Tab never reached ${target}`);
}

function run(command: string): { status: number; body: any } {
	const out = execFileSync('bash', ['-c', `${command} -w '\\n%{http_code}'`], { encoding: 'utf8' });
	const lines = out.trimEnd().split('\n');
	return { status: Number(lines.pop()), body: JSON.parse(lines.join('\n')) };
}

async function noHorizontalScroll(page: Page) {
	const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
	expect(overflow, 'page scrolls sideways').toBeLessThanOrEqual(0);
}

// The exact Rust strings behind the formatted money in a block, in document order.
const amounts = (block: Locator) => block.locator('data').evaluateAll((els) => els.map((e) => e.getAttribute('value')));

async function expectBalance(page: Page, balance: Receipt['balance']) {
	expect(await amounts(page.getByTestId('balance'))).toEqual([balance.monthly, balance.wallet, balance.held, balance.spendable]);
}

async function expectQuote(page: Page, tier: string, seats: number) {
	const q = quote(tier, seats);
	const limits = page.getByTestId('limits');
	expect(await amounts(limits)).toEqual([q.price, q.monthly_credit]);
	await expect(limits).toContainText(fact('Seats', count(q.seats)));
	await expect(limits).toContainText(fact('Calls per minute', `${count(q.limits.calls_per_minute)} base`));
	await expect(limits).toContainText(fact('Tokens per minute', `${count(q.limits.tokens_per_minute)} base`));
	await expect(limits).toContainText(fact('Live streams', count(q.limits.streams)));
	await expect(limits).toContainText(fact('Running machines', count(q.limits.computers)));
	await expect(limits).toContainText(fact('Saved slots', count(q.limits.saved_slots)));
	const s = q.limits.starts;
	await expect(limits).toContainText(`${count(s.per_minute)} per minute, ${count(s.per_hour)} per hour, ${count(s.per_day)} per day`);
}

test('quote, price, capacity and bursts, then the command, its request, cost and balance on the receipt', async ({ page }) => {
	await page.goto('/start?plan=usd20&model=deepseek-v4.1-flash-1214');
	const banner = page.getByTestId('synthetic-banner');
	await expect(banner).toContainText('@gannet/contract 1.1.2-rc.4');
	await expect(banner).toContainText('built at 71e326e.');
	await expect(banner).not.toContainText('unreviewed candidate');
	await expect(banner).toContainText('Capacity and API replies are simulated. Nothing is on sale and no model is called.');

	const model = catalog.models.find((m) => m.id === 'deepseek-v4.1-flash-1214')!;
	expect(await amounts(page.getByTestId('price'))).toEqual([model.input, model.output, model.cached]);
	await expect(page.getByTestId('price')).toContainText('$0.095 per million tokens');
	await expect(page.getByTestId('price')).toContainText(fact('Context and capability', 'Not published'));

	await expectQuote(page, 'usd20', 1);
	await expect(page.getByTestId('ceilings')).toContainText(fact('Calls per minute', '15'));
	await expect(page.getByTestId('ceilings')).toContainText('3 per minute, 18 per hour, 48 per day');
	await expect(page.getByTestId('burst')).toContainText('Paid bursts are off by default');
	await expect(page.getByTestId('burst')).toContainText('×1.00, ×1.10, ×1.25, ×1.50');
	await expect(page.getByText('Not qualified', { exact: true })).toBeVisible();
	await expect(page.getByTestId('capacity')).toContainText('Simulated: capacity available');
	await noHorizontalScroll(page);

	const { status, body } = run(await page.getByTestId('command').innerText());
	expect(status).toBe(200);
	expect(body.id).toBe('req-settled');
	expect(body.gannet).toMatchObject({ synthetic: true, receipt: { status: 'settled', amount: '0.010000000000' } });

	await page.goto(body.gannet.receipt.url);
	await expect(page.getByTestId('status')).toHaveText('Settled');
	await expect(page.getByTestId('headline')).toContainText('Charged: $0.01');
	expect(await amounts(page.getByTestId('headline'))).toEqual([body.gannet.receipt.amount]);
	await expectBalance(page, body.gannet.receipt.balance);
	await expect(page.getByTestId('lines')).toContainText('26,310');
	await expect(page.getByTestId('history')).toContainText(/4\s*req-settled\s*Held/);
	await expect(page.getByTestId('history')).toContainText(/5\s*evt-settled\s*Settled/);
	await noHorizontalScroll(page);
});

// Every Rust receipt history: run its command, then check the receipt page shows the same request, cost and balance.
const STATES = [
	['req-settled', 200, 'Settled', 'Charged: $0.01'],
	['req-held', 202, 'Held', 'Held: $0.01'],
	['req-pending', 202, 'Pending', 'Held while usage is reconciled: $0.05'],
	['req-denied', 402, 'Denied', 'Required: $100.00'],
	['req-released', 503, 'Released', 'Released: $0.10'],
	['req-split', 200, 'Settled', 'Charged: $1.00'],
	['req-corrected', 200, 'Corrected', 'Refunded: $0.00076'],
	['.', 200, 'Settled', 'Charged: $0.00015314'],
	['..', 200, 'Released', 'Released: $0.20']
] as const;

for (const [request, http, label, headline] of STATES) {
	test(`${label.toLowerCase()} ${request}: command, request, cost and balance`, async ({ page }) => {
		const expected = latest(request);
		await page.goto('/start');
		const { status, body } = run(await page.getByTestId(`example-${request}`).innerText());
		expect(status).toBe(http);
		// The corrected example and the two that repeat an earlier item and state ("." and "..") are read back through
		// the receipts API; the others come back as replies.
		const readBack = ['req-corrected', '.', '..'].includes(request);
		expect(Array.isArray(body)).toBe(readBack);
		const reply = readBack ? body.at(-1) : body.gannet.receipt;
		expect(reply.request).toBe(request);
		expect(reply.balance).toEqual(expected.balance);

		await page.goto(receiptHref(request));
		await expect(page).toHaveURL(receiptHref(request));
		await expect(page.getByTestId('status')).toHaveText(label);
		await expect(page.getByTestId('headline')).toContainText(headline);
		await expectBalance(page, reply.balance);
		if (!readBack) expect(await amounts(page.getByTestId('headline'))).toEqual([body.gannet.receipt.amount]);
		// A history of more than one receipt is listed whole, its own events in order.
		const events = histories.get(request)!.map((r) => r.event);
		if (events.length > 1) expect(await page.getByTestId('history').locator('code').allTextContents()).toEqual(events);
		if (expected.status === 'denied') {
			await expect(page.getByTestId('headline')).toContainText('Nothing was charged. This request needed $100.00 and $5.93 was spendable.');
			await expect(page.getByTestId('split')).toHaveCount(0);
			expect(body.error.type).toBe('insufficient_funds');
		}
		if (expected.status === 'corrected') {
			await expect(page.getByTestId('headline')).toContainText('evt-corrected-settle (sequence 12)');
			expect(reply.refunded.total).toBe('0.000760000000');
			// T2: Rust's 4,000-in, 1,000-out charge, shown exactly as sent.
			const t2 = page.getByTestId('history').locator('tr', { has: page.locator('th', { hasText: /^12$/ }) });
			await expect(t2).toContainText('Charged: $0.00076');
			expect(await amounts(t2)).toEqual(['0.000760000000']);
		}
		if (request === 'req-split') {
			expect(await amounts(page.getByTestId('split'))).toEqual(['0.930000000000', '0.070000000000', '1.000000000000']);
		}
		await noHorizontalScroll(page);
	});
}

test('all six plans: Rust quotes, ceilings, features and supply states', async ({ page }) => {
	expect(plans.map((p) => p.id)).toEqual(['usd20', 'usd100', 'usd250', 'usd500', 'usd1000', 'usd2000']);
	for (const plan of plans) {
		await page.goto(`/start?plan=${plan.id}`);
		await expectQuote(page, plan.id, 1);
		await expect(page.getByTestId('ceilings')).toContainText(fact('Tokens per minute', count(plan.ceilings.tokens_per_minute)));
	}
	await page.goto('/');
	for (const plan of plans) {
		const row = page.locator(`tr[data-plan="${plan.id}"]`);
		expect(await amounts(row)).toEqual([plan.seat_price, plan.monthly_credit]);
		await expect(row).toContainText('Not qualified');
		await expect(page.locator(`tr[data-ceilings="${plan.id}"]`)).toContainText(count(plan.ceilings.calls_per_minute));
	}
	await expect(page.locator('tr[data-ceilings="usd2000"]')).toContainText('Priority support');
	for (const model of catalog.models) {
		const row = page.locator(`tr[data-model="${model.id}"]`);
		expect(await amounts(row)).toEqual([model.input, model.output, model.cached]);
		await expect(row).toContainText('Not published');
	}
	const bands = page.getByTestId('burst-bands');
	for (const band of catalog.burst!.bands) await expect(bands).toContainText(fact(`×${band.ratio_up_to}`, `×${band.price_multiplier}`));
	await expect(page.getByTestId('price-version')).toHaveText('2026-12-18');
	await expect(page.getByTestId('pending-from-core')).toContainText('Extra snapshot fee');
	await noHorizontalScroll(page);
});

test('seat quotes come from Rust; other seat counts are refused, never computed', async ({ page }) => {
	for (const [tier, seats] of [['usd20', 5], ['usd20', 20], ['usd100', 6], ['usd2000', 3]] as const) {
		await page.goto(`/start?plan=${tier}&seats=${seats}`);
		await expectQuote(page, tier, seats);
	}
	await page.goto('/start?plan=usd250&seats=3');
	await expect(page.getByTestId('incompatible')).toContainText('quote_not_simulated');
	await expect(page.getByTestId('limits')).toHaveCount(0);
	for (const seats of ['0', '9007199254740992', '1.5', 'two']) {
		await page.goto(`/start?plan=usd20&seats=${seats}`);
		await expect(page.getByTestId('seats-error')).toContainText('Nothing was quoted');
		await expect(page.getByLabel('Seats')).toHaveAttribute('aria-invalid', 'true');
	}
});

test('a quote for another plan is refused, never shown, and asking again recovers', async ({ page }) => {
	await page.goto('/start?plan=usd20&seats=5&sim=substitute-quote');
	const alert = page.getByTestId('incompatible');
	await expect(alert).toHaveAttribute('role', 'alert');
	await expect(alert).toContainText("This quote can't be shown. It doesn't match the gannet-core contract");
	await expect(alert).toContainText('$.tier: expected "usd20", the tier asked for');
	await expect(page.getByTestId('limits')).toHaveCount(0);
	await expect(page.getByText('$600.00')).toHaveCount(0);
	await page.getByLabel('Seats').fill('5');
	await page.getByLabel('Seats').press('Enter');
	await expect(page).not.toHaveURL(/sim=/);
	await expect(page).toHaveURL(/plan=usd20&seats=5/);
	await expect(page.getByTestId('limits')).toBeVisible();
	await expectQuote(page, 'usd20', 5);
	await expect(page.getByTestId('incompatible')).toHaveCount(0);
});

// Replies for req-split that are not its whole history: the generated client refuses what the reply alone shows,
// the page what only the core's ledger knows. Nothing from them reaches the page.
const CONTRACT = "It doesn't match the gannet-core contract";
const LEDGER = "gannet-core's reply isn't the receipt history asked for";
for (const [sim, why, detail] of [
	['substitute', CONTRACT, '$[0].request: expected "req-split", the request asked for'],
	['mix', CONTRACT, '$[2].request: expected "req-split", the request asked for'],
	['empty', CONTRACT, '$: expected at least one receipt: a request without any is a 404'],
	['duplicate', CONTRACT, '$[2].sequence: expected more than $[1].sequence: receipts come in sequence order'],
	['reorder', CONTRACT, '$[0].event: expected "req-split": a history opens with the hold or denial whose event is its request'],
	['truncate', LEDGER, 'the reply had 1 of 2 events'],
	['foreign', LEDGER, 'the reply held receipts for a different account'],
	['rename', LEDGER, "the reply's events don't match the ledger"]
] as const) {
	test(`receipt detail: a ${sim} reply is refused, nothing from it shown, then it recovers`, async ({ page }) => {
		await page.goto(`/receipts/req-split?sim=${sim}:req-split`);
		const alert = page.getByTestId('incompatible');
		await expect(alert).toHaveAttribute('role', 'alert');
		await expect(alert).toContainText(`This receipt history can't be shown. ${why}`);
		await expect(alert).toContainText(detail);
		await expect(page.locator('data')).toHaveCount(0);
		for (const id of ['status', 'headline', 'balance', 'history', 'details']) await expect(page.getByTestId(id)).toHaveCount(0);
		await expect(page.locator('main')).not.toContainText('acct_other');
		await page.goto('/receipts/req-split');
		await expect(page.getByTestId('status')).toHaveText('Settled');
		await expectBalance(page, latest('req-split').balance);
		await noHorizontalScroll(page);
	});
}

test('receipt detail: genuine zero is money, a missing balance is refused as damaged', async ({ page }) => {
	await page.goto('/receipts/req-split?sim=zero:req-split');
	expect(await amounts(page.getByTestId('balance'))).toEqual(Array(4).fill('0.000000000000'));
	await expect(page.getByTestId('balance')).toContainText(fact('Spendable', '$0.00'));
	await page.goto('/receipts/req-split?sim=missing:req-split');
	await expect(page.getByTestId('incompatible')).toContainText("It doesn't match the gannet-core contract");
	await expect(page.getByTestId('balance')).toHaveCount(0);
});

test('the 1.0.0 catalog still reads, with plans, quotes and bursts marked pending', async ({ page }) => {
	await page.goto('/?sim=contract-1.0.0');
	await expect(page.locator('tr[data-plan="20"]')).toContainText('Pending from gannet-core');
	await expect(page.getByTestId('burst-bands')).toHaveCount(0);
	const pending = page.getByTestId('pending-from-core');
	await expect(pending).toContainText('Seat quotes');
	await expect(pending).toContainText('Paid burst price bands');
	await noHorizontalScroll(page);
});

test('keyboard only: pricing to quote to receipt', async ({ page, isMobile }) => {
	test.skip(isMobile, 'keyboard journey runs on the desktop project');
	await page.goto('/');
	await tabTo(page, page.getByRole('link', { name: 'Plan your first request' }));
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/start$/);

	await tabTo(page, page.getByLabel('Plan'));
	await page.keyboard.press('ArrowDown');
	await tabTo(page, page.getByLabel('Seats'));
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.type('6');
	await tabTo(page, page.getByLabel('Model'));
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowDown');
	await tabTo(page, page.getByRole('button', { name: 'Show price and limits' }));
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/plan=usd100&seats=6&model=qwen3\.8-27b/);
	await expect(page.getByTestId('price')).toContainText('$1.97 per million tokens');
	await expectQuote(page, 'usd100', 6);
	await expect(page.getByTestId('capacity')).toContainText('Simulated: capacity available');

	const { status, body } = run(await page.getByTestId('command').innerText());
	expect([status, body.id]).toEqual([202, 'req-pending']);

	await tabTo(page, page.getByRole('navigation').getByRole('link', { name: 'Receipts' }));
	await page.keyboard.press('Enter');
	await tabTo(page, page.getByLabel('Request ID'));
	await page.keyboard.type(body.id);
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(`/receipts/${body.id}`);
	await expect(page.getByTestId('status')).toHaveText('Pending');
	await expectBalance(page, body.gannet.receipt.balance);
});

test('client navigation shows loading, then capacity', async ({ page }) => {
	await page.goto('/start');
	await page.getByRole('link', { name: 'Slow capacity check' }).click();
	await expect(page.getByTestId('loading')).toBeVisible();
	await expect(page.getByTestId('capacity')).toContainText('Simulated: capacity available', { timeout: 10_000 });
	await expect(page).toHaveURL(/sim=slow/);
	await expect(page.getByTestId('loading')).toHaveCount(0);
});

test.describe('without JavaScript', () => {
	test.use({ javaScriptEnabled: false });

	test('a slow capacity check still ends in an answer, never an endless loading state', async ({ page }) => {
		await page.goto('/start?sim=slow');
		await expect(page.getByTestId('capacity')).toContainText('Simulated: capacity available');
		await expect(page.getByTestId('loading')).toHaveCount(0);
		await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
	});

	test('a failed capacity check is an alert with a retry link', async ({ page }) => {
		await page.goto('/start?sim=failure');
		await expect(page.getByRole('alert')).toContainText('The capacity check failed');
		await expect(page.getByRole('link', { name: 'Try again' })).toHaveAttribute('href', /sim=failure/);
	});

	test('choosing a plan and seats and looking up a receipt work as plain forms', async ({ page }) => {
		await page.goto('/start');
		await page.getByLabel('Plan').selectOption('usd2000');
		await page.getByLabel('Seats').fill('3');
		await page.getByRole('button', { name: 'Show price and limits' }).click();
		await expectQuote(page, 'usd2000', 3);
		await page.goto('/receipts');
		await page.getByLabel('Request ID').fill('req-denied');
		await page.getByRole('button', { name: 'Find receipt' }).click();
		await expect(page).toHaveURL('/receipts/req-denied');
		await expect(page.getByTestId('status')).toHaveText('Denied');
	});
});

test('no capacity: the page says so before spending, and the command is refused with nothing charged', async ({ page }) => {
	await page.goto('/start?sim=no-capacity');
	await expect(page.getByTestId('capacity')).toContainText('Simulated: no capacity');
	await expect(page.getByTestId('expect')).toContainText('nothing is charged');
	const { status, body } = run(await page.getByTestId('command').innerText());
	expect([status, body.error.type]).toEqual([503, 'no_capacity']);
	expect(body.gannet.receipt).toBeUndefined();
});

test('models without qualified supply say so and the simulation refuses them', async ({ page }) => {
	await page.goto('/start?model=kimi-k3.1-pro');
	await expect(page.getByTestId('capacity')).toContainText('Simulated: not qualified');
	const { status, body } = run(await page.getByTestId('command').innerText());
	expect([status, body.error.type]).toEqual([503, 'model_not_qualified']);
});

test('capacity service failure shows an alert and a retry', async ({ page }) => {
	await page.goto('/start?sim=failure');
	const alert = page.getByRole('alert');
	await expect(alert).toContainText('The capacity check failed');
	await expect(alert).toContainText('Nothing was charged');
	await expect(alert.getByRole('link', { name: 'Try again' })).toHaveAttribute('href', /sim=failure/);
});

test('API failure states from the simulation, with Rust error bodies on the read API', async ({ baseURL }) => {
	const key = `-H 'Authorization: Bearer gnt_sim_public_placeholder'`;
	const json = `-H 'Content-Type: application/json'`;
	const chat = `curl -sS -X POST ${baseURL}/sim/v1/chat/completions ${json}`;
	const ds = `-d '{"model":"deepseek-v4.1-flash-1214","messages":[]}'`;

	expect(run(`${chat} ${ds}`).status).toBe(401);
	const failure = run(`${chat} ${key} -H 'Gannet-Simulate: failure' ${ds}`);
	expect([failure.status, failure.body.error.type]).toEqual([503, 'service_unavailable']);
	const unknown = run(`${chat} ${key} -d '{"model":"gpt-unknown"}'`);
	expect([unknown.status, unknown.body.error.type]).toEqual([404, 'model_not_found']);
	const size = run(`curl -sS -X POST ${baseURL}/sim/v1/machines ${key} ${json} -d '{"size":"huge"}'`);
	expect([size.status, size.body.error.type]).toEqual([404, 'size_not_found']);
	const missing = run(`curl -sS ${baseURL}/sim/v1/receipts/req-nope ${key}`);
	expect([missing.status, missing.body]).toEqual([404, JSON.parse(files['errors/unknown-request.json'])]);
	// Each key reads one account's receipts, so a read with no key is refused.
	const keyless = run(`curl -sS ${baseURL}/sim/v1/receipts/req-held`);
	expect([keyless.status, keyless.body.code]).toEqual([401, 'invalid_api_key']);
	const seats = run(`curl -sS '${baseURL}/sim/v1/plans/usd20/quote?seats=0'`);
	expect([seats.status, seats.body]).toEqual([400, JSON.parse(files['errors/invalid-seats.json'])]);
	const q = run(`curl -sS '${baseURL}/sim/v1/plans/usd20/quote?seats=5'`);
	expect([q.status, q.body]).toEqual([200, JSON.parse(files['quotes/usd20x5.json'])]);
});

test("a receipt history with an unsafe integer is refused, never half shown", async ({ page }) => {
	// Rust's damaged example is a reply for req-settled, so it is served as one.
	await page.goto('/receipts/req-settled?sim=unsafe:req-settled');
	await expect(page.getByTestId('incompatible')).toContainText("This receipt history can't be shown");
	await expect(page.getByTestId('incompatible')).toContainText('$[1].sequence: expected an integer within ±(2^53 - 1)');
	await expect(page.getByTestId('balance')).toHaveCount(0);
	await expect(page.locator('data')).toHaveCount(0);
});

test('unknown receipt is a clear 404', async ({ page }) => {
	const response = await page.goto('/receipts/req-does-not-exist');
	expect(response?.status()).toBe(404);
	await expect(page.getByRole('alert')).toContainText('No receipt for request req-does-not-exist');
});

test('legacy GLM links show the exact route and refuse the command without a receipt', async ({ page }) => {
	for (const [old, id] of [
		['glm-5.3-flash-conditional', 'glm-5.3-flash-fenrirone'],
		['glm-5.3-flash', 'glm-5.3-flash-openscale']
	]) {
		const model = catalog.models.find((m) => m.id === id)!;
		await page.goto(`/start?model=${old}`);
		await expect(page.getByLabel('Model', { exact: true })).toHaveValue(id);
		await expect(page.getByTestId('price')).toContainText(id);
		expect(await amounts(page.getByTestId('price'))).toEqual([model.input, model.output, model.cached]);
		await expect(page.getByTestId('capacity')).toContainText('Simulated: not qualified');
		const command = await page.getByTestId('command').innerText();
		expect(command).toContain(`"model":"${id}"`);
		const { status, body } = run(command);
		expect([status, body.error.type]).toEqual([503, 'model_not_qualified']);
		expect(body.gannet.receipt).toBeUndefined();
		await noHorizontalScroll(page);
	}
});

test('invalid model links withhold results and offer a way back to model selection', async ({ page, isMobile }) => {
	for (const query of ['model=missing', 'model=', 'model=qwen3.8-27b&model=minimax-m4']) {
		expect((await page.goto(`/start?${query}`))?.status()).toBe(400);
		await expect(page.getByRole('alert')).toContainText('Choose exactly one model');
		await expect(page.locator('main data, main pre, [data-testid="capacity"]')).toHaveCount(0);
	}
	const choose = page.getByRole('link', { name: 'Choose a plan and model' });
	if (isMobile) await choose.tap();
	else {
		await tabTo(page, choose);
		await page.keyboard.press('Enter');
	}
	await expect(page.getByLabel('Model', { exact: true })).toBeVisible();
});

const AXE_PAGES = [
	['/', 'pricing'],
	['/?sim=contract-1.0.0', 'pricing-contract-1.0.0'],
	['/start', 'start'],
	['/start?model=glm-5.3-flash-conditional', 'start-legacy-glm'],
	['/start?model=unknown', 'start-invalid-model'],
	['/start?plan=usd250&seats=3', 'start-quote-not-simulated'],
	['/start?seats=0', 'start-invalid-seats'],
	['/start?sim=no-capacity', 'start-no-capacity'],
	['/start?sim=failure', 'start-service-failure'],
	['/start?model=kimi-k3.1-pro', 'start-unqualified'],
	['/receipts', 'receipts'],
	...STATES.map(([request, , label]) => [receiptHref(request), `receipt-${label.toLowerCase()}-${request}`] as const),
	['/receipts/req-settled?sim=unsafe:req-settled', 'receipt-incompatible'],
	['/start?plan=usd20&seats=5&sim=substitute-quote', 'start-substituted-quote'],
	['/receipts/req-held?sim=mix:req-held', 'receipt-mixed-history'],
	['/receipts/req-does-not-exist', 'receipt-not-found']
] as const;

for (const [path, name] of AXE_PAGES) {
	test(`axe: ${name}`, async ({ page }, info) => {
		await page.goto(path);
		const results = await new AxeBuilder({ page })
			.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
			.analyze();
		await info.attach(`axe-${name}`, {
			body: JSON.stringify({ path, passes: results.passes.length, violations: results.violations }, null, 2),
			contentType: 'application/json'
		});
		expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([]);
		await noHorizontalScroll(page);
	});
}

test('prior links select their original plan and request without a fallback', async ({ page }) => {
	for (const plan of ['100', 'seat_100']) {
		await page.goto(`/start?plan=${plan}&seats=6&model=qwen3.8-27b`);
		await expect(page.getByLabel('Plan', { exact: true })).toHaveValue('usd100');
		await expectQuote(page, 'usd100', 6);
		await expect(page.getByTestId('price')).toContainText('qwen3.8-27b');
		await noHorizontalScroll(page);
	}
	for (const query of ['plan=999', 'plan=100&plan=20']) {
		expect((await page.goto(`/start?${query}`))?.status()).toBe(400);
		await expect(page.getByTestId('limits')).toHaveCount(0);
	}
	await page.goto('/receipts?id=req-denied');
	await expect(page).toHaveURL('/receipts/req-denied');
	await expect(page.getByTestId('status')).toHaveText('Denied');
	await page.goto('/receipts?id=..');
	await expect(page).toHaveURL('/receipts?request=..');
	await expect(page.getByTestId('status')).toHaveText('Released');
	expect((await page.goto('/receipts?id=req-denied&request=req-held'))?.status()).toBe(400);
});

test('prior pricing and receipt checks retain exact charges, supply labels and failures', async ({ page, baseURL }) => {
	await page.goto('/');
	for (const model of catalog.models) {
		await expect(page.locator(`tr[data-model="${model.id}"]`)).toContainText('Not qualified');
	}
	for (const machine of catalog.machines) {
		expect(await amounts(page.locator(`tr[data-machine="${machine.size}"]`))).toEqual([machine.hourly]);
	}
	await expect(page.getByTestId('pending-from-core')).toContainText('Standard workload estimate');
	await noHorizontalScroll(page);
	await page.goto('/start?plan=20&model=deepseek-v4.1-flash-1214');
	await expect(page.getByTestId('price')).toContainText('$0.0048 per million tokens');
	await expect(page.getByTestId('price')).toContainText('$0.38 per million tokens');
	const { body } = run(await page.getByTestId('command').innerText());
	await page.goto(body.gannet.receipt.url);
	await expect(page.getByTestId('lines')).toContainText('$0.0099978');
	await expectBalance(page, body.gannet.receipt.balance);
	const key = "-H 'Authorization: Bearer gnt_sim_public_placeholder'";
	const unsupported = run(`curl -sS ${baseURL}/sim/v1/chat/completions ${key} --header 'Content-Type: application/json' -H 'Gannet-Simulate: corrected' -d '{"model":"deepseek-v4.1-flash-1214"}'`);
	expect([unsupported.status, unsupported.body.error.type]).toEqual([400, 'no_simulation_example']);
	const broken = run(`curl -sS ${baseURL}/sim/v1/receipts/req-settled ${key} -H 'Gannet-Simulate: damage:req-settled'`);
	expect(broken.body.at(-1).charged.total).toBeUndefined();
	await page.goto('/receipts/req-settled?sim=damage:req-settled');
	await expect(page.getByTestId('incompatible')).toContainText('$[1].charged.total: expected a value');
	await expect(page.locator('main data')).toHaveCount(0);
	await expect(page.getByTestId('balance')).toHaveCount(0);
});
