// A developer's own questions, from the dashboard through Bash and Core to a simulated supplier and back to one receipt.
// Never pass a question, an answer or a key to `check`. It writes every value to disk.
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { isDeepStrictEqual as same } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Receipts } from '@gannet/contract';
import type { Page } from 'playwright';
import { chatCommand } from '../src/lib/command.ts';
import type { runtime } from './private-runtime.ts';

type Line = { type: string; data: string; receipt: Receipts[number]; state?: string; receipts?: Receipts; error?: string };
type Test = {
	rt: Awaited<ReturnType<typeof runtime>>;
	page: Page;
	other: Page;
	token: string;
	otherToken: string;
	run(command: string, token: string): Promise<string>;
	check(label: string, actual: unknown, expected: unknown): void;
	inspect(request: string, statuses: string[]): Promise<Receipts>;
};

const account = 'prompts';
const marker = 'marker-' + randomBytes(8).toString('hex');
// Every character that Bash or JSON could change.
const first = `What's the capital of France? "$HOME" \`id\` \\n !! ${marker}`;
const second = `Translate 遅い into English.\nOne word, please. ${marker}`;
const third = `Count from one to eight. ${marker}`;
const answer = (question: string) => 'Simulated answer, not a model. You asked: ' + question;
const parse = (output: string) => output.trim().split('\n').map((line) => JSON.parse(line) as Line);
const text = (lines: Line[]) => lines.filter((l) => l.type === 'chunk').map((l) => l.data).join('');

// Picodollars, from the reviewed catalog prices per million tokens.
const cost = (input: number, output: number) => BigInt(input) * 95_000n + BigInt(output) * 380_000n;
const pico = (amount: string) => BigInt(amount.replace('.', ''));

export async function questions({ rt, page, other, token, otherToken, run, check, inspect }: Test) {
	const { base, provider, stored, found, keys } = rt;
	const attempt = (request: string, n = 1) => `${account}/${request}#${n}`;
	const starts = (request: string) => provider.log.filter((e) => e.ev === 'start' && e.attempt.startsWith(`${account}/${request}#`)).length;
	const charge = (rows: Receipts) => {
		const last = rows.at(-1)!;
		return last.status === 'settled' ? pico(last.charged.total) : 0n;
	};
	const metered = (request: string, n = 1) => {
		const { input, output } = provider.attempts.get(attempt(request, n))!.evidence().usage!;
		return cost(input, output);
	};
	let sentByBrowser = false;
	page.on('request', (r) => { sentByBrowser ||= decodeURIComponent(r.url()).includes(marker) || !!r.postData()?.includes(marker); });

	const seen = new Set<string>();
	async function type(question: string) {
		await page.goto(base + '/account');
		seen.add(await page.getByTestId('request-id').innerText());
		await page.getByLabel('Your question').fill(question);
		const request = await page.getByTestId('request-id').innerText();
		check('a changed question gets its own request ID', seen.has(request), false);
		seen.add(request);
		const command = await page.locator('[data-testid=command]').textContent() ?? '';
		check('the page shows the command for that question and ID', command === chatCommand(base, request, question), true);
		check('the receipt link follows the ID', await page.getByTestId('open-receipt').getAttribute('href'), '/receipts/' + request);
		return { request, command };
	}

	const answers: string[] = [];
	const asked: { request: string; command: string; rows: Receipts }[] = [];
	for (const question of [first, second]) {
		const { request, command } = await type(question);
		provider.scenarios.set(request, { '*': { chunks: 5, pause_ms: 50 } });
		const lines = parse(await run(command, token));
		answers.push(text(lines));
		check(request + ' the terminal shows the answer to this question', [text(lines) === answer(question), lines.filter((l) => l.type === 'chunk').length], [true, 5]);
		const got = provider.received.get(attempt(request))!;
		check(request + ' the supplier received the question unchanged', same(got.input.messages, [{ role: 'user', content: question }]), true);
		check(request + ' supplier credential is not the user key', [keys.includes(got.headers.authorization.replace('Bearer ', '')), JSON.stringify(got).includes(token)], [true, false]);
		const rows = await inspect(request, ['held', 'settled']);
		check(request + ' terminal, API, SQLite and dashboard share one receipt', same(lines.at(-1)!.receipt, rows.at(-1)), true);
		check(request + ' charged the metered usage once', [charge(rows) === metered(request), starts(request)], [true, 1]);
		asked.push({ request, command, rows });
	}
	check('two questions, two different streams', answers[0] === answers[1], false);

	const { request: cut, command } = await type(third);
	provider.scenarios.set(cut, { '*': { chunks: 8, pause_ms: 300, on_close: 'finish' } });
	const part = await interrupt(command, token, 2);
	check('Ctrl-C keeps the start of this answer and no receipt', [text(part).length > 0 && answer(third).startsWith(text(part)), part.some((l) => l.type === 'receipt')], [true, false]);
	for (let i = 0; i < 80 && stored(account, cut).at(-1)?.status !== 'pending'; i++) await sleep(100);
	const pending = await inspect(cut, ['held', 'pending']);
	const waiting = parse(await run(command, token))[0];
	check('the same command reports the pending request', [waiting.type, waiting.state, same(waiting.receipts, pending)], ['known', 'pending', true]);
	for (let i = 0; i < 80 && provider.attempts.get(attempt(cut))!.evidence().state !== 'completed'; i++) await sleep(100);
	check('no silent retry', starts(cut), 1);
	await rt.system(account, 'reconcile', {});
	await rt.system(account, 'reconcile', {});
	const settled = await inspect(cut, ['held', 'pending', 'settled']);
	const known = parse(await run(command, token))[0];
	check('the same command then returns the one settlement', [known.state, same(known.receipts, settled), charge(settled) === metered(cut), starts(cut)], ['settled', true, true, 1]);

	const [one] = asked;
	const changed = parse(await run(chatCommand(base, one.request, second), token))[0];
	check('another question under a used ID conflicts', [changed.error, same(stored(account, one.request), one.rows), starts(one.request)], ['conflict', true, 1]);

	const refusals: [string, string, string][] = [
		['blank', chatCommand(base, 'blank', ' \n'), 'invalid_prompt'],
		['too-long', chatCommand(base, 'too-long', 'a'.repeat(65_537)), 'prompt_too_large'],
		['low-count', chatCommand(base, 'low-count', first).replace('"max_output_tokens"', '"input_tokens":1,"max_output_tokens"'), 'invalid_prompt'],
		['high-count', chatCommand(base, 'high-count', first).replace('"max_output_tokens"', '"input_tokens":999999999,"max_output_tokens"'), 'invalid_prompt']
	];
	for (const [request, bad, code] of refusals) {
		const output = await run(bad, token);
		check(request + ' refused before any hold', [parse(output)[0].error, output.includes(marker), stored(account, request).length, starts(request)], [code, false, 0, 0]);
	}
	await page.goto(base + '/account');
	await page.getByLabel('Your question').fill('  ');
	check('a blank question offers no command', await page.getByTestId('command').count(), 0);

	const wrong = token.slice(0, -64) + '0'.repeat(64);
	check('a wrong key is refused', [parse(await run(chatCommand(base, 'wrong-key', first), wrong))[0].error, starts('wrong-key')], ['unauthenticated', 0]);
	const hidden = await fetch(base + '/v1/receipts/' + one.request, { headers: { authorization: 'Bearer ' + otherToken } });
	check('another tenant sees no receipt', [hidden.status, (await other.goto(base + '/receipts/' + one.request))?.status()], [404, 404]);

	const moved = await type(first + ' Again.');
	provider.scenarios.set(moved.request, { 'syn-a': { reject: true }, '*': { chunks: 5 } });
	const replaced = parse(await run(moved.command, token));
	const [refused, served] = [1, 2].map((n) => provider.received.get(attempt(moved.request, n))!);
	check('a refusal before work moves the question once, under the next supplier key', [text(replaced) === answer(first + ' Again.'),
		refused.route, served.route, same(refused.input.messages, served.input.messages), refused.headers.authorization === served.headers.authorization],
		[true, 'syn-a', 'syn-b', true, false]);
	const failover = await inspect(moved.request, ['held', 'settled']);
	check('one debit after failover', charge(failover) === metered(moved.request, 2), true);

	const spent = [...asked.map((a) => a.rows), settled, failover].reduce((sum, rows) => sum + charge(rows), 0n);
	const { balance } = failover.at(-1)!;
	check('four debits and an exact balance', [10n ** 12n - spent === pico(balance.spendable), balance.held], [true, '0.000000000000']);
	check('the page kept the question to itself', sentByBrowser, false);
	check('stored files: the scan sees request IDs, and finds no question or key',
		[found(one.request) > 0, found(marker), ...keys.map(found), found(token)], [true, 0, ...keys.map(() => 0), 0]);
}

// Ctrl-C reaches curl's whole process group, as a terminal sends it.
function interrupt(command: string, token: string, after: number) {
	return new Promise<Line[]>((resolve) => {
		const child = spawn('bash', ['--noprofile', '--norc', '-c', command], {
			detached: true, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH, GANNET_KEY: token }
		});
		const lines: Line[] = [];
		let buffer = '', sent = false;
		child.stdout.setEncoding('utf8').on('data', (s) => {
			buffer += s;
			for (let i; (i = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(i + 1)) lines.push(JSON.parse(buffer.slice(0, i)));
			if (sent || lines.filter((l) => l.type === 'chunk').length < after) return;
			sent = true;
			process.kill(-child.pid!, 'SIGINT');
		});
		child.on('close', () => resolve(lines));
	});
}
