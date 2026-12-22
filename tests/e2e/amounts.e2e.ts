// Every amount on every page of an account must be the one in that account's ledger, in dollars, beside its own label.
// A page may show no other amount. GANNET_SEED picks other accounts.
import { isDeepStrictEqual } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import { fixtures, version } from '@gannet/contract';
import { accounts, MODELS, pricingRows, readRust, receiptRows, startRows, type Row } from '../support/accounts.ts';
import { against, readRows, startSite } from '../support/amounts.ts';

const all = accounts(Number(process.env.GANNET_SEED ?? 1));
let site: Awaited<ReturnType<typeof startSite>>;
test.describe.configure({ mode: 'parallel' });
test.beforeAll(async () => { site = await startSite(all); });
test.afterAll(() => site.close());
test.afterEach(() => { site.state.fault = undefined; });

async function matches(page: Page, expected: Row[]) {
	const actual = await readRows(page);
	expect(against(expected, actual), page.url()).toEqual(expected);
	test.info().annotations.push({ type: 'amounts', description: String(expected.flatMap((r) => r.amounts).length) });
}

// The test build cannot sign in with a ticket inside a Worker, so start from the session that a sign-in leaves.
async function open(page: Page, account: string) {
	await page.context().addCookies([{ name: 'gannet_session', value: site.ticket, url: site.url }]);
	await page.goto(site.url + '/account');
	await page.getByLabel('Switch account').selectOption(account);
	await page.getByRole('button', { name: 'Switch' }).click();
	await expect(page.getByTestId('account-context').locator('p code')).toHaveText(account);
}

const receiptPath = (request: string) => (/^\.\.?$/.test(request) ? `/receipts?request=${request}` : `/receipts/${request}`);

test('an amount matches only with its own sign and its exact value', async ({ page }) => {
	const data = (value: string, text: string) => `<dl><dt>Wallet</dt><dd><data value="${value}">${text}</data></dd></dl>`;
	const reads = async (html: string, amount: string) => {
		await page.setContent(html);
		const ledger = [{ amounts: [amount], labels: ['Wallet'] }];
		return isDeepStrictEqual(against(ledger, await readRows(page)), ledger);
	};
	for (const [value, text] of [
		['20.000000000000', '$20.00'], ['00020.000000000000', '$20.00'], ['0.000760000000', '$0.00076'], ['1234.567890123456', '$1,234.567890123456']
	]) expect(await reads(data(value, text), text), `${text} for ${value}`).toBe(true);
	for (const [value, text] of [
		['-20.000000000000', '$20.00'], ['20.000000000000', '-$20.00'], ['-20.000000000000', '-$20.00'], ['20.000000000000', '\u2212$20.00'],
		['20.000000000000', '($20.00)'], ['20.000000000001', '$20.00'], ['20.0', '$20.00']
	]) expect(await reads(data(value, text), '$20.00'), `${text} for ${value}`).toBe(false);
	expect(await reads('<p>Wallet: -$20.00 was released.</p>', '$20.00')).toBe(false);
	expect(await reads(data('20.000000000000', '$20.00') + '<input type="hidden" value="-20.000000000000">', '$20.00')).toBe(false);
});

for (const account of all) {
	test(`${account.id}: every page shows its ledger`, async ({ page, isMobile }) => {
		test.skip(isMobile, 'The layout does not need JavaScript, so a phone reads the pages without it.');
		await open(page, account.id);
		await matches(page, account.accountRows());
		for (const { request } of account.recent) {
			await page.getByRole('link', { name: request, exact: true }).click();
			await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Receipt ${request}`);
			await matches(page, account.receiptRows(request));
			await page.goBack();
			await expect(page.getByRole('heading', { level: 1 })).toHaveText('Overview');
		}
		await page.getByRole('link', { name: 'Computers' }).click();
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Managed computers');
		await matches(page, account.computerRows());
		if (account.role === 'member') return;
		await page.getByRole('link', { name: 'Billing' }).click();
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Billing');
		await matches(page, account.billingRows());
	});
}

test.describe('without JavaScript', () => {
	test.use({ javaScriptEnabled: false });
	for (const account of all) {
		test(`${account.id}: every page shows its ledger`, async ({ page }) => {
			await open(page, account.id);
			await matches(page, account.accountRows());
			for (const { request } of account.histories) {
				await page.goto(site.url + receiptPath(request));
				await matches(page, account.receiptRows(request));
			}
			await page.goto(site.url + '/account/computers');
			await matches(page, account.computerRows());
			const billing = await page.goto(site.url + '/account/billing');
			expect(billing?.status()).toBe(account.role === 'owner' ? 200 : 404);
			await matches(page, account.role === 'owner' ? account.billingRows() : []);
		});
	}
});

const team = all.find(({ id }) => id === 'usd100-team')!;
const { request: charged } = team.histories.find((h) => h.item.kind === 'model' && h.entries.at(-1)!.status === 'settled')!;
const whole = team.receipts(charged) as { charged: { total?: string } }[];

for (const [name, reply] of [
	['refused', { status: 500, body: '{}' }],
	['cut short', { status: 200, body: JSON.stringify(whole.slice(0, -1)) }],
	['without its total', { status: 200, body: JSON.stringify(whole).replace(/("charged":\{[^}]*),"total":"[^"]*"/, '$1') }]
] as const) {
	test(`a history that is ${name} hides its amounts and the balance, and nothing else`, async ({ page }) => {
		await open(page, team.id);
		site.state.fault = (account, path, request) => (account === team.id && path === '/web/receipts' && request === charged ? reply : undefined);
		await page.goto(site.url + '/account');
		await matches(page, team.accountRows([charged]));
		await expect(page.getByTestId('balance-unavailable')).toBeVisible();
		await page.goto(site.url + '/account/billing');
		await matches(page, []);
		await expect(page.getByTestId('incomplete')).toContainText('Billing amounts');
		expect((await page.goto(site.url + receiptPath(charged)))?.status()).toBe(503);
		await matches(page, []);
		await page.goto(site.url + receiptPath('job-a'));
		await matches(page, team.receiptRows('job-a'));
	});
}

for (const [name, path, reply] of [
	['an account without its spendable balance', '/web/dashboard', JSON.stringify(team.dashboard('synthetic-user')).replace(/,"spendable":"[^"]*"/, '')],
	['an account that names its wallet twice', '/web/dashboard', JSON.stringify(team.dashboard('synthetic-user')).replace('"held"', '"wallet":"1.000000000000","held"')],
	['computers without a balance', '/v1/computers', JSON.stringify({ ...team.computers('synthetic-user'), balance: null })],
	["another account's computers", '/v1/computers', JSON.stringify(all[0].computers('synthetic-user'))],
	['a history that is too long to read', '/v1/computers', JSON.stringify(team.openJobs('synthetic-user'))]
] as const) {
	test(`${name}: no amount is shown`, async ({ page }) => {
		await open(page, team.id);
		site.state.fault = (account, asked) => (account === team.id && asked === path ? { status: 200, body: reply } : undefined);
		for (const url of path === '/v1/computers' ? ['/account/computers'] : ['/account', '/account/billing', '/account/computers', '/receipts/job-a']) {
			await page.goto(site.url + url);
			await matches(page, []);
			await expect(page.locator('main')).toContainText(/unavailable|could not verify|too long/);
		}
	});
}

test('prices and quotes are the approved ones, and a refused quote shows none', async ({ page }) => {
	await page.goto(site.url);
	await matches(page, pricingRows());
	const quotes = Object.keys(fixtures[version]).flatMap((file) => /^quotes\/(usd\d+)x(\d+)\.json$/.exec(file)?.slice(1).join() ?? []);
	for (const [i, model] of MODELS.entries()) {
		const [plan, seats] = quotes[i].split(',') as ['usd20', string];
		await page.goto(`${site.url}/start?plan=${plan}&seats=${seats}&model=${model.id}`);
		await matches(page, startRows(plan, Number(seats), model));
	}
	for (const query of ['plan=usd100&seats=7', 'plan=usd100&seats=1.5', 'plan=usd100&seats=1&sim=substitute-quote']) {
		await page.goto(`${site.url}/start?${query}`);
		await matches(page, startRows('usd100', null, MODELS[0]));
	}
});

test("each of Rust's example receipts shows its own amounts to a visitor", async ({ page }) => {
	for (const [file, text] of Object.entries(fixtures[version])) {
		if (!file.startsWith('receipts/')) continue;
		const entries = readRust(text);
		await page.goto(`/receipts?request=${entries[0].request}`);
		await matches(page, receiptRows(entries));
	}
});
