// Page events whose fetch reaches the simulated core's own routes after real URL parsing, as the site's server does.
// A path segment is decoded once, as SvelteKit decodes a route parameter. `asked` records each URL as sent, and
// `replace` stands in for a reply altered on the way.
import { GET as catalog } from '../../src/routes/sim/v1/catalog/+server.ts';
import { GET as quote } from '../../src/routes/sim/v1/plans/[tier]/quote/+server.ts';
import { GET as byPath } from '../../src/routes/sim/v1/receipts/[request]/+server.ts';
import { GET as byQuery } from '../../src/routes/sim/v1/receipts/+server.ts';

export type Replace = (url: URL) => string | Response | undefined;

export function core(asked: string[] = [], replace?: Replace) {
	return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const request = new Request(input, init);
		const url = new URL(request.url);
		asked.push(url.pathname + url.search);
		// SvelteKit answers a trailing slash with a redirect to the same path without it; this follows it.
		if (url.pathname.length > 1 && url.pathname.endsWith('/')) url.pathname = url.pathname.slice(0, -1);
		const swapped = replace?.(url);
		if (swapped !== undefined) return swapped instanceof Response ? swapped : new Response(swapped);
		const segments = url.pathname.split('/').slice(1);
		const route = segments.slice(0, 3).join('/');
		if (url.pathname === '/sim/v1/catalog') return catalog({ request, url } as never);
		if (url.pathname === '/sim/v1/receipts') return byQuery({ request, url } as never);
		if (route === 'sim/v1/receipts' && segments.length === 4) {
			return byPath({ request, url, params: { request: decodeURIComponent(segments[3]) } } as never);
		}
		if (route === 'sim/v1/plans' && segments.length === 5 && segments[4] === 'quote') {
			return quote({ request, url, params: { tier: decodeURIComponent(segments[3]) } } as never);
		}
		return new Response('{"code":"not_found","message":"No such route."}', { status: 404 });
	};
}

type Options = {
	readonly params?: Record<string, string>;
	// The signed-in account's gannet-core account; `signedOut` reads as a visitor with no session.
	readonly account?: string | null;
	readonly signedOut?: boolean;
	readonly asked?: string[];
	readonly replace?: Replace;
};

export function page(path: string, options: Options = {}) {
	const url = new URL(`https://gannet.example${path}`);
	const access = { role: 'owner', account: { core: options.account === undefined ? 'acct_fixture' : options.account } };
	const locals = options.signedOut ? { access: null } : { access };
	return { url, params: options.params ?? {}, fetch: core(options.asked, options.replace), locals } as never;
}

// Runs a load that may redirect or fail, and says what happened.
export async function outcome(load: () => Promise<unknown>): Promise<{ data?: any; status?: number; location?: string; message?: string }> {
	try {
		return { data: await load() };
	} catch (e: any) {
		if (typeof e?.location === 'string') return { status: e.status, location: e.location };
		if (typeof e?.status === 'number') return { status: e.status, message: e.body?.message };
		throw e;
	}
}
