import { fail, redirect } from '@sveltejs/kit';
import { resolveTicket } from '#lib/server/gateway.ts';
import { identity, keep } from '#lib/server/session.ts';

export const load = async ({ locals, url }) => {
	if (locals.access) redirect(303, '/account');
	const id = await identity();
	return { ended: locals.ended || url.searchParams.has('ended'), available: id !== null, listed: id?.listed ?? [] };
};

export const actions = {
	default: async ({ request, cookies, locals }) => {
		if (locals.integration) {
			const ticket = String((await request.formData()).get('ticket') ?? '');
			const result = /^[a-f0-9]{64}$/.test(ticket) ? await resolveTicket(locals.integration, ticket) : null;
			if (!result) return fail(401, { user: '', unknown: true });
			keep(cookies, result.access.session);
			redirect(303, '/account');
		}
		const user = String((await request.formData()).get('user') ?? '').trim();
		const session = (await identity())?.signIn(user) ?? null;
		if (!session) return fail(404, { user, unknown: true });
		keep(cookies, session);
		redirect(303, '/account');
	}
};
