// The generated client reads packaged catalog and quote examples in both modes.
// Private account reads use the signed service binding in gateway.ts.
import { ApiError, ContractError, createClient, type Client } from '../contract.ts';
import { simKeyOf } from './core.ts';

type Event = { fetch: typeof fetch; url: URL };

// `account` is the gannet-core account whose receipts the client reads, by that account's key.
export function api(event: Event, options: { readonly simulate?: string; readonly account?: string } = {}): Client {
	const key = options.account === undefined ? undefined : simKeyOf(options.account);
	const headers = {
		...(key ? { authorization: `Bearer ${key}` } : {}),
		...(options.simulate ? { 'gannet-simulate': options.simulate } : {})
	};
	return createClient({
		baseUrl: `${event.url.origin}/sim`,
		fetch: (url, init) => event.fetch(url, { headers: { ...init.headers, ...headers } })
	});
}

export type Loaded<T> =
	| { readonly state: 'ok'; readonly value: T }
	| { readonly state: 'incompatible'; readonly path: string; readonly expected: string; readonly detail: string }
	| { readonly state: 'refused'; readonly status: number; readonly code: string; readonly detail: string };

// Contract damage and API refusals become states the page shows; anything else is a real failure. The generated
// client also refuses, as contract damage, a reply that answers a different request than the one it sent.
export async function settle<T>(pending: Promise<T>): Promise<Loaded<T>> {
	try {
		return { state: 'ok', value: await pending };
	} catch (e) {
		if (e instanceof ContractError) return { state: 'incompatible', path: e.path, expected: e.expected, detail: e.message };
		if (e instanceof ApiError) return { state: 'refused', status: e.status, code: e.code, detail: e.body.message };
		throw e;
	}
}

// A decoded reply that isn't the one asked for. `wrong` says why, or returns null when the reply is the one asked for.
export type Checked<T> = Loaded<T> | { readonly state: 'mismatch'; readonly detail: string };

export function check<T>(loaded: Loaded<T>, wrong: (value: T) => string | null): Checked<T> {
	if (loaded.state !== 'ok') return loaded;
	const detail = wrong(loaded.value);
	return detail === null ? loaded : { state: 'mismatch', detail };
}
