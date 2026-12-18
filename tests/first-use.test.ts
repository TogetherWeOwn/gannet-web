// First use when gannet-core's reply isn't the one asked for. The start and receipt loaders run against the simulated
// core's own routes through the generated client, as the site does, and against replies injected below the client.
// A visitor who isn't signed in reads Rust's example account.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtures, version } from '@gannet/contract';
import { receiptHref } from '../src/lib/receipts.ts';
import { load as start } from '../src/routes/start/+page.server.ts';
import { load as receipt } from '../src/routes/receipts/[request]/+page.server.ts';
import { page as pageOf, type Replace } from './support/core.ts';

const files: Readonly<Record<string, string>> = fixtures[version];
const text = (name: string) => files[`${name}.json`];
// Rust's histories by the request their receipts name, never by file name: receipts/dot.json holds ".".
const stored = new Map(
	Object.keys(files)
		.filter((f) => f.startsWith('receipts/'))
		.map((f) => [JSON.parse(files[f])[0].request as string, files[f]])
);
const histories = [...stored.keys()];

const page = (path: string, params: Record<string, string> = {}, replace?: Replace) => pageOf(path, { params, replace, signedOut: true });

const quoteOf = async (path: string, replace?: (url: URL) => string | undefined) => (await start(page(path, {}, replace))).quote as any;

test('start: the quote for the requested tier and seats shows gannet-core price exactly', async () => {
	const q = await quoteOf('/start?plan=usd20&seats=5');
	assert.deepEqual([q.state, q.value.tier, q.value.seats, q.value.price], ['ok', 'usd20', 5, '100.000000000000']);
	const big = await quoteOf('/start?plan=usd100&seats=6');
	assert.deepEqual([big.state, big.value.price], ['ok', '600.000000000000']);
});

// The generated client refuses, as contract damage at an exact path, any reply that answers a different request.
const refusedAt = (path: string, expected: string) => ({ state: 'incompatible', path, expected, detail: `${path}: expected ${expected}` });
const quoteSwap = (text: string) => (url: URL) => (url.pathname.endsWith('/quote') ? text : undefined);

for (const [name, plan, source, path, expected] of [
	['another tier and seat count', 'usd20', 'quotes/usd100x6', '$.tier', '"usd20", the tier asked for'],
	['the same tier with other seats', 'usd20', 'quotes/usd20x1', '$.seats', '5, the seats asked for'],
	['another tier with the same seats', 'usd100', 'quotes/usd20x5', '$.tier', '"usd100", the tier asked for']
] as const) {
	test(`start: a quote for ${name} is refused at ${path} and none of it reaches the page`, async () => {
		assert.deepEqual(await quoteOf(`/start?plan=${plan}&seats=5`, quoteSwap(text(source))), refusedAt(path, expected));
	});
}

// gannet-core writes seats as a plain integer. A fraction or exponent that JSON.parse would round to 5 is refused
// before the page sees a number, so five usd20 seats never price from either token.
for (const token of ['5.0000000000000001', '50000000000000001e-16']) {
	test(`start: seats written as ${token} are refused, not rounded to 5`, async () => {
		const swapped = text('quotes/usd20x5').replace('"seats": 5', `"seats": ${token}`);
		assert.notEqual(swapped, text('quotes/usd20x5'));
		assert.deepEqual(await quoteOf('/start?plan=usd20&seats=5', quoteSwap(swapped)), refusedAt('$.seats', 'an integer within ±(2^53 - 1)'));
	});
}

test('start: the simulated substituted quote is refused, and the next load recovers', async () => {
	assert.deepEqual(await quoteOf('/start?plan=usd20&seats=5&sim=substitute-quote'), refusedAt('$.tier', '"usd20", the tier asked for'));
	const good = await quoteOf('/start?plan=usd20&seats=5');
	assert.deepEqual([good.state, good.value.tier, good.value.seats, good.value.price], ['ok', 'usd20', 5, '100.000000000000']);
});

test('start: refused and damaged quotes keep their own states', async () => {
	const refused = await quoteOf('/start?plan=usd250&seats=3');
	assert.deepEqual([refused.state, refused.status, refused.code], ['refused', 501, 'quote_not_simulated']);
	assert.deepEqual(
		await quoteOf('/start?plan=usd20&seats=5', quoteSwap(text('damaged/quote-unknown-tier'))),
		refusedAt('$.tier', 'one of "usd20", "usd100", "usd250", "usd500", "usd1000", "usd2000"')
	);
	assert.equal(await quoteOf('/start?plan=usd20&seats=0'), null);
});

const withQuery = (href: string, search: string) => (search === '' ? href : `${href}${href.includes('?') ? '&' : '?'}${search.slice(1)}`);
const detailOf = async (request: string, search = '', replace?: Replace) =>
	(await receipt(page(withQuery(receiptHref(request), search), { request }, replace))).history as any;

test('receipt detail: every Rust history shows whole and exactly as sent', async () => {
	for (const request of histories) {
		const h = await detailOf(request);
		assert.equal(h.state, 'ok', request);
		assert.deepEqual(h.value, JSON.parse(stored.get(request)!), request);
	}
	assert.deepEqual(histories.filter((r) => r.startsWith('.')).sort(), ['.', '..']);
});

test('receipt detail: the file names "dot" and "dot-dot" are not request keys', async () => {
	await assert.rejects(detailOf('dot'), (e: any) => e.status === 404);
	await assert.rejects(detailOf('dot-dot'), (e: any) => e.status === 404);
	assert.deepEqual((await detailOf('.')).value.map((r: any) => r.event), ['.', 'evt-dot-settled']);
	assert.deepEqual((await detailOf('..')).value.map((r: any) => r.event), ['..', 'evt-dot-dot-released']);
});

// Replies for req-split that aren't its whole history. The client refuses what it can see in the reply alone; the
// page refuses what only the core's ledger knows: the account and every event. None of the reply is kept.
const SEQUENCE = 'receipts come in sequence order';
const REQUEST = '"req-split", the request asked for';
const REPLIES = [
	['substitute', refusedAt('$[0].request', REQUEST)],
	['mix', refusedAt('$[2].request', REQUEST)],
	['empty', refusedAt('$', 'at least one receipt: a request without any is a 404')],
	['duplicate', refusedAt('$[2].sequence', `more than $[1].sequence: ${SEQUENCE}`)],
	['reorder', refusedAt('$[0].event', '"req-split": a history opens with the hold or denial whose event is its request')],
	['truncate', { state: 'mismatch', detail: 'the reply had 1 of 2 events' }],
	['foreign', { state: 'mismatch', detail: 'the reply held receipts for a different account' }],
	['rename', { state: 'mismatch', detail: "the reply's events don't match the ledger" }]
] as const;

for (const [sim, state] of REPLIES) {
	test(`receipt detail: ${sim} is refused as ${state.state} with no receipt shown`, async () => {
		assert.deepEqual(await detailOf('req-split', `?sim=${sim}:req-split`), state);
	});
}

test('receipt detail: replies altered below the client are refused at the same place', async () => {
	const swap = (body: unknown) => (url: URL) => (url.pathname.startsWith('/sim/v1/receipts') ? JSON.stringify(body) : undefined);
	const held = JSON.parse(text('receipts/req-held'));
	const settled = JSON.parse(text('receipts/req-settled'));
	const split = JSON.parse(text('receipts/req-split'));
	const HELD = '"req-held", the request asked for';
	const cases: [string, string, unknown, object][] = [
		['req-held', 'another request', settled, refusedAt('$[0].request', HELD)],
		['req-held', 'mixed histories', [...held, ...settled], refusedAt('$[1].request', HELD)],
		['req-held', 'empty', [], refusedAt('$', 'at least one receipt: a request without any is a 404')],
		['req-split', 'duplicated', [split[0], split[0]], refusedAt('$[1].sequence', `more than $[0].sequence: ${SEQUENCE}`)],
		['req-split', 'reordered', [...split].reverse(), refusedAt('$[0].event', '"req-split": a history opens with the hold or denial whose event is its request')],
		['req-split', 'partial', split.slice(0, 1), { state: 'mismatch', detail: 'the reply had 1 of 2 events' }],
		['req-split', 'one receipt from another account', [split[0], { ...split[1], account: 'acct_other' }], refusedAt('$[1].account', 'the account of $[0]: one history has one account')],
		['req-split', 'an event the ledger lacks', [split[0], { ...split[1], event: 'evt-not-in-ledger' }], { state: 'mismatch', detail: "the reply's events don't match the ledger" }],
		['req-split', 'an extra event after the ledger', [...split, { ...split[1], sequence: 16, event: 'evt-extra' }], refusedAt('$[2].status', '"corrected" after "settled"')]
	];
	for (const [request, name, body, state] of cases) assert.deepEqual(await detailOf(request, '', swap(body)), state, name);
});

test('receipt detail: damaged, missing and refused keep their own states; zero is money; recovery is whole', async () => {
	assert.deepEqual(await detailOf('req-settled', '?sim=unsafe:req-settled'), refusedAt('$[1].sequence', 'an integer within ±(2^53 - 1)'));
	assert.equal((await detailOf('req-held', '?sim=unsafe:req-held')).state, 'ok', "Rust's damaged reply is req-settled's alone");
	assert.deepEqual(await detailOf('req-split', '?sim=missing:req-split'), refusedAt('$[1].balance', 'a value'));
	assert.deepEqual(await detailOf('req-split', '?sim=damage:req-split'), refusedAt('$[1].charged.total', 'a value'));
	await assert.rejects(detailOf('req-split', '?sim=refuse:req-split'), (e: any) => e.status === 404);
	await assert.rejects(detailOf('req-nope'), (e: any) => e.status === 404);
	const zero = await detailOf('req-split', '?sim=zero:req-split');
	assert.deepEqual([zero.state, zero.value.at(-1).balance.spendable], ['ok', '0.000000000000']);
	const healthy = await detailOf('req-split');
	assert.deepEqual([healthy.state, healthy.value.at(-1).balance.spendable], ['ok', '4.930000000000']);
});

test('receipt detail: denied, pending, held, released, corrected and settled stay distinct with exact amounts', async () => {
	const statuses = await Promise.all(histories.map(async (r) => [r, (await detailOf(r)).value.at(-1).status]));
	assert.deepEqual(Object.fromEntries(statuses), {
		'req-corrected': 'corrected',
		'req-denied': 'denied',
		'req-held': 'held',
		'req-pending': 'pending',
		'req-released': 'released',
		'req-settled': 'settled',
		'req-split': 'settled',
		'.': 'settled',
		'..': 'released'
	});
	assert.equal((await detailOf('.')).value.at(-1).charged.total, '0.000153140000');
	assert.equal((await detailOf('..')).value.at(-1).released.total, '0.200000000000');
	assert.equal((await detailOf('req-corrected')).value.find((r: any) => r.sequence === 12).charged.total, '0.000760000000');
});

test('older plan links select the same Rust quote as the current tier ID', async () => {
	for (const price of ['20', '100', '250', '500', '1000', '2000']) {
		const id = `usd${price}`;
		const expected = JSON.parse(text(`quotes/${id}x1`));
		for (const plan of [price, `seat_${price}`, id]) {
			assert.deepEqual(await quoteOf(`/start?plan=${plan}`), { state: 'ok', value: expected }, plan);
		}
	}
	assert.deepEqual(await quoteOf('/start?plan=100&seats=6'), { state: 'ok', value: JSON.parse(text('quotes/usd100x6')) });
	assert.deepEqual(await quoteOf('/start'), await quoteOf('/start?plan=usd20'));
});

test('unknown or ambiguous plan links cannot silently quote the default tier', async () => {
	for (const query of ['plan=', 'plan=seat_999', 'plan=0100', 'plan=100&plan=usd20']) {
		await assert.rejects(quoteOf(`/start?${query}`), (e: any) => e.status === 400, query);
	}
});

test('only an omitted model selects the default, and every current ID keeps its own rates and command', async () => {
	const models = JSON.parse(text('catalog')).models;
	assert.deepEqual((await start(page('/start'))).model, models[0]);
	for (const model of models) {
		const result = await start(page(`/start?model=${model.id}`));
		assert.deepEqual(result.model, model);
		assert.ok(result.command.includes(`"model":"${model.id}"`), model.id);
	}
});

for (const [legacy, current, input, cached] of [
	['glm-5.3-flash-conditional', 'glm-5.3-flash-fenrirone', '0.115000000000', '0.021000000000'],
	['glm-5.3-flash', 'glm-5.3-flash-openscale', '0.190000000000', '0.038000000000']
]) {
	test(`legacy ${legacy} keeps its GLM route and unqualified supply`, async () => {
		const result = await start(page(`/start?model=${legacy}`));
		assert.deepEqual([result.model.id, result.model.input, result.model.cached], [current, input, cached]);
		assert.deepEqual(result.capacity, { state: 'checked', supply: 'unverified' });
		assert.ok(result.command.includes(`"model":"${current}"`));
	});
}

for (const query of ['model=unknown', 'model=', 'model=%20qwen3.8-27b', 'model=minimax-m4&model=minimax-m4', 'model=qwen3.8-27b&model=glm-5.3-flash']) {
	test(`invalid model selection returns 400 for ${query}`, async () => {
		await assert.rejects(start(page(`/start?${query}`)), { status: 400 });
	});
}
