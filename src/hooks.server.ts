import { env } from 'cloudflare:workers';
import { forward, resolveTicket } from '#lib/server/gateway.ts';
import { COOKIE, forget, identity, isPrivate } from '#lib/server/session.ts';

export const handle = async ({ event, resolve }) => {
	const { locals, url, cookies, request } = event;
	const session = cookies.get(COOKIE);
	if (env.GANNET_INTEGRATION === 'synthetic' || env.GATEWAY) {
		locals.integration = env;
		if (url.pathname.startsWith('/v1/')) {
			const response = await forward(env, request, url);
			response.headers.set('cache-control', 'no-store');
			return response;
		}
		try {
			const resolved = session && isPrivate(url.pathname) ? await resolveTicket(env, session) : null;
			locals.access = resolved?.access ?? null;
			locals.member = resolved?.current;
		} catch {
			locals.access = null;
			locals.unavailable = true;
		}
	} else {
		if (__GANNET_TEST_IDENTITY__ && url.pathname.startsWith('/sim/v1/identity/')) {
			return (await import('#lib/server/test/identity.ts')).respond(request, url.pathname);
		}
		locals.access = session ? ((await identity())?.resolve(session) ?? null) : null;
	}
	locals.ended = !locals.unavailable && session !== undefined && locals.access === null && isPrivate(url.pathname);
	if (locals.ended) forget(cookies);

	const response = await resolve(event);
	if (isPrivate(url.pathname)) {
		response.headers.set('cache-control', 'no-store');
		response.headers.append('vary', 'Cookie');
	}
	return response;
};
