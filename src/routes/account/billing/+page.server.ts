import { fail } from '@sveltejs/kit';
import { command, plans, readBilling, refusal, revision, transport } from '#lib/server/billing.ts';
import type { Action } from '#lib/billing.ts';
import { error } from '@sveltejs/kit';
import { ledger, receiptScenario } from '#lib/server/ledger.ts';
import { access } from '#lib/server/session.ts';

function owner(locals: App.Locals) {
	const current = access(locals);
	if (current.role !== 'owner') error(404, 'Not found');
	return current;
}

export const load = async (event) => {
	const call = transport(event);
	if (call) {
		const { account, user } = owner(event.locals);
		const unavailable = { state: 'unavailable' } as const;
		if (!account.core) return unavailable;
		try {
			const action = { op: 'view' } as const;
			const response = await call(account.core, user.id, action);
			if (!response.ok) return unavailable;
			const billing = readBilling(await response.json(), account.core, action);
			return { state: 'owner' as const, billing, plans, key: crypto.randomUUID() };
		} catch {
			return unavailable;
		}
	}
	// The shared receipt loader remains available without the billing binding.
	const { account, role } = access(event.locals);
	if (role !== 'owner') error(404, 'Not found');
	const l = await ledger(event, account.core, receiptScenario(event.url, account.core));
	return l.state === 'complete'
		? { state: l.state, balance: l.balance }
		: { state: l.state, required: l.required, failures: l.failures };
};

export const actions = {
	default: async (event) => {
		const { account, user } = owner(event.locals);
		const call = transport(event);
		if (!call || !account.core) error(404, 'Not found');
		let action: Action;
		let expected: number | undefined;
		try {
			const form = await event.request.formData();
			action = command(form, account.id, user.id);
			if ('key' in action) expected = revision(form);
		} catch {
			return fail(400, { message: 'Check the account and values. Enter dollars with up to two decimal places and whole seats. To confirm a change, preview it again.' });
		}
		try {
			const response = await call(account.core, user.id, action, expected);
			if (response.status >= 400 && response.status < 500) {
				return fail(409, { message: await refusal(response) });
			}
			if (!response.ok) throw new Error();
			const current = readBilling(await response.json(), account.core, action);
			if (action.op === 'quote' && current.quote) {
				return {
					account: account.id, by: user.id, key: crypto.randomUUID(),
					purchase: action.purchase, quote: current.quote, revision: current.revision
				};
			}
			if (action.op === 'checkout' && !current.invoices.some((i) => i.key === action.key)) throw new Error();
			return { account: account.id, by: user.id, accepted: action.op, key: 'key' in action ? action.key : null };
		} catch {
			return fail(503, {
				account: account.id, by: user.id,
				message: 'The result is unknown. Refresh billing and check the invoice reference before you try again.',
				retry: action.op === 'checkout' ? action : null, revision: expected,
				reference: 'key' in action ? action.key : null
			});
		}
	}
};
