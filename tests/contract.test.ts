// The site's boundary on @gannet/contract, against gannet-core's own examples, damaged cases and client.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fixtures, version } from '@gannet/contract';
import {
	ApiError,
	ContractError,
	createClient,
	parseCatalog,
	parseError,
	parseQuote,
	parseReceipt,
	parseReceipts,
	seatsFrom,
	usd,
	type Catalog
} from '../src/lib/contract.ts';

const current: Readonly<Record<string, string>> = fixtures[version];
const previous: Readonly<Record<string, string>> = fixtures['1.0.0'];
const decoders = { catalog: parseCatalog, quote: parseQuote, receipt: parseReceipt, receipts: parseReceipts, error: parseError };
type Case = { file: string; decoder: keyof typeof decoders; error_path: string | null };
const cases: Case[] = JSON.parse(current['cases.json']);

function refused(decode: (text: string) => unknown, text: string, path: string) {
	assert.throws(
		() => decode(text),
		(e: unknown) => e instanceof ContractError && e.path === path,
		`expected a ContractError at ${path}`
	);
}

const settledText = current['fixtures/settled.json'];
const withSequence = (n: string) => settledText.replace('"sequence": 5', `"sequence": ${n}`);

test("every gannet-core case decodes or fails exactly where Rust says", () => {
	assert.equal(version, '1.1.2-rc.4');
	assert.equal(cases.length, 51);
	for (const c of cases) {
		if (c.error_path === null) assert.doesNotThrow(() => decoders[c.decoder](current[c.file]), c.file);
		else refused(decoders[c.decoder], current[c.file], c.error_path);
	}
});

test('successful and denied examples carry Rust amounts and balances', () => {
	const settled = parseReceipts(current['receipts/req-settled.json']);
	assert.deepEqual(settled.map((r) => [r.status, r.sequence]), [['held', 4], ['settled', 5]]);
	const last = settled[1];
	assert.ok(last.status === 'settled');
	assert.equal(last.charged.total, '0.010000000000');
	assert.equal(last.balance.spendable, '5.980000000000');
	const [denied] = parseReceipts(current['receipts/req-denied.json']);
	assert.ok(denied.status === 'denied');
	assert.deepEqual([denied.required, denied.spendable, denied.reason], ['100.000000000000', '5.930000000000', 'insufficient_funds']);
});

test('T2: 4,000 new input and 1,000 output tokens at $0.095 and $0.38 per million are exactly $0.000760 from Rust', () => {
	const settled = parseReceipts(current['receipts/req-corrected.json']).find((r) => r.sequence === 12);
	assert.ok(settled?.status === 'settled');
	assert.deepEqual(
		settled.lines.map((l) => [l.meter, l.quantity, l.unit_price, l.per, l.amount]),
		[
			['input_tokens', 4000, '0.095000000000', 'million_tokens', '0.000380000000'],
			['output_tokens', 1000, '0.380000000000', 'million_tokens', '0.000380000000']
		]
	);
	assert.equal(settled.charged.total, '0.000760000000');
	assert.equal(usd(settled.charged.total), '$0.00076');
});

test('exact integers: ±(2^53 - 1) boundaries without rounding', () => {
	assert.equal(parseReceipt(withSequence('9007199254740991')).sequence, 9007199254740991);
	refused(parseReceipt, withSequence('9007199254740992'), '$.sequence');
	refused(parseReceipt, withSequence('9007199254740993'), '$.sequence');
	refused(parseReceipt, withSequence('18446744073709551616'), '$.sequence');
	refused(parseReceipt, withSequence('-1'), '$.sequence');
	refused(parseReceipt, withSequence('5.5'), '$.sequence');
	assert.equal(seatsFrom('9007199254740991'), 9007199254740991);
	for (const bad of ['9007199254740992', '0', '-1', '1.5', '1e3', '05', ' 5', '', null]) assert.equal(seatsFrom(bad), null, String(bad));
});

test('amounts above 9223372.036854775807 are refused by the generated decoders; the maximum parses', () => {
	const wallet = (a: string) => settledText.replace('"wallet": "5.000000000000"', `"wallet": "${a}"`);
	assert.equal(parseReceipt(wallet('9223372.036854775807')).balance.wallet, '9223372.036854775807');
	refused(parseReceipt, wallet('9223372.036854775808'), '$.balance.wallet');
	refused(parseReceipt, wallet('10000000.000000000000'), '$.balance.wallet');
});

test('malformed inputs: missing totals, numeric money, wrong precision, other versions, broken JSON', () => {
	const noTotal = JSON.parse(settledText);
	delete noTotal.charged.total;
	refused(parseReceipt, JSON.stringify(noTotal), '$.charged.total');
	refused(parseReceipt, settledText.replace('"total": "0.010000000000"', '"total": 0.01'), '$.charged.total');
	refused(parseReceipt, settledText.replace('"total": "0.010000000000"', '"total": "0.01"'), '$.charged.total');
	refused(parseReceipt, settledText.replace('gannet.receipt.v1', 'gannet.receipt.v2'), '$.contract');
	refused(parseCatalog, current['catalog.json'].replace('gannet.catalog.v1', 'gannet.catalog.v2'), '$.contract');
	refused(parseReceipt, settledText.slice(0, 200), '$');
	refused(parseReceipt, '', '$');
});

test('old and new contracts: 1.0.0 receipts and catalog decode with the current package, and added fields pass', () => {
	for (const [file, text] of Object.entries(previous)) {
		if (file.startsWith('fixtures/')) assert.doesNotThrow(() => parseReceipt(text), file);
	}
	const old: Catalog = parseCatalog(previous['catalog.json']);
	assert.equal(old.plans, undefined);
	assert.equal(old.burst, undefined);
	assert.equal(old.tiers.length, 6);
	const extended = settledText.replace('"sequence": 5', '"sequence": 5, "region": {"name": "synthetic"}');
	assert.equal(parseReceipt(extended).sequence, 5);
	const newer = current['catalog.json'].replace('"price_version"', '"regions": [], "price_version"');
	assert.equal(parseCatalog(newer).plans?.length, 6);
});

test('Rust seat quotes cover all six tiers, and the current plans match the approved prices', () => {
	const c = parseCatalog(current['catalog.json']);
	assert.deepEqual(
		c.plans?.map((p) => [p.id, p.seat_price, p.monthly_credit]),
		[
			['usd20', '20.000000000000', '20.000000000000'],
			['usd100', '100.000000000000', '105.000000000000'],
			['usd250', '250.000000000000', '268.000000000000'],
			['usd500', '500.000000000000', '545.000000000000'],
			['usd1000', '1000.000000000000', '1110.000000000000'],
			['usd2000', '2000.000000000000', '2250.000000000000']
		]
	);
	for (const plan of c.plans ?? []) {
		const q = parseQuote(current[`quotes/${plan.id}x1.json`]);
		assert.deepEqual([q.tier, q.seats, q.price, q.monthly_credit], [plan.id, 1, plan.seat_price, plan.monthly_credit]);
		assert.deepEqual(q.limits, plan.limits);
	}
	const five = parseQuote(current['quotes/usd20x5.json']);
	assert.deepEqual([five.price, five.monthly_credit, five.limits.calls_per_minute], ['100.000000000000', '100.000000000000', 9]);
});

// The client reads each body as bytes, so a stub answers with bytes: a string as UTF-8, or the exact bytes given.
const bytes = (body: string | Uint8Array) => (typeof body === 'string' ? new TextEncoder().encode(body) : body);

function stub(routes: Record<string, [number, string | Uint8Array]>) {
	const seen: string[] = [];
	const fetch = async (url: string) => {
		seen.push(url);
		const [status, body] = routes[url] ?? [404, current['errors/unknown-request.json']];
		return new Response(bytes(body) as Uint8Array<ArrayBuffer>, { status });
	};
	return { client: createClient({ baseUrl: 'https://api.example.test/', fetch }), seen };
}

test('the generated client decodes catalog, quotes and receipts, and reports API and contract failures', async () => {
	const base = 'https://api.example.test';
	const { client, seen } = stub({
		[`${base}/v1/catalog`]: [200, current['catalog.json']],
		[`${base}/v1/plans/usd100/quote?seats=6`]: [200, current['quotes/usd100x6.json']],
		[`${base}/v1/receipts/req-split`]: [200, current['receipts/req-split.json']],
		// Rust's damaged reply is one for req-settled; the over-maximum wallet is req-held's own history, altered.
		[`${base}/v1/receipts/req-settled`]: [200, current['damaged/receipts-unsafe-sequence.json']],
		[`${base}/v1/plans/usd20/quote?seats=3`]: [400, current['errors/invalid-seats.json']],
		[`${base}/v1/receipts/req-held`]: [200, current['receipts/req-held.json'].replace('"wallet": "5.000000000000"', '"wallet": "9223372.036854775808"')]
	});
	assert.equal((await client.getCatalog()).plans?.length, 6);
	assert.equal((await client.getQuote('usd100', 6)).price, '600.000000000000');
	assert.equal((await client.listReceipts('req-split')).at(-1)?.status, 'settled');
	await assert.rejects(client.listReceipts('req-nope'), (e: unknown) => e instanceof ApiError && e.status === 404 && e.code === 'unknown_request');
	await assert.rejects(client.getQuote('usd20', 3), (e: unknown) => e instanceof ApiError && e.code === 'invalid_seats');
	await assert.rejects(client.listReceipts('req-settled'), (e: unknown) => e instanceof ContractError && e.path === '$[1].sequence');
	await assert.rejects(client.listReceipts('req-held'), (e: unknown) => e instanceof ContractError && e.path === '$[0].balance.wallet');
	const before = seen.length;
	await assert.rejects(client.getQuote('usd20', 9007199254740992), ContractError);
	await assert.rejects(client.getQuote('usd20', 0), ContractError);
	assert.equal(seen.length, before, 'invalid seats never reach the network');
});

test('"." and ".." are read by query, and their stored file names are not request keys', async () => {
	const base = 'https://api.example.test';
	const { client, seen } = stub({
		[`${base}/v1/receipts?request=.`]: [200, current['receipts/dot.json']],
		[`${base}/v1/receipts?request=..`]: [200, current['receipts/dot-dot.json']],
		[`${base}/v1/receipts/dot`]: [200, current['receipts/dot.json']]
	});
	assert.deepEqual((await client.listReceipts('.')).map((r) => [r.request, r.event]), [['.', '.'], ['.', 'evt-dot-settled']]);
	assert.deepEqual((await client.listReceipts('..')).map((r) => [r.request, r.event]), [['..', '..'], ['..', 'evt-dot-dot-released']]);
	await assert.rejects(client.listReceipts('dot'), (e: unknown) => e instanceof ContractError && e.path === '$[0].request');
	await assert.rejects(client.listReceipts('dot-dot'), (e: unknown) => e instanceof ApiError && e.code === 'unknown_request');
	assert.deepEqual(seen, [`${base}/v1/receipts?request=.`, `${base}/v1/receipts?request=..`, `${base}/v1/receipts/dot`, `${base}/v1/receipts/dot-dot`]);
	// Every request key Rust lists has exactly the target Rust gives it.
	for (const { request, target } of JSON.parse(current['requests.json']) as { request: string; target: string }[]) {
		const { client: one, seen: asked } = stub({});
		await one.listReceipts(request).catch(() => undefined);
		assert.deepEqual(asked, [`${base}${target}`], request);
	}
});

test('a body is read as bytes: a byte order mark or invalid UTF-8 is refused, never repaired', async () => {
	const base = 'https://api.example.test';
	const held = bytes(current['receipts/req-held.json']);
	const split = bytes(current['receipts/req-split.json']);
	// A lone 0xff inside the account string: text() would turn it into U+FFFD and decode a different account.
	const at = split.indexOf(0x61, new TextDecoder().decode(split).indexOf('acct_fixture'));
	const { client } = stub({
		[`${base}/v1/receipts/req-held`]: [200, new Uint8Array([0xef, 0xbb, 0xbf, ...held])],
		[`${base}/v1/receipts/req-split`]: [200, new Uint8Array([...split.slice(0, at), 0xff, ...split.slice(at)])]
	});
	await assert.rejects(client.listReceipts('req-held'), ContractError);
	await assert.rejects(client.listReceipts('req-split'), ContractError);
});

test('usd formats Rust strings without converting them to numbers', () => {
	assert.equal(usd('0.010000000000'), '$0.01');
	assert.equal(usd('0.000000760000'), '$0.00000076');
	assert.equal(usd('2250.000000000000'), '$2,250.00');
	assert.equal(usd('9223372.036854775807'), '$9,223,372.036854775807');
});

test('only seat parsing and exact machine receipt comparisons convert strings to numbers', () => {
	const walk = (d: string): string[] =>
		readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
	const conversions = walk('src')
		.filter((f) => /\.(ts|svelte)$/.test(f))
		.flatMap((f) =>
			readFileSync(f, 'utf8')
				.split('\n')
				.map((line, i) => [`${f}:${i + 1}`, line.trim()] as const)
				.filter(([, line]) => /\b(parseFloat|parseInt|Number|BigInt|Math)\s*[.(]/.test(line) && !/Number\.isSafeInteger/.test(line))
		);
	assert.deepEqual(conversions, [
		['src/lib/computer-fee.ts:8', "const units = (amount: Amount) => BigInt(amount.replace('.', ''));"],
		['src/lib/contract.ts:21', 'const seats = Number(text);']
	]);
});

test('the prior catalog and every single receipt still match the current examples', () => {
	const old = parseCatalog(previous['catalog.json']);
	const catalog = parseCatalog(current['catalog.json']);
	assert.equal(old.price_version, '2026-12-18');
	assert.deepEqual({ ...catalog, ...old }, catalog);
	const examples = Object.entries(previous).filter(([file]) => file.startsWith('fixtures/'));
	assert.equal(examples.length, 7);
	for (const [file, raw] of examples) {
		const receipt = parseReceipt(raw);
		assert.deepEqual(parseReceipts(current[`receipts/${receipt.request}.json`]).at(-1), receipt, file);
	}
});

test('the original catalog and receipt reject damaged fields at the wire boundary', () => {
	const r = JSON.parse(previous['fixtures/settled.json']);
	delete r.balance.spendable;
	refused(parseReceipt, JSON.stringify(r), '$.balance.spendable');
	delete r.contract;
	refused(parseReceipt, JSON.stringify(r), '$.contract');
	const receipt = JSON.parse(settledText);
	receipt.lines[0].amount = 760;
	refused(parseReceipt, JSON.stringify(receipt), '$.lines[0].amount');
	refused(parseCatalog, settledText, '$.currency');
	const c = JSON.parse(previous['catalog.json']);
	c.models[0].input = 0.095;
	refused(parseCatalog, JSON.stringify(c), '$.models[0].input');
	const unsafe = previous['catalog.json'].replace('"calls_per_minute": 5,', '"calls_per_minute": 18446744073709551616,');
	refused(parseCatalog, unsafe, '$.tiers[0].calls_per_minute');
});

test('nested additive fields in v1 leave the price and charge intact', () => {
	const r = JSON.parse(previous['fixtures/settled.json']);
	r.charged.currency = 'USD';
	r.lines[0].note = 'new';
	r.balance.pending = '0.000000000000';
	const result = parseReceipt(JSON.stringify(r));
	assert.ok(result.status === 'settled');
	assert.equal(result.charged.total, '0.010000000000');
	const c = JSON.parse(previous['catalog.json']);
	c.models[0].context_tokens = 128000;
	c.tiers[0].name = 'Starter';
	assert.equal(parseCatalog(JSON.stringify(c)).models[0].input, '0.095000000000');
	assert.equal(usd('0.004800000000'), '$0.0048');
});
