// T4 · A developer's first visit, on gannet-core contract v1 examples and the simulated API.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseCatalog, parseReceipt, type Receipt } from '../../src/lib/contract.ts';

const catalog = parseCatalog(JSON.parse(readFileSync('contract/gannet-core-v1/catalog.json', 'utf8')));
const count = (n: number) => n.toLocaleString('en-US');
const planId = (seat: string) => seat.split('.')[0];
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

function run(command: string): { status: number; body: Record<string, any> } {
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

test('price, limits and capacity, then the command, its request, cost and balance on the receipt', async ({ page }) => {
	await page.goto('/start?plan=20&model=deepseek-v4.1-flash-1214');
	const banner = page.getByTestId('synthetic-banner');
	await expect(banner).toContainText('TogetherWeOwn/gannet-core@b14ab82');
	await expect(banner).toContainText('2026-12-18');

	const model = catalog.models.find((m) => m.id === 'deepseek-v4.1-flash-1214')!;
	expect(await amounts(page.getByTestId('price'))).toEqual([model.input, model.output, model.cached]);
	await expect(page.getByTestId('price')).toContainText('$0.095 per million tokens');
	await expect(page.getByTestId('price')).toContainText('$0.0048 per million tokens');
	await expect(page.getByTestId('price')).toContainText(fact('Context and capability', 'Not published'));

	const limits = page.getByTestId('limits');
	await expect(limits).toContainText('$20.00');
	await expect(limits).toContainText('5 base');
	await expect(limits).toContainText('500,000 base');
	await expect(limits).toContainText(fact('Ceilings with paid bursts', 'Pending from gannet-core'));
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
	await expect(page.getByTestId('lines')).toContainText('$0.0099978');
	await noHorizontalScroll(page);
});

// Every Rust receipt example: run its command, then check the receipt page shows the same request, cost and balance.
const STATES = [
	['settled', 'req-settled', 200, 'Settled', 'Charged: $0.01'],
	['held', 'req-held', 202, 'Held', 'Held: $0.01'],
	['pending', 'req-pending', 202, 'Pending', 'Held while usage is reconciled: $0.05'],
	['denied', 'req-denied', 402, 'Denied', 'Required: $100.00'],
	['released', 'req-released', 503, 'Released', 'Released: $0.10'],
	['settled-split', 'req-split', 200, 'Settled', 'Charged: $1.00'],
	['corrected', 'req-corrected', 200, 'Corrected', 'Refunded: $0.00076']
] as const;

for (const [file, request, http, label, headline] of STATES) {
	test(`${label.toLowerCase()} ${request}: command, request, cost and balance`, async ({ page }) => {
		const expected = parseReceipt(JSON.parse(readFileSync(`contract/gannet-core-v1/fixtures/${file}.json`, 'utf8')));
		await page.goto('/start');
		const { status, body } = run(await page.getByTestId(`example-${request}`).innerText());
		expect(status).toBe(http);
		// The corrected example is fetched as the raw Rust receipt; the others come back as API replies.
		const reply = request === 'req-corrected' ? { request: body.request, balance: body.balance } : body.gannet.receipt;
		expect(reply.request).toBe(request);
		expect(reply.balance).toEqual(expected.balance);

		await page.goto(`/receipts/${request}`);
		await expect(page.getByTestId('status')).toHaveText(label);
		await expect(page.getByTestId('headline')).toContainText(headline);
		await expectBalance(page, reply.balance);
		if (request !== 'req-corrected') expect(await amounts(page.getByTestId('headline'))).toEqual([body.gannet.receipt.amount]);
		if (expected.status === 'denied') {
			await expect(page.getByTestId('headline')).toContainText('Nothing was charged. This request needed $100.00 and $5.93 was spendable.');
			await expect(page.getByTestId('split')).toHaveCount(0);
			expect(body.error.type).toBe('insufficient_funds');
		}
		if (expected.status === 'corrected') {
			await expect(page.getByTestId('headline')).toContainText('evt-corrected-settle (sequence 12)');
			expect(body.refunded.total).toBe('0.000760000000');
		}
		if (request === 'req-split') {
			expect(await amounts(page.getByTestId('split'))).toEqual(['0.930000000000', '0.070000000000', '1.000000000000']);
		}
		await noHorizontalScroll(page);
	});
}

test('all six plans show their own Rust limits and explicit pending and supply states', async ({ page }) => {
	expect(catalog.tiers).toHaveLength(6);
	for (const tier of catalog.tiers) {
		await page.goto(`/start?plan=${planId(tier.seat_price)}`);
		const limits = page.getByTestId('limits');
		expect((await amounts(limits))[0]).toBe(tier.monthly_credit);
		await expect(limits).toContainText(`${count(tier.calls_per_minute)} base`);
		await expect(limits).toContainText(`${count(tier.tokens_per_minute)} base`);
		await expect(limits).toContainText(fact('Live streams', count(tier.streams)));
		await expect(limits).toContainText(fact('Running machines', count(tier.computers)));
		await expect(limits).toContainText(fact('Saved slots', count(tier.saved_slots)));
		await expect(limits).toContainText(fact('Machine starts', 'Pending from gannet-core'));
	}
	await page.goto('/');
	for (const tier of catalog.tiers) {
		const row = page.locator(`tr[data-plan="${planId(tier.seat_price)}"]`);
		expect(await amounts(row)).toEqual([tier.seat_price, tier.monthly_credit]);
		await expect(row).toContainText('Not qualified');
	}
	for (const model of catalog.models) {
		const row = page.locator(`tr[data-model="${model.id}"]`);
		expect(await amounts(row)).toEqual([model.input, model.output, model.cached]);
		await expect(row).toContainText('Not published');
		await expect(row).toContainText('Not qualified');
	}
	for (const machine of catalog.machines) {
		expect(await amounts(page.locator(`tr[data-machine="${machine.size}"]`))).toEqual([machine.hourly]);
	}
	await expect(page.getByTestId('pending-from-core')).toContainText('Paid burst price bands');
	await noHorizontalScroll(page);
});

test('keyboard only: pricing to price and limits to receipt', async ({ page, isMobile }) => {
	test.skip(isMobile, 'keyboard journey runs on the desktop project');
	await page.goto('/');
	await tabTo(page, page.getByRole('link', { name: 'Plan your first request' }));
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/start$/);

	await tabTo(page, page.getByLabel('Plan'));
	await page.keyboard.press('ArrowDown');
	await tabTo(page, page.getByLabel('Model'));
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('ArrowDown');
	await tabTo(page, page.getByRole('button', { name: 'Show price and limits' }));
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/plan=100&model=qwen3\.8-27b/);
	await expect(page.getByTestId('price')).toContainText('$1.97 per million tokens');
	await expect(page.getByTestId('limits')).toContainText('15 base');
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

	test('choosing a plan and looking up a receipt work as plain forms', async ({ page }) => {
		await page.goto('/start');
		await page.getByLabel('Plan').selectOption('2000');
		await page.getByRole('button', { name: 'Show price and limits' }).click();
		await expect(page.getByTestId('limits')).toContainText('100 base');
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

test('API failure states from the simulation', async ({ baseURL }) => {
	const key = `-H 'Authorization: Bearer gnt_sim_public_placeholder'`;
	const json = `-H 'Content-Type: application/json'`;
	const chat = `curl -sS -X POST ${baseURL}/sim/v1/chat/completions ${json}`;
	const ds = `-d '{"model":"deepseek-v4.1-flash-1214","messages":[]}'`;

	expect(run(`${chat} ${ds}`).status).toBe(401);
	const failure = run(`${chat} ${key} -H 'Gannet-Simulate: failure' ${ds}`);
	expect([failure.status, failure.body.error.type]).toEqual([503, 'service_unavailable']);
	const unknown = run(`${chat} ${key} -d '{"model":"gpt-unknown"}'`);
	expect([unknown.status, unknown.body.error.type]).toEqual([404, 'model_not_found']);
	const noExample = run(`${chat} ${key} -H 'Gannet-Simulate: corrected' ${ds}`);
	expect([noExample.status, noExample.body.error.type]).toEqual([400, 'no_simulation_example']);
	const size = run(`curl -sS -X POST ${baseURL}/sim/v1/machines ${key} ${json} -d '{"size":"huge"}'`);
	expect([size.status, size.body.error.type]).toEqual([404, 'size_not_found']);
	const missing = run(`curl -sS ${baseURL}/sim/v1/receipts/req-nope ${key}`);
	expect(missing.status).toBe(404);
});

test('an incompatible receipt is refused, never half shown', async ({ page, baseURL }) => {
	const raw = run(`curl -sS ${baseURL}/sim/v1/receipts/req-incompatible -H 'Authorization: Bearer gnt_sim_public_placeholder'`);
	expect(raw.body.charged.total).toBeUndefined();
	await page.goto('/receipts/req-incompatible');
	await expect(page.getByTestId('incompatible')).toContainText("This receipt can't be shown");
	await expect(page.getByTestId('incompatible')).toContainText('receipt.charged: Instance does not have required property "total"');
	await expect(page.getByTestId('balance')).toHaveCount(0);
	await expect(page.locator('data')).toHaveCount(0);
});

test('unknown receipt is a clear 404', async ({ page }) => {
	const response = await page.goto('/receipts/req-does-not-exist');
	expect(response?.status()).toBe(404);
	await expect(page.getByRole('alert')).toContainText('No receipt for request req-does-not-exist');
});

const AXE_PAGES = [
	['/', 'pricing'],
	['/start', 'start'],
	['/start?sim=no-capacity', 'start-no-capacity'],
	['/start?sim=failure', 'start-service-failure'],
	['/start?model=kimi-k3.1-pro', 'start-unqualified'],
	['/receipts', 'receipts'],
	...STATES.map(([, request, , label]) => [`/receipts/${request}`, `receipt-${label.toLowerCase()}-${request}`] as const),
	['/receipts/req-incompatible', 'receipt-incompatible'],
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
