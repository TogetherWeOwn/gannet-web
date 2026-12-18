import { error, redirect } from '@sveltejs/kit';
import { headline } from '#lib/contract.ts';
import { ledger, receiptScenario } from '#lib/server/ledger.ts';
import { access, forget, identity, keep } from '#lib/server/session.ts';

// The page gets each receipt's own headline, never the balance a receipt recorded: an older receipt's balance
// is not the account's balance, and a partial ledger has none.
export const load = async (event) => {
	const { core } = access(event.locals).account;
	const l = await ledger(event, core, receiptScenario(event.url, core));
	const receipts = l.receipts.map((r) => ({ request: r.request, event: r.event, sequence: r.sequence, status: r.status, ...headline(r) }));
	return l.state === 'complete'
		? { state: l.state, receipts, balance: l.balance }
		: { state: l.state, receipts, required: l.required, failures: l.failures };
};

export const actions = {
	switch: async ({ request, locals, cookies }) => {
		const { session } = access(locals);
		const switched = (await identity())?.switchTo(session, String((await request.formData()).get('account') ?? '')) ?? null;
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
