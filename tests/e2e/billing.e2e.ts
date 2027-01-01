import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const path = '/account/billing?billing=';

async function owner(page: Page) {
	const created = await page.request.post('/sim/v1/identity/worlds', { headers: { 'content-type': 'application/json' } });
	expect(created.status()).toBe(201);
	const world = await created.json();
	await page.goto('/signin', { waitUntil: 'networkidle' });
	await page.getByLabel('Fictional user ID').fill(world.users.ana);
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(page).toHaveURL(/\/account$/);
	await page.getByLabel('Switch account').selectOption(world.teams.first);
	await page.getByRole('button', { name: 'Switch' }).click();
	await expect(page.getByTestId('account-context')).toContainText(world.teams.first);
}

// Every button on the page except the two that switch the account and sign out.
const offers = (page: Page) => page.locator('main button').filter({ hasNotText: /^\s*(Switch|Sign out)\s*$/ });

test('six owner snapshots show the signed-in plan, exact credit and invoice', async ({ page }) => {
	await owner(page);
	for (const [tier, grant] of [['20', '20'], ['100', '105'], ['250', '268'], ['500', '545'], ['1000', '1110'], ['2000', '2250']]) {
		const response = await page.goto(path + 'usd' + tier);
		expect(response?.headers()['cache-control']).toBe('no-store');
		const billing = page.getByTestId('billing');
		await expect(billing.locator('data').first()).toHaveAttribute('value', grant + '.000000000000');
		await expect(billing).toContainText('Off');
		const invoice = page.getByRole('row').filter({ hasText: 'inv1' });
		await expect(invoice.locator('data').nth(0)).toHaveAttribute('value', tier + '.000000000000');
		await expect(invoice.locator('data').nth(1)).toHaveAttribute('value', grant + '.000000000000');
	}
	const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
	expect(axe.violations).toEqual([]);
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test('a $95 upgrade still awaits payment after reload. The $5 monthly balance is unchanged', async ({ page }) => {
	await owner(page);
	await page.goto(path + 'upgrade');
	await page.getByRole('button', { name: 'Preview upgrade' }).click();
	await expect(page.getByTestId('quote').locator('dd')).toHaveText(['$100.00', '$5.00', '$95.00', '$105.00', '$5.00']);
	const key = await page.getByRole('region', { name: 'Review upgrade' }).locator('input[name=key]').inputValue();
	await page.getByRole('button', { name: 'Confirm test checkout' }).click();
	await expect(page.getByRole('status')).toContainText(key);
	await page.goto(path + 'upgrade');
	await page.reload();
	const row = page.getByRole('row').filter({ hasText: key });
	await expect(row).toHaveCount(1);
	await expect(row).toContainText('Awaiting payment');
	await expect(row.locator('data')).toHaveText(['$95.00', '$0.00', '$0.00']);
	await expect(page.getByTestId('billing').locator('data').first()).toHaveText('$5.00');
	await expect(page.getByTestId('late')).toContainText('cannot tell whether billing still accepts the payment');
});

test('a confirmed checkout keeps its reference while billing cannot be read', async ({ page }) => {
	await owner(page);
	await page.goto(path + 'unread');
	await page.getByRole('button', { name: 'Preview upgrade' }).click();
	const key = await page.getByRole('region', { name: 'Review upgrade' }).locator('input[name=key]').inputValue();
	await page.getByRole('button', { name: 'Confirm test checkout' }).click();
	const settled = page.getByTestId('settled');
	for (let n = 0; n < 2; n++) {
		await expect(page.getByRole('alert')).toContainText('Billing is unavailable');
		await expect(settled).toContainText(`Billing recorded checkout ${key}. This page cannot show its payment status now. Do not buy it again.`);
		await expect(offers(page)).toHaveCount(0);
		await page.goto(path + 'unread');
	}
	const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
	expect(axe.violations).toEqual([]);
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
	await page.goto(path + 'upgrade');
	await expect(page.getByTestId('unpaid')).toContainText(`Upgrade, $95.00. Reference ${key}`);
	await expect(page.getByRole('row').filter({ hasText: key })).toHaveCount(1);
});

test('an unpaid renewal and a payment that bought nothing say what stopped, and offer nothing that cannot work', async ({ page }) => {
	await owner(page);
	await page.goto(path + 'lapsed');
	const ended = page.getByRole('region', { name: 'Spending is stopped' });
	await expect(ended).toContainText('Renewal invoice renewal awaits payment.');
	await expect(page.getByTestId('late')).toBeVisible();
	await expect(offers(page)).toHaveText(['Preview top-up']);
	await page.getByLabel('Top-up in USD').fill('200');
	await page.getByRole('button', { name: 'Preview top-up' }).click();
	await expect(page.getByTestId('quote')).toBeVisible();
	await expect(ended).toContainText('A top-up adds credit to the wallet but does not start spending again.');
	for (const name of ['lapsed', 'unused']) {
		await page.goto(path + name);
		const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
		expect(axe.violations).toEqual([]);
		expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
	}
	await expect(page.getByRole('alert')).toContainText('Billing recorded the payment of invoice seat, but gave no plan, seats or credit for it.');
	await expect(page.getByRole('alert')).toContainText('A partial refund does not. This page cannot start or promise one.');
	await expect(page.getByTestId('review').locator('dd')).toHaveText(['$10.00', '$0.00']);
});

test('an order that waits for payment is named before another purchase, also when its page was seen', async ({ page }) => {
	await owner(page);
	await page.goto(path + 'upgrade');
	await page.getByRole('button', { name: 'Preview upgrade' }).click();
	const key = await page.getByRole('region', { name: 'Review upgrade' }).locator('input[name=key]').inputValue();
	await page.getByRole('button', { name: 'Confirm test checkout' }).click();
	await expect(page.getByRole('status')).toContainText(key);
	await expect(page.getByTestId('unpaid')).toHaveCount(0);
	await page.goto(path + 'upgrade');
	await expect(page.getByTestId('unpaid')).toContainText(`Upgrade, $95.00. Reference ${key}`);
	await page.getByLabel('Top-up in USD').fill('200');
	await page.getByRole('button', { name: 'Preview top-up' }).click();
	const quote = page.getByRole('region', { name: 'Review wallet top-up' });
	await expect(quote.getByTestId('beside')).toContainText(`Upgrade, $95.00, awaiting payment. Reference ${key}`);
	await expect(page.getByTestId('unpaid')).toHaveCount(0);
	const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
	expect(axe.violations).toEqual([]);
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
	// The browser holds the form back until the owner says that this is another purchase.
	const another = quote.getByLabel('I want another purchase besides this order');
	await quote.getByRole('button', { name: 'Confirm test checkout' }).click();
	await expect(another).toBeFocused();
	await expect(quote.locator('form:invalid')).toHaveCount(1);
	await another.check();
	await expect(quote.locator('form:invalid')).toHaveCount(0);
});

test('a declined top-up is named before another one, and the page says that a late payment still buys it', async ({ page }) => {
	await owner(page);
	await page.goto(path + 'declined');
	await expect(page.getByRole('row').filter({ hasText: 'late' })).toContainText('Payment failed');
	await page.getByLabel('Top-up in USD').fill('200');
	await page.getByRole('button', { name: 'Preview top-up' }).click();
	const quote = page.getByRole('region', { name: 'Review wallet top-up' });
	await expect(quote.getByTestId('beside')).toContainText('Wallet top-up, $200.00, payment failed. Reference late');
	await expect(quote.getByTestId('beside')).toContainText('Billing still accepts a late payment for a top-up whose payment failed.');
	await expect(quote.locator('form:invalid')).toHaveCount(1);
	const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
	expect(axe.violations).toEqual([]);
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test('a long history is named in full, the orders like this one first, and the page stays usable', async ({ page }) => {
	await owner(page);
	await page.goto(path + 'history');
	await page.getByLabel('Top-up in USD').fill('200');
	await page.getByRole('button', { name: 'Preview top-up' }).click();
	const beside = page.getByTestId('beside'), rows = beside.getByRole('listitem');
	await expect(rows).toHaveCount(200);
	await expect(beside).toContainText('Check these 200 orders first');
	await expect(beside).toContainText('40 of them are for $200.00, like this top-up.');
	await expect(rows.nth(39)).toContainText('Wallet top-up, $200.00, paid.');
	await expect(rows.nth(40)).toContainText('Wallet top-up, $75.00, paid.');
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
	await page.goto(path + 'history');
	await page.getByLabel('Number of seats').fill('2');
	await page.getByRole('button', { name: 'Preview seat change' }).click();
	await expect(rows).toHaveCount(100);
	await expect(beside).toContainText('An order here does not say how many seats it changed. The account has 1 paid seat now.');
	const axe = await new AxeBuilder({ page }).include('.quote').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
	expect(axe.violations).toEqual([]);
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
	const confirm = page.getByRole('button', { name: 'Confirm test checkout' });
	await confirm.click();
	await expect(page.locator('form:invalid').filter({ has: confirm })).toHaveCount(1);
	await page.getByLabel('I want another purchase besides these orders').check();
	await expect(page.locator('form:invalid').filter({ has: confirm })).toHaveCount(0);
	await expect(confirm).toBeInViewport();
});

test('a page that names the orders again asks again, also after the owner went back to it', async ({ page }) => {
	await owner(page);
	await page.goto(path + 'declined');
	await page.getByLabel('Top-up in USD').fill('200');
	await page.getByRole('button', { name: 'Preview top-up' }).click();
	// The same checkout as an earlier build kept it. Its retry is on a page that the browser can load again.
	const confirm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Confirm test checkout' }) });
	const fields = await confirm.evaluate((form: HTMLFormElement) => [...new FormData(form)] as [string, string][]);
	const { account } = Object.fromEntries(fields);
	await page.context().addCookies([{
		name: `gannet_checkout_${account}+1-${crypto.randomUUID()}`, value: new URLSearchParams(fields.filter(([name]) => name !== 'shown' && name !== 'seal')).toString(),
		domain: 'localhost', path: '/account/billing'
	}]);
	await page.goto(path + 'declined');
	const another = page.getByLabel('I want another purchase besides this order');
	await another.check();
	await page.goto('/pricing');
	await page.goBack();
	await expect(page.getByTestId('beside')).toContainText('Reference late');
	await expect(another).not.toBeChecked();
});

test('what became of a checkout stays on the page after readings that nobody saw', async ({ page, isMobile }) => {
	await owner(page);
	await page.goto(path + 'interrupted');
	const stop = page.locator('form').filter({ has: page.getByRole('button', { name: 'Disable auto-reload' }) });
	const fields = Object.fromEntries(await stop.evaluate((form: HTMLFormElement) => [...new FormData(form)] as [string, string][]));
	await page.getByRole('button', { name: 'Preview upgrade' }).click();
	const key = await page.getByRole('region', { name: 'Review upgrade' }).locator('input[name=key]').inputValue();
	await page.getByRole('button', { name: 'Confirm test checkout' }).click();
	await expect(page.getByRole('alert')).toContainText('The result is unknown');
	// Billing takes the stop first, so it can no longer take the checkout. The answer says so, and no page shows it.
	const answer = await page.request.post(path + 'interrupted', { form: fields, headers: { origin: new URL(page.url()).origin, accept: 'text/html' } });
	expect([answer.status(), await answer.text()]).toEqual([200, expect.stringContaining('did not record checkout')]);
	await page.goto('/account');
	if (!isMobile) {
		// The owner points at a link and leaves it. The browser has then loaded the page in advance.
		const link = page.getByRole('link', { name: 'Billing', exact: true });
		await link.evaluate((a: HTMLAnchorElement, href) => { a.href = href; }, path + 'interrupted');
		await Promise.all([page.waitForResponse((response) => response.url().includes('/account/billing/__data.json')), link.hover()]);
		await page.mouse.move(0, 0);
	}
	const settled = page.getByTestId('settled');
	for (const tab of [page, await page.context().newPage(), page]) {
		await tab.goto(path + 'interrupted');
		await expect(tab.getByTestId('settled')).toContainText('did not record checkout ' + key);
	}
	// A form that the owner sends from this page shows that somebody read it.
	await page.getByLabel('Top-up in USD').fill('200');
	await page.getByRole('button', { name: 'Preview top-up' }).click();
	await expect(page.getByTestId('quote')).toBeVisible();
	await expect(settled).toHaveCount(0);
	await page.goto(path + 'interrupted');
	await expect(settled).toHaveCount(0);
});

test('a checkout with no answer keeps its reference through a refresh and is recorded once', async ({ page }) => {
	await owner(page);
	const older = await page.context().newPage();
	for (const tab of [older, page]) await tab.goto(path + 'interrupted');
	await page.getByRole('button', { name: 'Preview upgrade' }).click();
	const key = await page.getByRole('region', { name: 'Review upgrade' }).locator('input[name=key]').inputValue();
	await page.getByRole('button', { name: 'Confirm test checkout' }).click();
	await expect(page.getByRole('alert')).toContainText('The result is unknown');
	await page.goto(path + 'interrupted');
	const open = page.getByRole('region', { name: 'Checkout without a clear result' });
	await expect(open).toContainText('creates an unpaid invoice for $95.00');
	// Nothing but the retry, the two stops and links that only read. Both links leave the checkout open.
	const left = ['Retry this checkout', 'Cancel at renewal', 'Disable auto-reload'];
	for (const name of ['Refresh billing', 'Check its status']) {
		await page.getByRole('link', { name }).click();
		await expect(open).toContainText('You do not have to retry');
		await expect(offers(page)).toHaveText(left);
	}
	const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
	expect(axe.violations).toEqual([]);
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
	const retry = page.getByRole('button', { name: 'Retry this checkout' });
	const kept = page.locator('form').filter({ has: retry }).locator('input[name=key]');
	await expect(kept).toHaveValue(key);
	// The account as it was before the quote says nothing about this checkout, and it offers no other purchase.
	await page.goto(path + 'earlier');
	await expect(page.getByRole('alert')).toContainText('Billing is unavailable');
	await expect(kept).toHaveValue(key);
	await expect(offers(page)).toHaveText(['Retry this checkout']);
	await expect(page.getByTestId('billing').locator('data')).toHaveCount(0);
	// A tab from before still has its forms, and the server sends none of them.
	await older.getByRole('button', { name: 'Preview upgrade' }).click();
	await expect(older.getByRole('alert')).toContainText('An earlier checkout has no clear result yet');
	await expect(offers(older)).toHaveText(left);
	await page.goto(path + 'interrupted');
	await expect(kept).toHaveValue(key);
	await retry.click();
	await expect(page.getByRole('status')).toContainText(key);
	await page.goto(path + 'interrupted');
	await expect(page.getByRole('row').filter({ hasText: key })).toHaveCount(1);
	await expect(retry).toHaveCount(0);
	// The invoice of the upgrade waits, so the plan cannot end yet. The tab from before has an old revision.
	await older.getByRole('button', { name: 'Disable auto-reload' }).click();
	await expect(older.getByRole('alert')).toContainText('The account changed first');
	await page.getByText('Cancel subscription').click();
	await page.getByRole('button', { name: 'Cancel at renewal' }).click();
	await expect(page.getByRole('alert')).toContainText('Billing did not cancel the plan, because');
	await page.getByRole('button', { name: 'Disable auto-reload' }).click();
	await expect(page.getByRole('status')).toHaveText('Billing settings updated.');
	await expect(page.getByTestId('reload').locator('dd').first()).toHaveText('Off');
	await expect(page.getByRole('row').filter({ hasText: key })).toContainText('Awaiting payment');
});

test('an owner can cancel and turn off auto-reload while a checkout has no answer', async ({ page }) => {
	await owner(page);
	await page.goto(path + 'interrupted');
	await page.getByRole('button', { name: 'Preview upgrade' }).click();
	const key = await page.getByRole('region', { name: 'Review upgrade' }).locator('input[name=key]').inputValue();
	await page.getByRole('button', { name: 'Confirm test checkout' }).click();
	const open = page.getByRole('region', { name: 'Checkout without a clear result' });
	await expect(open).toContainText('except to turn off auto-reload or cancel at renewal');
	await expect(open).toContainText('does not withdraw this checkout');
	const older = await page.context().newPage();
	await older.goto(path + 'interrupted');
	await page.getByText('Cancel subscription').click();
	await page.getByRole('button', { name: 'Cancel at renewal' }).click();
	await expect(page.getByRole('status')).toHaveText('Billing settings updated.');
	await expect(page.getByTestId('settled')).toContainText('did not record checkout ' + key);
	await expect(open).toHaveCount(0);
	await expect(page.getByTestId('billing')).toContainText('Ends');
	await expect(page.getByTestId('reload').locator('dd').first()).toHaveText('On');
	const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
	expect(axe.violations).toEqual([]);
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
	// The exact retry from the tab before comes too late, and nothing was bought.
	await older.getByRole('button', { name: 'Retry this checkout' }).click();
	await expect(older.getByRole('alert')).toContainText('The quote or account changed');
	await expect(older.getByRole('row').filter({ hasText: key })).toHaveCount(0);
	await page.getByRole('button', { name: 'Disable auto-reload' }).click();
	await expect(page.getByRole('status')).toHaveText('Billing settings updated.');
	await expect(page.getByTestId('reload').locator('dd').first()).toHaveText('Off');
	await page.goto(path + 'interrupted');
	await expect(page.getByTestId('billing')).toContainText('Ends');
	await expect(page.getByTestId('settled')).toHaveCount(0);
	await expect(offers(page)).toHaveText(['Preview top-up']);
});

test('wallet quotes stay separate from paid invoices, suspended reloads and cancellations', async ({ page }) => {
	await owner(page);
	for (const [amount, grant] of [['200', '$204.00'], ['10000', '$12,500.00']]) {
		await page.goto(path + 'upgrade', { waitUntil: 'networkidle' });
		await page.getByLabel('Top-up in USD').fill(amount);
		await page.getByRole('button', { name: 'Preview top-up' }).click();
		await expect(page.getByTestId('quote').locator('dd').nth(3)).toHaveText(grant);
	}
	await page.goto(path + 'declines');
	await expect(page.getByTestId('reload').locator('dd')).toHaveText(['Suspended', '$200.00', '$400.00', '$0.00', '3']);
	await page.goto(path + 'usd20-end');
	await expect(page.getByTestId('billing')).toContainText('single Starter limits');
	await expect(page.getByTestId('billing').locator('data').nth(1)).toHaveText('$203.00');
	await page.goto(path + 'review');
	await expect(page.getByRole('alert')).toContainText('under review');
	await expect(page.getByRole('alert')).toContainText('New spending is paused');
	await expect(page.getByTestId('review').locator('dd')).toHaveText(['$50.00', '$0.00']);
	await expect(page.getByTestId('billing')).not.toContainText('stays available');
	await expect(page.getByRole('heading', { name: 'Credit under review' })).toBeVisible();
	await expect(page.getByRole('row').filter({ hasText: 'partial' }).locator('data').last()).toHaveText('$50.00');
	await expect(page.getByRole('button', { name: 'Preview top-up' })).toHaveCount(0);
	// The invoice stays paid and its credit stays on the account, so only the review says that nothing is spendable.
	await page.goto(path + 'canceled');
	await expect(page.getByTestId('review').locator('code')).toHaveText('returned');
	await expect(page.getByTestId('review').locator('dd')).toHaveText(['$200.00', '$0.00']);
	await expect(page.getByRole('alert')).toContainText('Send billing support the invoice reference');
	await expect(page.getByRole('row').filter({ hasText: 'returned' })).toContainText('Paid · Under review');
	await expect(page.getByTestId('billing').locator('data').nth(1)).toHaveText('$204.00');
	const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
	expect(axe.violations).toEqual([]);
	expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
	await page.goto(path + 'unknown');
	await expect(page.getByRole('alert')).toContainText('unavailable');
	await expect(page.getByTestId('billing').locator('data')).toHaveCount(0);
});

test('one half-term grant per plan, followed by cancellation and replay', async ({ page }) => {
	await owner(page);
	for (const [tier, monthly, half] of [
		['20', '$30.00', '$10.00'], ['100', '$157.50', '$52.50'], ['250', '$402.00', '$134.00'],
		['500', '$817.50', '$272.50'], ['1000', '$1,665.00', '$555.00'], ['2000', '$3,375.00', '$1,125.00']
	]) {
		await page.goto(path + 'usd' + tier + '-seat');
		const balance = page.getByTestId('billing').locator('data');
		await expect(balance.first()).toHaveText(monthly);
		await expect(balance.nth(1)).toHaveText('$204.00');
		const failed = page.getByRole('row').filter({ hasText: 'add0' });
		await expect(failed).toContainText('Payment failed');
		await expect(failed.locator('data').nth(1)).toHaveText('$0.00');
		const paid = page.getByRole('row').filter({ hasText: 'add1' });
		await expect(paid).toHaveCount(1);
		await expect(paid.locator('data').nth(1)).toHaveText(half);
		await page.goto(path + 'usd' + tier + '-end');
		await expect(balance.first()).toHaveText('$0.00');
		await expect(balance.nth(1)).toHaveText('$203.00');
		await expect(balance.nth(3)).toHaveText('$203.00');
		await expect(paid).toHaveCount(1);
		await expect(page.getByTestId('billing')).toContainText('single Starter limits');
	}
});

test('settlement and refund show separate cash and credit amounts', async ({ page }) => {
	await owner(page);
	await page.goto(path + 'settlement');
	const payment = page.getByRole('row').filter({ hasText: 'buy' });
	await expect(payment).toContainText('Settlement pending');
	await expect(payment.locator('data')).toHaveText(['$200.00', '$204.00', '$0.00']);
	await page.goto(path + 'refunded');
	await expect(payment).toContainText('Refunded');
	await expect(payment.locator('data')).toHaveText(['$200.00', '$204.00', '$200.00']);
	await expect(page.getByTestId('billing').locator('data').nth(1)).toHaveText('$0.00');
});
