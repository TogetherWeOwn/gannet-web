// Exercise the built Worker entry point. Calling a hook directly would skip Kit's suffix handling.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createClient, fixtures, version } from '@gannet/contract';
import { Miniflare, Response as WorkerResponse, convertV4MiniflareOptions } from 'miniflare';

const root = resolve('.svelte-kit/cloudflare/worker');
const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
const [denied] = JSON.parse(fixtures[version]['receipts/req-denied.json']);
const calls: string[] = [];
let refused: { status: number; body: string } | undefined;
const mf = new Miniflare(convertV4MiniflareOptions({
	host: '127.0.0.1', port: 0, cf: false,
	workers: [{
		name: config.name, compatibilityDate: config.compatibility_date,
		modulesRoot: root,
		modules: ['index.js', ...readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js') && f !== 'index.js')]
			.map((file) => ({ type: 'ESModule', path: join(root, file) })),
		bindings: config.env.integration.vars,
		serviceBindings: {
			GATEWAY: (req) => {
				const url = new URL(req.url);
				calls.push(url.pathname + url.search);
				if (refused) return new WorkerResponse(refused.body, { status: refused.status });
				const id = url.searchParams.get('request') ?? decodeURIComponent(url.pathname.slice('/v1/receipts/'.length));
				if (!id) return WorkerResponse.json({ code: 'invalid_request', message: 'Missing ID' }, { status: 400 });
				return WorkerResponse.json([{ ...denied, request: id, event: id }]);
			}
		},
		outboundService: () => { throw Error('Unexpected egress'); }
	}]
}));
try {
	const baseUrl = (await mf.ready).origin;
	let response = '';
	const client = createClient({ baseUrl, fetch: async (url) => {
		const r = await fetch(url, { headers: { authorization: 'Bearer fixture' }, redirect: 'error' });
		response = r.status + ' ' + r.headers.get('content-type')?.split(';')[0];
		return r;
	} });
	const failures: string[] = [];
	for (const request of ['ordinary', 'x.html', '__data.json', 'x.html__data.json', '__route.js', 'x.html__route.js',
		'.html__data.json', '.html__route.js', '.', '..', 'a/b#c', '%2F', '%5F_data.json', 'a+b&c', 'a?b']) {
		calls.length = 0;
		const expected = '/v1/receipts' + (request === '.' || request === '..' ? '?request=' : '/') + encodeURIComponent(request);
		const history = await client.listReceipts(request).catch(() => null);
		const ok = calls.length === 1 && calls[0] === expected && history?.[0].request === request;
		console.log(JSON.stringify({ request, expected, actual: [...calls], response, ok }));
		if (!ok) failures.push(request);
	}
	// A second segment must not turn a malformed URL into a valid lookup.
	calls.length = 0;
	const malformed = await fetch(baseUrl + '/v1/receipts/ordinary/__data.json', {
		headers: { authorization: 'Bearer fixture' }, redirect: 'manual'
	});
	console.log(JSON.stringify({ malformed: malformed.status, actual: calls }));
	assert.deepEqual(failures, []);
	assert.equal(malformed.status, 404);
	assert.deepEqual(calls, []);
	for (const [path, init, status] of [
		['/v1/receipts/__route.js', {}, 401],
		['/v1/chat', { method: 'POST', headers: { authorization: 'Bearer fixture', origin: 'https://other.invalid' }, body: 'form' }, 403],
		['/v1/ledger/hold', { method: 'POST', headers: { authorization: 'Bearer fixture' } }, 404]
	] as const) {
		const r = await fetch(baseUrl + path, init);
		assert.deepEqual([r.status, r.headers.get('cache-control'), calls], [status, 'no-store', []]);
		console.log(JSON.stringify({ path, expected: status, actual: r.status, calls }));
	}
	// Both lookups keep Core's receipt refusal. Other failures and routes get the generic error.
	const unavailable = '{"code":"unavailable","message":"Receipt unavailable."}';
	const lookups = ['/v1/receipts/ordinary', '/v1/receipts?request=.'];
	for (const [paths, body, status, code] of [
		[lookups, unavailable, 500, 'unavailable'],
		[lookups, unavailable.replace('Receipt unavailable.', 'private diagnostic'), 500, 'unavailable'],
		[lookups, '{"error":"storage","detail":"private diagnostic"}', 502, 'gateway_error'],
		[lookups, 'private diagnostic', 502, 'gateway_error'],
		[['/v1/chat', '/v1/requests/ordinary', '/v1/balance'], unavailable, 502, 'gateway_error']
	] as const) for (const path of paths) {
		refused = { status: 500, body };
		const r = await fetch(baseUrl + path, {
			method: path === '/v1/chat' ? 'POST' : 'GET', body: path === '/v1/chat' ? '{}' : undefined,
			headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' }
		});
		const text = await r.text();
		console.log(JSON.stringify({ path, sent: body, status: r.status, text }));
		assert.deepEqual([r.status, JSON.parse(text).code, r.headers.get('cache-control')], [status, code, 'no-store']);
		assert.doesNotMatch(text, /private/);
	}
} finally {
	await mf.dispose();
}
