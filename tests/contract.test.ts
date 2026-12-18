// The site's parser against gannet-core's own contract v1 examples, read as raw JSON text.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ContractError, parseCatalog, parseReceipt, usd, type ContractFailure } from '../src/lib/contract.ts';

const DIR = 'contract/gannet-core-v1';
const text = (file: string) => readFileSync(`${DIR}/${file}`, 'utf8');
const examples = readdirSync(`${DIR}/fixtures`).map((f) => [f, text(`fixtures/${f}`)] as const);
const settledText = text('fixtures/settled.json');
const settled = () => JSON.parse(settledText);
const catalog = () => JSON.parse(text('catalog.json'));

function refused(parse: (v: unknown) => unknown, value: unknown, kind: ContractFailure, path: string) {
	assert.throws(
		() => parse(value),
		(e: unknown) => e instanceof ContractError && e.kind === kind && e.path === path,
		`expected ${kind} at ${path}`
	);
}

test('every Rust receipt example parses, all six statuses', () => {
	assert.equal(examples.length, 7);
	const statuses = examples.map(([file, raw]) => {
		const r = parseReceipt(JSON.parse(raw));
		assert.equal(r.contract, 'gannet.receipt.v1', file);
		return r.status;
	});
	assert.deepEqual(new Set(statuses), new Set(['held', 'pending', 'settled', 'released', 'denied', 'corrected']));
});

test('the Rust catalog parses with six tiers and the 2026-12-18 prices', () => {
	const c = parseCatalog(JSON.parse(text('catalog.json')));
	assert.equal(c.price_version, '2026-12-18');
	assert.deepEqual(
		c.tiers.map((t) => [t.seat_price, t.monthly_credit]),
		[
			['20.000000000000', '20.000000000000'],
			['100.000000000000', '105.000000000000'],
			['250.000000000000', '268.000000000000'],
			['500.000000000000', '545.000000000000'],
			['1000.000000000000', '1110.000000000000'],
			['2000.000000000000', '2250.000000000000']
		]
	);
});

test('a missing total is refused', () => {
	const r = settled();
	delete r.charged.total;
	refused(parseReceipt, r, 'schema', 'receipt.charged');
	const b = settled();
	delete b.balance.spendable;
	refused(parseReceipt, b, 'schema', 'receipt.balance');
});

test('numeric money is refused, in receipts and the catalog', () => {
	const r = settled();
	r.charged.total = 0.01;
	refused(parseReceipt, r, 'schema', 'receipt.charged.total');
	const line = settled();
	line.lines[0].amount = 760;
	refused(parseReceipt, line, 'schema', 'receipt.lines[0].amount');
	const c = catalog();
	c.models[0].input = 0.095;
	refused(parseCatalog, c, 'schema', 'catalog.models[0].input');
	const fewer = settled();
	fewer.charged.total = '0.01';
	refused(parseReceipt, fewer, 'schema', 'receipt.charged.total');
});

test('incompatible versions are refused before anything else is read', () => {
	refused(parseReceipt, { ...settled(), contract: 'gannet.receipt.v2' }, 'version', 'receipt.contract');
	refused(parseReceipt, { ...settled(), contract: undefined }, 'version', 'receipt.contract');
	refused(parseCatalog, { ...catalog(), contract: 'gannet.catalog.v2' }, 'version', 'catalog.contract');
	refused(parseCatalog, settled(), 'version', 'catalog.contract');
});

test('unsafe integers are refused, never rounded', () => {
	for (const [field, path] of [
		['"sequence": 5', 'receipt.sequence'],
		['"quantity": 26310', 'receipt.lines[1].quantity'],
		['"recorded_at_ms": 1797573600000', 'receipt.recorded_at_ms']
	] as const) {
		const name = field.split(':')[0];
		assert.ok(settledText.includes(field), field);
		const raw = settledText.replace(field, `${name}: 9007199254740993`);
		refused(parseReceipt, JSON.parse(raw), 'unsafe_integer', path);
	}
	const c = text('catalog.json').replace('"calls_per_minute": 5,', '"calls_per_minute": 18446744073709551616,');
	refused(parseCatalog, JSON.parse(c), 'unsafe_integer', 'catalog.tiers[0].calls_per_minute');
	assert.equal(parseReceipt(JSON.parse(settledText.replace('"sequence": 5', '"sequence": 9007199254740991'))).sequence, 9007199254740991);
});

test('amounts above the i64 picodollar range are refused; the maximum itself parses', () => {
	const r = settled();
	r.balance.wallet = '9223372.036854775808';
	refused(parseReceipt, r, 'amount_range', 'receipt.balance.wallet');
	r.balance.wallet = '10000000.000000000000';
	refused(parseReceipt, r, 'amount_range', 'receipt.balance.wallet');
	r.balance.wallet = '9223372.036854775807';
	assert.equal(parseReceipt(r).balance.wallet, '9223372.036854775807');
});

test('additive fields stay compatible at every level', () => {
	const r = settled();
	r.region = 'synthetic';
	r.charged.currency = 'USD';
	r.lines[0].note = 'new';
	r.balance.pending = '0.000000000000';
	const parsed = parseReceipt(r);
	assert.equal(parsed.status === 'settled' && parsed.charged.total, '0.010000000000');
	const c = catalog();
	c.regions = [];
	c.models[0].context_tokens = 128000;
	c.tiers[0].name = 'Starter';
	assert.equal(parseCatalog(c).models[0].input, '0.095000000000');
});

test('usd formats Rust strings without converting them to numbers', () => {
	assert.equal(usd('0.010000000000'), '$0.01');
	assert.equal(usd('0.000000760000'), '$0.00000076');
	assert.equal(usd('0.004800000000'), '$0.0048');
	assert.equal(usd('2250.000000000000'), '$2,250.00');
	assert.equal(usd('9223372.036854775807'), '$9,223,372.036854775807');
});

test('no money arithmetic in the site: no numeric conversion anywhere in src', () => {
	const walk = (d: string): string[] =>
		readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
	const offenders = walk('src')
		.filter((f) => /\.(ts|svelte)$/.test(f))
		.flatMap((f) =>
			readFileSync(f, 'utf8')
				.split('\n')
				.map((line, i) => [`${f}:${i + 1}`, line] as const)
				.filter(([, line]) => /\b(parseFloat|parseInt|Number|BigInt|Math)\s*[.(]/.test(line) && !/Number\.is(Safe)?Integer|Number\.isFinite/.test(line))
				.map(([at]) => at)
		);
	assert.deepEqual(offenders, []);
});
