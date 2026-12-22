#!/usr/bin/env node
// Signs in as a synthetic user, takes each step and compares every amount on the page with that account's ledger.
//   node .claude/skills/verify-gannet-web/drive.ts <run-folder> doctor
//   node .claude/skills/verify-gannet-web/drive.ts <run-folder> <account> [<action>=<target>]...
// Actions: link=<name>  press=<button that opens a page>  fill=<label>=<text>  choose=<label>=<option value>  goto=<path>
// Set PHONE=1 for a phone and NOJS=1 for a browser without JavaScript. Exit code 1 means a wrong amount or a failed step.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fixtures, version } from '@gannet/contract';
import { chromium, devices } from 'playwright';
import { accounts, MODELS, PLANS, pricingRows, startRows, type Row } from '../../../tests/support/accounts.ts';
import { against, readRows } from '../../../tests/support/amounts.ts';

const [folder, account, ...steps] = process.argv.slice(2);
const { url, ticket, seed, pid } = JSON.parse(readFileSync(join(folder, 'site.json'), 'utf8')) as { url: string; ticket: string; seed: number; pid: number };
process.kill(pid, 0);
const all = accounts(seed);
const doctor = account === 'doctor';
const current = doctor ? all[0] : all.find((a) => a.id === account);
if (!current) throw Error(`Use one of ${all.map((a) => a.id).join(', ')}`);

function ledger(path: string): Row[] | null {
	const { pathname, searchParams } = new URL(path, url);
	switch (pathname) {
		case '/': return pricingRows();
		case '/account': return current!.accountRows();
		case '/account/computers': return current!.computerRows();
		case '/account/billing': return current!.role === 'owner' ? current!.billingRows() : [];
	}
	if (pathname === '/start') {
		const plan = (searchParams.get('plan') ?? 'usd20') as keyof typeof PLANS;
		const seats = searchParams.get('seats') ?? '1';
		// Only Rust's examples have a quote. The site never works one out.
		return startRows(plan, `quotes/${plan}x${seats}.json` in fixtures[version] ? Number(seats) : null, MODELS.find((m) => m.id === searchParams.get('model')) ?? MODELS[0]);
	}
	const request = pathname === '/receipts' ? searchParams.get('request') : /^\/receipts\/([^/]+)$/.exec(pathname)?.[1];
	return request && current!.histories.some((h) => h.request === request) ? current!.receiptRows(request) : null;
}

const browser = await chromium.launch();
const page = await browser.newPage({ ...(process.env.PHONE ? devices['Pixel 7'] : devices['Desktop Chrome']), javaScriptEnabled: !process.env.NOJS });
page.setDefaultTimeout(10_000);
let failed = false;
// Go on after the pictures of earlier drives in this folder.
let n = readdirSync(folder).filter((f) => f.endsWith('.png')).length;

async function record(step: string) {
	await page.waitForLoadState('networkidle');
	const path = page.url().slice(url.length);
	const expected = ledger(path);
	const rows = await readRows(page);
	const right = expected && isDeepStrictEqual(against(expected, rows), expected);
	if (right === false) failed = true;
	const name = `${String(++n).padStart(2, '0')}-${account}`;
	const verdict = right ? 'match the ledger' : expected ? 'DO NOT MATCH the ledger' : 'have no ledger page to compare with';
	writeFileSync(join(folder, name + '.json'), JSON.stringify({ step, path, verdict, rows, ...(right === false && { expected }) }, null, '\t'));
	await page.screenshot({ path: join(folder, name + '.png'), fullPage: true });
	console.log(`${name} ${step} -> ${path}: ${rows.flatMap((r) => r.amounts).length} amounts ${verdict}`);
}

try {
	await page.goto(url + '/signin');
	await page.getByLabel('Access ticket').fill(ticket);
	await page.getByRole('button', { name: 'Sign in' }).click();
	await page.waitForURL('**/account');
	await page.getByLabel('Switch account').selectOption(current.id);
	await page.getByRole('button', { name: 'Switch' }).click();
	await page.getByTestId('account-context').locator('p code', { hasText: current.id }).waitFor();
	if (doctor) {
		const built = statSync('.svelte-kit/cloudflare/worker/index.js').mtime.toISOString();
		console.log(`healthy ${url}, process ${pid}, seed ${seed}, built ${built}, signed in as ${current.id}`);
	} else await record('sign in');
	for (const step of steps) {
		const [action, target, value = ''] = step.split('=');
		if (action === 'goto') await page.goto(url + step.slice('goto='.length));
		else if (action === 'fill') await page.getByLabel(target).fill(value);
		else if (action === 'choose') await page.getByLabel(target, { exact: true }).selectOption(value);
		else if (action === 'link' || action === 'press') {
			const opened = page.waitForEvent('framenavigated');
			await page.getByRole(action === 'link' ? 'link' : 'button', { name: target, exact: true }).click({ timeout: 5_000 });
			await opened;
		} else throw Error(`Unknown step ${step}`);
		await record(step);
	}
} finally {
	await browser.close();
}
process.exitCode = failed ? 1 : 0;
