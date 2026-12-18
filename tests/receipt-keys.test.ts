// Request keys a URL can lose, and two accounts that hold the same ones. Rust's example account and the test build's
// acct_keys both hold "." and ".."; acct_keys also holds the literal names "dot" and "dot-dot". Every lookup must
// reach exactly the history the reading account holds under that key, through the lookup form, the receipt pages,
// the simulated API, the ledger and the commands the site displays, with the installed generated client.
import './support/test-build.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as pkg from '@gannet/contract';
import { isDotKey, receiptHref, simReceiptsPath } from '../src/lib/receipts.ts';
import { requestsOf, SIM_KEY } from '../src/lib/server/core.ts';
import { ledger } from '../src/lib/server/ledger.ts';
import { KEY_ACCOUNT, KEY_SIM_KEY, KEYS, keyHistories } from '../src/lib/server/test/keys.ts';
import { load as lookup } from '../src/routes/receipts/+page.server.ts';
import { load as detail } from '../src/routes/receipts/[request]/+page.server.ts';
import { load as start } from '../src/routes/start/+page.server.ts';
import { core, outcome, page } from './support/core.ts';

const files: Readonly<Record<string, string>> = pkg.fixtures[pkg.version];
const FIXTURE = 'acct_fixture';
// What each account holds, by the request its receipts name.
const held: Record<string, Record<string, string>> = {
	[FIXTURE]: { '.': files['receipts/dot.json'], '..': files['receipts/dot-dot.json'], 'req-held': files['receipts/req-held.json'] },
	[KEY_ACCOUNT]: keyHistories(files['receipts/req-settled.json'])
};
const KEY_OF: Record<string, string> = { [FIXTURE]: SIM_KEY, [KEY_ACCOUNT]: KEY_SIM_KEY };
const ODD = KEYS.filter((k) => !isDotKey(k));
const exact = (account: string, request: string) => ({ state: 'ok', value: JSON.parse(held[account][request]) });
const events = (text: string) => JSON.parse(text).map((r: any) => r.event);
const refusedAt = (path: string, expected: string) => ({ state: 'incompatible', path, expected, detail: `${path}: expected ${expected}` });
const withQuery = (href: string, search: string) => `${href}${href.includes('?') ? '&' : '?'}${search}`;

// A receipt page as one account reads it: by query for "." and "..", by path otherwise.
async function read(account: string, request: string, search = '', asked: string[] = []) {
	const href = search ? withQuery(receiptHref(request), search) : receiptHref(request);
	const event = page(href, { account, asked, params: { request } });
	return isDotKey(request) ? (await lookup(event)).receipt! : await detail(event);
}

test('links keep every key: dot keys as one query value, every other key as one path segment, after URL parsing', () => {
	for (const key of [...KEYS, 'req-held', "it's", 'a:b', 'a?b#c', '%', '...', '.%2e', './a']) {
		for (const href of [receiptHref(key), simReceiptsPath(key)]) {
			const url = new URL(href, 'https://gannet.example');
			assert.equal(url.pathname + url.search, href, `${key}: URL parsing changed ${href}`);
			if (isDotKey(key)) assert.deepEqual(url.searchParams.getAll('request'), [key]);
			else {
				assert.equal(url.search, '');
				const segments = url.pathname.split('/');
				assert.equal(decodeURIComponent(segments.at(-1)!), key);
				assert.equal(segments.length, href.startsWith('/sim') ? 5 : 3, href);
			}
		}
	}
	// The same targets gannet-core lists for its own client, under the simulation's prefix.
	for (const { request, target } of JSON.parse(files['requests.json']) as { request: string; target: string }[]) {
		assert.equal(simReceiptsPath(request), `/sim${target}`, request);
	}
});

test('the lookup form: no key shows the reader\'s own requests; any other key moves once to its own page, exactly as typed', async () => {
	assert.deepEqual((await outcome(() => lookup(page('/receipts', { signedOut: true })))).data.requests, requestsOf(FIXTURE));
	assert.deepEqual((await outcome(() => lookup(page('/receipts', { account: KEY_ACCOUNT })))).data.requests, [...KEYS]);
	assert.deepEqual((await outcome(() => lookup(page('/receipts', { account: null })))).data.requests, []);
	for (const key of [...ODD, 'req-held', 'req-nope', ' req-held', 'req-held ', 'REQ-HELD']) {
		const got = await outcome(() => lookup(page(`/receipts?request=${encodeURIComponent(key)}`)));
		assert.deepEqual(got, { status: 303, location: receiptHref(key) }, key);
	}
	assert.equal((await outcome(() => lookup(page('/receipts?request=a%2Bb')))).location, '/receipts/a%2Bb');
	assert.equal((await outcome(() => lookup(page('/receipts?request=a+b')))).location, '/receipts/a%20b');
});

test('the lookup form refuses two keys or an empty one, and never picks between them', async () => {
	for (const search of ['request=req-held&request=req-settled', 'request=req-held&request=req-held', 'request=.&request=..', 'request=', 'request=.&request=']) {
		assert.deepEqual(await outcome(() => lookup(page(`/receipts?${search}`))), { status: 400, message: 'Look up exactly one request ID.' }, search);
	}
});

test('"." and ".." render where they are looked up: signed out, Rust\'s own histories, asking only the query URL', async () => {
	for (const key of ['.', '..']) {
		const asked: string[] = [];
		const got = await outcome(() => lookup(page(`/receipts?request=${key}`, { asked, signedOut: true })));
		assert.equal(got.location, undefined);
		const r = got.data.receipt;
		assert.deepEqual([r.request, r.href], [key, `/receipts?request=${key}`]);
		assert.deepEqual(r.history, exact(FIXTURE, key));
		assert.deepEqual(asked.filter((u) => u.includes('/receipts')), [`/sim/v1/receipts?request=${key}`]);
		assert.ok(r.command.startsWith(`curl -sS 'https://gannet.example/sim/v1/receipts?request=${key}' \\\n  -H 'Authorization: Bearer ${SIM_KEY}'`), r.command);
	}
	const dot = exact(FIXTURE, '.').value.at(-1);
	assert.deepEqual([dot.status, dot.charged.total, dot.balance.spendable], ['settled', '0.000153140000', '4.929846860000']);
	const dotDot = exact(FIXTURE, '..').value.at(-1);
	assert.deepEqual([dotDot.status, dotDot.released.total, dotDot.balance.spendable], ['released', '0.200000000000', '4.929846860000']);
});

test('two accounts read the same keys at the same time and each gets only its own history', async () => {
	const pairs = [FIXTURE, KEY_ACCOUNT].flatMap((account) => ['.', '..'].map((key) => [account, key] as const));
	const results = await Promise.all(pairs.map(async ([account, key]) => [account, key, await read(account, key)] as const));
	for (const [account, key, r] of results) {
		assert.deepEqual(r.history, exact(account, key), `${account} ${key}`);
		assert.ok(r.command.includes(`Bearer ${KEY_OF[account]}'`), r.command);
	}
	assert.deepEqual(events(held[FIXTURE]['.']), ['.', 'evt-dot-settled']);
	assert.deepEqual(events(held[KEY_ACCOUNT]['.']), ['.', 'evt-keys-0-1']);
	// No fallback: a key one account lacks is unknown to it, whoever else holds it.
	for (const [account, key] of [[FIXTURE, 'dot'], [FIXTURE, 'dot-dot'], [FIXTURE, 'a/b'], [KEY_ACCOUNT, 'req-held']] as const) {
		assert.deepEqual(await outcome(() => read(account, key)), { status: 404, message: `No receipt for request ${key}.` }, `${account} ${key}`);
	}
	assert.deepEqual(await outcome(() => read(null as never, '.')), { status: 404, message: 'No receipt for request ..' });
});

test('the literal names "dot" and "dot-dot" are their own keys, never "." or ".."', async () => {
	for (const [literal, key] of [['dot', '.'], ['dot-dot', '..']] as const) {
		const asked: string[] = [];
		const r = await read(KEY_ACCOUNT, literal, '', asked);
		assert.deepEqual(r.history, exact(KEY_ACCOUNT, literal));
		assert.notDeepEqual(events(held[KEY_ACCOUNT][literal]), events(held[KEY_ACCOUNT][key]));
		assert.deepEqual(asked.filter((u) => u.includes('/receipts')), [`/sim/v1/receipts/${literal}`]);
	}
});

test('every other unusual key reads exactly its own stored history, request and events included', async () => {
	for (const key of ODD) {
		const asked: string[] = [];
		const { history, href, command } = await read(KEY_ACCOUNT, key, '', asked);
		assert.deepEqual(history, exact(KEY_ACCOUNT, key), key);
		assert.deepEqual(
			(history as any).value.map((r: any) => [r.account, r.request, r.event]),
			JSON.parse(held[KEY_ACCOUNT][key]).map((r: any) => [KEY_ACCOUNT, key, r.event])
		);
		assert.equal(href, receiptHref(key));
		assert.deepEqual(asked.filter((u) => u.includes('/receipts')), [simReceiptsPath(key)]);
		assert.ok(command.startsWith(`curl -sS 'https://gannet.example${simReceiptsPath(key)}' \\\n  -H 'Authorization: Bearer ${KEY_SIM_KEY}'`), command);
	}
});

test('an unknown key is a 404 at its page and at the simulated API, never another key', async () => {
	for (const key of ['req-nope', '%2f', 'a/b/c', '...']) {
		assert.deepEqual(await outcome(() => read(FIXTURE, key)), { status: 404, message: `No receipt for request ${key}.` });
		const reply = await core()(`https://gannet.example${simReceiptsPath(key)}`, { headers: { authorization: `Bearer ${SIM_KEY}` } });
		assert.deepEqual([reply.status, JSON.parse(await reply.text()).code], [404, 'unknown_request']);
	}
});

test('the simulated API: each key reads one account; targets gannet-core refuses are 400 invalid_request', async () => {
	const get = async (path: string, key: string | null) => {
		const reply = await core()(`https://gannet.example${path}`, { headers: key ? { authorization: `Bearer ${key}` } : {} });
		return { status: reply.status, body: await reply.text() };
	};
	for (const account of [FIXTURE, KEY_ACCOUNT]) {
		for (const [request, text] of Object.entries(held[account])) {
			assert.deepEqual(await get(simReceiptsPath(request), KEY_OF[account]), { status: 200, body: text }, `${account} ${request}`);
		}
	}
	for (const path of ['/sim/v1/receipts?request=.', '/sim/v1/receipts/req-held']) {
		for (const key of [null, 'gnt_sim_revoked']) {
			const { status, body } = await get(path, key);
			assert.deepEqual([status, JSON.parse(body).code], [401, 'invalid_api_key'], `${path} ${key}`);
		}
	}
	for (const target of [
		'/sim/v1/receipts?request=.&request=..',
		'/sim/v1/receipts?request=..&request=.',
		'/sim/v1/receipts?request=.&request=.',
		'/sim/v1/receipts?request=.&account=acct_keys',
		'/sim/v1/receipts?request=%2E',
		'/sim/v1/receipts?request=%2e',
		'/sim/v1/receipts?request=req-held',
		'/sim/v1/receipts',
		'/sim/v1/receipts/req-held?request=..',
		'/sim/v1/receipts/%2e'
	]) {
		const { status, body } = await get(target, SIM_KEY);
		assert.deepEqual([status, JSON.parse(body).code], [400, 'invalid_request'], target);
	}
	// URL parsing resolves this one to /sim/v1/ before any receipts route sees it: no history, but not Core's 400.
	assert.equal((await get('/sim/v1/receipts/%2E%2E', SIM_KEY)).status, 404);
});

test('displayed commands name the exact receipts URL and the reading account\'s key, quoted as one shell word', async () => {
	const { examples } = (await start(page('/start', { signedOut: true }))) as any;
	const byRequest = Object.fromEntries(examples.map((e: any) => [e.request, e.command.split(' \\\n')[0]]));
	assert.deepEqual(byRequest, {
		'req-held': "curl -sS -X POST 'https://gannet.example/sim/v1/chat/completions'",
		'req-settled': "curl -sS -X POST 'https://gannet.example/sim/v1/chat/completions'",
		'req-released': "curl -sS -X POST 'https://gannet.example/sim/v1/machines'",
		'req-pending': "curl -sS -X POST 'https://gannet.example/sim/v1/chat/completions'",
		'req-denied': "curl -sS -X POST 'https://gannet.example/sim/v1/chat/completions'",
		'req-corrected': "curl -sS 'https://gannet.example/sim/v1/receipts/req-corrected'",
		'req-split': "curl -sS -X POST 'https://gannet.example/sim/v1/machines'",
		// A second settled deepseek history and a second released default machine: replaying would answer with the
		// first, so their commands read them back by key.
		'.': "curl -sS 'https://gannet.example/sim/v1/receipts?request=.'",
		'..': "curl -sS 'https://gannet.example/sim/v1/receipts?request=..'"
	});
	const { command } = await read(KEY_ACCOUNT, 'a&b');
	assert.ok(command.startsWith(`curl -sS 'https://gannet.example/sim/v1/receipts/a%26b' \\\n  -H 'Authorization: Bearer ${KEY_SIM_KEY}'`), command);
});

test('isolated ledgers: both accounts at once, each complete with its own receipts and balance', async () => {
	assert.deepEqual(requestsOf(KEY_ACCOUNT), [...KEYS]);
	assert.deepEqual(requestsOf(FIXTURE), ['req-held', 'req-settled', 'req-released', 'req-pending', 'req-denied', 'req-corrected', 'req-split', '.', '..']);
	const [fixture, keys] = await Promise.all([ledger(page('/account'), FIXTURE), ledger(page('/account', { account: KEY_ACCOUNT }), KEY_ACCOUNT)]);
	assert.ok(fixture.state === 'complete' && keys.state === 'complete');
	assert.deepEqual([fixture.receipts.length, fixture.balance?.spendable], [17, '4.929846860000']);
	assert.deepEqual([keys.receipts.length, keys.balance?.spendable], [18, '5.980000000000']);
	assert.ok(fixture.receipts.every((r) => r.account === FIXTURE));
	assert.ok(keys.receipts.every((r) => r.account === KEY_ACCOUNT && (KEYS as readonly string[]).includes(r.request)));
	const openings = keys.receipts.filter((r) => r.status === 'held');
	assert.deepEqual(openings.map((r) => [r.request, r.event]).reverse(), KEYS.map((key) => [key, key]));
	const fixtureEvents = new Set(fixture.receipts.map((r) => r.event));
	const shared = keys.receipts.filter((r) => fixtureEvents.has(r.event)).map((r) => r.event);
	assert.deepEqual(shared.sort(), ['.', '..']);
	for (const { receipts } of [fixture, keys]) {
		assert.equal(new Set(receipts.map((r) => r.event)).size, receipts.length);
	}
});

test("a fault names one account's request: it never reaches the other account's history under the same key", async () => {
	const [mine, theirs, theirLedger] = await Promise.all([
		read(KEY_ACCOUNT, '.', 'sim=foreign:.'),
		read(FIXTURE, '.'),
		ledger(page('/account?sim=foreign:.'), FIXTURE, 'foreign:.')
	]);
	assert.deepEqual(mine.history, { state: 'mismatch', detail: 'the reply held receipts for a different account' });
	assert.deepEqual(theirs.history, exact(FIXTURE, '.'));
	assert.ok(theirLedger.state === 'incomplete' && theirLedger.failures.length === 1 && theirLedger.failures[0].request === '.');
	// A scenario for a key the reading account doesn't hold is ignored, not applied elsewhere.
	assert.deepEqual((await read(FIXTURE, 'req-held', 'sim=foreign:a/b')).history, exact(FIXTURE, 'req-held'));
});

// The whole-history checks hold under keys that are easy to mangle, for both accounts: nothing from a wrong reply
// reaches the page, and the next read is exact again.
for (const [account, key] of [[FIXTURE, '.'], [FIXTURE, '..'], [KEY_ACCOUNT, '.'], [KEY_ACCOUNT, '..'], [KEY_ACCOUNT, 'dot'], [KEY_ACCOUNT, '%2e'], [KEY_ACCOUNT, 'a/b'], [KEY_ACCOUNT, 'a&b']] as const) {
	test(`the receipt guards hold for ${account} ${JSON.stringify(key)}, and it recovers exactly`, async () => {
		const at = async (sim: string) => (await read(account, key, `sim=${encodeURIComponent(`${sim}:${key}`)}`)).history as any;
		const asked = `${JSON.stringify(key)}, the request asked for`;
		assert.deepEqual(await at('foreign'), { state: 'mismatch', detail: 'the reply held receipts for a different account' });
		assert.deepEqual(await at('truncate'), { state: 'mismatch', detail: 'the reply had 1 of 2 events' });
		assert.deepEqual(await at('rename'), { state: 'mismatch', detail: "the reply's events don't match the ledger" });
		assert.deepEqual(await at('missing'), refusedAt('$[1].balance', 'a value'));
		assert.deepEqual(await at('reorder'), refusedAt('$[0].event', `${JSON.stringify(key)}: a history opens with the hold or denial whose event is its request`));
		assert.deepEqual(await at('duplicate'), refusedAt('$[2].sequence', 'more than $[1].sequence: receipts come in sequence order'));
		assert.deepEqual(await at('substitute'), refusedAt('$[0].request', asked));
		assert.deepEqual(await at('mix'), refusedAt('$[2].request', asked));
		assert.deepEqual(await at('empty'), refusedAt('$', 'at least one receipt: a request without any is a 404'));
		assert.deepEqual(await outcome(() => at('refuse')), { status: 404, message: `No receipt for request ${key}.` });
		const zero = await at('zero');
		assert.deepEqual(zero.value.at(-1).balance, { monthly: '0.000000000000', wallet: '0.000000000000', held: '0.000000000000', spendable: '0.000000000000' });
		assert.deepEqual((await read(account, key)).history, exact(account, key));
	});
}

test('the previous id lookup preserves the exact key and rejects ambiguous requests', async () => {
	for (const key of [...KEYS, 'req-held', ' req-held']) {
		const got = await outcome(() => lookup(page(`/receipts?id=${encodeURIComponent(key)}`)));
		assert.deepEqual(got, { status: 303, location: receiptHref(key) }, key);
	}
	for (const query of ['id=', 'id=.&id=..', 'id=req-held&request=req-split', 'request=.&id=.']) {
		assert.equal((await outcome(() => lookup(page(`/receipts?${query}`)))).status, 400, query);
	}
});
