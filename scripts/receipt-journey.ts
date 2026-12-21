// One account holds both a real .html ID and a different ID that looks like its Kit data request.
import { createClient, type Receipts } from '@gannet/contract';
import { resolve } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import type { Page } from 'playwright';
import { chatCommand, receiptCommand, SAMPLE_QUESTION } from '../src/lib/command.ts';
import { headline } from '../src/lib/contract.ts';
import { receiptHref } from '../src/lib/receipts.ts';
import type { runtime } from './private-runtime.ts';

type Test = {
	rt: Awaited<ReturnType<typeof runtime>>;
	page: Page;
	other: Page;
	token: string;
	otherToken: string;
	run(command: string, token: string): Promise<string>;
	check(label: string, actual: unknown, expected: unknown): void;
	screenshot(page: Page, name: string): Promise<void>;
};

const ids = [
	'x.html', 'x.html__data.json', '__data.json', '__route.js', 'x.html__route.js',
	'.html__data.json', '.html__route.js', '.', '..', 'a/b', 'a#b', '%2F', '%2e',
	'%5F_data.json', 'a+b&c', 'a?b', 'ordinary', 'missing.html'
];

export async function receiptJourney({ rt, page, other, token, otherToken, run, check, screenshot }: Test) {
	const { base, stored, provider } = rt;
	const { previous } = await import(resolve('.svelte-kit/previous.mjs'));
	const account = 'interruptions';
	const headers = { authorization: 'Bearer ' + token };
	const client = createClient({ baseUrl: base, fetch: (url) => fetch(url, { headers, redirect: 'error' }) });
	const core = await rt.core();
	const direct = createClient({
		baseUrl: 'https://gateway.internal',
		fetch: async (url) => {
			const r = await core.fetch(url, { headers });
			return new Response(await r.text(), { status: r.status });
		}
	});

	// Vary output so a neighboring receipt also has the wrong charge and balance.
	for (const [i, id] of ids.entries()) {
		provider.scenarios.set(id, { '*': { usage: { input: 40, output: 1000 + i, cached: 0 }, chunks: 1 } });
		const stream = (await run(chatCommand(base, id, SAMPLE_QUESTION), token)).trim().split('\n').map((line) => JSON.parse(line));
		const rows = stored(account, id);
		check(id + ' command and SQLite', [stream[0].request, rows.map((r) => r.status), same(stream.at(-1).receipt, rows.at(-1))],
			[id, ['held', 'settled'], true]);
	}

	// Read a single DOM snapshot so a transient render of a previous receipt cannot pass.
	async function dashboard(via: string, rows: Receipts) {
		const last = rows.at(-1)!;
		await page.getByTestId('headline').waitFor();
		const actual = await page.evaluate(() => {
			const get = (name: string) => document.querySelector('[data-testid="' + name + '"]')!;
			const amounts = (name: string) => [...get(name).querySelectorAll('data')].map((d) => d.value);
			return {
				id: document.querySelector('h1 code')?.textContent,
				account: get('details').querySelector('dd:last-child code')?.textContent,
				events: [...get('history').querySelectorAll('tbody tr')].map((row) => [
					row.querySelector('th')?.innerText.trim(), row.querySelector('code')?.textContent, row.querySelector('data')?.value
				]),
				amount: amounts('headline'), balance: amounts('balance')
			};
		});
		const { monthly, wallet, held, spendable } = last.balance;
		check(last.request + ' ' + via, actual, {
			id: last.request, account, events: rows.map((r) => [String(r.sequence), r.event, headline(r).amount]),
			amount: [headline(last).amount], balance: [monthly, wallet, held, spendable]
		});
	}

	for (const [i, id] of ids.entries()) {
		const rows = stored(account, id);
		const path = '/receipts' + (id === '.' || id === '..' ? '?request=' : '/') + encodeURIComponent(id);
		const api = await fetch(base + '/v1' + path, { headers, redirect: 'error' });
		check(id + ' complete API histories', [api.status, same(await api.json(), rows), same(await direct.listReceipts(id), rows),
			same(await client.listReceipts(id), rows)], [200, true, true, true]);

		const prior = await previous(base, token, id);
		check(id + ' ca103d5 read and SSR', [same(prior.value, rows), prior.html.includes(rows.at(-1)!.event)], [true, true]);
		const raw = await page.goto(base + path);
		check(id + ' direct document', [raw?.status(), raw?.headers()['content-type']?.split(';')[0], raw?.headers()['cache-control']],
			[200, 'text/html', 'no-store']);
		await dashboard('direct', rows);
		const command = await page.getByTestId('read-command').innerText();
		check(id + ' GET command', command, receiptCommand(base, id));
		check(id + ' executed curl history', same(JSON.parse(await run(command, token)), rows), true);

		await page.goto(base + '/account');
		await page.getByRole('button', { name: 'Copy command' }).waitFor();
		const link = page.getByTestId('receipts').getByRole('link', { name: id, exact: true });
		const href = receiptHref(id);
		check(id + ' dashboard link', await link.getAttribute('href'), href);
		const data = page.waitForResponse((response) => new URL(response.url()).searchParams.has('x-sveltekit-invalidated'));
		await link.press('Enter');
		const response = await data;
		await page.waitForURL(base + href);
		const documentPath = new URL(base + href).pathname;
		const dataPath = documentPath + (documentPath.endsWith('.html') ? '' : '/') + '__data.json';
		check(id + ' Kit data', [new URL(response.url()).pathname, response.status(), response.headers()['content-type']?.split(';')[0],
			(await response.json()).type], [dataPath, 200, 'application/json', 'data']);
		await dashboard('account link', rows);
		await page.reload();
		await dashboard('reload', rows);
		if (i < 5) await screenshot(page, 'opaque-' + i);
		await page.getByRole('link', { name: 'Find another receipt' }).press('Enter');
		await page.getByLabel('Request ID').waitFor();
		await page.getByRole('link', { name: id, exact: true }).press('Enter');
		await page.waitForURL(base + href);
		await dashboard('receipt list link', rows);
		if (i < 5) {
			await page.getByRole('link', { name: 'Find another receipt' }).press('Enter');
			const field = page.getByLabel('Request ID');
			await field.fill(id);
			await field.press('Enter');
			await page.waitForURL(base + href);
			await dashboard('lookup form', rows);
		}
	}

	// The other team holds a different denial for the same key. Other IDs remain private.
	const denied = JSON.parse(await run(chatCommand(base, 'x.html__data.json', SAMPLE_QUESTION), otherToken));
	const west = stored('west', 'x.html__data.json');
	const otherHeaders = { authorization: 'Bearer ' + otherToken };
	const otherAPI = await fetch(base + '/v1/receipts/x.html__data.json', { headers: otherHeaders });
	await other.goto(base + receiptHref('x.html__data.json'));
	check('same ID isolated by team', [west[0].account, west[0].status, same(denied.receipt, west[0]),
		same(await otherAPI.json(), west), await other.locator('h1 code').innerText(),
		await other.getByTestId('details').locator('dd:last-child code').innerText()], ['west', 'denied', true, true, 'x.html__data.json', 'west']);
	for (const [reader, auth, id] of [[other, otherHeaders, '__route.js'], [page, headers, 'missing.html__data.json']] as const) {
		const api = await fetch(base + '/v1/receipts/' + id, { headers: auth, redirect: 'manual' });
		const doc = await reader.goto(base + '/receipts/' + id);
		check(id + ' no fallback', [api.status, doc?.status(), await reader.locator('main data').count()], [404, 404, 0]);
	}
}
