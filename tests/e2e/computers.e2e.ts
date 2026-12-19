import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

async function openComputers(request: APIRequestContext, page: Page) {
	const world = await request.post('/sim/v1/identity/worlds', { headers: { 'content-type': 'application/json' } });
	const { users, teams } = await world.json();
	await page.goto('/signin', { waitUntil: 'networkidle' });
	await page.getByLabel('Fictional user ID').fill(users.ana);
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(page).toHaveURL(/\/account$/);
	await page.getByRole('link', { name: 'Computers' }).click();
	await expect(page.getByText('No isolated computer service', { exact: false })).toBeVisible();
	await page.getByLabel('Switch account').selectOption(teams.first);
	await page.getByRole('button', { name: 'Switch' }).click();
	await expect(page.getByTestId('account-context')).toContainText(teams.first);
	await expect(page).toHaveURL(/\/account$/);
	await page.getByRole('link', { name: 'Computers' }).click();
	await expect(page.getByText(/Browser test fixture/)).toBeVisible();
	return { users, teams };
}

test('T2 and T9 browser replies show the shared wallet, then preserve a missing stop through reload', async ({ request, page }) => {
	const { users, teams } = await openComputers(request, page);
	const balance = page.getByTestId('computer-balance');
	await expect(balance.locator('data').last()).toHaveAttribute('value', '0.800000000000');
	await expect(page.getByRole('region', { name: 'Job machine80' }).getByRole('heading')).toHaveText('Default · Removed');
	await expect(page.getByRole('region', { name: 'Job machine80' })).toContainText('Charged $8.00');
	await expect(page.getByRole('region', { name: 'Job machine2' })).toContainText('Charged $0.20');
	await page.getByRole('button', { name: 'Start · start fee $0.00' }).press('Enter');
	const stop = page.getByRole('button', { name: 'Stop', exact: true });
	await expect(stop).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Default · Running' })).toBeVisible();
	await expect(balance.locator('data').first()).toHaveAttribute('value', '0.700000000000');
	await stop.click();
	await expect(page.getByRole('alert')).toContainText('New starts are paused');
	await expect(page.getByRole('heading', { name: 'Default · Awaiting confirmation' })).toBeVisible();
	const reload = await page.reload();
	expect(reload?.headers()['cache-control']).toBe('no-store');
	await expect(page.getByRole('alert')).toContainText('New starts are paused');
	await expect(balance.locator('data').nth(1)).toHaveAttribute('value', '0.100000000000');
	await expect(page.getByRole('button', { name: /Start ·|Fork ·|Resume/ })).toHaveCount(0);
	await expect(page.getByText(/Held while usage is reconciled/)).toContainText('$0.10');
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
	const check = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
	expect(check.violations).toEqual([]);

	await request.post('/sim/v1/identity/events', { data: { type: 'member_removed', user: users.ana, account: teams.first } });
	await page.reload();
	await expect(page).toHaveURL(/\/signin/);
	await expect(balance).toHaveCount(0);
});

test('kept and refused jobs render, then an unknown job state hides credit, receipts and controls', async ({ request, page }) => {
	await openComputers(request, page);
	const kept = page.getByRole('region', { name: 'Job machine2' });
	await expect(kept.getByRole('heading')).toHaveText('Default · Stopped and kept');
	await kept.getByRole('button', { name: /Resume kept machine/ }).click();
	const refused = page.getByRole('region').filter({ has: page.getByRole('heading', { name: 'Default · Refused' }) });
	await expect(refused).toContainText('Released $0.10');
	await expect(refused.getByRole('button')).toHaveCount(0);
	await expect(page.getByTestId('computer-balance').locator('data').first()).toHaveAttribute('value', '0.800000000000');
	await kept.getByRole('button', { name: 'Remove computer' }).click();
	await expect(page.getByRole('alert')).toContainText('No confirmation for request');
	const hidden = async () => {
		await expect(page.getByText(/We could not verify the computer status/)).toBeVisible();
		await expect(page.getByTestId('computer-balance')).toHaveCount(0);
		await expect(page.getByRole('region', { name: /^Job / })).toHaveCount(0);
		await expect(page.locator('input[name="op"]')).toHaveCount(0);
		await expect(page.locator('body')).not.toContainText('unexpected_state');
	};
	await hidden();
	await page.goto('/account/computers');
	await hidden();
});
