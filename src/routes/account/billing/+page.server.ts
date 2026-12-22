import { fail } from '@sveltejs/kit';
import { command, confirms, exactJson, plans, readBilling, refusal, repeats, revision, stops, transport, uncertain, verdict } from '#lib/server/billing.ts';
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
		const saved = uncertain(event.cookies, account.id, user.id);
		const last = saved.read();
		// Nothing is shown from a reading that failed or contradicts the open checkout. That checkout stays open.
		const unavailable = { state: 'unavailable' as const, ...(last && { retry: last }) };
		if (!account.core) return unavailable;
		try {
			const action = { op: 'view' } as const;
			const response = await call(account.core, user.id, action);
			if (!response.ok) return unavailable;
			const billing = readBilling(await exactJson(response), account.core, action);
			const said = last && verdict(billing, last, saved.sent());
			if (said === 'unclear') return unavailable;
			const settled = last && said !== 'open' ? { key: last.action.key, recorded: said === 'recorded' } : null;
			if (settled) saved.forget(settled.key);
			return { state: 'owner' as const, billing, plans, key: crypto.randomUUID(), retry: settled ? null : last, settled };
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
		const saved = uncertain(event.cookies, account.id, user.id);
		const open = saved.read();
		// Core may already have the open checkout, even if the last reading did not show it. Until that is clear, only the
		// very same checkout is sent again. Any other purchase or plan change could buy twice or replace the original.
		if (open && !stops(action) && !repeats(open, action, expected)) {
			return fail(409, {
				account: account.id, by: user.id,
				message: 'An earlier checkout has no clear result yet. This change was not sent. Refresh billing to check that checkout.',
				reference: open.action.key
			});
		}
		try {
			const response = await call(account.core, user.id, action, expected);
			if (response.status >= 400 && response.status < 500) {
				const { message, recorded } = await refusal(response, action);
				if (action.op === 'checkout' && recorded === 'no') saved.forget(action.key);
				if (recorded === 'no' || (action.op !== 'checkout' && !stops(action))) return fail(409, { message });
			}
			if (!response.ok) throw new Error();
			const current = readBilling(await exactJson(response), account.core, action);
			if (action.op === 'quote' && current.quote) {
				return {
					account: account.id, by: user.id, key: crypto.randomUUID(),
					purchase: action.purchase, quote: current.quote, revision: current.revision
				};
			}
			if (!confirms(current, action, expected!, open, saved.sent())) throw new Error();
			if (stops(action)) saved.stop(action.op, expected!);
			const accepted = { account: account.id, by: user.id, accepted: action.op, key: 'key' in action ? action.key : null };
			return action.op === 'checkout' ? accepted : { ...accepted, revision: current.revision };
		} catch {
			if (action.op === 'checkout') saved.keep({ action, revision: expected! });
			if (stops(action)) saved.stop(action.op, expected!);
			return fail(503, {
				account: account.id, by: user.id,
				message: stops(action)
					? 'The result is unknown. Billing may have made this change or not. Refresh billing and check the setting before you try again.'
					: 'The result is unknown. Refresh billing and check the invoice reference before you try again.',
				reference: 'key' in action && !stops(action) ? action.key : null
			});
		}
	}
};
