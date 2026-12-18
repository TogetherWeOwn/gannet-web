import { error } from '@sveltejs/kit';
import { ledger, overview, receiptScenario } from '#lib/server/ledger.ts';
import { access } from '#lib/server/session.ts';

// Owners only. Anyone else gets the same answer as a page that doesn't exist.
export const load = async (event) => {
	const { account, role } = access(event.locals);
	if (role !== 'owner') error(404, 'Not found');
	const l = event.locals.member ? await overview(event.locals.member) : await ledger(event, account.core, receiptScenario(event.url, account.core));
	return l.state === 'complete'
		? { state: l.state, balance: l.balance }
		: { state: l.state, required: l.required, failures: l.failures };
};
