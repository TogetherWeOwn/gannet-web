import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { named, type Order } from '../../src/lib/billing.ts';
import upgrade from './billing.json' with { type: 'json' };

// The owner page over a small Core, with browsers that keep their cookies. Import paused-build.ts before the page to get the paused build.
export type Page = typeof import('../../src/routes/account/billing/+page.server.ts');
export type Fields = Record<string, string>;
export type Fate = 'answered' | 'lost before Core' | 'lost after Core';

const ticket = 'e'.repeat(64), digest = createHash('sha256').update(ticket).digest('hex');
const url = new URL('https://web.example/account/billing');
const zero = '0.000000000000';
export const due = '200.000000000000', secret = 'synthetic-only-billing-test-vector';
// The hidden field with the orders that a quote named.
export const list = 'shown';
export const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

// Core takes a new command only at the current revision, and each one that it takes adds one. A repeated one changes nothing.
export function core() {
	const state = { revision: 2, cancel: false, reload: true, orders: [] as { key: string; kind: string; state: string; due: string }[], taken: new Set<string>(),
		// What each order bought. Core keeps it, and its answer does not have it.
		bought: new Map<string, Fields>() };
	const view = () => ({
		...upgrade, quote: null as object | null, stock: { ...upgrade.stock, revision: state.revision }, cancel_at_end: state.cancel,
		reload: { ...upgrade.reload, enabled: state.reload, amount: '10.000000000000', cap: '50.000000000000' },
		invoices: [...upgrade.invoices, ...state.orders.map((order) => ({ ...order, grant: zero, refund: zero, settled: false }))]
	});
	const move = (to: string) => (key: string) => { state.orders.find((order) => order.key === key)!.state = to; state.revision++; };
	return {
		state, view,
		// Core takes a late payment for a declined top-up, so `pay` works after `decline`.
		pay: move('paid'), decline: move('failed'), refund: move('refunded'),
		answer({ action, expected_revision }: { action: { op: string; key: string; purchase: Fields; expected_due: string }; expected_revision?: number }) {
			const bill = action.purchase?.amount ?? zero;
			if (action.op === 'quote') return Response.json({ ...view(), quote: { bill, offset: zero, due: bill, grant: zero, reclaim: zero } });
			if (action.op === 'view' || state.taken.has(action.key)) return Response.json(view());
			if (expected_revision !== state.revision) return Response.json({ error: 'billing_conflict' }, { status: 409 });
			state.taken.add(action.key);
			state.revision++;
			if (action.op === 'cancel') state.cancel = true;
			else if (action.op === 'disable') state.reload = false;
			else if (action.op === 'checkout') state.bought.set(action.key, action.purchase) && state.orders.push({ key: action.key, kind: action.purchase.kind, state: action.purchase.kind === 'remove_seats' ? 'paid' : 'pending', due: action.expected_due });
			return Response.json(view());
		}
	};
}

export function browser({ actions, load }: Page, here = core(), { user = 'owner-one', key = secret as string | undefined } = {}, held = new Map<string, string>()) {
	const cookies = {
		get: (name: string) => held.get(name),
		getAll: () => [...held].map(([name, value]) => ({ name, value })),
		set: (name: string, value: string) => void held.set(name, value),
		delete: (name: string) => void held.delete(name)
	};
	// Each form carries the news of the page that it is on.
	let news = '';
	async function send(fields: Fields | null, { fate = 'answered', reads = true }: { fate?: Fate; reads?: boolean } = {}) {
		const sent: string[] = [];
		const fetch = async (request: Request) => {
			const body = await request.text(), input = JSON.parse(body);
			if (input.action.op === 'view') return reads ? Response.json(here.view()) : new Response(null, { status: 503 });
			sent.push(body);
			const reply = fate === 'lost before Core' ? null : here.answer(input);
			return reply && fate === 'answered' ? reply : new Response(null, { status: 503 });
		};
		const grant = { user, expires: Date.now() + 60_000, accounts: [{ id: upgrade.account, generation: '7' }] };
		const event = {
			url, cookies, request: new Request(url, { method: 'POST', body: new URLSearchParams({ account: 'team-one', by: user, settled: news, ...fields }) }),
			platform: { env: { GANNET_ACCESS: JSON.stringify({ [digest]: grant }), GANNET_BILLING_KEY: key, GANNET_BILLING: { fetch } } },
			locals: { access: { account: { core: upgrade.account, id: 'team-one' }, user: { id: user }, role: 'owner', session: ticket + '.' + upgrade.account } }
		} as never;
		const result = (fields && await actions.default(event)) as { status?: number; data?: Record<string, unknown> } & Record<string, unknown> | null;
		const page = await load(event) as Record<string, unknown>;
		assert.ok(page.state === 'owner' || page.state === 'unavailable');
		news = (page.settled as { key: string } | null | undefined)?.key ?? '';
		return { status: result?.status ?? 200, data: result?.data ?? result ?? {}, sent, page };
	}
	return {
		core: here, held, send,
		// Preview and confirmation as the page sends them. `another` is the box that the owner ticks beside an earlier order.
		async quote(kind: string, more: Fields) {
			const { data } = await send({ op: 'quote', kind, ...more }), beside = (data.beside ?? []) as Order[];
			const { due: expected_due, offset, grant, reclaim } = data.quote as Fields;
			const form: Fields = { op: 'checkout', key: String(data.key), revision: String(data.revision), kind, ...more, ...('amount' in more && { amount: expected_due }),
				expected_due, expected_offset: offset, expected_grant: grant, expected_reclaim: reclaim, [list]: beside.map(named).join(), ...(data.seal ? { seal: String(data.seal) } : {}) };
			return { form, beside: beside.map((order) => order.key) };
		}
	};
}
