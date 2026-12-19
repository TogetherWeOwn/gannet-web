// Dashboard reads, key changes and refusals through the signed gateway binding.
// Every reply is synthetic. The binding is an in-memory function.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { fixtures, parseError, version } from '@gannet/contract';
import { usd } from '../src/lib/contract.ts';
import { forward } from '../src/lib/server/forward.ts';
import { resolveTicket } from '../src/lib/server/gateway.ts';
import { actions, load as account } from '../src/routes/account/+page.server.ts';
import { load as receipts } from '../src/routes/receipts/+page.server.ts';
import { outcome } from './support/core.ts';

const id = 'acct_fixture';
const user = 'ana';
const ticket = 'e'.repeat(64);
const directory = {
	[createHash('sha256').update(ticket).digest('hex')]: {
		user, expires: Date.now() + 600_000, accounts: [{ id, generation: '0' }]
	}
};
const histories = ['req-settled', 'req-held'].map((name) => JSON.parse(fixtures[version][`receipts/${name}.json` as 'receipts/req-settled.json']));
const old = 'a'.repeat(24);
const fresh = 'b'.repeat(24);
const other = 'c'.repeat(24);
const token = `gnt.${id}.${fresh}.${'d'.repeat(64)}`;

const view = (changes: object = {}) => ({
	account: id, name: 'Acme Robotics', kind: 'team', user, role: 'owner',
	balance: { monthly: '1.500000000000', wallet: '9007.198494740995', held: '0.010000000000', spendable: '9008.698494740995' },
	keys: [old, other],
	requests: histories.map((h) => ({ request: h[0].request, events: h.map((r: any) => ({ sequence: r.sequence, event: r.event })) })),
	...changes
});

type Reply = string | Uint8Array | object;
const respond = (reply: Reply, status = 200) =>
	new Response(typeof reply === 'string' || reply instanceof Uint8Array ? reply as BodyInit : JSON.stringify(reply), { status });

// `dashboards` answers each dashboard read in turn. The last reply repeats.
function gateway(dashboards: Reply[], change?: Response) {
	const queue = [...dashboards];
	const asked: string[] = [];
	const env = {
		WEB_KEY: 'synthetic-web-key-for-tests-only-0', GANNET_ACCESS: JSON.stringify(directory),
		GATEWAY: {
			async fetch(url: string, init: RequestInit) {
				const op = new URL(url).pathname.replace('/web/', '');
				asked.push(op);
				if (op === 'dashboard') return respond(queue.length > 1 ? queue.shift()! : queue[0]);
				if (op === 'receipts') {
					const { request } = JSON.parse(String(init.body));
					return respond(histories.find((h) => h[0].request === request));
				}
				return change!;
			}
		}
	};
	return { env: env as never, asked };
}

async function signedIn(dashboards: Reply[], change?: Response, fields?: Record<string, string>) {
	const { env, asked } = gateway(dashboards, change);
	const resolved = (await resolveTicket(env, ticket))!;
	const url = new URL('https://web.example/account');
	const request = fields && new Request(url, { method: 'POST', body: new URLSearchParams({ account: id, ...fields }) });
	return { asked, event: { url, request, locals: { integration: env, access: resolved.access, member: resolved.current } } as never };
}

const read = async (reply: Reply) => account((await signedIn([reply])).event);
const unavailable = async (reply: Reply) => assert.equal((await outcome(() => read(reply))).status, 503);

test('a dashboard shows the digits and histories Rust sent', async () => {
	const data = await read(view());
	assert.equal(data.state, 'complete');
	assert.deepEqual(data.balance, view().balance);
	assert.deepEqual(data.receipts.map((r) => [r.request, r.amount]), [['req-settled', '0.010000000000'], ['req-held', '0.010000000000']]);
});

test('every amount the contract allows is read exactly and shown without padding', async () => {
	for (const [amount, shown] of [
		['0.000000000001', '$0.000000000001'],
		['9223372.036854775807', '$9,223,372.036854775807'],
		['0009223372.036854775807', '$9,223,372.036854775807'],
		['00000012.500000000000', '$12.50'],
		['000.000000000000', '$0.00']
	]) {
		const { balance } = await read(view({ balance: { ...view().balance, wallet: amount, spendable: amount } }));
		assert.equal(balance?.wallet, amount);
		assert.equal(usd(balance!.spendable), shown);
	}
});

test('whitespace between tokens and spaces, quotes or accents in a name are legitimate', async () => {
	for (const name of ['Acme  "Robotics" \\ ', 'Café Zürich 東京']) {
		for (const text of [JSON.stringify(view({ name })), JSON.stringify(view({ name }), null, '\t')]) {
			const { event } = await signedIn([text]);
			assert.equal((event as { locals: App.Locals }).locals.access?.account.name, name);
		}
	}
});

test('a billing pause can leave nothing spendable while credit remains', async () => {
	const balance = { ...view().balance, spendable: '0.000000000000' };
	assert.deepEqual((await read(view({ balance }))).balance, balance);
});

const wire = JSON.stringify(view());
const swap = (from: string, to: string) => {
	assert.ok(wire.includes(from));
	return wire.replace(from, to);
};
const wallet = '"wallet":"9007.198494740995"';
const sequence = `"sequence":${histories[0][0].sequence}`;
for (const [name, reply] of Object.entries({
	'amount above the range': swap(wallet, '"wallet":"9223372.036854775808"'),
	'padded amount above the range': swap(wallet, '"wallet":"0009223372.036854775808"'),
	'amount with 11 decimals': swap(wallet, '"wallet":"9007.19849474099"'),
	'negative amount': swap(wallet, '"wallet":"-9007.198494740995"'),
	'amount as a number': swap(wallet, '"wallet":9007.198494740995'),
	'amount with a grouping comma': swap(wallet, '"wallet":"9,007.198494740995"'),
	'amount with a newline': swap(wallet, '"wallet":"9007.198494740995\\n"'),
	'missing amount': swap(wallet + ',', ''),
	'amount sent twice': swap(wallet, `"wallet":"1.000000000000",${wallet}`),
	'balance sent twice': swap('"balance":', '"balance":{},"balance":'),
	'sequence that rounds to a valid one': swap(sequence, sequence + '.0000000000000001'),
	'sequence above the exact range': swap(sequence, '"sequence":9007199254740993'),
	'truncated reply': wire.slice(0, -20),
	'empty reply': '',
	'byte order mark': '\uFEFF' + wire,
	'invalid UTF-8': Buffer.from(swap('Acme', 'Acm\xff'), 'latin1'),
	'array reply': [view()],
	'null reply': 'null',
	'missing balance': view({ balance: undefined }),
	'missing keys': view({ keys: undefined }),
	'key list with one key twice': view({ keys: [old, old] }),
	'missing requests': view({ requests: undefined }),
	'null request': view({ requests: [null] }),
	'request without an ID': view({ requests: [{ events: view().requests[0].events }] }),
	'request without events': view({ requests: [{ request: 'req-settled' }] }),
	'request with no events': view({ requests: [{ request: 'req-settled', events: [] }] }),
	'one request twice': view({ requests: [view().requests[0], view().requests[0]] }),
	'another account': view({ account: 'acct_other' }),
	'another user': view({ user: 'ben' })
})) {
	test(`${name}: the whole dashboard is withheld as unavailable`, () => unavailable(reply));
}

test('a damaged dashboard never reaches the receipt list', async () => {
	const { event } = await signedIn([view()]);
	assert.deepEqual((await receipts(event)).requests, ['req-settled', 'req-held']);
	assert.equal((await outcome(async () => receipts((await signedIn([view({ requests: [{}] })])).event))).status, 503);
});

const keys = (...list: string[]) => view({ keys: list });
const issued = { id: fresh, scope: 'models', token };
const listed = { ...issued, id: other, token: token.replace(fresh, other) };

test('a key change is confirmed once the refreshed key list shows it', async () => {
	assert.deepEqual(await actions.issue((await signedIn([view(), keys(fresh, old, other)], respond(issued), {})).event), { issued: { id: fresh, token } });
	assert.deepEqual(await actions.rotate((await signedIn([view(), keys(fresh, other)], respond(issued), { key: old })).event), { issued: { id: fresh, token } });
	assert.deepEqual(await actions.revoke((await signedIn([view(), keys(other)], respond({}), { key: old })).event), {});
});

test('a new key is confirmed for a first key and beside a change made in another tab', async () => {
	for (const [before, after] of [[[], [fresh]], [[old, other], [fresh, other]]]) {
		const { event } = await signedIn([keys(...before), keys(...after)], respond(issued), {});
		assert.deepEqual(await actions.issue(event), { issued: { id: fresh, token } });
	}
});

for (const [name, action, after, reply] of [
	['revoke while the key is still active', 'revoke', [old, other], respond({})],
	['rotate while the old key is still active', 'rotate', [fresh, old, other], respond(issued)],
	['rotate without the new key', 'rotate', [other], respond(issued)],
	['issue without the new key', 'issue', [old, other], respond(issued)],
	['issue with a reply cut off', 'issue', [fresh, old, other], respond(JSON.stringify(issued).slice(0, -30))],
	['rotate with a reply cut off', 'rotate', [fresh, other], respond(JSON.stringify(issued).slice(0, -30))],
	['issue with no token', 'issue', [fresh, old, other], respond({ id: fresh, scope: 'models' })],
	['issue with another scope', 'issue', [fresh, old, other], respond({ ...issued, scope: 'all' })],
	['issue with an empty reply', 'issue', [fresh, old, other], respond('null')],
	['issue naming a key already listed, list unchanged', 'issue', [old, other], respond(listed)],
	['issue naming a key already listed, another key added', 'issue', [fresh, old, other], respond(listed)],
	['rotate naming a different key already listed', 'rotate', [other], respond(listed)]
] as const) {
	test(`${name}: no confirmation and no key shown`, async () => {
		const { event, asked } = await signedIn([view(), keys(...after)], reply, { key: old });
		const result = await actions[action](event);
		assert.deepEqual({ ...result }, { status: 409, data: { keyError: true } });
		assert.deepEqual(asked, ['dashboard', `keys/${action}`, 'dashboard'], 'a change is sent once');
		const { keys: shown } = await account(event);
		assert.deepEqual(shown, after, 'the page lists the keys Rust still holds');
	});
}

test('a refused key change is reported as unconfirmed', async () => {
	const { event } = await signedIn([view()], respond({ error: 'not_found', detail: '' }, 404), { key: old });
	assert.deepEqual({ ...await actions.revoke(event) }, { status: 409, data: { keyError: true } });
});

test('command refusals keep the status, code and bytes Core sent', async () => {
	const url = new URL('https://web.example/v1/chat');
	const send = (status: number, body: string) => forward(
		{ GATEWAY: { fetch: async () => new Response(body, { status, headers: { 'content-type': 'application/json' } }) } } as never,
		new Request(url, { method: 'POST', headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' }, body: '{}' }), url
	);
	for (const [status, body] of [
		[400, '{"error":"unknown_model"}'], [401, '{"error":"unauthenticated","detail":""}'],
		[402, '{"outcome":"denied","receipt":{"required":"0.001140000000"}}'],
		[403, '{"cap":"0.000010000000","error":"member_cap_reached"}'], [404, fixtures[version]['errors/unknown-request.json']],
		[409, '{"error":"conflict","detail":""}'], [429, '{"outcome":"refused","reason":"burst_no_capacity"}'],
		[502, '{"type":"pending"}'], [503, '{"type":"no_supply","retry_after_ms":30000}']
	] as const) {
		const response = await send(status, body);
		assert.deepEqual([response.status, await response.text()], [status, body]);
	}
	const hidden = await send(500, '{"error":"storage","detail":"private diagnostic"}');
	assert.deepEqual([hidden.status, parseError(await hidden.text()).code], [502, 'gateway_error']);
});

const lookups = ['/v1/receipts/req-settled', '/v1/receipts?request=.'];
async function proxied(path: string, status: number, body: string, method = 'GET') {
	const url = new URL('https://web.example' + path);
	const env = { GATEWAY: { fetch: async () => new Response(body, { status }) } } as never;
	const headers = { authorization: 'Bearer synthetic', 'content-type': 'application/json' };
	const response = await forward(env, new Request(url, { method, headers, body: method === 'POST' ? '{}' : undefined }), url);
	return [response.status, await response.text()];
}

test('both receipt lookups keep the status, code and bytes of every refusal Core writes', async () => {
	for (const path of lookups) for (const [status, code, message] of [
		[400, 'invalid_request', 'Invalid request key.'], [401, 'unauthenticated', 'Authentication required.'],
		[404, 'unknown_request', 'Unknown request.'], [403, 'unavailable', 'Receipt unavailable.'],
		[500, 'unavailable', 'Receipt unavailable.'], [503, 'unavailable', 'Receipt unavailable.']
	] as const) {
		const body = JSON.stringify({ code, message });
		assert.deepEqual(await proxied(path, status, body), [status, body]);
	}
});

test('a receipt refusal keeps a known code and never its diagnostics', async () => {
	const safe = '{"code":"unavailable","message":"Receipt unavailable."}';
	for (const path of lookups) for (const body of [
		'{"code":"unavailable","message":"private diagnostic"}',
		'{"code":"unavailable","message":"Receipt unavailable.","detail":"private diagnostic"}'
	]) assert.deepEqual(await proxied(path, 500, body), [500, safe]);
});

for (const [name, status, body] of [
	['a storage error', 500, '{"error":"storage","detail":"private diagnostic"}'],
	['an unknown code', 500, '{"code":"storage","message":"private diagnostic"}'],
	['a code that belongs to another status', 500, '{"code":"unknown_request","message":"private diagnostic"}'],
	['a code sent twice', 500, '{"code":"private","code":"unavailable","message":"Receipt unavailable."}'],
	['a refusal cut off', 500, '{"code":"unavailable","message":"private'],
	['plain text', 503, 'private diagnostic'],
	['a diagnostic under 404', 404, '{"error":"private diagnostic"}'],
	['an empty reply', 500, '']
] as const) {
	test(`${name} on a receipt lookup becomes the generic gateway error`, async () => {
		for (const path of lookups) {
			const [sent, text] = await proxied(path, status, body);
			assert.deepEqual([sent, parseError(String(text)).code], [502, 'gateway_error']);
			assert.doesNotMatch(String(text), /private/);
		}
	});
}

test('a receipt refusal on any other route is still the generic gateway error', async () => {
	for (const [path, method] of [['/v1/chat', 'POST'], ['/v1/requests/req-settled', 'GET'], ['/v1/balance', 'GET']]) {
		const [status, text] = await proxied(path, 500, '{"code":"unavailable","message":"Receipt unavailable."}', method);
		assert.deepEqual([status, parseError(String(text)).code], [502, 'gateway_error']);
	}
});

test('an interrupted command stream ends in an error, never a complete reply', async () => {
	const url = new URL('https://web.example/v1/chat');
	const body = new ReadableStream({
		start(controller) { controller.enqueue(new TextEncoder().encode('{"type":"accepted"}\n')); },
		pull(controller) { controller.error(new Error('connection lost')); }
	});
	const response = await forward({ GATEWAY: { fetch: async () => new Response(body) } } as never,
		new Request(url, { method: 'POST', headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' }, body: '{}' }), url);
	await assert.rejects(response.text());
});
