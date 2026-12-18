// T5 · Removal and recovery end web sessions at once, with fictional M4 identity events from the test build.
// Account amounts are gannet-core's own, read through the generated client. No M6 integration.
import AxeBuilder from '@axe-core/playwright';
import { fixtures, version } from '@gannet/contract';
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';

type World = {
	users: { ana: string; ben: string; cy: string; fay: string; kim: string };
	teams: { first: string; second: string; keys: string };
};

import { parseReceipts, usd } from '../../src/lib/contract.ts';

const RECEIPT = 'req-settled';
// What gannet-core reports for its example account: the balance on its newest receipt.
const files: Readonly<Record<string, string>> = fixtures[version];
const newest = Object.keys(files)
	.filter((f) => f.startsWith('receipts/'))
	.flatMap((f) => parseReceipts(files[f]))
	.filter((r) => r.account === 'acct_fixture')
	.reduce((a, b) => (b.sequence > a.sequence ? b : a)).balance;

async function seed(request: APIRequestContext): Promise<World> {
	const r = await request.post('/sim/v1/identity/worlds', { headers: { 'content-type': 'application/json' } });
	expect(r.status()).toBe(201);
	return r.json();
}

async function identity(request: APIRequestContext, event: Record<string, string>) {
	const r = await request.post('/sim/v1/identity/events', { data: event });
	return r.status();
}

// A second device, emulated like the project's own.
async function device(browser: Browser): Promise<BrowserContext> {
	const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL } = test.info().project.use;
	return browser.newContext({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL });
}

async function signIn(page: Page, user: string, account?: string) {
	// Typed only once the page has hydrated, which can otherwise reset the field and leave the required input empty.
	await page.goto('/signin', { waitUntil: 'networkidle' });
	await page.getByLabel('Fictional user ID').fill(user);
	await expect(page.getByLabel('Fictional user ID')).toHaveValue(user);
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(page).toHaveURL(/\/account$/);
	if (account) {
		await page.getByLabel('Switch account').selectOption(account);
		await page.getByRole('button', { name: 'Switch' }).click();
		await expect(page.getByTestId('account-context')).toContainText(account);
	}
}

// The displayed amounts, so a later page can be checked for any of them.
const amounts = (page: Page, testid: string) => page.getByTestId(testid).locator('dd').allInnerTexts();
// The exact strings Rust sent, kept in each amount's `<data value>`.
const exact = (page: Page, testid: string) =>
	page.getByTestId(testid).locator('data').evaluateAll((els) => els.map((e) => e.getAttribute('value')));

async function options(page: Page): Promise<string> {
	return (await page.getByLabel('Switch account').locator('option').allTextContents()).join('\n');
}

async function session(context: BrowserContext): Promise<string> {
	return (await context.cookies()).find((c) => c.name === 'gannet_session')!.value;
}

// What the person sees once their session is gone: the sign-in form and none of the account's data.
// The first refused request explains why. It also clears the cookie, so other tabs get the plain form.
async function ended(page: Page, ...gone: string[]) {
	await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
	await expect(page.getByTestId('account-context')).toHaveCount(0);
	for (const text of [RECEIPT, ...gone]) await expect(page.locator('body')).not.toContainText(text);
}

// The server's own answer to a replayed session, with no browser state involved.
async function refused(request: APIRequestContext, cookie: string, path: string) {
	const r = await request.get(path, { headers: { cookie: `gannet_session=${cookie}` }, maxRedirects: 0 });
	expect(r.status(), path).toBe(303);
	expect(r.headers()['location']).toBe('/signin?ended=1');
	expect(r.headers()['cache-control']).toBe('no-store');
	expect(await r.text()).not.toContain(RECEIPT);
	const data = await request.get(`${path.replace(/\/$/, '')}/__data.json`, { headers: { cookie: `gannet_session=${cookie}` } });
	expect(await data.json()).toEqual({ type: 'redirect', status: 303, location: '/signin?ended=1' });
}

test('removal ends team access on every open device and tab, and nothing else', async ({ page, context, browser, request }) => {
	const w = await seed(request);
	await signIn(page, w.users.ben, w.teams.first);
	const response = await page.reload();
	expect(response?.headers()['cache-control']).toBe('no-store');
	expect(response?.headers()['vary']).toContain('Cookie');
	const balance = await amounts(page, 'balance');
	expect(await exact(page, 'balance')).toEqual([newest.spendable, newest.held]);
	await expect(page.getByTestId('receipts')).toContainText(RECEIPT);
	const stale = await session(context);

	const tab = await context.newPage();
	await tab.goto('/account');
	await expect(tab.getByTestId('balance').locator('dd')).toHaveText(balance);

	const phone = await device(browser);
	const phoneTab = await phone.newPage();
	await signIn(phoneTab, w.users.ben, w.teams.first);
	const personal = await device(browser);
	const personalTab = await personal.newPage();
	await signIn(personalTab, w.users.ben);
	const owner = await device(browser);
	const ownerTab = await owner.newPage();
	await signIn(ownerTab, w.users.ana, w.teams.first);

	expect(await identity(request, { type: 'member_removed', account: w.teams.first, user: w.users.ben })).toBe(200);

	await page.reload();
	await expect(page).toHaveURL(/\/signin\?ended=1$/);
	await expect(page.getByTestId('ended')).toContainText('Your session has ended.');
	await ended(page, ...balance);
	// The second tab is not reloaded: coming back to it is enough.
	await tab.evaluate(() => window.dispatchEvent(new Event('focus')));
	await ended(tab, ...balance);
	// The other device tries to act on the stale page: switching to the personal account is refused.
	await phoneTab.getByLabel('Switch account').selectOption(`${w.users.ben}_personal`);
	await phoneTab.getByRole('button', { name: 'Switch' }).click();
	await expect(phoneTab).toHaveURL(/\/signin\?ended=1$/);
	await ended(phoneTab, ...balance);
	await refused(request, stale, '/account');

	await personalTab.reload();
	await expect(personalTab.getByTestId('account-context')).toContainText('(personal, owner)');
	expect(await options(personalTab)).not.toContain(w.teams.first);
	await ownerTab.reload();
	await expect(ownerTab.getByTestId('balance').locator('dd')).toHaveText(balance);

	await Promise.all([phone.close(), personal.close(), owner.close()]);
});

test('recovery ends every session the user holds, including owner billing and history', async ({ page, context, browser, request }) => {
	const w = await seed(request);
	await signIn(page, w.users.ana, w.teams.first);
	await page.getByRole('link', { name: 'Billing' }).click();
	await expect(page).toHaveURL(/\/account\/billing$/);
	const billing = await amounts(page, 'billing');
	expect(await exact(page, 'billing')).toEqual([newest.monthly, newest.wallet]);
	const stale = await session(context);

	const other = await device(browser);
	const otherTab = await other.newPage();
	await signIn(otherTab, w.users.ana);
	const coOwner = await device(browser);
	const coOwnerTab = await coOwner.newPage();
	await signIn(coOwnerTab, w.users.fay, w.teams.first);

	expect(await identity(request, { type: 'access_recovered', user: w.users.ana })).toBe(200);

	// Back to the overview: the client asks the server for it and gets the sign-in form instead.
	await page.goBack();
	await expect(page.getByTestId('ended')).toContainText('Your session has ended.');
	await ended(page, ...billing, 'Billing');
	await otherTab.reload();
	await ended(otherTab);
	await refused(request, stale, '/account/billing');

	await coOwnerTab.goto('/account/billing');
	await expect(coOwnerTab.getByTestId('billing').locator('dd')).toHaveText(billing);

	// Signing in again from the form the history step left on screen.
	await page.getByLabel('Fictional user ID').fill(w.users.ana);
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(page).toHaveURL(/\/account$/);
	await page.getByLabel('Switch account').selectOption(w.teams.first);
	await page.getByRole('button', { name: 'Switch' }).click();
	await page.getByRole('link', { name: 'Billing' }).click();
	await expect(page.getByTestId('billing').locator('dd')).toHaveText(billing);
	expect(await session(context)).not.toBe(stale);

	await Promise.all([other.close(), coOwner.close()]);
});

test('re-adding a removed member needs a fresh sign-in', async ({ page, context, request }) => {
	const w = await seed(request);
	await signIn(page, w.users.ben, w.teams.first);
	const balance = await amounts(page, 'balance');
	const stale = await session(context);

	expect(await identity(request, { type: 'member_removed', account: w.teams.first, user: w.users.ben })).toBe(200);
	expect(await identity(request, { type: 'member_added', account: w.teams.first, user: w.users.ben, role: 'member' })).toBe(200);

	await page.reload();
	await ended(page, ...balance);
	await refused(request, stale, '/account');

	await signIn(page, w.users.ben, w.teams.first);
	await expect(page.getByTestId('balance').locator('dd')).toHaveText(balance);
	expect(await session(context)).not.toBe(stale);
});

test('a same-name team shows nothing from the other, and a removed team cannot be switched back to', async ({ page, browser, request }) => {
	const w = await seed(request);
	await signIn(page, w.users.ben, w.teams.first);
	const balance = await amounts(page, 'balance');
	await expect(page.getByRole('link', { name: 'Billing' })).toHaveCount(0);
	const billing = await page.request.get('/account/billing');
	expect(billing.status(), 'members get the not-found answer for billing').toBe(404);

	await page.getByLabel('Switch account').selectOption(w.teams.second);
	await page.getByRole('button', { name: 'Switch' }).click();
	await expect(page.getByTestId('account-context')).toContainText(w.teams.second);
	await expect(page.getByTestId('account')).toHaveText('Acme Robotics');
	await expect(page.getByTestId('no-balance')).toBeVisible();
	await expect(page.getByTestId('no-receipts')).toBeVisible();
	for (const amount of balance) await expect(page.locator('body')).not.toContainText(amount);
	await expect(page.locator('body')).not.toContainText(RECEIPT);

	expect(await identity(request, { type: 'member_removed', account: w.teams.first, user: w.users.ben })).toBe(200);
	await page.reload();
	await expect(page.getByTestId('account-context')).toContainText(w.teams.second);
	expect(await options(page)).not.toContain(w.teams.first);

	const origin = new URL(page.url()).origin;
	const attempt = (account: string) =>
		page.request.post('/account?/switch', { form: { account }, headers: { origin, accept: 'text/html' }, maxRedirects: 0 });
	const removed = await attempt(w.teams.first);
	const missing = await attempt('acct_missing_t1');
	expect(removed.status()).toBe(404);
	expect(missing.status()).toBe(404);
	expect(await removed.text()).toContain('No account found.');
	expect(await missing.text()).toContain('No account found.');
	await page.reload();
	await expect(page.getByTestId('account-context')).toContainText(w.teams.second);

	const owner = await device(browser);
	const ownerTab = await owner.newPage();
	await signIn(ownerTab, w.users.cy, w.teams.second);
	await expect(ownerTab.getByTestId('no-balance')).toBeVisible();
	await ownerTab.goto('/account/billing');
	await expect(ownerTab.getByTestId('billing')).toContainText('No billing activity yet.');
	for (const amount of balance) await expect(ownerTab.locator('body')).not.toContainText(amount);
	await owner.close();
});

test('events for one world leave another world alone', async ({ page, request }) => {
	const mine = await seed(request);
	const theirs = await seed(request);
	await signIn(page, theirs.users.ben, theirs.teams.first);
	const balance = await amounts(page, 'balance');

	expect(await identity(request, { type: 'access_recovered', user: mine.users.ben })).toBe(200);
	expect(await identity(request, { type: 'member_removed', account: mine.teams.first, user: mine.users.ben })).toBe(200);
	expect(await identity(request, { type: 'member_removed', account: theirs.teams.first, user: mine.users.ben })).toBe(404);
	expect(await identity(request, { type: 'member_removed', account: mine.teams.second, user: mine.users.cy })).toBe(409);

	await page.reload();
	await expect(page.getByTestId('balance').locator('dd')).toHaveText(balance);
});

async function tabTo(page: Page, target: Locator) {
	for (let i = 0; i < 40; i++) {
		await page.keyboard.press('Tab');
		if (await target.evaluate((el) => el === document.activeElement)) return;
	}
	throw new Error(`Tab never reached ${target}`);
}

// On a partial ledger the only amounts are receipts' own headlines: none outside the receipt list, and neither
// the current spendable balance nor the older one a missing history would leave behind.
async function noBalanceShown(page: Page) {
	const main = page.locator('main');
	expect(await main.locator('data').count()).toBe(await page.getByTestId('partial-receipts').locator('data').count());
	for (const amount of [newest.spendable, '5.930000000000']) await expect(main.locator(`data[value="${amount}"]`)).toHaveCount(0);
	for (const shown of [usd(newest.spendable), '$4.93', '$5.93', '$3.93']) await expect(main).not.toContainText(shown);
	await expect(main).not.toContainText('acct_other');
}

test('a history the account needs fails: no older balance, no false "no usage", then recovery', async ({ page, request }) => {
	const w = await seed(request);
	await signIn(page, w.users.ana, w.teams.first);
	expect(await exact(page, 'balance')).toEqual([newest.spendable, newest.held]);
	await expect(page.getByTestId('receipts')).toContainText('req-split');

	for (const [sim, problem] of [
		['damage:req-split', "doesn't match the receipt contract ($[1].charged.total: expected a value)"],
		['missing:req-split', "doesn't match the receipt contract ($[1].balance: expected a value)"],
		['refuse:req-split', 'was refused by gannet-core (404 unknown_request)'],
		['empty:req-split', "doesn't match the receipt contract ($: expected at least one receipt: a request without any is a 404)"],
		['duplicate:req-split', "doesn't match the receipt contract ($[2].sequence: expected more than $[1].sequence: receipts come in sequence order)"],
		['reorder:req-split', `doesn't match the receipt contract ($[0].event: expected "req-split": a history opens with the hold or denial whose event is its request)`],
		['substitute:req-split', `doesn't match the receipt contract ($[0].request: expected "req-split", the request asked for)`],
		['mix:req-split', `doesn't match the receipt contract ($[2].request: expected "req-split", the request asked for)`],
		['truncate:req-split', "isn't this account's whole history (the reply had 1 of 2 events)"],
		['foreign:req-split', "isn't this account's whole history (the reply held receipts for a different account)"],
		['rename:req-split', "isn't this account's whole history (the reply's events don't match the ledger)"]
	] as const) {
		await page.goto(`/account?sim=${sim}`);
		const alert = page.getByTestId('incomplete');
		await expect(alert).toContainText("Your balance can't be shown.");
		await expect(alert).toContainText('1 of 9 receipt histories');
		await expect(alert).toContainText(`req-split ${problem}`);
		await expect(page.getByTestId('balance')).toHaveCount(0);
		await expect(page.getByTestId('balance-unavailable')).toBeVisible();
		await expect(page.getByRole('heading', { name: 'Receipts that could be read (incomplete)' })).toBeVisible();
		await expect(page.getByTestId('partial-receipts')).toContainText('req-corrected');
		await expect(page.getByTestId('partial-receipts')).not.toContainText('req-split');
		await expect(page.getByTestId('no-balance')).toHaveCount(0);
		await noBalanceShown(page);

		await page.goto(`/account/billing?sim=${sim}`);
		await expect(page.getByTestId('incomplete')).toContainText("Billing amounts can't be shown.");
		await expect(page.getByTestId('billing').locator('dl')).toHaveCount(0);
		await expect(page.getByTestId('billing').locator('data')).toHaveCount(0);
	}

	await page.goto('/account?sim=fail-all');
	await expect(page.getByTestId('incomplete')).toContainText('9 of 9 receipt histories');
	await expect(page.getByTestId('no-readable-receipts')).toContainText("None of this account's receipts could be read.");
	await expect(page.locator('main')).not.toContainText('no usage');
	await expect(page.getByTestId('no-receipts')).toHaveCount(0);
	await page.goto('/account/billing?sim=fail-all');
	await expect(page.getByTestId('incomplete')).toContainText('9 of 9');
	await expect(page.getByTestId('billing')).not.toContainText('No billing activity yet.');

	// Genuine zero is money, not a failure: a whole history whose newest balance is zero shows $0.00 as current.
	await page.goto('/account?sim=zero:..');
	await expect(page.getByTestId('incomplete')).toHaveCount(0);
	expect(await exact(page, 'balance')).toEqual(['0.000000000000', '0.000000000000']);
	await expect(page.getByTestId('balance')).toContainText('$0.00');
	await page.goto('/account/billing?sim=zero:..');
	expect(await exact(page, 'billing')).toEqual(['0.000000000000', '0.000000000000']);

	// Recovery: the next load without a failure is complete again, with Rust's current amounts.
	await page.goto('/account');
	await expect(page.getByTestId('incomplete')).toHaveCount(0);
	expect(await exact(page, 'balance')).toEqual([newest.spendable, newest.held]);
	await page.goto('/account/billing');
	expect(await exact(page, 'billing')).toEqual([newest.monthly, newest.wallet]);

	// Truly empty: the personal account has no usage, and a failure scenario can't make it look broken.
	await page.goto('/account');
	await page.getByLabel('Switch account').selectOption(`${w.users.ana}_personal`);
	await page.getByRole('button', { name: 'Switch' }).click();
	await expect(page.getByTestId('account-context')).toContainText('(personal, owner)');
	await expect(page.getByTestId('no-balance')).toContainText('This account has no usage.');
	await page.goto('/account?sim=fail-all');
	await expect(page.getByTestId('no-balance')).toBeVisible();
	await expect(page.getByTestId('incomplete')).toHaveCount(0);
});

test('sign in, switch and sign out by keyboard alone', async ({ page, request }, info) => {
	test.skip(info.project.name === 'mobile', 'keyboard path runs on desktop');
	const w = await seed(request);
	await page.goto('/signin');
	await tabTo(page, page.getByLabel('Fictional user ID'));
	await page.keyboard.type(w.users.ana);
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/account$/);

	await tabTo(page, page.getByLabel('Switch account'));
	await page.keyboard.press('ArrowDown');
	await expect(page.getByLabel('Switch account')).toHaveValue(w.teams.first);
	await tabTo(page, page.getByRole('button', { name: 'Switch' }));
	await page.keyboard.press('Enter');
	await expect(page.getByTestId('account-context')).toContainText(w.teams.first);

	await tabTo(page, page.getByRole('button', { name: 'Sign out' }));
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/signin$/);
	await page.goto('/account');
	await expect(page).toHaveURL(/\/signin$/);
});

for (const [name, path] of [
	['sign-in after an ended session', '/signin?ended=1'],
	['account overview', '/account'],
	['owner billing', '/account/billing'],
	['account with a damaged history', '/account?sim=damage:req-split'],
	['owner billing with every history failed', '/account/billing?sim=fail-all'],
	['account with a substituted history', '/account?sim=substitute:req-split']
] as const) {
	test(`axe: ${name}`, async ({ page, request }, info) => {
		const w = await seed(request);
		if (path.startsWith('/account')) await signIn(page, w.users.ana, w.teams.first);
		await page.goto(path);
		const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
		await info.attach(`axe-${name}`, { body: JSON.stringify({ violations: results.violations.length }), contentType: 'application/json' });
		expect(results.violations).toEqual([]);
		const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
		expect(overflow, 'page scrolls sideways').toBeLessThanOrEqual(0);
	});
}

test('mixed accounts and a substituted settle show only the failing position, then recover', async ({ page, request }) => {
	const w = await seed(request);
	await signIn(page, w.users.ana, w.teams.first);
	const mixed = '$[1].account: expected the account of $[0]: one history has one account';
	for (const [key, fault, message] of [
		['.', 'foreign-first', mixed],
		['.', 'foreign-last', mixed],
		['req-corrected', 'wrong-settle', '$[2].corrects.event: expected the event of the settle at $[1]']
	]) {
		const sim = `sim=${fault}:${key}`;
		const href = key === '.' ? '/receipts?request=.' : '/receipts/req-corrected';
		await page.goto(href + (key === '.' ? '&' : '?') + sim);
		await expect(page.getByTestId('incompatible').locator('small')).toHaveText(message);
		await expect(page.locator('main data')).toHaveCount(0);
		await expect(page.getByTestId('history')).toHaveCount(0);
		expect(await page.content()).not.toMatch(/acct_unrelated_example|evt_other_example/);
		for (const path of ['/account', '/account/billing']) {
			await page.goto(`${path}?${sim}`);
			await expect(page.getByTestId('incomplete').locator('small')).toHaveText(`(${message})`);
			await expect(page.getByTestId('balance')).toHaveCount(0);
			await expect(page.getByTestId('billing').locator('data')).toHaveCount(0);
			if (path === '/account') expect(await page.getByTestId('partial-receipts').locator('code').allTextContents()).not.toContain(key);
			await noBalanceShown(page);
			expect(await page.content()).not.toMatch(/acct_unrelated_example|evt_other_example/);
		}
		await page.goto(href);
		await expect(page.getByTestId('status')).toHaveText(key === '.' ? 'Settled' : 'Corrected');
		await page.goto('/account');
		expect(await exact(page, 'balance')).toEqual(['4.929846860000', '0.060000000000']);
	}
});
