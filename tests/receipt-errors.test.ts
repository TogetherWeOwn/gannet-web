// Inject a single reply below the installed client. Check all data sent to the browser, including SSR failures.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtures, version } from '@gannet/contract';
import { receiptHref, simReceiptsPath } from '../src/lib/receipts.ts';
import { receipt } from '../src/lib/server/receipt.ts';
import { load as account } from '../src/routes/account/+page.server.ts';
import { load as billing } from '../src/routes/account/billing/+page.server.ts';
import { page } from './support/core.ts';

const files = fixtures[version];
const dot = JSON.parse(files['receipts/dot.json']);
const corrected = JSON.parse(files['receipts/req-corrected.json']);
const [hold, settled, correction] = corrected;
const incompatible = (path: string, expected: string) => ({ state: 'incompatible', path, expected, detail: `${path}: expected ${expected}` });
const mixed = incompatible('$[1].account', 'the account of $[0]: one history has one account');
const wrong = 'acct_unrelated_example';
const event = 'evt_other_example';
const extra = { ...correction, sequence: 14, event };

for (const [label, request, body, failure] of [
	['first account replaced', '.', [{ ...dot[0], account: wrong }, dot[1]], mixed],
	['later account replaced', '.', [dot[0], { ...dot[1], account: wrong }], mixed],
	['entirely wrong account', '.', dot.map((r: object) => ({ ...r, account: wrong })), { state: 'mismatch', detail: 'the reply held receipts for a different account' }],
	['settle event replaced', 'req-corrected', [hold, { ...settled, event }, correction], incompatible('$[2].corrects.event', 'the event of the settle at $[1]')],
	['wrong correction reference', 'req-corrected', [hold, settled, { ...correction, corrects: { ...correction.corrects, event } }], incompatible('$[2].corrects.event', 'the event of the settle at $[1]')],
	['wrong correction sequence', 'req-corrected', [hold, settled, { ...correction, corrects: { ...correction.corrects, sequence: 977 } }], incompatible('$[2].corrects.sequence', 'the sequence of the settle at $[1]')],
	['missing settle', 'req-corrected', [hold, correction], incompatible('$[1].status', '"pending" or "settled" or "released" after "held"')],
	['missing correction', 'req-corrected', [hold, settled], { state: 'mismatch', detail: 'the reply had 2 of 3 events' }],
	['extra valid correction', 'req-corrected', [...corrected, extra], { state: 'mismatch', detail: "the reply's events don't match the ledger" }],
	['replayed correction at a new sequence', 'req-corrected', [...corrected, { ...correction, sequence: 14 }], incompatible('$[3].event', 'an event not already in this history')],
	['unknown member repeated', '.', files['receipts/dot.json'].replace('{', '{"acct_secret_example":1,"acct_secret_example":2,'), incompatible('$[0].*', 'the only member of this name')]
] as const) {
	test(`${label}: neutral failure, no partial history or balance, then exact recovery`, async () => {
		const replace = (url: URL) => url.pathname + url.search === simReceiptsPath(request)
			? typeof body === 'string' ? body : JSON.stringify(body)
			: undefined;
		const detail = await receipt(page(receiptHref(request), { replace }), request);
		assert.deepEqual(detail.history, failure);
		const a = await account(page('/account', { replace }));
		const b = await billing(page('/account/billing', { replace }));
		for (const result of [a, b]) {
			assert.equal(result.state, 'incomplete');
			assert.deepEqual(result.failures, [{ request, problem: failure.state, detail: failure.detail }]);
			assert.equal(result.balance, undefined);
		}
		assert.ok(a.receipts.every((r) => r.request !== request));
		assert.doesNotMatch(JSON.stringify([detail, a, b]), /acct_unrelated_example|evt_other_example|acct_secret_example/);
		assert.deepEqual((await receipt(page(receiptHref(request)), request)).history, { state: 'ok', value: request === '.' ? dot : corrected });
		assert.equal((await account(page('/account'))).balance?.spendable, '4.929846860000');
	});
}

test('receipt refusals cannot forward arbitrary API codes or messages to the page', async () => {
	const replace = (url: URL) => url.pathname.endsWith('/req-held') ? Response.json({ code: wrong, message: event }, { status: 403 }) : undefined;
	const detail = await receipt(page('/receipts/req-held', { replace }), 'req-held');
	assert.deepEqual(detail.history, { state: 'refused', status: 403, code: 'request_refused', detail: 'The receipt request was refused.' });
	const a = await account(page('/account', { replace }));
	assert.deepEqual(a.failures, [{ request: 'req-held', problem: 'refused', detail: '403 request_refused' }]);
	assert.equal(a.balance, undefined);
});
