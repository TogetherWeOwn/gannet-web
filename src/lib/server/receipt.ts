// One request's receipt history, for the receipt page at /receipts/<key> and, for "." and "..", /receipts?request=<key>.
// It reads the signed-in account's gannet-core account, or Rust's example account when nobody is signed in. The page
// shows a history only when it is exactly the one that account's ledger holds for this request.
import { error } from '@sveltejs/kit';
import { receiptHref, simReceiptsPath } from '../receipts.ts';
import { api } from './api.ts';
import { FIRST_USE, simKeyOf } from './core.ts';
import { readHistory, receiptScenario } from './ledger.ts';
import { curl } from './sim.ts';

type Event = Parameters<typeof api>[0] & { locals: App.Locals };

// Whose receipts a visitor reads: their account's, none if it has no gannet-core account, and Rust's examples when
// signed out. Never another account's in place of a missing one.
export const readerOf = (locals: App.Locals): string | null => (locals.access ? locals.access.account.core : FIRST_USE);

export async function receipt(event: Event, request: string) {
	const account = readerOf(event.locals);
	const key = account === null ? undefined : simKeyOf(account);
	if (account === null || key === undefined) error(404, `No receipt for request ${request}.`);
	const client = api(event, { account, simulate: receiptScenario(event.url, account) });
	const history = await readHistory(client, account, request);
	if (history.state === 'refused' && history.code === 'unknown_request') error(404, `No receipt for request ${request}.`);
	const catalog = await api(event).getCatalog();
	return {
		request,
		href: receiptHref(request),
		command: curl(event.url.origin, { method: 'GET', path: simReceiptsPath(request) }, key),
		history,
		models: catalog.models.map((m) => ({ id: m.id, name: m.name }))
	};
}
