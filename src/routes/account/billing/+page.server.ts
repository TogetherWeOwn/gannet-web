import { fail } from '@sveltejs/kit';
import { beside, command, confirms, consent, exactJson, paused, plans, readBilling, refusal, repeats, revision, secret, stops, transport, uncertain, verdict } from '#lib/server/billing.ts';
import type { Action, Attempt, Order } from '#lib/billing.ts';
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
		const saved = await uncertain(event.cookies, account.id, user.id, secret(event)), words = await consent(account.id, user.id, secret(event));
		// The paused build sends only a checkout that the selling build sent before. It shows the others and keeps them.
		const offer = (list: typeof saved.open) => {
			const [sendable, others] = paused ? [list.filter((o) => o.proven), list.filter((o) => !o.proven)] : [list, []];
			const [retry = null, ...more] = sendable.map(({ attempt }) => attempt);
			return { retry, others: more, ...(others.length && { unverified: others.map(({ attempt }) => attempt) }) };
		};
		// No build has shown the owner every order beside such a checkout, so its retry asks like a new purchase.
		const unasked = ({ proven }: typeof saved.open[number]) => proven !== 'asked' && (proven || !paused);
		const seal = async (list: typeof saved.open, orders: Order[]) =>
			Object.fromEntries(await Promise.all(list.map(async ({ attempt }) => [attempt.action.key, await words.seal(attempt, orders)] as const)));
		const damaged = saved.unreadable && { unreadable: true }, news = saved.news();
		// Only checkouts of the last revision can still be taken, so only those are offered again.
		const latest = saved.open.filter(({ attempt }) => attempt.revision === saved.open[0].attempt.revision), { retry: last, others, ...rest } = offer(latest);
		// Nothing is shown from a reading that failed or contradicts an open checkout. Every checkout stays open then.
		// Without a reading, there is nothing to ask with.
		const unavailable = {
			// Another tab can settle the checkout while this page is open. Its retry is still the same checkout then.
			state: 'unavailable' as const, ...(last && { retry: last, seals: await seal(latest.filter(({ proven }) => proven === 'asked'), []) }), ...(others.length && { others }), ...rest,
			...(last && saved.open.some(unasked) && { unchecked: true }), ...damaged, ...(news && { settled: news })
		};
		if (!account.core) return unavailable;
		try {
			const action = { op: 'view' } as const;
			const response = await call(account.core, user.id, action);
			if (!response.ok) return unavailable;
			const billing = readBilling(await exactJson(response), account.core, action);
			const read = saved.open.map((o) => ({ ...o, said: verdict(billing, o.attempt, o.sent) }));
			if (read.some(({ said }) => said === 'unclear')) return unavailable;
			for (const o of read) if (o.said === 'open') await saved.merge(o); else saved.settle(o, o.said === 'recorded');
			const open = read.filter(({ said }) => said === 'open');
			const orders = [...new Map(open.filter(unasked).flatMap(({ attempt }) => beside(billing, attempt.action.purchase)).map((order) => [order.key, order])).values()];
			return {
				state: 'owner' as const, billing, plans, key: crypto.randomUUID(), ...offer(open), settled: saved.news(), unpaid: beside(billing),
				beside: orders, seals: await seal(open.filter(({ proven }) => proven || !paused), orders), ...damaged, ...(paused && { paused })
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
		let shown: string, seal: string, another: boolean, settled: string;
		try {
			const form = await event.request.formData();
			action = command(form, account.id, user.id);
			if ('key' in action) expected = revision(form);
			// The orders that the page showed beside this checkout, the seal that says that they were all of them, and whether the owner wants another
			// one. Core takes a checkout only at the revision of its quote, so an account that takes it has no order that the quote did not show.
			shown = String(form.get('shown') ?? '');
			seal = String(form.get('seal') ?? '');
			another = form.get('another') === 'yes';
			settled = String(form.get('settled') ?? '');
		} catch {
			return fail(400, { message: 'Check the account and values. Enter dollars with up to two decimal places and whole seats. To confirm a change, preview it again.' });
		}
		const saved = await uncertain(event.cookies, account.id, user.id, secret(event)), words = await consent(account.id, user.id, secret(event));
		saved.seen(settled);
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
		if (action.op === 'checkout' && same?.proven !== 'asked') {
			if (!await words.holds({ action, revision: expected! }, shown, seal)) return hold('This page did not compare this checkout with the orders of the account, so it did not pass on your request. Refresh billing and start again from there.', action.key);
			if (shown && !another) return hold('This may repeat an order that the account already has, so this page did not pass on your request. Check the orders named here. To buy another one, preview it again and say so.', shown.replaceAll(',', ', '));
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
				const { purchase } = action, { revision, quote } = current, key = crypto.randomUUID(), orders = beside(current, purchase);
				const attempt: Attempt = {
					action: { op: 'checkout', key, purchase, expected_due: quote.due, expected_offset: quote.offset, expected_grant: quote.grant, expected_reclaim: quote.reclaim }, revision
				};
				return { account: account.id, by: user.id, key, purchase, quote, revision, beside: orders, seal: await words.seal(attempt, orders) };
			}
			if (!confirms(current, action, expected!, saved.open)) throw new Error();
			if (stops(action)) await saved.stop(action.op, expected!);
			// The next reading can fail, and a refresh drops this answer. The browser keeps what became of the checkout.
			if (action.op === 'checkout') saved.settle({ attempt: { action, revision: expected! }, names: same?.names ?? [] }, true);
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
