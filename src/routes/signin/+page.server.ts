import { fail, redirect } from '@sveltejs/kit';
import { identity, keep } from '#lib/server/session.ts';

export const load = async ({ locals, url }) => {
	if (locals.access) redirect(303, '/account');
	const id = await identity();
	return { ended: locals.ended || url.searchParams.has('ended'), available: id !== null, listed: id?.listed ?? [] };
};

export const actions = {
	default: async ({ request, cookies }) => {
		const user = String((await request.formData()).get('user') ?? '').trim();
		const session = (await identity())?.signIn(user) ?? null;
		if (!session) return fail(404, { user, unknown: true });
		keep(cookies, session);
		redirect(303, '/account');
	}
};
