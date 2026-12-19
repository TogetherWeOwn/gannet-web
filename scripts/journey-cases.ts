import { isDeepStrictEqual } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Balance, Receipts } from '@gannet/contract';
import type { chat, runtime } from './private-runtime.ts';

type Runtime = Awaited<ReturnType<typeof runtime>>;
type Journey = {
	base: string;
	account: string;
	token: string;
	chat: typeof chat;
	provider: Runtime['provider'];
	system(op: string, body: object): ReturnType<Runtime['system']>;
	inspect(request: string, statuses: string[]): Promise<Receipts>;
	check(label: string, actual: unknown, expected: unknown): void;
};
type Status = {
	state: string; debited: string; receipts: Receipts; balance: Balance;
	attempts: { attempt: string; route: string; outcome: string }[];
	disputed: string; cause: string; remedy: string; forwarded: number;
};
type Scenario = {
	hang_ms?: number; on_close?: string; no_usage?: boolean; chunks?: number;
	die_after?: number; tool_call_at?: number; pause_ms?: number;
};
type Change = { request: string; result: { state: string; applied: boolean } };

const model = 'deepseek-v4.1-flash-1214';
const usage = { input: 4000, output: 1000, cached: 0 };
const hold = '0.001140000000';
const charge = '0.000760000000';
const zero = '0.000000000000';

// One fresh team, starting at 9007.199254740995 USD. The expected balances below
// are fixed vectors. Faults belong to the simulated supplier, never to the Web API.
export async function interruptions({ base, account, token, system, provider, inspect, check, chat }: Journey) {
	const send = (request: string, max_output_tokens = 2000) =>
		chat(base, account, { request, model, input_tokens: 4000, max_output_tokens }, { token });
	const events = (request: string, kind: string) =>
		provider.log.filter((e) => e.ev === kind && e.attempt.startsWith(`${account}/${request}#`));

	async function read<T>(path: string): Promise<T> {
		const response = await fetch(base + path, { headers: { authorization: `Bearer ${token}` }, redirect: 'error' });
		check(`GET ${path}`, response.status, 200);
		return response.json() as Promise<T>;
	}

	async function verify(request: string, statuses: string[], spendable: string) {
		const history = await inspect(request, statuses);
		const status = await read<Status>(`/v1/requests/${request}`);
		const state = statuses.at(-1);
		check(`${request} state`, status.state, state);
		check(`${request} debit`, status.debited, state === 'settled' ? charge : zero);
		check(`${request} status and receipt API agree`, isDeepStrictEqual(status.receipts, history), true);
		check(`${request} spendable`, history.at(-1)!.balance.spendable, spendable);
		check(`${request} current balance`, status.balance.spendable, spendable);
		const retry = await send(request);
		check(`${request} replay`, [retry.status, retry.body?.type, retry.body?.state], [200, 'known', state]);
		check(`${request} replay history`, isDeepStrictEqual(retry.body.receipts, history), true);
		return status;
	}

	function dispatches(request: string, routes: string[]) {
		check(`${request} supplier attempts including retries`,
			events(request, 'start').map((e) => [e.attempt, e.route, e.model]),
			routes.map((route, i) => [`${account}/${request}#${i + 1}`, route, model]));
	}

	const fallback = 'm6-fallback';
	provider.scenarios.set(fallback, {
		'syn-a': { reject: true },
		'*': { usage, chunks: 3, pause_ms: 300, usage_twice: 'same' }
	});
	const stream = await send(fallback);
	const accepted = stream.lines[0];
	check('one replacement at the original rate', [stream.status, accepted.request, accepted.attempt, accepted.band],
		[200, fallback, `${fallback}#2`, '1.00']);
	const chunks = stream.lines.filter((l) => l.type === 'chunk');
	check('replacement stream order', chunks.map((c) => c.seq), [1, 2, 3]);
	check('first chunk received before final chunk produced', chunks[0].recv_ts < events(fallback, 'chunk').at(-1)!.p_ts, true);
	const settled = await verify(fallback, ['held', 'settled'], '9007.198494740995');
	check('replacement outcomes', settled.attempts.map((a) => [a.attempt, a.route, a.outcome]),
		[[`${fallback}#1`, 'syn-a', 'refused'], [`${fallback}#2`, 'syn-b', 'completed']]);
	check('stream and persisted settlement agree',
		isDeepStrictEqual(stream.lines.filter((l) => l.type === 'receipt').map((l) => l.receipt), [settled.receipts.at(-1)]), true);
	check('duplicate completion returns the same receipt', stream.lines
		.filter((l) => l.type === 'duplicate_usage').map((l) => [l.result, l.sequence]),
		[['original_receipt', settled.receipts.at(-1)!.sequence]]);
	check('changed request under the same ID conflicts', (await send(fallback, 1999)).status, 409);
	dispatches(fallback, ['syn-a', 'syn-b']);

	const empty = 'm6-empty';
	provider.scenarios.set(empty, { '*': { reject: true } });
	const unavailable = await send(empty);
	check('no supply and retry time', [unavailable.status, unavailable.body?.type, unavailable.body?.retry_after_ms],
		[503, 'no_supply', 30000]);
	const released = await verify(empty, ['held', 'released'], '9007.198494740995');
	check('supply error carries the persisted release', isDeepStrictEqual(unavailable.body.receipt, released.receipts.at(-1)), true);
	check('both refusals release the entire hold', [released.balance.held, unavailable.body.receipt.reason,
		unavailable.body.receipt.released.total], [zero, 'not_dispatched', hold]);
	dispatches(empty, ['syn-a', 'syn-b']);

	const broken = { chunks: 6, pause_ms: 100, die_after: 3 };
	const cases: [string, Scenario, string, string, string?][] = [
		['m6-timeout', { hang_ms: 2500, on_close: 'finish' }, 'upstream_uncertain', '9007.197354740995', '9007.197734740995'],
		['m6-missing', { no_usage: true }, 'missing_usage', '9007.196594740995', '9007.196974740995'],
		['m6-broken', broken, 'stream_broken', '9007.195834740995'],
		['m6-tool', { ...broken, tool_call_at: 2 }, 'stream_broken', '9007.194694740995']
	];
	for (const [request, scenario, cause, pendingBalance, finalBalance] of cases) {
		provider.scenarios.set(request, { '*': { usage, ...scenario } });
		const result = await send(request);
		const last = result.lines.at(-1);
		check(`${request} pending response`, [result.status, last?.type, last?.status?.request],
			[scenario.hang_ms ? 502 : 200, 'pending', request]);
		const pending = await verify(request, ['held', 'pending'], pendingBalance);
		check(`${request} response and stored history agree`, isDeepStrictEqual(last?.status.receipts, pending.receipts), true);
		check(`${request} disputed amount and cause`, [pending.disputed, pending.cause, pending.remedy?.includes(hold)],
			[hold, cause, true]);
		if (scenario.die_after) {
			check(`${request} partial output retained`, result.chunks > 0 && result.chunks < scenario.chunks!, true);
			check(`${request} forwarded events`, pending.forwarded, result.chunks + (scenario.tool_call_at ? 1 : 0));
		}
		if (scenario.hang_ms) {
			check('timeout before any output', result.chunks, 0);
			const evidence = () => provider.attempts.get(`${account}/${request}#1`)?.evidence().state;
			const deadline = Date.now() + 4000;
			while (evidence() !== 'completed' && Date.now() < deadline) await sleep(50);
			check('supplier finished after the timeout', evidence(), 'completed');
		}
		for (const pass of [1, 2]) {
			const report = await system('reconcile', {});
			check(`${request} reconciliation ${pass} response`, report.status, 200);
			const changes = (report.json as Change[]).filter((row) => row.request === request).map((row) => [row.result.state, row.result.applied]);
			check(`${request} reconciliation ${pass}`, changes, finalBalance
				? (pass === 1 ? [['settled', true]] : [])
				: [['pending', false]]);
		}
		if (finalBalance) {
			const after = await verify(request, ['held', 'pending', 'settled'], finalBalance);
			const latest = after.receipts.at(-1);
			check(`${request} reconciled charge`, latest?.status === 'settled' && latest.charged.total, charge);
		} else {
			const after = await inspect(request, ['held', 'pending']);
			check(`${request} partial evidence preserves the hold`, isDeepStrictEqual(after, pending.receipts), true);
		}
		if (scenario.tool_call_at) {
			const id = `call-${account}/${request}#1-1`;
			check('one tool call delivered', result.lines.filter((l) => l.type === 'tool_call').map((l) => l.id), [id]);
			check('one tool call produced', events(request, 'tool_call').map((e) => e.id), [id]);
		}
		dispatches(request, ['syn-a']);
	}
	const balance = await read<Balance>('/v1/balance');
	check('three charges and two unresolved holds', [balance.spendable, balance.held], ['9007.194694740995', '0.002280000000']);
}
