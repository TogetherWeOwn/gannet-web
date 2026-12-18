import { COOKIE, forget, identity, isPrivate } from '#lib/server/session.ts';

export const handle = async ({ event, resolve }) => {
	if (__GANNET_TEST_IDENTITY__ && event.url.pathname.startsWith('/sim/v1/identity/')) {
		return (await import('#lib/server/test/identity.ts')).respond(event.request, event.url.pathname);
	}

	const session = event.cookies.get(COOKIE);
	event.locals.access = session ? ((await identity())?.resolve(session) ?? null) : null;
	event.locals.ended = session !== undefined && event.locals.access === null;
	if (event.locals.ended) forget(event.cookies);

	const response = await resolve(event);
	if (isPrivate(event.url.pathname)) {
		response.headers.set('cache-control', 'no-store');
		response.headers.append('vary', 'Cookie');
	}
	return response;
};
