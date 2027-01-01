import { chatCommand, receiptCommand, SAMPLE_QUESTION } from '../src/lib/command.ts';
import { chromium, type Browser, type Page, type Locator } from 'playwright';
import { execFile } from 'node:child_process';
import { mkdirSync, appendFileSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual, promisify } from 'node:util';
import { createClient } from '@gannet/contract';
import { resolve } from 'node:path';
import { headline, type Receipt } from '../src/lib/contract.ts';
import { chat, runtime } from './private-runtime.ts';
import { receiptJourney } from './receipt-journey.ts';
import { interruptions } from './journey-cases.ts';
import { questions } from './question-journey.ts';

const { previous } = await import(resolve('.svelte-kit/previous.mjs'));
function charged(rows: readonly Receipt[]) {
	const latest = rows.at(-1);
	if (latest?.status !== 'settled') throw Error('Expected settlement');
	return latest.charged.total;
}
const out = process.argv[2];
mkdirSync(out, { mode: 0o700 });
const rt = await runtime();
const { base, tickets, system, provider, stored } = rt;
const model = 'deepseek-v4.1-flash-1214';
// The count-only body of earlier clients. The dashboard's own command sends a question instead.
const body = (request: string) => ({ request, model, input_tokens: 4000, max_output_tokens: 2000 });
const usage = { input: 4000, output: 1000, cached: 0 };
const answered = { input: 40, output: 1000, cached: 0 };
const equal = isDeepStrictEqual;
const secrets = Object.values(tickets);
let count = 0;
function check(label: string, actual: unknown, expected: unknown) {
	const line = JSON.stringify({ label, expected, actual });
	if (secrets.some((value) => line.includes(value)) || line.includes('gnt.')) throw Error('Credential in trace');
	appendFileSync(out + '/checks.jsonl', line + '\n');
	if (!equal(actual, expected)) throw Error('Failed comparison ' + label);
	count++;
}
let browser: Browser | undefined;
const get = (page: Page, id: string) => page.getByTestId(id);
const values = (page: Page, id: string) => get(page, id).locator('data').evaluateAll((els) => els.map((el) => (el as HTMLDataElement).value));
async function screenshot(page: Page, name: string) {
	const html = await page.content();
	if (secrets.some((v) => html.includes(v)) || html.includes('gnt.') || await page.locator('input[type=password]').count()) {
		throw Error('Refusing to capture a credential screen');
	}
	check(name + ' fits', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth ? [] :
		Array.from(document.querySelectorAll('body *')).filter((el) => el.getBoundingClientRect().right > innerWidth)
			.map((el) => [el.tagName, el.getAttribute('class'), Math.round(el.getBoundingClientRect().right)]).slice(0, 5)), []);
	await page.screenshot({ path: out + '/' + name + '.png', fullPage: true });
}
async function tab(page: Page, locator: Locator, label: string) {
	await locator.waitFor();
	for (let i = 0; i < 70; i++) {
		if (await locator.evaluate((el) => el === document.activeElement)) {
			check('keyboard ' + label, await locator.evaluate((el) => getComputedStyle(el).outlineStyle !== 'none'), true);
			return;
		}
		await page.keyboard.press('Tab');
	}
	throw Error('Unreachable by Tab ' + label);
}
async function signIn(page: Page, who: keyof typeof tickets) {
	if (new URL(page.url()).pathname !== '/signin') await page.goto(base + '/signin');
	await tab(page, page.getByLabel('Access ticket'), 'ticket');
	await page.keyboard.insertText(tickets[who]);
	await page.keyboard.press('Enter');
	await get(page, 'account-context').waitFor();
}
async function issue(page: Page, label = 'Create models key') {
	await tab(page, page.getByRole('button', { name: label, exact: true }), label);
	await Promise.all([page.waitForNavigation(), page.keyboard.press('Enter')]);
	const token = await get(page, 'issued-token').innerText();
	if (!/^gnt\.[a-z0-9_-]+\.[a-f0-9]{24}\.[a-f0-9]{64}$/.test(token)) throw Error('Expected restricted key');
	secrets.push(token);
	await tab(page, page.getByRole('link', { name: 'Hide key' }), 'hide key');
	await Promise.all([page.waitForNavigation(), page.keyboard.press('Enter')]);
	check('one-time display', (await page.content()).includes(token), false);
	return token;
}
const authorize = (token: string) => ({ headers: { authorization: 'Bearer ' + token } });
const api = (token: string) => createClient({ baseUrl: base, fetch: (url) => fetch(url, authorize(token)) });
async function inspect(page: Page, account: string, token: string, request: string, statuses: string[]) {
	const rows = stored(account, request);
	check(request + ' SQLite', rows.map((r) => r.status), statuses);
	const latest = rows.at(-1)!;
	const balance = latest.balance;
	const { amount } = headline(latest);
	const actual = await api(token).listReceipts(request);
	check(request + ' rc.4 API and SQLite', equal(actual, rows), true);
	const old = await previous(base, token, request);
	check(request + ' ca103d5 client and SSR', [equal(old.value, rows), ...[request, amount, balance.spendable, latest.event].map((x) => old.html.includes(x))],
		[true, true, true, true, true]);
	const r = await page.goto(base + '/receipts/' + request);
	check(request + ' private receipt', [r?.status(), r?.headers()['cache-control']], [200, 'no-store']);
	check(request + ' dashboard', [
		await page.locator('h1 code').innerText(), (await get(page, 'status').innerText()).toLowerCase(),
		...(await values(page, 'headline')), ...(await values(page, 'balance'))
	], [request, latest.status, amount, balance.monthly, balance.wallet, balance.held, balance.spendable]);
	check(request + ' readable receipt', await page.evaluate(() => [
		[...document.querySelectorAll('table data')].every((el) => el.getClientRects().length === 1),
		[...document.querySelectorAll('.table-scroll')].every((el) => el.scrollWidth <= el.clientWidth)
	]), [true, true]);
	if (rows.length > 1) {
		check(request + ' visible history', await values(page, 'history'), rows.map((r) => headline(r).amount));
		check(request + ' events in order', await get(page, 'history').locator('code').allTextContents(), rows.map((r) => r.event));
	}
	const details = await get(page, 'details').innerText();
	check(request + ' identity', [latest.account, latest.event, latest.price_version, model].every((v) => details.includes(v)), true);
	const read = await get(page, 'read-command').innerText();
	check(request + ' GET snippet', read, receiptCommand(base, request));
	check(request + ' receipt curl', equal(JSON.parse(await run(read, token)), rows), true);
	await screenshot(page, account + '-' + request + '-' + latest.status);
	await page.goto(base + '/account');
	const row = get(page, 'receipts').locator('li').filter({ hasText: request });
	check(request + ' one summary', [await row.count(), await row.locator('data').getAttribute('value'),
		...(await values(page, 'balance'))], [1, amount, balance.spendable, balance.held]);
	return rows;
}
async function run(command: string, token: string) {
	// Compare the rendered snippet with the expected origin before passing it to Bash.
	if (!command.includes("'" + base + "/v1/") || !command.includes('"$GANNET_KEY"')) throw Error('Unexpected command');
	// The simulated supplier runs on this event loop while curl streams.
	const { stdout } = await promisify(execFile)('bash', ['--noprofile', '--norc', '-c', command], {
		env: { PATH: process.env.PATH, GANNET_KEY: token }, timeout: 10000, encoding: 'utf8'
	});
	return stdout;
}
async function firstVisit(page: Page, mobile = false) {
	const account = mobile ? 'mobile' : 'personal';
	await page.goto(base + '/');
	await tab(page, page.getByRole('link', { name: 'First request', exact: true }), 'pricing to first request');
	await page.keyboard.press('Enter');
	await get(page, 'price').waitFor();
	check('reviewed prices', await values(page, 'price'), ['0.095000000000', '0.380000000000', '0.004800000000']);
	check('capacity and consent', [(await get(page, 'capacity').innerText()).includes('capacity available'),
		(await get(page, 'burst').innerText()).includes('off by default')], [true, true]);
	await screenshot(page, mobile ? 'mobile-start' : 'first-visit');
	await tab(page, page.getByRole('link', { name: 'Create a key and run this request' }), 'to account');
	await page.keyboard.press('Enter');
	await page.waitForURL('**/signin');
	await signIn(page, mobile ? 'lee' : 'ben');
	const first = await issue(page);
	const replacement = await issue(page, 'Rotate');
	check('old key refused', (await chat(base, null, body('rotated'), { token: first })).status, 401);
	const scope = await (await rt.core()).fetch('https://gateway.internal/v1/ledger/hold', {
		...authorize(replacement), method: 'POST',
		body: JSON.stringify({ request: 'machine', item: { kind: 'machine', size: 'default' }, max: '0.000000000001' })
	});
	check('models key cannot start a machine', scope.status, 403);
	const request = await get(page, 'request-id').innerText();
	const command = await get(page, 'command').innerText();
	provider.scenarios.set(request, { '*': { usage: answered, chunks: 3, pause_ms: 100 } });
	await screenshot(page, mobile ? 'mobile-command' : 'desktop');
	check('documented command', command, chatCommand(base, request, SAMPLE_QUESTION));
	const lines = (await run(command, replacement)).trim().split('\n').map((l) => JSON.parse(l));
	check('terminal request', [lines[0].type, lines[0].request ?? lines[0].status?.request], ['accepted', request]);
	check('stream chunks', lines.filter((l) => l.type === 'chunk').map((l) => l.seq), [1, 2, 3]);
	await tab(page, get(page, 'open-receipt'), 'open receipt');
	await page.keyboard.press('Enter');
	await get(page, 'headline').waitFor();
	check('keyboard request ID', await page.locator('h1 code').innerText(), request);
	await screenshot(page, mobile ? 'mobile-receipt' : 'keyboard');
	const rows = await inspect(page, account, replacement, request, ['held', 'settled']);
	check('terminal receipt', equal(lines.at(-1).receipt, rows.at(-1)), true);
	check('exact small balance', [charged(rows), rows.at(-1)!.balance.spendable], ['0.000383800000', mobile ? '0.001516200001' : '0.000756200001']);
	if (mobile) {
		// Exercise the literal README examples too. Verify their text before execution.
		const [post, read] = [...readFileSync('README.md', 'utf8').matchAll(/```bash\n([\s\S]*?)\n```/g)]
			.map((m) => m[1].replace(/"\$GANNET_ORIGIN([^"]+)"/, "'" + base + "$1'"));
		check('README commands', [post, read], [chatCommand(base, 'first-visit', SAMPLE_QUESTION), receiptCommand(base, 'first-visit') + '\nunset GANNET_KEY']);
		provider.scenarios.set('first-visit', { '*': { usage: answered, chunks: 3 } });
		const stream = (await run(post, replacement)).trim().split('\n').map((l) => JSON.parse(l));
		const history = await inspect(page, account, replacement, 'first-visit', ['held', 'settled']);
		check('README stream and GET', [equal(stream.at(-1).receipt, history.at(-1)),
			equal(JSON.parse(await run(read, replacement)), history), history.at(-1)!.balance.spendable],
			[true, true, '0.001132400001']);
		return replacement;
	}
	await page.setViewportSize({ width: 375, height: 812 });
	await screenshot(page, 'mobile');
	await page.goto(base + '/start?sim=no-capacity');
	check('no capacity', (await get(page, 'capacity').innerText()).includes('no capacity'), true);
	await screenshot(page, 'no-capacity');
	await page.getByRole('link', { name: 'Slow capacity check' }).click();
	await get(page, 'loading').waitFor({ timeout: 2000 });
	await screenshot(page, 'loading');
	await get(page, 'loading').waitFor({ state: 'hidden' });
	await page.getByRole('link', { name: 'Capacity service failure' }).click();
	await page.getByText('The capacity check failed.').waitFor();
	await screenshot(page, 'failure');
	await page.goto(base + '/account');
	return replacement;
}
async function interruptedCommand(page: Page, token: string) {
	const request = await get(page, 'request-id').innerText();
	const command = await get(page, 'command').innerText();
	check('interrupted command', command, chatCommand(base, request, SAMPLE_QUESTION));
	provider.scenarios.set(request, { '*': { usage: answered, no_usage: true, chunks: 2, pause_ms: 100 } });
	const lines = (await run(command, token)).trim().split('\n').map((l) => JSON.parse(l));
	check('stream without final usage', [lines.at(-1).type, lines[0].request], ['pending', request]);
	const pending = await inspect(page, 'east', token, request, ['held', 'pending']);
	check('terminal pending', equal(lines.at(-1).status.receipts, pending), true);
	await rt.reconnect(false);
	const outage = await page.goto(base + '/account');
	check('missing binding withholds balance', [outage?.status(), await get(page, 'balance').count()], [503, 0]);
	await screenshot(page, 'binding-unavailable');
	await rt.reconnect(true);
	const recovered = await inspect(page, 'east', token, request, ['held', 'pending']);
	check('same pending after reopening storage', equal(pending, recovered), true);
	await system('east', 'reconcile', {});
	await system('east', 'reconcile', {});
	const settled = await inspect(page, 'east', token, request, ['held', 'pending', 'settled']);
	const known = JSON.parse(await run(command, token));
	check('original command recovers final settlement', [known.type, equal(known.receipts, settled),
		charged(settled), settled.at(-1)!.balance.spendable,
		provider.log.filter((e) => e.ev === 'start' && e.attempt.startsWith('east/' + request + '#')).length],
		['known', true, '0.000383800000', '19.998856200000', 1]);
}

async function teams(page: Page, personal: string) {
	async function choose(id: string) {
		await page.getByLabel('Switch account').selectOption(id);
		await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Switch', exact: true }).click()]);
		check('selected ' + id, await get(page, 'account-context').locator('code').innerText(), id);
	}
	const label = await page.getByLabel('Switch account').locator('option').allTextContents();
	check('two same-name teams', label.filter((x) => x.includes('Acme Robotics')).length, 2);
	await choose('west');
	const west = await issue(page);
	const denied = await chat(base, null, body('no-credit'), { token: west });
	check('denied before dispatch', [denied.status, provider.log.filter((e) => e.attempt.includes('no-credit')).length], [402, 0]);
	const rows = await inspect(page, 'west', west, 'no-credit', ['denied']);
	check('unchanged denial', [equal(denied.body.receipt, rows[0]), rows[0].balance.spendable], [true, '0.000000004800']);
	await choose('east');
	const initial = await issue(page);
	const token = await issue(page, 'Rotate');
	check('retired team key', (await chat(base, null, body('old-team-key'), { token: initial })).status, 401);
	check('member billing hidden', (await page.goto(base + '/account/billing'))?.status(), 404);
	check('other team dashboard hidden', (await page.goto(base + '/receipts/no-credit'))?.status(), 404);
	check('other team API hidden', (await fetch(base + '/v1/receipts/no-credit', authorize(token))).status, 404);
	const billing = await browser!.newPage();
	await signIn(billing, 'ana');
	check('owner billing', (await billing.goto(base + '/account/billing'))?.status(), 200);
	const zero = '0.000000000000';
	const monthly = '20.000000000000';
	check('owner reads monthly, wallet, held, liability and invoice credit', await values(billing, 'billing'),
		[monthly, zero, zero, monthly, zero]);
	check('owner can preview a subscription', await billing.getByRole('button', { name: 'Preview subscription' }).isVisible(), true);
	await billing.getByLabel('Top-up in USD').fill('200.00');
	await Promise.all([billing.waitForNavigation(), billing.getByRole('button', { name: 'Preview top-up' }).click()]);
	check('owner previews a top-up without posting', await values(billing, 'quote'),
		['200.000000000000', zero, '200.000000000000', '204.000000000000', zero]);
	check('preview leaves team wallet unchanged', (await values(billing, 'billing'))[1], zero);
	await billing.close();
	await page.goto(base + '/account');
	const before = provider.log.length;
	for (const [kind, user] of [['member', { user: 'ben' }], ['account', {}]] as const) {
		const cap = (value: string | null) => system('east', 'caps/' + kind, { by: 'ana', ...user, cap: value });
		await cap('0.000010000000');
		const r = await chat(base, null, body('cap-' + kind), { token });
		check(kind + ' cap', [r.status, r.body.error, stored('east', 'cap-' + kind).length], [403, kind + '_cap_reached', 0]);
		await cap(null);
	}
	check('no dispatch on caps', provider.log.length, before);
	const request = 'revoke-in-flight';
	provider.scenarios.set(request, { '*': { usage, chunks: 3, gaps: { 2: 1800 } } });
	const sent = Promise.withResolvers<void>();
	const work = chat(base, null, body(request), { token, onLine(line) { if (line.type === 'chunk') sent.resolve(); } });
	await Promise.race([sent.promise, work.then(() => { throw Error('Missing first chunk'); })]);
	await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Revoke' }).click()]);
	const blocked = await chat(base, null, body('revoked'), { token });
	check('revoked during live stream', [blocked.status, stored('east', request).map((r) => r.status)], [401, ['held']]);
	const done = await work;
	const reader = await issue(page);
	const settled = await inspect(page, 'east', reader, request, ['held', 'settled']);
	check('authorized work settles once', [equal(settled.at(-1), done.lines.at(-1)!.receipt), settled.at(-1)!.balance.spendable], [true, '19.999240000000']);
	const balance: { spendable: string } = await (await fetch(base + '/v1/balance', authorize(west))).json();
	check('west still independent', balance.spendable, '0.000000004800');
	await interruptedCommand(page, reader);
	const grant = { by: 'ana', user: 'ben', role: 'member' };
	await system('east', 'members/remove', grant);
	await system('east', 'members/add', grant);
	await page.goto(base + '/account');
	check('old grant remains dead after re-add', [new URL(page.url()).pathname, (await chat(base, null, body('removed'), { token: reader })).status], ['/signin', 401]);
	await signIn(page, 'ben');
	await system('personal', 'recover', { user: 'ben' });
	await page.goto(base + '/account');
	check('recovery ends session and key', [new URL(page.url()).pathname, (await chat(base, null, body('recovered'), { token: personal })).status], ['/signin', 401]);
}

try {
	browser = await chromium.launch();
	if (process.argv[3] === '--receipts') {
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
		const other = await browser.newPage({ viewport: { width: 375, height: 812 } });
		await signIn(page, 'dev');
		const token = await issue(page);
		await signIn(other, 'cy');
		const otherToken = await issue(other);
		await receiptJourney({ rt, page, other, token, otherToken, run, check, screenshot });
	} else if (process.argv[3] === '--questions') {
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
		const other = await browser.newPage();
		await signIn(page, 'kim');
		const token = await issue(page);
		await signIn(other, 'cy');
		const otherToken = await issue(other);
		await questions({ rt, page, other, token, otherToken, run, check, inspect: (request, statuses) => inspect(page, 'prompts', token, request, statuses) });
	} else {
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
		page.setDefaultTimeout(7500);
		const personal = await firstVisit(page);
		await teams(page, personal);
		await page.close();
		const mobile = await browser.newPage({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
		mobile.setDefaultTimeout(7500);
		await firstVisit(mobile, true);
		await mobile.close();
		const dev = await browser.newPage({ viewport: { width: 390, height: 844 } });
		dev.setDefaultTimeout(7500);
		await signIn(dev, 'dev');
		const token = await issue(dev);
		await interruptions({
			base, token, chat, check, provider, account: 'interruptions',
			system: (op, body) => system('interruptions', op, body),
			inspect: (request, statuses) => inspect(dev, 'interruptions', token, request, statuses)
		});
	}
	console.log(count + ' checks passed');
} catch (cause) {
	const e = cause instanceof Error ? cause : Error('Unexpected failure');
	// Never log credentials, request headers, page HTML or Playwright traces.
	const message = [e.message, e.stack?.split('\n').filter((s) => s.includes('private-journey.ts') || s.includes('receipt-journey.ts') || s.includes('journey-cases.ts') || s.includes('question-journey.ts'))].join('\n');
	console.error(secrets.reduce((s, value) => s.replaceAll(value, '[redacted]'), message).replace(/gnt\.[^\s]+/g, '[redacted]').slice(0, 900));
	process.exitCode = 1;
} finally {
	await browser?.close();
	await rt.close();
}
