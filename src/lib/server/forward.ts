import { parseError } from '../contract.ts';
import { refusal } from './text.ts';

export const gatewayOrigin = 'https://gateway.internal';
export const isIntegration = (env: Cloudflare.Env) => env.GANNET_INTEGRATION === 'synthetic' || !!env.GATEWAY;

const unsafe = () => refusal(502, 'gateway_error', 'Check the request ID before retrying.');

// Core's receipt refusals, written again here so that nothing else in a failed reply gets out.
const receiptRefusals: Record<number, [code: string, message: string]> = {
	400: ['invalid_request', 'Invalid request key.'],
	401: ['unauthenticated', 'Authentication required.'],
	404: ['unknown_request', 'Unknown request.']
};
async function receiptRefusal(response: Response) {
	const [code, message] = receiptRefusals[response.status] ?? ['unavailable', 'Receipt unavailable.'];
	const sent = await response.text().then(parseError).catch(() => null);
	return sent?.code === code ? refusal(response.status, code, message) : unsafe();
}

// Only bearer operations cross from the command. Neither browser cookies, signed operations,
// synthetic fault controls nor the gateway's internal response headers cross this boundary.
export async function forward(env: Cloudflare.Env, request: Request, url: URL) {
	const { pathname, search } = url;
	const allowed = request.method === 'POST'
		? pathname === '/v1/chat'
		: request.method === 'GET' && (/^\/v1\/receipts(?:\/[^/]+)?$/.test(pathname)
			|| /^\/v1\/requests\/[^/]+$/.test(pathname) || pathname === '/v1/balance');
	if (!allowed) return refusal(404, 'no_route', 'Unavailable.');
	// Preserve Kit's form-origin check now that commands bypass its request handler.
	if (request.method === 'POST' && request.headers.get('origin') !== url.origin) {
		const type = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
		if (!type || ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain', 'text/ping',
			'application/x-sveltekit-formdata'].includes(type)) {
			return refusal(403, 'forbidden', 'Cross-site form submissions are forbidden.');
		}
	}
	if (!env.GATEWAY) return refusal(503, 'unavailable', 'Check the request ID before retrying.');
	const authorization = request.headers.get('authorization');
	if (!authorization?.startsWith('Bearer ')) return refusal(401, 'unauthenticated', 'A key is required.');
	try {
		const response = await env.GATEWAY.fetch(gatewayOrigin + pathname + search, {
			method: request.method,
			headers: { authorization, 'content-type': 'application/json' },
			body: request.body,
			redirect: 'manual',
			signal: request.signal
		});
		if (!response.ok && pathname.startsWith('/v1/receipts')) return await receiptRefusal(response);
		if (response.status >= 500 && ![502, 503].includes(response.status)) return unsafe();
		return new Response(response.body, {
			status: response.status,
			headers: { 'content-type': response.headers.get('content-type') ?? 'application/json' }
		});
	} catch {
		return refusal(503, 'unavailable', 'Check the request ID before retrying.');
	}
}
