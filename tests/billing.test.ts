import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { test } from 'node:test';
import { readBilling } from '../src/lib/server/billing.ts';
import { resolveTicket } from '../src/lib/server/gateway.ts';
import { actions, load } from '../src/routes/account/billing/+page.server.ts';
import { sealed, unread } from './support/billing-browser.ts';
import upgrade from './support/billing.json' with { type: 'json' };
import { outcome } from './support/core.ts';

const key = '00000000-0000-4000-8000-000000000001';
const account = { core: upgrade.account, id: 'team-one' };
const user = { id: 'owner-one' };
const ticket = 'e'.repeat(64);
const digest = createHash('sha256').update(ticket).digest('hex');
const grant = { user: user.id, expires: Date.now() + 60_000, accounts: [{ id: account.core, generation: '7' }] };
const testKey = 'synthetic-only-billing-test-vector';
const view = { ...upgrade, quote: null };
const confirmed = {
	expected_due: upgrade.quote.due, expected_offset: upgrade.quote.offset,
	expected_grant: upgrade.quote.grant, expected_reclaim: upgrade.quote.reclaim
};
const url = new URL('https://web.example/account/billing');

// One browser. Its cookies outlive the page that set them.
function browser() {
	const held = new Map<string, { value: string; options: Record<string, unknown> }>();
	return {
		held,
		get: (name: string) => held.get(name)?.value,
		getAll: () => [...held].map(([name, { value }]) => ({ name, value })),
		set: (name: string, value: string, options: Record<string, unknown>) => void held.set(name, { value, options }),
		delete: (name: string) => void held.delete(name)
	};
}

function page(reply: (request: Request) => Promise<Response>, fields: Record<string, string> = {}, role = 'owner', entry = grant, cookies = browser()) {
	const env = { GANNET_ACCESS: JSON.stringify({ [digest]: entry }), GANNET_BILLING_KEY: testKey, GANNET_BILLING: { fetch: reply } };
	// The quote showed no earlier order beside the checkout.
	const body = new URLSearchParams({ account: account.id, by: user.id, ...(fields.op === 'checkout' ? sealed(fields) : fields) });
	const request = new Request(url, { method: 'POST', body });
	return { url, request, cookies, platform: { env }, locals: { access: { account, user, role, session: ticket + '.' + account.core } } } as never;
}

test('private owner POST signs the exact body, path, caller and account with a new nonce on each retry', async () => {
	const nonces = new Set<string>();
	const reply = async (request: Request) => {
		const body = await request.text();
		const path = new URL(request.url).pathname;
		assert.equal(path, '/system/billing/owner');
		assert.equal(request.method, 'POST');
		assert.equal(request.redirect, 'manual');
		const nonce = request.headers.get('x-gannet-nonce')!;
		nonces.add(nonce);
		assert.equal(request.headers.get('x-gannet-account'), account.core);
		const message = ['gannet-system-v1', 'POST', path, account.core, request.headers.get('x-gannet-time'),
			nonce, createHash('sha256').update(body).digest('hex')].join('\n');
		assert.equal(request.headers.get('x-gannet-signature'), createHmac('sha256', testKey).update(message).digest('hex'));
		assert.deepEqual(JSON.parse(body), {
			by: user.id, generation: '7', expected_revision: 2,
			action: { op: 'checkout', key, purchase: { kind: 'upgrade', tier: 'usd100' }, ...confirmed }
		});
		return Response.json({ ...view, stock: { ...view.stock, revision: 3 }, invoices: [{ ...upgrade.invoices[0], key, kind: 'upgrade',
			state: 'pending', due: upgrade.quote.due, grant: '0.000000000000', settled: false }] });
	};
	const fields = { op: 'checkout', kind: 'upgrade', tier: 'usd100', key, revision: '2', ...confirmed };
	for (let i = 0; i < 2; i++) {
		const result = await actions.default(page(reply, fields));
		assert.deepEqual(result, { accepted: 'checkout', key, account: account.id, by: user.id });
	}
	assert.equal(nonces.size, 2);
});

test('a member or a stale tab cannot use an owner command', async () => {
	let calls = 0;
	const send = async () => { calls++; return Response.json(view); };
	const cancel = { op: 'cancel', revision: '2', key };
	for (const entry of [{ ...grant, user: 'other' }, { ...grant, expires: 0 }, { ...grant, accounts: [] }]) {
		assert.deepEqual(await load(page(send, {}, 'owner', entry)), { state: 'unavailable' });
	}
	assert.equal((await outcome(() => load(page(send, {}, 'member')))).status, 404);
	assert.equal((await outcome(() => actions.default(page(send, cancel, 'member')))).status, 404);
	for (const [name, value] of Object.entries({ account: 'different', by: 'different', revision: 'bad', key: '' })) {
		const result = await actions.default(page(send, { ...cancel, [name]: value }));
		assert.ok('status' in result && result.status === 400);
	}
	assert.equal(calls, 0);
});

test('Web forwards only owner settings and exact decimal strings, never fee or grant instructions', async () => {
	let posted: unknown;
	const send = async (request: Request) => { posted = await request.json(); return Response.json(view); };
	const fields = { op: 'configure', revision: '2', key, amount: '15.02', cap: '30.90', grant: '500', fee: '123' };
	await actions.default(page(send, fields));
	assert.deepEqual(posted, { by: user.id, generation: '7', expected_revision: 2,
		action: { op: 'configure', key, amount: '15.020000000000', cap: '30.900000000000' } });
	for (const amount of ['15.001', '-15', '1e3', '1,000', 'NaN']) {
		const result = await actions.default(page(send, { ...fields, amount }));
		assert.ok('status' in result && result.status === 400);
	}
});

test('malformed, incomplete and foreign replies hide balances, invoice IDs and controls', async () => {
	for (const damage of [
		{ account: 'another' }, { contract: 'v0' }, { price_version: 'stale' }, { seats: Number.MAX_SAFE_INTEGER + 1 },
		{ wallet: '9223372.036854775808' }, { held: 0 }, { reload: null }, { invoices: [...view.invoices, ...view.invoices] },
		{ invoices: [{ ...view.invoices[0], state: 'unknown' }] }, { invoices: [{ ...view.invoices[0], disputed: null }] },
		{ invoices: [{ ...view.invoices[0], disputed: '-1.000000000000' }] }
	]) {
		const result = await load(page(async () => Response.json({ ...view, ...damage })));
		assert.deepEqual(result, { state: 'unavailable' });
	}
	const reply = await load(page(async () => new Response('private failure', { status: 502 })));
	assert.deepEqual(reply, { state: 'unavailable' });
	const safe = readBilling({ ...view, internal: testKey }, account.core, { op: 'view' });
	assert.equal(JSON.stringify(safe).includes(testKey), false);
});

test('the amount under review is read exactly, and an earlier gateway that sends none still works', async () => {
	const [paid] = view.invoices;
	for (const [sent, shown] of [[{}, null], [{ disputed: '200.000000000000' }, '200.000000000000']] as const) {
		const result = await load(page(async () => Response.json({ ...view, review: true, invoices: [{ ...paid, ...sent }] })));
		assert.ok(result.state === 'owner');
		assert.equal(result.billing.invoices[0].disputed, shown);
	}
});

test('a confirmation missing any quoted amount is refused before it is sent', async () => {
	let calls = 0;
	const send = async () => { calls++; return Response.json(view); };
	for (const name of Object.keys(confirmed)) {
		const { [name as keyof typeof confirmed]: _, ...rest } = confirmed;
		const result = await actions.default(page(send, { op: 'checkout', kind: 'remove_seats', seats: '1', key, revision: '2', ...rest }));
		assert.ok('status' in result && result.status === 400);
		assert.match(result.data.message, /preview it again/);
	}
	assert.equal(calls, 0);
});

test('a credit that fell after the quote asks for a new quote and offers no retry', async () => {
	let sent: unknown;
	const reply = async (request: Request) => {
		sent = await request.json();
		return Response.json({ error: 'billing_conflict' }, { status: 409 });
	};
	const amounts = { expected_due: '0.000000000000', expected_offset: '50.010000000000',
		expected_grant: '0.000000000000', expected_reclaim: '52.520000000000' };
	const result = await actions.default(page(reply, { op: 'checkout', kind: 'remove_seats', seats: '1', key, revision: '2', ...amounts }));
	assert.deepEqual(sent, { by: user.id, generation: '7', expected_revision: 2,
		action: { op: 'checkout', key, purchase: { kind: 'remove_seats', seats: 1 }, ...amounts } });
	assert.ok('status' in result && result.status === 409);
	assert.deepEqual(result.data, { message: 'The quote or account changed. Refresh billing and request a new quote.' });
});

test('one quote binds every amount. An unknown checkout keeps its original reference', async () => {
	const result = await actions.default(page(async () => Response.json(upgrade), { op: 'quote', kind: 'upgrade', tier: 'usd100' }));
	assert.ok('quote' in result && result.quote);
	assert.deepEqual(result.quote, upgrade.quote);
	const unknown = await actions.default(page(async () => { throw new Error(testKey); }, {
		op: 'checkout', kind: 'upgrade', tier: 'usd100', revision: '2', key, ...confirmed
	}));
	assert.ok('status' in unknown && unknown.status === 503 && 'reference' in unknown.data);
	assert.equal(unknown.data.reference, key);
	assert.equal(JSON.stringify(unknown).includes(testKey), false);
});

const checkout = { op: 'checkout', kind: 'upgrade', tier: 'usd100', key, revision: '2', ...confirmed };
const attempt = { op: 'checkout', key, purchase: { kind: 'upgrade', tier: 'usd100' }, ...confirmed };
const invoice = { ...upgrade.invoices[0], key, kind: 'upgrade', state: 'pending', due: upgrade.quote.due, grant: '0.000000000000', settled: false };

// Sends a form or opens the page in one browser, and returns what the owner can retry afterwards.
function owner(cookies = browser()) {
	const look = (reply: object = view) => load(page(async () => Response.json(reply), {}, 'owner', grant, cookies));
	const open = async (reply?: object) => {
		const result = await look(reply);
		return 'retry' in result ? result.retry : undefined;
	};
	const send = async (reply: (request: Request) => Promise<Response>, fields: Record<string, string> = checkout) => {
		const result = await actions.default(page(reply, fields, 'owner', grant, cookies));
		return 'status' in result ? result.status : 200;
	};
	return { cookies, look, open, send };
}
const lost = async () => { throw new Error('No answer'); };
const refuse = (status: number, body: object | null) => async () => Response.json(body, { status });
const at = (revision: number, ...invoices: object[]) => ({ ...view, stock: { ...view.stock, revision }, invoices: [...view.invoices, ...invoices] });
// Not one of these can come from an account that took this checkout, or that still can. It was sent at revision 2.
const contradictions = {
	'another amount due': at(3, { ...invoice, due: '95.000000000001' }), 'another kind': at(3, { ...invoice, kind: 'topup' }),
	'another amount due at the same revision': at(2, { ...invoice, due: '95.000000000001' }),
	'an older account': at(1), 'an older account that already has the invoice': at(1, invoice),
	'the account as it was quoted, with the invoice': at(2, invoice)
};

test('an uncertain checkout survives a refresh until it is recorded or the account moves on', async () => {
	const { cookies, open, send } = owner();
	assert.equal(await open(), null);
	assert.equal(await send(lost), 503);
	for (let i = 0; i < 2; i++) assert.deepEqual(await open(), { action: attempt, revision: 2 });
	const [[name, { options }]] = cookies.held;
	assert.deepEqual([options.httpOnly, options.sameSite, options.path], [true, 'lax', '/account/billing']);
	// A failed read of the account proves nothing about the checkout, and the page still names it.
	for (const failed of [lost, async () => new Response(null, { status: 504 })]) {
		assert.deepEqual(await load(page(failed, {}, 'owner', grant, cookies)), unread({ action: attempt, revision: 2 }));
	}
	assert.deepEqual(await open(), { action: attempt, revision: 2 });
	// Another account or owner in this browser never sees it, and does not lose it.
	const other = { access: { account: { ...account, id: 'team-two' }, user, role: 'owner', session: ticket + '.' + account.core } };
	const event = page(async () => Response.json(view), {}, 'owner', grant, cookies) as object;
	const elsewhere = await load({ ...event, locals: other } as never);
	assert.ok('retry' in elsewhere && elsewhere.retry === null);
	const { value } = cookies.held.get(name)!;
	cookies.held.set(name, { value: value.replace(user.id, 'someone'), options });
	assert.equal(await open(), null);
	cookies.held.set(name, { value, options });
	assert.deepEqual(await open(), { action: attempt, revision: 2 });
	assert.equal(await open(at(3, invoice)), null);
	assert.equal(await open(), null);

	assert.equal(await send(lost), 503);
	assert.equal(await open(at(3)), null);
	assert.equal(await open(), null);
});

test('a retry is dropped only when Core says that it recorded nothing', async () => {
	for (const code of ['billing_conflict', 'resolve_holds', 'review_required', 'reconcile_first', 'membership_floor', 'no_capacity',
		'invalid_billing_request', 'amount_overflow']) {
		const { open, send } = owner();
		assert.equal(await send(lost), 503);
		assert.equal(await send(refuse(409, { error: code })), 409);
		assert.equal(await open(), null, code);
	}
	for (const [status, body] of [[400, null], [401, { error: 'unauthenticated' }], [403, { error: 'forbidden' }], [404, { error: 'no_route' }],
		[409, { error: 'reservation_conflict' }], [409, { code: 'billing_conflict' }], [429, null], [502, null], [503, { error: 'schema_mismatch' }]] as const) {
		const { open, send } = owner();
		assert.equal(await send(refuse(status, body)), 503, String(status));
		assert.equal(await send(refuse(status, body)), 503, String(status));
		assert.deepEqual(await open(), { action: attempt, revision: 2 }, String(status));
	}
});

test('a reading that contradicts an open checkout decides nothing, shows nothing and keeps the retry', async () => {
	const recorded = at(3, invoice);
	for (const [name, reading] of Object.entries(contradictions)) {
		const endings = [
			async ({ open }: ReturnType<typeof owner>) => assert.equal(await open(recorded), null, name),
			async ({ open }: ReturnType<typeof owner>) => assert.equal(await open(at(3)), null, name),
			async ({ send }: ReturnType<typeof owner>) => assert.equal(await send(refuse(409, { error: 'billing_conflict' })), 409, name),
			async ({ open, send }: ReturnType<typeof owner>) => {
				assert.equal(await send(async () => Response.json(recorded)), 200, name);
				assert.equal(await open(recorded), null, name);
			}
		];
		for (const end of endings) {
			const here = owner();
			assert.equal(await here.send(lost), 503);
			for (const reply of [reading, view, reading]) assert.deepEqual(await here.open(reply), { action: attempt, revision: 2 }, name);
			// The same reading as an answer to the retry proves nothing either.
			assert.equal(await here.send(async () => Response.json(reading)), 503, name);
			const shown = await load(page(async () => Response.json(reading), {}, 'owner', grant, here.cookies));
			assert.deepEqual(shown, unread({ action: attempt, revision: 2 }), name);
			assert.deepEqual(await here.open(), { action: attempt, revision: 2 }, name);
			await end(here);
			assert.equal(await here.open(), null, name);
		}
		// Without an open checkout there is nothing to contradict.
		assert.equal((await load(page(async () => Response.json(reading)))).state, 'owner', name);
	}
});

const purchases: Record<string, string>[] = [
	{ kind: 'subscribe', tier: 'usd100', seats: '2' }, { kind: 'upgrade', tier: 'usd100' }, { kind: 'add_seats', seats: '2' },
	{ kind: 'remove_seats', seats: '2' }, { kind: 'topup', amount: '200.000000000000' }
];
const changed: Record<string, string> = {
	key: key.replace(/1$/, '2'), revision: '3', tier: 'usd250', seats: '3', amount: '200.010000000000', expected_due: '95.000000000001',
	expected_offset: '5.000000000001', expected_grant: '105.000000000001', expected_reclaim: '5.000000000001'
};

// A checkout that was quoted at revision 2, and every account that can come back. Core records it only at that revision and
// then moves on, so its invoice proves it only in a later account. An exact retry gets the account as it is by then.
const proofs = [
	{ revision: 1, invoiced: false, answer: 503, refresh: 'unavailable' }, { revision: 1, invoiced: true, answer: 503, refresh: 'unavailable' },
	{ revision: 2, invoiced: false, answer: 503, refresh: 'open' }, { revision: 2, invoiced: true, answer: 503, refresh: 'unavailable' },
	{ revision: 3, invoiced: false, answer: 503, refresh: 'not recorded' }, { revision: 3, invoiced: true, answer: 200, refresh: 'recorded' },
	{ revision: 9, invoiced: false, answer: 503, refresh: 'not recorded' }, { revision: 9, invoiced: true, answer: 200, refresh: 'recorded' }
];

for (const { revision, invoiced, answer, refresh } of proofs) {
	test(`a checkout quoted at revision 2, then an account at ${revision} ${invoiced ? 'with' : 'without'} its invoice: ${answer}, ${refresh}`, async () => {
		for (const bought of purchases) {
			const form: Record<string, string> = { op: 'checkout', key, revision: '2', ...bought, ...confirmed };
			const own = { ...invoice, kind: bought.kind };
			const sent: string[] = [];
			const reply = async (request: Request) => {
				sent.push(await request.text());
				return Response.json(invoiced ? at(revision, own) : at(revision));
			};
			const post = async (cookies: ReturnType<typeof browser>) => {
				const result = await actions.default(page(reply, form, 'owner', grant, cookies));
				if (answer === 200) return assert.deepEqual(result, { accepted: 'checkout', key, account: account.id, by: user.id });
				assert.ok('status' in result && result.status === answer && 'reference' in result.data);
				assert.match(result.data.message, /^The result is unknown\./);
				assert.equal(result.data.reference, key);
			};

			const first = owner(), again = owner();
			assert.equal(await again.send(lost, form), 503);
			const original = await again.open();
			assert.deepEqual([original?.action.key, original?.revision], [key, 2]);
			await post(first.cookies);
			assert.deepEqual(await first.open(), answer === 200 ? null : original);

			// The answer to an exact retry is the whole account, so it proves as much as a reading. Any other answer leaves the original open.
			await post(again.cookies);
			assert.deepEqual(sent, [sent[0], sent[0]]);
			assert.deepEqual(await again.open(), answer === 200 ? null : original);

			const result = await load(page(reply, {}, 'owner', grant, again.cookies));
			assert.equal(sent.length, 3);
			if (refresh === 'recorded' || refresh === 'not recorded') {
				assert.ok('settled' in result);
				assert.deepEqual([result.retry, result.settled], [null, { key, recorded: refresh === 'recorded' }]);
				continue;
			}
			if (refresh === 'open') assert.ok('settled' in result && result.settled === null);
			else assert.deepEqual(result, unread(original));

			// Nothing was lost. The same checkout can be sent again, and the first later account with its invoice settles it.
			assert.deepEqual(await again.open(), original);
			assert.equal(await again.send(async () => Response.json(at(3, own)), form), 200);
			const later = await again.look(at(4, { ...own, state: 'paid', settled: true }));
			assert.ok('settled' in later);
			assert.deepEqual([later.retry, later.settled], [null, { key, recorded: true }]);
			assert.equal(await again.open(), null);
		}
	});
}

test('while a checkout is open, no other purchase or plan change is sent. Each of them keeps it as it was', async () => {
	const unused = key.replace(/1$/, '3');
	const others: Record<string, string>[] = [
		{ op: 'quote', kind: 'upgrade', tier: 'usd100' }, { op: 'quote', kind: 'topup', amount: '200' },
		{ op: 'downgrade', key: unused, revision: '2', tier: 'usd20' }, { op: 'configure', key: unused, revision: '2', amount: '10', cap: '50' }
	];
	for (const bought of purchases) {
		const original: Record<string, string> = { op: 'checkout', key, revision: '2', ...bought, ...confirmed };
		const sent: string[] = [];
		const answer = async (request: Request) => {
			sent.push(await request.text());
			return Response.json(at(3, { ...invoice, kind: bought.kind }));
		};
		const { cookies, open, send } = owner();
		assert.equal(await send(async (request) => { await answer(request); return lost(); }, original), 503);
		const kept = await open();
		assert.equal(kept?.revision, 2);
		const edits = Object.keys(changed).filter((name) => name in original).map((name) => ({ ...original, [name]: changed[name] }));
		assert.equal(edits.length, Object.keys(original).length - 2);
		if (bought.kind === 'add_seats') edits.push({ ...original, kind: 'remove_seats' });
		if (bought.kind === 'remove_seats') edits.push({ ...original, kind: 'add_seats' });
		for (const form of [...edits, ...others]) {
			const result = await actions.default(page(answer, form, 'owner', grant, cookies));
			assert.ok('status' in result && result.status === 409 && 'reference' in result.data, JSON.stringify(form));
			assert.equal(result.data.reference, key);
			assert.deepEqual(await open(), kept);
		}
		assert.equal(sent.length, 1);
		assert.equal(await send(answer, original), 200);
		assert.deepEqual(sent, [sent[0], sent[0]]);
		assert.equal(await open(at(3, { ...invoice, kind: bought.kind })), null);
	}
});

const stopping = [
	[{ op: 'cancel' }, { cancel_at_end: true }], [{ op: 'disable' }, { reload: { ...view.reload, enabled: false } }]
] as const;

test('each stop is sent once while any checkout is open. Only a later reading says what became of that checkout', async () => {
	const unused = key.replace(/1$/, '3');
	for (const bought of purchases) {
		for (const [stop, made] of stopping) {
			const original: Record<string, string> = { op: 'checkout', key, revision: '2', ...bought, ...confirmed };
			const { cookies, look, open, send } = owner();
			assert.equal(await send(lost, original), 503);
			const kept = await open();
			const sent: unknown[] = [];
			const result = await actions.default(page(async (request) => {
				sent.push(await request.json());
				return Response.json({ ...at(3), ...made });
			}, { ...stop, key: unused, revision: '2' }, 'owner', grant, cookies));
			assert.deepEqual(result, { account: account.id, by: user.id, accepted: stop.op, key: unused, revision: 3 });
			assert.deepEqual(sent, [{ by: user.id, generation: '7', action: { ...stop, key: unused }, expected_revision: 2 }]);
			// The same browser still holds the original until the account has been read.
			assert.deepEqual(await open(), kept);
			const after = await look({ ...at(3), ...made });
			assert.ok('settled' in after && after.state === 'owner');
			assert.deepEqual([after.retry, after.settled], [null, { key, recorded: false }]);
			assert.equal(await open({ ...at(3), ...made }), null);
		}
	}
});

test('Core may have taken the checkout first. Then a stop of the old account is refused, and the next one is sent', async () => {
	for (const [stop, made] of stopping) {
		const { cookies, look, send } = owner();
		assert.equal(await send(lost), 503);
		const refused = await actions.default(page(refuse(409, { error: 'billing_conflict' }), { ...stop, key: key.replace(/1$/, '3'), revision: '2' }, 'owner', grant, cookies));
		assert.ok('status' in refused && refused.status === 409);
		assert.match(refused.data.message, /^The account changed first, so billing did not make this change\./);
		const after = await look(at(3, invoice));
		assert.ok('settled' in after);
		assert.deepEqual([after.retry, after.settled], [null, { key, recorded: true }]);
		assert.equal(await send(async () => Response.json({ ...at(4, invoice), ...made }), { ...stop, key: key.replace(/1$/, '4'), revision: '3' }), 200);
	}
});

test('a stop that is refused, lost or answered wrongly confirms nothing and keeps the open checkout', async () => {
	for (const [stop, made] of stopping) {
		const form = { ...stop, key: key.replace(/1$/, '3'), revision: '2' };
		const answers: [string, () => Promise<Response>, number][] = [
			['no answer', lost, 503], ['an unreadable refusal', refuse(409, {}), 503], ['an expired grant', refuse(401, { error: 'unauthenticated' }), 503],
			['recorded, but the seat pool did not answer', refuse(503, { error: 'inventory_reconciliation_pending' }), 503],
			['an answer without the change', async () => Response.json({ ...at(3), cancel_at_end: false, reload: on.reload }), 503],
			['the same revision', async () => Response.json({ ...at(2), ...made }), 503],
			['refused', refuse(409, { error: 'billing_conflict' }), 409], ['held credit', refuse(409, { error: 'resolve_holds' }), 409],
			['no plan', refuse(409, { error: 'invalid_billing_request' }), 409],
			...Object.entries(contradictions).map(([name, reading]): [string, () => Promise<Response>, number] =>
				[name, async () => Response.json({ ...reading, ...made }), 503])
		];
		for (const [name, answer, status] of answers) {
			const { cookies, open, send } = owner();
			assert.equal(await send(lost), 503);
			const result = await actions.default(page(answer, form, 'owner', grant, cookies));
			assert.ok('status' in result && result.status === status, stop.op + ', ' + name);
			if (status === 503) {
				assert.match(result.data.message, /^The result is unknown\. Billing may have made this change or not\./);
				assert.ok('reference' in result.data && result.data.reference === null);
			}
			assert.deepEqual(await open(), { action: attempt, revision: 2 }, stop.op + ', ' + name);
		}
		const { cookies, send: lose } = owner();
		assert.equal(await lose(lost), 503);
		const held = await actions.default(page(refuse(409, { error: 'resolve_holds' }), form, 'owner', grant, cookies));
		assert.ok('status' in held);
		assert.match(held.data.message, /because credit is held for work or a plan invoice awaits payment/);
		// A form that reuses the reference of the checkout cannot drop it either.
		const { open, send } = owner();
		assert.equal(await send(lost), 503);
		assert.equal(await send(refuse(409, { error: 'billing_conflict' }), { ...form, key }), 409);
		assert.deepEqual(await open(), { action: attempt, revision: 2 });
	}
});

// Core takes one command for each revision. Both were sent at revision 2, so an account at 3 with the invoice and the stop is false.
test('an account that shows the open checkout and a stop of the same revision settles neither and keeps the retry', async () => {
	const unused = key.replace(/1$/, '3');
	for (const bought of purchases) for (const [stop, made] of stopping) {
		const original: Record<string, string> = { op: 'checkout', key, revision: '2', ...bought, ...confirmed };
		const own = { ...invoice, kind: bought.kind };
		const enabled = { reload: { ...view.reload, enabled: true, amount: '10.000000000000', cap: '50.000000000000' } };
		const both = { ...at(3, own), ...enabled, ...made }, stoppedOnly = { ...at(3), ...enabled, ...made }, boughtOnly = { ...at(3, own), ...enabled };
		const show = (reply: object) => async () => Response.json(reply);
		const paths = {
			'the answer to the stop shows both': [[show(both), 503]],
			'so does the answer to a second stop': [[lost, 503], [show(both), 503]],
			'the stop is confirmed, and then a refresh shows both': [[show(stoppedOnly), 200]],
			'the stop has no answer, and then a refresh shows both': [[lost, 503]]
		} as const;
		const endings: [string, (here: ReturnType<typeof owner>) => Promise<unknown>, boolean | null][] = [
			['the checkout alone', ({ look }) => look(boughtOnly), true], ['the stop alone', ({ look }) => look(stoppedOnly), false],
			['a stop of a later revision', ({ look }) => look({ ...both, stock: { ...view.stock, revision: 4 } }), true],
			['Core refuses the retry', async ({ send, look }) => {
				assert.equal(await send(refuse(409, { error: 'billing_conflict' }), original), 409);
				return look(stoppedOnly);
			}, null]
		];
		for (const [name, answers] of Object.entries(paths)) for (const [ending, end, recorded] of endings) {
			const at = `${bought.kind}, ${stop.op}, ${name}, ${ending}`;
			const here = owner();
			assert.equal(await here.send(lost, original), 503);
			const kept = await here.open({ ...view, ...enabled });
			assert.deepEqual([kept?.action.key, kept?.revision], [key, 2]);
			for (const [answer, status] of answers) {
				const result = await actions.default(page(answer, { ...stop, key: unused, revision: '2' }, 'owner', grant, here.cookies));
				if (status === 200) assert.deepEqual(result, { account: account.id, by: user.id, accepted: stop.op, key: unused, revision: 3 }, at);
				else assert.ok('status' in result && result.status === 503 && /^The result is unknown\./.test(result.data.message), at);
			}
			// Refreshes and exact retries that get the same account change nothing. Each retry is the original, byte for byte.
			const sent: string[] = [];
			for (let i = 0; i < 2; i++) {
				assert.deepEqual(await here.look(both), unread(kept), at);
				const retried = await actions.default(page(async (request) => { sent.push(await request.text()); return Response.json(both); }, original, 'owner', grant, here.cookies));
				assert.ok('status' in retried && retried.status === 503 && 'reference' in retried.data && retried.data.reference === key, at);
			}
			assert.equal(sent[0], sent[1]);
			assert.deepEqual(JSON.parse(sent[0]), { by: user.id, generation: '7', action: kept!.action, expected_revision: 2 });
			const settled = await end(here) as { retry: unknown; settled: unknown };
			assert.deepEqual([settled.retry, settled.settled], [null, recorded === null ? null : { key, recorded }], at);
			assert.equal(await here.open(), null, at);
		}
	}
});

test('a stop of another revision than the open checkout may stand beside its invoice', async () => {
	for (const [stop, made] of stopping) {
		// Core took the checkout at 2. A second tab read the account at 3 and stops there, or read it at 1 and gets its old answer again.
		for (const revision of ['3', '1']) {
			const { cookies, look, send } = owner();
			assert.equal(await send(lost), 503);
			const both = { ...at(4, invoice), ...made };
			const result = await actions.default(page(async () => Response.json(both), { ...stop, key: key.replace(/1$/, '3'), revision }, 'owner', grant, cookies));
			assert.ok('accepted' in result && result.accepted === stop.op, stop.op + ' at ' + revision);
			const after = await look(both);
			assert.ok('settled' in after);
			assert.deepEqual([after.retry, after.settled], [null, { key, recorded: true }]);
		}
		// Such a stop is not kept beside the checkout, and neither is one that Core refused or one of another owner in this browser.
		const early = { ...at(3, invoice), ...made };
		const { look, send } = owner(), shared = owner();
		assert.equal(await send(lost), 503);
		assert.equal(await send(lost, { ...stop, key: key.replace(/1$/, '3'), revision: '1' }), 503);
		assert.equal(await send(refuse(409, { error: 'billing_conflict' }), { ...stop, key: key.replace(/1$/, '4'), revision: '2' }), 409);
		const after = await look(early);
		assert.deepEqual('settled' in after && after.settled, { key, recorded: true });
		assert.equal(await shared.send(lost), 503);
		assert.equal(await shared.send(lost, { ...stop, key: key.replace(/1$/, '3'), revision: '2' }), 503);
		const [[name, { value, options }]] = shared.cookies.held;
		shared.cookies.held.set(name, { value: value.replace(user.id, 'someone'), options });
		assert.equal(await shared.send(lost), 503);
		const own = await shared.look(early);
		assert.deepEqual('settled' in own && own.settled, { key, recorded: true });
	}
});

test('checking an open checkout only reads the account', async () => {
	const { cookies, send } = owner();
	assert.equal(await send(lost), 503);
	const sent: unknown[] = [];
	const answer = async (request: Request) => { sent.push(await request.json()); return Response.json(view); };
	for (let i = 0; i < 3; i++) await load(page(answer, {}, 'owner', grant, cookies));
	assert.deepEqual(sent, Array(3).fill({ by: user.id, generation: '7', action: { op: 'view' } }));
});

test('a damaged saved checkout is ignored', async () => {
	const { cookies, open, send } = owner();
	assert.equal(await send(lost), 503);
	const [[name, { value, options }]] = cookies.held;
	for (const damaged of ['', 'x', value.replace('usd100', 'usd7'), value.replace(/revision=2/, 'revision=-1'), value + '&key=' + key,
		value.replace('op=checkout', 'op=cancel')]) {
		cookies.held.set(name, { value: damaged, options });
		assert.equal(await open(), null, damaged.slice(0, 30));
	}
});

const on = { ...view, reload: { ...view.reload, enabled: true, amount: '10.000000000000', cap: '50.000000000000' } };
const top = { ...view, tier: 'usd100' };
const settings = [
	[{ op: 'cancel' }, { ...view, cancel_at_end: true }, [view]],
	[{ op: 'disable' }, view, [on]],
	[{ op: 'downgrade', tier: 'usd20' }, { ...top, downgrade: 'usd20' }, [top, { ...top, downgrade: 'usd100' }, { ...top, cancel_at_end: true }]],
	[{ op: 'configure', amount: '10', cap: '50' }, on, [view, { ...on, reload: { ...on.reload, enabled: false } },
		{ ...on, reload: { ...on.reload, amount: '50.000000000000' } }, { ...on, reload: { ...on.reload, cap: '10.000000000000' } }]]
] as const;

test('a setting is updated only when the account in the answer shows it', async () => {
	for (const [fields, shown, others] of settings) {
		const { send } = owner();
		const form = { ...fields, key, revision: '2' };
		assert.equal(await send(async () => Response.json(shown), form), 200, fields.op);
		for (const other of others) assert.equal(await send(async () => Response.json(other), form), 503, fields.op);
	}
});

test('a checkout is recorded only by its own invoice. Any other answer keeps it open', async () => {
	const { open, send } = owner();
	assert.equal(await send(async () => Response.json(at(3, invoice))), 200);
	assert.equal(await open(), null);
	for (const other of [{ due: '1.000000000000' }, { due: '95.000000000001' }, { kind: 'topup' }, { key: key.replace(/1$/, '2') }]) {
		const { open, send } = owner();
		assert.equal(await send(async () => Response.json(at(3, { ...invoice, ...other }))), 503);
		assert.deepEqual(await open(), { action: attempt, revision: 2 });
	}
});

test('an answer without one of its fields, or with null in it, confirms nothing', async () => {
	const recorded = { ...at(3), invoices: [{ ...invoice, disputed: '0.000000000000' }] };
	// An account without a plan has null here. The page never reads the units. A paid invoice has nothing under review.
	const open = ['tier null', 'renew_at_ms null', 'downgrade null', 'quote null', 'stock.units absent', 'stock.units null', 'invoices.0.disputed absent'];
	const passed: string[] = [];
	const visit = async (path: string[], value: unknown) => {
		if (path.length) {
			for (const how of ['absent', 'null']) {
				const reply = structuredClone(recorded) as Record<string, unknown>;
				const parent = path.slice(0, -1).reduce((at, name) => at[name] as Record<string, unknown>, reply);
				const last = path.at(-1)!;
				if (how === 'null') parent[last] = null;
				else if (Array.isArray(parent)) parent.splice(Number(last), 1);
				else delete parent[last];
				if (await owner().send(async () => Response.json(reply)) === 200) passed.push(path.join('.') + ' ' + how);
			}
		}
		if (value && typeof value === 'object') for (const [name, inner] of Object.entries(value)) await visit([...path, name], inner);
	};
	await visit([], recorded);
	assert.deepEqual(passed.sort(), open.sort());
});

const text = JSON.stringify({ ...at(3), invoices: [invoice] });
const swap = (from: string, to: string) => { assert.ok(text.includes(from), from); return text.replace(from, to); };

test('an answer that JSON would repair shows no amounts and confirms nothing', async () => {
	const shown = async (body: BodyInit) => (await load(page(async () => new Response(body)))).state;
	const loose = JSON.stringify(JSON.parse(text), null, '\t');
	for (const body of [text, loose]) {
		assert.equal(await shown(body), 'owner');
		assert.equal(await owner().send(async () => new Response(body)), 200);
	}
	const bytes = new TextEncoder().encode(swap('"wallet":', '"wallet~":"","wallet":'));
	bytes[bytes.indexOf(0x7e)] = 0xff;
	for (const body of [
		'\uFEFF' + text, swap('"wallet":', '"wallet":"1.000000000000","wallet":'), swap('"due":', '"due":"1.000000000000","due":'),
		swap('"revision":3', '"revision":3.0000000000000001'), swap('"revision":3', '"revision":3.0'), bytes
	]) {
		assert.equal(await shown(body), 'unavailable');
		const { open, send } = owner();
		assert.equal(await send(async () => new Response(body)), 503);
		assert.deepEqual(await open(), { action: attempt, revision: 2 });
	}
});

test('a damaged refusal does not drop the checkout it answers', async () => {
	const refused = '{"error":"billing_conflict"}';
	for (const [body, status, kept] of [
		[refused, 409, null], ['\uFEFF' + refused, 503, 2], ['{"error":"no_route","error":"billing_conflict"}', 503, 2],
		['{"error":null}', 503, 2], ['{}', 503, 2]
	] as const) {
		const { open, send } = owner();
		assert.equal(await send(lost), 503);
		assert.equal(await send(async () => new Response(body, { status: 409 })), status, body);
		assert.equal((await open())?.revision ?? null, kept, body);
	}
});

test('the account overview reads the amount under review, and a null there is not an account without a review', async () => {
	const balance = { monthly: '0.000000000000', wallet: '204.000000000000', held: '0.000000000000', spendable: '0.000000000000' };
	const read = async (sent: object) => {
		const reply = { account: account.core, user: user.id, kind: 'team', name: 'Team', role: 'owner', balance: { ...balance, ...sent }, keys: [], requests: [] };
		const env = { WEB_KEY: testKey, GANNET_ACCESS: JSON.stringify({ [digest]: grant }), GATEWAY: { fetch: async () => Response.json(reply) } };
		return (await resolveTicket(env as never, ticket))?.current.dashboard.balance;
	};
	for (const sent of [{}, { disputed: '200.000000000000' }]) assert.deepEqual(await read(sent), { ...balance, ...sent });
	assert.equal((await outcome(() => read({ disputed: null }))).status, 503);
});
