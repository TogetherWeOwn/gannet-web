// Account and owner billing when a history the account requires can't be read. Both page loaders run against the
// simulated core's own receipts routes through the generated client, as the site does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtures, version } from '@gannet/contract';
import { parseReceipts } from '../src/lib/contract.ts';
import { requestsOf } from '../src/lib/server/core.ts';
import { load as account } from '../src/routes/account/+page.server.ts';
import { load as billing } from '../src/routes/account/billing/+page.server.ts';
import { page as pageOf } from './support/core.ts';

const files: Readonly<Record<string, string>> = fixtures[version];
// Rust's histories by the request their receipts name, never by file name.
const stored = new Map(
	Object.keys(files)
		.filter((f) => f.startsWith('receipts/'))
		.map((f) => [parseReceipts(files[f])[0].request, files[f]])
);
const all = [...stored.values()].flatMap((t) => parseReceipts(t)).filter((r) => r.account === 'acct_fixture');
const newest = all.reduce((a, b) => (b.sequence > a.sequence ? b : a));

// A page event whose fetch reaches the simulated receipts routes, so faults travel as `Gannet-Simulate` from `?sim=`.
const page = (path: string, core: string | null) => pageOf(path, { account: core });

const both = async (path: string, core: string | null) => {
	const a: any = await account(page(`/account${path}`, core));
	const b: any = await billing(page(`/account/billing${path}`, core));
	return { a, b };
};

test('healthy: every required history reads, so the newest receipt and Rust balance show exactly', async () => {
	const { a, b } = await both('', 'acct_fixture');
	assert.equal(a.state, 'complete');
	assert.equal(a.receipts.length, all.length);
	assert.equal(a.receipts.length, 17);
	assert.deepEqual([a.receipts[0].request, a.receipts[0].sequence], ['..', newest.sequence]);
	assert.deepEqual(a.balance, newest.balance);
	assert.equal(a.balance.spendable, '4.929846860000');
	assert.deepEqual([b.state, b.balance.monthly, b.balance.wallet], ['complete', newest.balance.monthly, newest.balance.wallet]);
});

for (const [name, sim, problem] of [
	['newest history damaged', 'damage:..', 'incompatible'],
	['newest history refused', 'refuse:..', 'refused']
] as const) {
	test(`${name}: no balance on either page, readable receipts marked incomplete, never an older balance`, async () => {
		const { a, b } = await both(`?sim=${sim}`, 'acct_fixture');
		for (const page of [a, b]) {
			assert.equal(page.state, 'incomplete');
			assert.equal(page.balance, undefined);
			assert.equal(page.required, requestsOf('acct_fixture').length);
			assert.deepEqual(page.failures.map((f: any) => [f.request, f.problem]), [['..', problem]]);
			assert.doesNotMatch(JSON.stringify(page), /"4\.929846860000"|"4\.930000000000"|"5\.930000000000"/);
		}
		assert.equal(a.receipts.length, 15);
		assert.ok(a.receipts.every((r: any) => r.request !== '..'));
		if (problem === 'incompatible') assert.equal(a.failures[0].detail, '$[1].balance.spendable: expected a value');
		else assert.equal(a.failures[0].detail, '404 unknown_request');
	});
}

// Replies that are not req-split's whole history. The generated client refuses what the reply alone shows, at an
// exact path; the ledger refuses what only the core's index knows. Each must fail on both pages, show no balance,
// and keep out every receipt that reply carried, so neither the older 5.93 nor the truncated 3.93 can show.
const SEQUENCE = 'receipts come in sequence order';
const REQUEST = '$[0].request: expected "req-split", the request asked for';
for (const [sim, problem, detail] of [
	['empty:req-split', 'incompatible', '$: expected at least one receipt: a request without any is a 404'],
	['duplicate:req-split', 'incompatible', `$[2].sequence: expected more than $[1].sequence: ${SEQUENCE}`],
	['reorder:req-split', 'incompatible', `$[0].event: expected "req-split": a history opens with the hold or denial whose event is its request`],
	['substitute:req-split', 'incompatible', REQUEST],
	['mix:req-split', 'incompatible', REQUEST.replace('[0]', '[2]')],
	['missing:req-split', 'incompatible', '$[1].balance: expected a value'],
	['truncate:req-split', 'mismatch', 'the reply had 1 of 2 events'],
	['foreign:req-split', 'mismatch', 'the reply held receipts for a different account'],
	['rename:req-split', 'mismatch', "the reply's events don't match the ledger"]
] as const) {
	test(`${sim}: not the whole history, so no balance and none of its receipts`, async () => {
		const { a, b } = await both(`?sim=${sim}`, 'acct_fixture');
		for (const page of [a, b]) {
			assert.equal(page.state, 'incomplete');
			assert.equal(page.balance, undefined);
			assert.deepEqual(page.failures.map((f: any) => [f.request, f.problem]), [['req-split', problem]]);
			assert.equal(page.failures[0].detail, detail);
			const text = JSON.stringify(page);
			assert.doesNotMatch(text, /"(4\.929846860000|5\.930000000000|3\.930000000000|4\.930000000000|0\.930000000000)"|acct_other/);
		}
		assert.equal(a.receipts.length, 15);
		assert.ok(a.receipts.every((r: any) => r.request !== 'req-split'));
		assert.equal(new Set(a.receipts.map((r: any) => r.event)).size, 15, 'no event twice');
	});
}

test('genuine zero is money: a whole history whose newest balance is zero shows $0 as current', async () => {
	const { a, b } = await both('?sim=zero:..', 'acct_fixture');
	assert.deepEqual([a.state, a.receipts.length, a.balance.spendable, a.balance.held], ['complete', 17, '0.000000000000', '0.000000000000']);
	assert.deepEqual([b.state, b.balance.monthly, b.balance.wallet], ['complete', '0.000000000000', '0.000000000000']);
});

// The same replies injected below the route, as the lead's probe does: the check doesn't rely on the simulation.
test('a reply altered outside the simulation is checked the same way', async () => {
	const healthy = (request: string) => JSON.parse(stored.get(request)!);
	const cases: Record<string, [(h: any[]) => any[], string, string]> = {
		empty: [() => [], 'incompatible', '$: expected at least one receipt: a request without any is a 404'],
		'wrong-request': [() => healthy('req-corrected'), 'incompatible', REQUEST],
		duplicated: [(h) => [h[0], h[0]], 'incompatible', `$[1].sequence: expected more than $[0].sequence: ${SEQUENCE}`],
		reordered: [(h) => [...h].reverse(), 'incompatible', `$[0].event: expected "req-split": a history opens with the hold or denial whose event is its request`],
		truncated: [(h) => h.slice(0, -1), 'mismatch', 'the reply had 1 of 2 events'],
		'wrong-account': [(h) => h.map((r) => ({ ...r, account: 'acct_other' })), 'mismatch', 'the reply held receipts for a different account'],
		'mixed-account': [(h) => h.map((r, i) => (i === 1 ? { ...r, account: 'acct_other' } : r)), 'incompatible', '$[1].account: expected the account of $[0]: one history has one account'],
		'wrong-event': [(h) => h.map((r, i) => (i === 1 ? { ...r, event: 'evt-not-in-ledger' } : r)), 'mismatch', "the reply's events don't match the ledger"]
	};
	for (const [name, [alter, problem, detail]] of Object.entries(cases)) {
		const event = page('/account', 'acct_fixture') as any;
		event.fetch = async (input: string) => {
			const url = new URL(input);
			const request = url.searchParams.get('request') ?? decodeURIComponent(url.pathname.split('/').pop()!);
			const h = healthy(request);
			return Response.json(request === 'req-split' ? alter(h) : h);
		};
		const a: any = await account(event);
		assert.equal(a.state, 'incomplete', name);
		assert.deepEqual(a.failures, [{ request: 'req-split', problem, detail }], name);
		assert.equal(a.receipts.length, 15, name);
		assert.equal(a.balance, undefined, name);
	}
});

test('all histories fail: incomplete with nothing read, which is not the same as no usage', async () => {
	const { a, b } = await both('?sim=fail-all', 'acct_fixture');
	assert.deepEqual([a.state, a.receipts.length, a.failures.length, a.required], ['incomplete', 0, 9, 9]);
	assert.deepEqual([b.state, b.balance, b.failures.length], ['incomplete', undefined, 9]);
});

test('truly empty: no core account, or a core account with no requests, is complete with no balance', async () => {
	for (const core of [null, 'acct_other']) {
		const { a, b } = await both('', core);
		assert.deepEqual([a.state, a.receipts.length, a.balance], ['complete', 0, null]);
		assert.deepEqual([b.state, b.balance], ['complete', null]);
	}
	// Even a failure scenario can't touch an account that requires nothing.
	assert.equal((await both('?sim=fail-all', 'acct_other')).a.state, 'complete');
});

test('recovery: the next load after a failure is complete again with the current balance', async () => {
	assert.equal((await both('?sim=damage:..', 'acct_fixture')).a.state, 'incomplete');
	const { a, b } = await both('', 'acct_fixture');
	assert.deepEqual([a.state, a.balance.spendable, b.balance.wallet], ['complete', newest.balance.spendable, newest.balance.wallet]);
});

test('an unknown ?sim value is ignored, not passed to the simulated core', async () => {
	assert.equal((await both('?sim=damage:req-nope', 'acct_fixture')).a.state, 'complete');
	assert.equal((await both('?sim=refuse:req-damaged', 'acct_fixture')).a.state, 'complete');
	assert.equal((await both('?sim=refuse:dot', 'acct_fixture')).a.state, 'complete');
	assert.equal((await both('?sim=unsafe:req-held', 'acct_fixture')).a.state, 'complete');
});

test("Rust's damaged history is a reply for req-settled only, and every history is indexed by what it says", async () => {
	assert.deepEqual(requestsOf('acct_fixture'), ['req-held', 'req-settled', 'req-released', 'req-pending', 'req-denied', 'req-corrected', 'req-split', '.', '..']);
	const { a, b } = await both('?sim=unsafe:req-settled', 'acct_fixture');
	for (const page of [a, b]) {
		assert.equal(page.state, 'incomplete');
		assert.deepEqual(page.failures, [{ request: 'req-settled', problem: 'incompatible', detail: '$[1].sequence: expected an integer within ±(2^53 - 1)' }]);
	}
	assert.equal(a.receipts.length, 15);
});
