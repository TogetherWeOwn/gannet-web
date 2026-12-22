import { fail } from '@sveltejs/kit';
import { command, confirms, exactJson, paused, plans, readBilling, refusal, repeats, revision, secret, stops, told, transport, uncertain, verdict } from '#lib/server/billing.ts';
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
		const saved = await uncertain(event.cookies, account.id, user.id, secret(event)), history = await told(event.cookies, account.id, user.id);
		// The paused build sends only a checkout that the selling build sent before. It shows the others and keeps them.
		const offer = (list: typeof saved.open) => {
			const [sendable, others] = paused ? [list.filter((o) => o.proven), list.filter((o) => !o.proven)] : [list, []];
			const [retry = null, ...more] = sendable.map(({ attempt }) => attempt);
			return { retry, others: more, ...(others.length && { unverified: others.map(({ attempt }) => attempt) }) };
		};
		const damaged = saved.unreadable && { unreadable: true };
		// Only checkouts of the last revision can still be taken, so only those are offered again.
		const { retry: last, others, ...rest } = offer(saved.open.filter(({ attempt }) => attempt.revision === saved.open[0].attempt.revision));
		// Nothing is shown from a reading that failed or contradicts an open checkout. Every checkout stays open then.
		// Without a reading, nothing can be shown beside a checkout that has no proof.
		const unavailable = {
			state: 'unavailable' as const, ...(last && { retry: last }), ...(others.length && { others }), ...rest,
			...(last && !paused && saved.open.some((o) => !o.proven) && { unchecked: true }), ...damaged
		};
		if (!account.core) return unavailable;
		try {
			const action = { op: 'view' } as const;
			const response = await call(account.core, user.id, action);
			if (!response.ok) return unavailable;
			const billing = readBilling(await exactJson(response), account.core, action);
			const read = saved.open.map((o) => ({ ...o, said: verdict(billing, o.attempt, o.sent) }));
			if (read.some(({ said }) => said === 'unclear')) return unavailable;
			for (const o of read) if (o.said === 'open') await saved.merge(o); else saved.forget(o);
			const open = read.filter(({ said }) => said === 'open');
			// A purchase that was made matters more to the owner than one that was not.
			const news = read.find(({ said }) => said === 'recorded') ?? read.find(({ said }) => said === 'refused');
			const settled = news ? { key: news.attempt.action.key, recorded: news.said === 'recorded' } : null;
			if (settled?.recorded) await history.tell([settled.key]);
			// A checkout without a proof was never compared with the orders of the account, so its retry asks like a new purchase.
			const beside = paused ? [] : await Promise.all(open.filter((o) => !o.proven).map(({ attempt }) => history.beside(billing, attempt.action.purchase.kind)));
			return {
				state: 'owner' as const, billing, plans, key: crypto.randomUUID(), ...offer(open), settled, untold: await history.beside(billing),
				beside: [...new Map(beside.flat().map((order) => [order.key, order])).values()], ...damaged, ...(paused && { paused })
			};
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
		let beside: string | null, another: boolean;
		try {
			const form = await event.request.formData();
			action = command(form, account.id, user.id);
			if ('key' in action) expected = revision(form);
			// The orders that the page showed beside this checkout, and whether the owner wants another one. Core takes a checkout only at
			// the revision of its quote, so an account that takes it has no order that the quote did not show.
			const shown = form.get('beside');
			beside = typeof shown === 'string' ? shown : null;
			another = form.get('another') === 'yes';
		} catch {
			return fail(400, { message: 'Check the account and values. Enter dollars with up to two decimal places and whole seats. To confirm a change, preview it again.' });
		}
		const saved = await uncertain(event.cookies, account.id, user.id, secret(event)), history = await told(event.cookies, account.id, user.id);
		const same = saved.open.find((o) => repeats(o.attempt, action, expected));
		// This request goes no further. The browser may have sent the same form before, so its page never says that nothing was sent.
		const hold = (message: string, reference: string | null) => fail(409, {
			account: account.id, by: user.id, reference,
			message: message + ('key' in action ? ' An earlier copy of this request can still reach billing.' : ''),
			// The revision of a checkout that the reference names. The page compares it with the account.
			asked: action.op === 'checkout' && reference === action.key ? expected! : null
		});
		// Core may already have an open checkout, even if the last reading did not show it. Until that is clear, only the
		// very same checkout is sent again. Any other purchase or plan change could buy twice or replace the original.
		if (saved.open.length && !stops(action) && !same) {
			return hold('An earlier checkout has no clear result yet, so this page did not pass on your request. Refresh billing to check that checkout.', saved.open[0].attempt.action.key);
		}
		// Older tabs, late answers and cookies that the owner wrote can still offer a purchase to a paused build.
		if (paused && !stops(action) && !same?.proven) {
			return hold('New purchases and plan changes are paused, so this page did not pass on your request.'
				+ (same ? ' This build cannot verify that the checkout was sent before.' : ''), action.op === 'checkout' ? action.key : null);
		}
		if (action.op === 'checkout' && !same?.proven) {
			if (beside === null) return hold('This page did not compare this checkout with the orders of the account, so it did not pass on your request. Refresh billing and start again from there.', action.key);
			if (beside && !another) return hold('This may repeat an order that the account already has, so this page did not pass on your request. Check that order. To buy another one, preview it again and say so.', beside.split(',')[0]);
			if (beside) await history.tell(beside.split(','));
		}
		try {
			const response = await call(account.core, user.id, action, expected);
			if (response.status >= 400 && response.status < 500) {
				const { message, recorded } = await refusal(response, action);
				if (same && recorded === 'no') saved.forget(same);
				if (recorded === 'no' || action.op === 'quote') return fail(409, { message });
			}
			if (!response.ok) throw new Error();
			const current = readBilling(await exactJson(response), account.core, action);
			if (action.op === 'quote' && current.quote) {
				return {
					account: account.id, by: user.id, key: crypto.randomUUID(),
					purchase: action.purchase, quote: current.quote, revision: current.revision, beside: await history.beside(current, action.purchase.kind)
				};
			}
			if (!confirms(current, action, expected!, saved.open)) throw new Error();
			if (stops(action)) await saved.stop(action.op, expected!);
			if (action.op === 'checkout') await history.tell([action.key]);
			const accepted = { account: account.id, by: user.id, accepted: action.op, key: 'key' in action ? action.key : null };
			return action.op === 'checkout' ? accepted : { ...accepted, revision: current.revision };
		} catch {
			if (action.op === 'checkout') await saved.keep({ action, revision: expected! });
			if (stops(action)) await saved.stop(action.op, expected!);
			if (action.op === 'quote') return fail(503, { message: 'Billing did not answer, so there is no quote. A quote changes nothing. Refresh billing and preview it again.' });
			return fail(503, {
				account: account.id, by: user.id,
				message: action.op === 'checkout'
					? 'The result is unknown. Refresh billing and check the invoice reference before you try again.'
					: 'The result is unknown. Billing may have made this change or not. Refresh billing and check the setting before you try again.',
				reference: action.op === 'checkout' ? action.key : null
			});
		}
	}
};
