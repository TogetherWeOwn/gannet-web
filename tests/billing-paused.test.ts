import './support/paused-build.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { Attempt } from '../src/lib/billing.ts';
import { uncertain } from '../src/lib/server/billing.ts';
import { actions, load } from '../src/routes/account/billing/+page.server.ts';
import upgrade from './support/billing.json' with { type: 'json' };

const ticket = 'e'.repeat(64);
const digest = createHash('sha256').update(ticket).digest('hex');
const url = new URL('https://web.example/account/billing');
const zero = '0.000000000000', due = '200.000000000000';
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
type Fields = Record<string, string>;

const buy = (n: number): Fields => ({ op: 'checkout', key: id(n), revision: '2', kind: 'topup', amount: due,
	expected_due: due, expected_offset: zero, expected_grant: '204.000000000000', expected_reclaim: zero });
const shown = ({ key, revision, kind, amount, op, ...expected }: Fields) => ({ action: { op, key, purchase: { kind, amount }, ...expected }, revision: Number(revision) }) as Attempt;
const refusedHere: Record<string, Fields> = {
	'a quote': { op: 'quote', kind: 'topup', amount: '200.00' },
	'a checkout': buy(7),
	'a downgrade': { op: 'downgrade', key: id(7), revision: '2', tier: 'usd20' },
	'a reload amount': { op: 'configure', key: id(7), revision: '2', amount: '10.00', cap: '50.00' }
};

// One browser of one owner. Core takes a new command only at the current revision, and a repeated one changes nothing.
function owner() {
	const state = { revision: 2, cancel: false, reload: true, bought: [] as string[] }, held = new Map<string, string>(), taken = new Set<string>();
	const cookies = {
		get: (name: string) => held.get(name),
		getAll: () => [...held].map(([name, value]) => ({ name, value })),
		set: (name: string, value: string) => void held.set(name, value),
		delete: (name: string) => void held.delete(name)
	};
	const view = () => Response.json({
		...upgrade, quote: null, stock: { ...upgrade.stock, revision: state.revision }, cancel_at_end: state.cancel,
		reload: { ...upgrade.reload, enabled: state.reload, amount: '10.000000000000', cap: '50.000000000000' },
		invoices: [...upgrade.invoices, ...state.bought.map((key) => ({ key, kind: 'topup', state: 'pending', due, grant: zero, refund: zero, settled: false }))]
	});
	return {
		state, held,
		// As the selling build leaves a checkout whose answer was lost.
		left: (fields: Fields) => uncertain(cookies, 'team-one', 'owner-one').keep(shown(fields)),
		async send(fields: Fields | null, { answers = true, reads = true } = {}) {
			const sent: object[] = [];
			const fetch = async (request: Request) => {
				const { action, expected_revision } = await request.json() as { action: { op: string; key: string }; expected_revision?: number };
				if (action.op === 'view') return reads ? view() : new Response(null, { status: 503 });
				sent.push({ action, revision: expected_revision });
				if (!answers) return new Response(null, { status: 503 });
				if (taken.has(action.key)) return view();
				if (expected_revision !== state.revision) return Response.json({ error: 'billing_conflict' }, { status: 409 });
				taken.add(action.key);
				state.revision++;
				if (action.op === 'cancel') state.cancel = true;
				else if (action.op === 'disable') state.reload = false;
				else state.bought.push(action.key);
				return view();
			};
			const grant = { user: 'owner-one', expires: Date.now() + 60_000, accounts: [{ id: upgrade.account, generation: '7' }] };
			const event = {
				url, cookies, request: new Request(url, { method: 'POST', body: new URLSearchParams({ account: 'team-one', by: 'owner-one', ...fields }) }),
				platform: { env: { GANNET_ACCESS: JSON.stringify({ [digest]: grant }), GANNET_BILLING_KEY: 'synthetic-only-billing-test-vector', GANNET_BILLING: { fetch } } },
				locals: { access: { account: { core: upgrade.account, id: 'team-one' }, user: { id: 'owner-one' }, role: 'owner', session: ticket + '.' + upgrade.account } }
			} as never;
			const result = fields && await actions.default(event), page = await load(event);
			assert.ok(page.state === 'owner' || page.state === 'unavailable');
			const failed = result && 'status' in result ? result : null;
			return {
				status: failed ? failed.status : 200, data: failed?.data as { message: string; reference?: string | null } | undefined, sent,
				paused: 'paused' in page && page.paused, retry: ('retry' in page && page.retry) || null, settled: 'settled' in page ? page.settled : null
			};
		}
	};
}

test('a paused build sends no new purchase or plan change', async () => {
	for (const [name, fields] of Object.entries(refusedHere)) {
		const { state, held, send } = owner(), { status, data, sent, paused } = await send(fields);
		assert.deepEqual([status, sent, paused, state.revision, held.size], [409, [], true, 2, 0], name);
		assert.match(data!.message, /^New purchases and plan changes are paused\. This change was not sent\./, name);
		assert.equal(data!.reference, fields.op === 'checkout' ? fields.key : null, name);
	}
});

test('a paused build offers the checkouts that the selling build left, and records each once', async () => {
	const { state, held, left, send } = owner(), a = buy(1);
	left(a);
	assert.deepEqual((await send(null)).retry, shown(a));
	assert.deepEqual((await send(null, { reads: false })).retry, shown(a));
	for (const fields of [...Object.values(refusedHere), { ...a, amount: '10000.000000000000' }]) {
		const { status, data, sent, retry } = await send(fields);
		assert.deepEqual([status, sent, data!.reference, retry], [409, [], a.key, shown(a)]);
	}
	const lost = await send(a, { answers: false });
	assert.deepEqual([lost.status, lost.sent, lost.retry], [503, [shown(a)], shown(a)]);
	const recorded = await send(a);
	assert.deepEqual([recorded.status, recorded.sent, recorded.settled, held.size], [200, [shown(a)], { key: a.key, recorded: true }, 0]);
	// The same form from an older tab is another purchase now, and is refused without being sent.
	assert.deepEqual([(await send(a)).sent, state.bought], [[], [a.key]]);
});

test('a paused build sends both stops, also beside an open checkout', async () => {
	for (const open of [false, true]) for (const op of ['cancel', 'disable']) {
		const { state, held, left, send } = owner(), a = buy(1);
		if (open) left(a);
		const { status, sent, settled } = await send({ op, key: id(9), revision: '2' });
		assert.deepEqual([status, sent.length, op === 'cancel' ? state.cancel : !state.reload], [200, 1, true]);
		assert.deepEqual([settled, held.size, state.bought], [open ? { key: a.key, recorded: false } : null, 0, []]);
	}
});
