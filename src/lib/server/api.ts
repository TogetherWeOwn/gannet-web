// The generated gannet-core client, pointed at the simulated API on this site. M6 points it at the real one.
import { ApiError, ContractError, createClient, type Client } from '../contract.ts';

type Event = { fetch: typeof fetch; url: URL };

export function api(event: Event, simulate?: string): Client {
	return createClient({
		baseUrl: `${event.url.origin}/sim`,
		fetch: (url, init) => event.fetch(url, { headers: { ...init.headers, ...(simulate ? { 'gannet-simulate': simulate } : {}) } })
	});
}

export type Loaded<T> =
	| { readonly state: 'ok'; readonly value: T }
	| { readonly state: 'incompatible'; readonly detail: string }
	| { readonly state: 'refused'; readonly status: number; readonly code: string; readonly detail: string };

// Contract damage and API refusals become states the page shows; anything else is a real failure.
export async function settle<T>(pending: Promise<T>): Promise<Loaded<T>> {
	try {
		return { state: 'ok', value: await pending };
	} catch (e) {
		if (e instanceof ContractError) return { state: 'incompatible', detail: e.message };
		if (e instanceof ApiError) return { state: 'refused', status: e.status, code: e.code, detail: e.body.message };
		throw e;
	}
}
