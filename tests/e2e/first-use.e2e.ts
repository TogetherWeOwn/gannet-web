// T4 · A developer's first visit, against the synthetic simulation (M3).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseCatalog } from '../../src/lib/contract.ts';

const catalog = parseCatalog(JSON.parse(readFileSync('fixtures/v0/catalog.json', 'utf8')));
const count = (n: number) => n.toLocaleString('en-US');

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

test('price, caps, capacity and burst settings, then the command and its receipt', async ({ page }) => {
	await page.goto('/start?plan=seat_20&model=deepseek-v4.1-flash-1214');
	await expect(page.getByTestId('synthetic-banner')).toBeVisible();

	const price = page.getByTestId('price');
	await expect(price).toContainText('deepseek-v4.1-flash-1214');
	await expect(price).toContainText('$0.095 per million tokens');
	await expect(price).toContainText('$0.38 per million tokens');
	await expect(price).toContainText('$0.0048 per million tokens');

	const limits = page.getByTestId('limits');
	await expect(limits).toContainText('5 base, up to 15 with paid bursts');
	await expect(limits).toContainText('500,000 base, up to 1,500,000 with paid bursts');
	await expect(limits).toContainText('2 (hard limit)');
	await expect(page.getByText('Not on sale', { exact: true })).toBeVisible();

	await expect(page.getByTestId('burst')).toContainText('Paid bursts are off');
	await expect(page.getByTestId('capacity')).toContainText('Capacity available');
	await expect(page.getByTestId('capacity')).toContainText('Spare capacity for paid bursts: yes');
	await noHorizontalScroll(page);

	const command = await page.getByTestId('command').innerText();
	const { status, body } = run(command);
	expect(status).toBe(200);
	expect(body.id).toBe('req_sim_ds_final');
	expect(body.gannet.synthetic).toBe(true);

	await page.goto(body.gannet.receipt.url);
	await expect(page.getByTestId('status')).toHaveText('Final');
	await expect(page.getByTestId('total')).toContainText(body.gannet.receipt.total);
	await expect(page.getByTestId('total')).toContainText('$0.000760');
	await expect(page.getByTestId('balance')).toContainText('$19.999240');
	await noHorizontalScroll(page);
});

test('all six plans show their own caps and an explicit sale state', async ({ page }) => {
	expect(catalog.plans).toHaveLength(6);
	for (const plan of catalog.plans) {
		await page.goto(`/start?plan=${plan.id}`);
		const limits = page.getByTestId('limits');
		await expect(limits).toContainText(plan.monthly_credit.display);
		await expect(limits).toContainText(
			`${count(plan.limits.calls_per_minute)} base, up to ${count(plan.ceilings.calls_per_minute)} with paid bursts`
		);
		await expect(limits).toContainText(`${count(plan.limits.streams)} (hard limit)`);
		await expect(limits).toContainText(`${count(plan.limits.running_machines)} (hard limit)`);
		await expect(limits).toContainText(
			`${count(plan.limits.starts.minute)} per minute, ${count(plan.limits.starts.hour)} per hour, ${count(plan.limits.starts.day)} per day included`
		);
		await expect(page.getByText(plan.supply.note)).toBeVisible();
	}
	await page.goto('/');
	for (const plan of catalog.plans) {
		await expect(page.locator(`tr[data-plan="${plan.id}"]`)).toContainText('Not on sale');
	}
	for (const model of catalog.models) {
		await expect(page.locator(`tr[data-model="${model.id}"]`)).toContainText(model.per_million_tokens.output.display);
	}
	await noHorizontalScroll(page);
});

test('keyboard only: pricing to price and caps to receipt', async ({ page, isMobile }) => {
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
	await expect(page).toHaveURL(/plan=seat_100&model=qwen3\.8-27b/);
	await expect(page.getByTestId('price')).toContainText('$1.97 per million tokens');
	await expect(page.getByTestId('limits')).toContainText('15 base, up to 45 with paid bursts');
	await expect(page.getByTestId('capacity')).toContainText('Capacity available');

	const { body } = run(await page.getByTestId('command').innerText());
	expect(body.id).toBe('req_sim_qwen_final');

	await tabTo(page, page.getByRole('navigation').getByRole('link', { name: 'Receipts' }));
	await page.keyboard.press('Enter');
	await tabTo(page, page.getByLabel('Request ID'));
	await page.keyboard.type(body.id);
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(`/receipts/${body.id}`);
	await expect(page.getByTestId('total')).toContainText('$0.002222');
});

test.describe('loading', () => {
	// The local preview server gzips whole responses, which hides streaming. Cloudflare streams compressed responses.
	test.use({ extraHTTPHeaders: { 'accept-encoding': 'identity' } });

	test('loading, then capacity', async ({ page }) => {
		await page.goto('/start?sim=slow', { waitUntil: 'commit' });
		const loading = page.getByTestId('capacity').getByText('Checking capacity for DeepSeek V4.1 Flash 1214…');
		await expect(loading).toBeVisible();
		await expect(loading).toHaveAttribute('aria-busy', 'true');
		await expect(page.getByTestId('capacity')).toContainText('Capacity available', { timeout: 10_000 });
		await expect(loading).toHaveCount(0);
	});
});

test('no capacity: the page says so before spending, and the command is refused with nothing charged', async ({ page }) => {
	await page.goto('/start?sim=no-capacity');
	await expect(page.getByTestId('capacity')).toContainText('No capacity');
	await expect(page.getByTestId('capacity')).toContainText('Retry after 18 Dec 2026, 06:15 UTC');
	await expect(page.getByTestId('expect')).toContainText('Nothing is charged');

	const { status, body } = run(await page.getByTestId('command').innerText());
	expect(status).toBe(503);
	expect(body.error.type).toBe('no_capacity');
	await page.goto(body.gannet.receipt.url);
	await expect(page.getByTestId('status')).toHaveText('Denied');
	await expect(page.getByTestId('denied')).toContainText('Nothing was charged ($0.00)');
});

test('no capacity for a model without a fixture receipt is still a supply error', async ({ page }) => {
	await page.goto('/start?sim=no-capacity&model=qwen3.8-27b');
	await expect(page.getByTestId('expect')).toContainText('Nothing is charged');
	const { status, body } = run(await page.getByTestId('command').innerText());
	expect([status, body.error.type]).toEqual([503, 'no_capacity']);
});

test('models without qualified supply say so and the simulation refuses them', async ({ page }) => {
	await page.goto('/start?model=kimi-k3.1-pro');
	await expect(page.getByTestId('capacity')).toContainText('Capacity not yet qualified');
	const { status, body } = run(await page.getByTestId('command').innerText());
	expect(status).toBe(503);
	expect(body.error.type).toBe('model_not_qualified');
});

test('capacity service failure shows an alert and a retry', async ({ page }) => {
	await page.goto('/start?sim=failure');
	const alert = page.getByRole('alert');
	await expect(alert).toContainText('The capacity check failed');
	await expect(alert).toContainText('Nothing was charged');
	await expect(alert.getByRole('link', { name: 'Try again' })).toHaveAttribute('href', /sim=failure/);
});

test('API failure states from the simulation', async ({ baseURL }) => {
	const base = `curl -sS ${baseURL}/sim/v1/chat/completions -H 'Content-Type: application/json'`;
	const body = `-d '{"model":"deepseek-v4.1-flash-1214","messages":[]}'`;
	const key = `-H 'Authorization: Bearer gnt_sim_public_placeholder'`;

	expect(run(`${base} ${body}`).status).toBe(401);
	const failure = run(`${base} ${key} -H 'Gannet-Simulate: failure' ${body}`);
	expect([failure.status, failure.body.error.type]).toEqual([503, 'service_unavailable']);
	const denied = run(`${base} ${key} -H 'Gannet-Simulate: denied' ${body}`);
	expect([denied.status, denied.body.id]).toEqual([429, 'req_sim_ds_denied_limit']);
	const pending = run(`${base} ${key} -H 'Gannet-Simulate: pending' ${body}`);
	expect([pending.status, pending.body.gannet.receipt.status]).toEqual([202, 'pending']);
});

test('denied receipt explains the limit, reset time and remedy', async ({ page }) => {
	await page.goto('/receipts/req_sim_ds_denied_limit');
	await expect(page.getByTestId('status')).toHaveText('Denied');
	const denied = page.getByTestId('denied');
	await expect(denied).toContainText('allows 5 calls per minute and paid bursts are off');
	await expect(denied).toContainText('Retry after 18 Dec 2026, 06:01 UTC');
	await expect(denied).toContainText('$100 seat');
});

test('pending receipt shows the held amount, spendable balance and remedy', async ({ page }) => {
	await page.goto('/receipts/req_sim_ds_pending');
	await expect(page.getByTestId('status')).toHaveText('Pending');
	await expect(page.getByTestId('pending')).toContainText('$0.004000 is held, not charged');
	await expect(page.getByTestId('balance')).toContainText('$19.996000');
	await expect(page.getByTestId('total')).toHaveCount(0);
});

test('an incompatible receipt is refused, never half shown', async ({ page }) => {
	await page.goto('/receipts/req_sim_incompatible');
	await expect(page.getByTestId('incompatible')).toContainText("This receipt can't be shown");
	await expect(page.getByTestId('incompatible')).toContainText('receipt.total');
	await expect(page.getByTestId('balance')).toHaveCount(0);
});

test('unknown receipt is a clear 404', async ({ page }) => {
	const response = await page.goto('/receipts/req_does_not_exist');
	expect(response?.status()).toBe(404);
	await expect(page.getByRole('alert')).toContainText('No receipt with request ID req_does_not_exist');
});

const AXE_PAGES = [
	['/', 'pricing'],
	['/start', 'start'],
	['/start?sim=slow', 'start-loaded-after-slow'],
	['/start?sim=no-capacity', 'start-no-capacity'],
	['/start?sim=failure', 'start-service-failure'],
	['/start?model=kimi-k3.1-pro', 'start-unqualified'],
	['/receipts', 'receipts'],
	['/receipts/req_sim_ds_final', 'receipt-final'],
	['/receipts/req_sim_ds_pending', 'receipt-pending'],
	['/receipts/req_sim_ds_denied_limit', 'receipt-denied'],
	['/receipts/req_sim_incompatible', 'receipt-incompatible'],
	['/receipts/req_does_not_exist', 'receipt-not-found']
] as const;

for (const [path, name] of AXE_PAGES) {
	test(`axe: ${name}`, async ({ page }, info) => {
		await page.goto(path);
		await expect(page.getByTestId('capacity').getByText('Checking capacity')).toHaveCount(0, { timeout: 10_000 });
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
