import type { Action, Purchase } from '../../src/lib/billing.ts';
import type { BillingBindings } from '../../src/lib/server/billing-wire.ts';
import type { Access, Account } from '../../src/lib/server/session.ts';
import { actions, load } from '../../src/routes/account/billing/+page.server.ts';

type Owner = { env: Required<BillingBindings>; session: string; account: string; by: string };

// The editable input accepts cents. Confirmation sends back the full Rust amount.
function dollars(value: string) {
	const match = /^(0|[1-9]\d{0,6})\.(\d{2})0{10}$/.exec(value);
	if (!match) throw new Error('Expected whole cents in the owner form.');
	return match[1] + '.' + match[2];
}

function fields(action: Exclude<Action, { op: 'view' }>, revision?: number) {
	const form = new FormData();
	form.set('op', action.op);
	if ('key' in action) {
		if (revision === undefined) throw new Error('Missing owner revision.');
		form.set('key', action.key);
		form.set('revision', String(revision));
	}
	if ('purchase' in action) {
		const p = action.purchase;
		form.set('kind', p.kind);
		if ('tier' in p) form.set('tier', p.tier);
		if ('seats' in p) form.set('seats', String(p.seats));
		if ('amount' in p) form.set('amount', action.op === 'quote' ? dollars(p.amount) : p.amount);
	}
	if (action.op === 'checkout') {
		form.set('expected_due', action.expected_due);
		form.set('expected_offset', action.expected_offset);
		form.set('expected_grant', action.expected_grant);
		form.set('expected_reclaim', action.expected_reclaim);
	}
	if (action.op === 'downgrade') form.set('tier', action.tier);
	if (action.op === 'configure') {
		form.set('amount', dollars(action.amount));
		form.set('cap', dollars(action.cap));
	}
	return form;
}

// The orders that each quote showed, with their seal. The form of a quote carries both, also to another server than the one that quoted.
const quoted = new Map<string, { shown: string; seal: string }>();
const quoteKey = (account: string, by: string, purchase: Purchase, revision?: number) => JSON.stringify([account, by, purchase, revision]);

// Inject only the fictional membership already resolved by the private session.
// Every request passes through the actual owner page and service binding.
export function makeOwner({ env, session, account: id, by }: Owner) {
	const url = new URL('https://web.internal/account/billing');
	const account: Account = { id, core: id, kind: 'team', name: 'Fictional billing team' };
	const access: Access = {
		session, account, user: { id: by, name: by }, role: 'owner', accounts: [{ account, role: 'owner' }]
	};
	const locals = { integration: env, access, ended: false };
	const held = new Map<string, string>();
	const cookies = {
		get: (name: string) => held.get(name),
		set: (name: string, value: string) => void held.set(name, value),
		delete: (name: string) => void held.delete(name)
	};
	return async (action: Action, revision?: number) => {
		if (action.op === 'view') {
			const result = await load({ locals, url, cookies, request: new Request(url) } as never);
			if (result.state !== 'owner') throw new Error('Owner billing unavailable.');
			return result.billing;
		}
		const form = fields(action, revision);
		form.set('account', id);
		form.set('by', by);
		const { shown = '', seal = '' } = action.op === 'checkout' && quoted.get(quoteKey(id, by, action.purchase, revision)) || {};
		form.set('shown', shown);
		form.set('seal', seal);
		// This owner always wants another purchase.
		if (shown) form.set('another', 'yes');
		const request = new Request(url, { method: 'POST', body: form });
		const result = await actions.default({ locals, url, cookies, request } as never);
		if ('status' in result) throw new Error(`Owner form refused (${result.status}).`);
		if (action.op === 'quote' && 'quote' in result && result.quote) {
			quoted.set(quoteKey(id, by, action.purchase, result.revision), { shown: result.beside.map((order) => order.key).join(), seal: result.seal ?? '' });
			return { quote: result.quote, revision: result.revision };
		}
		if ('key' in action && 'accepted' in result && result.key === action.key && result.accepted === action.op) {
			return { accepted: result.accepted, key: result.key };
		}
		throw new Error('Unexpected owner form response.');
	};
}
