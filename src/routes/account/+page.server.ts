import { chatCommand } from '#lib/command.ts';
import { catalog } from '#lib/server/core.ts';
import { changeKey, resolveTicket } from '#lib/server/gateway.ts';
import { error, fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { headline } from '#lib/contract.ts';
import { ledger, overview, receiptScenario } from '#lib/server/ledger.ts';
import { access, forget, identity, keep } from '#lib/server/session.ts';

// The page gets each receipt's own headline, never the balance a receipt recorded: an older receipt's balance
// is not the account's balance, and a partial ledger has none.
export const load = async (event) => {
	const { core } = access(event.locals).account;
	const { member } = event.locals;
	const checkedAt = Date.now();
	const requestId = member ? crypto.randomUUID() : '';
	const controls = {
		checkedAt, requestId, keys: member?.dashboard.keys,
		model: member && catalog.models.find((m) => m.id === 'deepseek-v4.1-flash-1214'),
		command: member && chatCommand(event.url.origin, requestId)
	};
	const l = member ? await overview(member) : await ledger(event, core, receiptScenario(event.url, core));
	const receipts = l.receipts.map((r) => ({ request: r.request, event: r.event, sequence: r.sequence, status: r.status, ...headline(r) }));
	const summary = l.state === 'complete'
		? { state: l.state, receipts, balance: l.balance }
		: { state: l.state, receipts, required: l.required, failures: l.failures };
	return { ...controls, ...summary };
};

const edit = (action: 'issue' | 'rotate' | 'revoke') => async ({ request, locals }: RequestEvent) => {
	access(locals);
	if (!locals.integration) error(404, 'Not found.');
	const result = await changeKey(locals, await request.formData(), action);
	return result ?? fail(409, { keyError: true });
};

export const actions = {
	issue: edit('issue'),
	rotate: edit('rotate'),
	revoke: edit('revoke'),
	switch: async ({ request, locals, cookies }) => {
		const { session } = access(locals);
		const id = String((await request.formData()).get('account') ?? '');
		if (locals.integration) {
			const switched = await resolveTicket(locals.integration, session, id);
			if (!switched) error(404, 'No account found.');
			keep(cookies, switched.access.session);
			redirect(303, '/account');
		}
		const switched = (await identity())?.switchTo(session, id) ?? null;
		if (switched === null) redirect(303, '/signin?ended=1');
		if (switched === 'not_found') error(404, 'No account found.');
		keep(cookies, session);
		redirect(303, '/account');
	},
	signout: async ({ locals, cookies }) => {
		if (locals.access) (await identity())?.signOut(locals.access.session);
		forget(cookies);
		redirect(303, '/signin');
	}
};
