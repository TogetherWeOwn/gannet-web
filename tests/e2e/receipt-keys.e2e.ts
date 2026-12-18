// Request keys a URL can lose, and two accounts that hold the same ones, in the browser. "." and ".." stay on
// /receipts?request=<key>; every other key has its own path. Rust's example account (read signed out, or from the
// first team) and the test build's acct_keys (the Key Lab team) both hold "." and ".."; each reader sees only its own.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import * as pkg from '@gannet/contract';
import { receiptHref } from '../../src/lib/receipts.ts';
import { KEYS, keyHistories } from '../../src/lib/server/test/keys.ts';

const files: Readonly<Record<string, string>> = pkg.fixtures[pkg.version];
const fixture: Record<string, string> = { '.': files['receipts/dot.json'], '..': files['receipts/dot-dot.json'] };
const keys = keyHistories(files['receipts/req-settled.json']);
const DOTS = ['.', '..'];
const ODD = KEYS.filter((k) => !DOTS.includes(k));
const eventsOf = (text: string) => JSON.parse(text).map((r: any) => r.event);

type World = { users: { ana: string; kim: string }; teams: { first: string; keys: string } };

// Runs a command the page displays, exactly as shown, and returns what it printed.
const runShown = async (page: Page) => execFileSync('bash', ['-c', (await page.getByTestId('read-command').textContent())!], { encoding: 'utf8' });
const events = (page: Page) => page.getByTestId('history').locator('code').allTextContents();

async function world(request: APIRequestContext): Promise<World> {
	const r = await request.post('/sim/v1/identity/worlds', { headers: { 'content-type': 'application/json' } });
	expect(r.status()).toBe(201);
	return r.json();
}

// A signed-in tab in its own browser context, on one account.
async function reader(browser: Browser, user: string, account: string): Promise<Page> {
	const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL } = test.info().project.use;
	const page = await (await browser.newContext({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL })).newPage();
	// Typed only once the page has hydrated, which can otherwise reset the field.
	await page.goto('/signin', { waitUntil: 'networkidle' });
	await page.getByLabel('Fictional user ID').fill(user);
	await expect(page.getByLabel('Fictional user ID')).toHaveValue(user);
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(page).toHaveURL(/\/account$/);
	await page.getByLabel('Switch account').selectOption(account);
	await page.getByRole('button', { name: 'Switch' }).click();
	await expect(page.getByTestId('account-context')).toContainText(account);
	return page;
}

async function lookUp(page: Page, key: string) {
	await page.goto('/receipts');
	await page.getByLabel('Request ID').fill(key);
	await page.getByLabel('Request ID').press('Enter');
}

for (const key of DOTS) {
	test(`signed out, "${key}" is looked up where it was typed, with no redirect, and shows Rust's own history`, async ({ page }) => {
		const response = await page.goto(`/receipts?request=${key}`);
		expect([response?.status(), response?.request().redirectedFrom()]).toEqual([200, null]);
		// The form submits as a client navigation: every URL the page passes through, in order.
		const visited: string[] = [];
		page.on('framenavigated', (f) => {
			const url = new URL(f.url());
			if (f === page.mainFrame() && visited.at(-1) !== url.pathname + url.search) visited.push(url.pathname + url.search);
		});
		await lookUp(page, key);
		await expect(page).toHaveURL(`/receipts?request=${key}`);
		await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Receipt ${key}`);
		// Hydrating the page above may report its own URL late; from the form on, the submit goes nowhere else.
		expect(visited.slice(visited.indexOf('/receipts'))).toEqual(['/receipts', `/receipts?request=${key}`]);
		await expect(page.getByTestId('status')).toHaveText(key === '.' ? 'Settled' : 'Released');
		expect(await events(page)).toEqual(eventsOf(fixture[key]));
		expect(await page.getByTestId('balance').locator('data').evaluateAll((e) => e.map((x) => x.getAttribute('value')))).toEqual(
			['0.000000000000', '4.929846860000', '0.060000000000', '4.929846860000']
		);
		await expect(page.getByTestId('receipt-href')).toHaveText(`/receipts?request=${key}`);
		expect(await runShown(page)).toBe(fixture[key]);
		await page.reload();
		await expect(page).toHaveURL(`/receipts?request=${key}`);
	});
}

test('two accounts read "." and ".." at the same time; each sees only its own history, and "dot" is not "."', async ({ browser, request }) => {
	const w = await world(request);
	const ana = await reader(browser, w.users.ana, w.teams.first);
	const kim = await reader(browser, w.users.kim, w.teams.keys);
	for (const key of DOTS) {
		await Promise.all([ana.goto(`/receipts?request=${key}`), kim.goto(`/receipts?request=${key}`)]);
		expect(await events(ana)).toEqual(eventsOf(fixture[key]));
		expect(await events(kim)).toEqual([key, eventsOf(keys[key])[1]]);
		expect(await runShown(ana)).toBe(fixture[key]);
		expect(await runShown(kim)).toBe(keys[key]);
		await expect(kim.locator('main')).not.toContainText('acct_fixture');
	}
	await kim.goto('/receipts/dot');
	expect(await events(kim)).toEqual(eventsOf(keys['dot']));
	expect(eventsOf(keys['dot'])).not.toEqual(eventsOf(keys['.']));
	// No fallback: a key the reading account lacks is a 404, whoever else holds it.
	expect((await ana.goto('/receipts/dot'))?.status()).toBe(404);
	expect((await ana.goto('/receipts/a%2Fb'))?.status()).toBe(404);
	expect((await kim.goto('/receipts/req-held'))?.status()).toBe(404);
	// Each account page reads its own ledger.
	await Promise.all([ana.goto('/account'), kim.goto('/account')]);
	expect(await ana.getByTestId('balance').locator('data').evaluateAll((e) => e.map((x) => x.getAttribute('value')))).toEqual(['4.929846860000', '0.060000000000']);
	expect(await kim.getByTestId('balance').locator('data').evaluateAll((e) => e.map((x) => x.getAttribute('value')))).toEqual(['5.980000000000', '0.010000000000']);
	await expect(kim.getByTestId('receipts')).not.toContainText('evt-dot-settled');
	await Promise.all([ana.context().close(), kim.context().close()]);
});

test('every other unusual key moves once to its own page and shows exactly its own history', async ({ browser, request }) => {
	const w = await world(request);
	const kim = await reader(browser, w.users.kim, w.teams.keys);
	for (const key of ODD) {
		const path = `/receipts/${encodeURIComponent(key)}`;
		await lookUp(kim, key);
		await expect(kim).toHaveURL(path);
		await expect(kim.getByRole('heading', { level: 1 })).toHaveText(`Receipt ${key}`);
		await expect(kim.getByTestId('status')).toHaveText('Settled');
		expect(await events(kim)).toEqual([key, eventsOf(keys[key])[1]]);
		await expect(kim.getByTestId('receipt-href')).toHaveText(path);
		expect(await runShown(kim)).toBe(keys[key]);
	}
	await kim.context().close();
});

test('a key is never trimmed into another, two keys are refused, an unknown key is a 404', async ({ page }) => {
	// A leading space makes the key invalid; the client refuses it as typed rather than reading req-held.
	await lookUp(page, ' req-held');
	await expect(page).toHaveURL('/receipts/%20req-held');
	await expect(page.getByTestId('incompatible')).toContainText('request: expected a string matching ^[!-~]{1,128}$');
	await expect(page.locator('data')).toHaveCount(0);
	for (const search of ['request=req-held&request=req-split', 'request=.&request=.', 'request=']) {
		const response = await page.goto(`/receipts?${search}`);
		expect(response?.status(), search).toBe(400);
		await expect(page.getByRole('alert')).toContainText('Look up exactly one request ID.');
	}
	expect((await page.goto('/receipts/%252f'))?.status()).toBe(404);
	await expect(page.getByRole('alert')).toContainText('No receipt for request %2f');
	expect((await page.goto('/receipts/dot'))?.status()).toBe(404);
});

for (const [account, key, sim, detail] of [
	['keys', 'a/b', 'substitute', '$[0].request: expected "a/b", the request asked for'],
	['keys', '.', 'reorder', '$[0].event: expected ".": a history opens with the hold or denial whose event is its request'],
	['keys', '..', 'mix', '$[2].request: expected "..", the request asked for'],
	['first', '.', 'missing', '$[1].balance: expected a value'],
	['first', '..', 'foreign', 'the reply held receipts for a different account'],
	['first', '.', 'truncate', 'the reply had 1 of 2 events']
] as const) {
	test(`a ${sim} reply for ${account} "${key}" shows nothing from it, the other account is untouched, then it recovers`, async ({ browser, request }) => {
		const w = await world(request);
		const user = account === 'keys' ? w.users.kim : w.users.ana;
		const mine = await reader(browser, user, w.teams[account]);
		const other = account === 'keys' ? await reader(browser, w.users.ana, w.teams.first) : await reader(browser, w.users.kim, w.teams.keys);
		const href = receiptHref(key);
		const [, theirs] = await Promise.all([mine.goto(`${href}${href.includes('?') ? '&' : '?'}sim=${encodeURIComponent(`${sim}:${key}`)}`), other.goto(href)]);
		await expect(mine.getByTestId('incompatible')).toContainText(detail);
		await expect(mine.locator('main data')).toHaveCount(0);
		await expect(mine.locator('main')).not.toContainText('acct_other');
		// The other account reads its own history under the same key, or a 404 if it holds none.
		const own = (account === 'keys' ? fixture : keys)[key];
		if (own === undefined) expect(theirs?.status()).toBe(404);
		else expect(await events(other)).toEqual(eventsOf(own));
		await mine.goto(href);
		expect(await events(mine)).toEqual(eventsOf((account === 'keys' ? keys : fixture)[key]));
		await Promise.all([mine.context().close(), other.context().close()]);
	});
}

for (const path of ['/receipts?request=.', '/receipts?request=..']) {
	test(`axe: ${path}`, async ({ page }) => {
		await page.goto(path);
		const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
		expect(results.violations.map((v) => v.id)).toEqual([]);
	});
}
