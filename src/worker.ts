import { receiptDocumentPath } from './lib/receipts.ts';
import { forward, isIntegration } from './lib/server/forward.ts';

type Kit = { fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext): Promise<Response> };

// Kit strips data and route suffixes before server hooks can see the original path.
export function worker(kit: Kit): ExportedHandler<Cloudflare.Env> {
	return {
		async fetch(request, env, ctx) {
			if (!isIntegration(env)) return kit.fetch(request, env, ctx);
			const url = new URL(request.url);
			if (url.pathname.startsWith('/v1/')) {
				const response = await forward(env, request, url);
				response.headers.set('cache-control', 'no-store');
				return response;
			}

			// A direct document load can share a URL with Kit's data fetch or route module.
			const path = receiptDocumentPath(url.pathname);
			if (path !== url.pathname && (request.method === 'GET' || request.method === 'HEAD')
				&& !url.searchParams.has('x-sveltekit-invalidated') && request.headers.get('sec-fetch-dest') !== 'script') {
				url.pathname = path;
				return kit.fetch(new Request(url, request), env, ctx);
			}
			return kit.fetch(request, env, ctx);
		}
	};
}
