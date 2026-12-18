import { error } from '@sveltejs/kit';
import { ledger, receiptScenario } from '#lib/server/ledger.ts';
import { access } from '#lib/server/session.ts';

// Owners only. Anyone else gets the same answer as a page that doesn't exist.
export const load = async (event) => {
	const { account, role } = access(event.locals);
	if (role !== 'owner') error(404, 'Not found');
	const l = await ledger(event, account.core, receiptScenario(event.url, account.core));
	return l.state === 'complete'
		? { state: l.state, balance: l.balance }
		: { state: l.state, required: l.required, failures: l.failures };
};
