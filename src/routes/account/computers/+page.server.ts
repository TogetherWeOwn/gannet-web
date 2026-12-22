import { env } from 'cloudflare:workers';
import { fail, redirect } from '@sveltejs/kit';
import { access } from '#lib/server/session.ts';
import { command, computers, intent } from '#lib/server/computers.ts';

export const load = async ({ locals, url }) => {
	const current = access(locals);
	const result = await computers({ env }, current, undefined, url.searchParams.get('after'));
	if (result.state !== 'ready') return { state: result.state, view: null, request: '', intent: '', fixture: false };
	const request = crypto.randomUUID();
	return { ...result, request, intent: await intent(current, request) };
};

const refusal = (status: number) => {
	switch (status) {
		case 402: return 'There is not enough spendable credit or wallet balance. Check the maximum runtime and fees.';
		case 403: return 'Your key or plan does not allow this action.';
		case 409: return 'The job, price or request changed. Check its current state before continuing.';
		case 429: return 'A start, job or spending limit applies. Check the current limits before continuing.';
		default: return 'Core declined this action. Check the account, permissions and job state.';
	}
};

export const actions = {
	default: async ({ request, locals }) => {
		const current = access(locals);
		const fields = await request.formData();
		let input;
		try {
			input = command(fields);
		} catch {
			return fail(400, { message: 'Check the computer, duration and snapshot name.' });
		}
		if (fields.get('intent') !== await intent(current, input.request)) {
			return fail(409, { message: 'The account or session changed. Refresh and check your account before continuing.' });
		}
		const result = await computers({ env }, current, input);
		if (result.state === 'refused') return fail(result.status, { message: refusal(result.status) });
		if (result.state !== 'ready') {
			return fail(503, { message: `No confirmation for request ${input.request}. Check the status or contact support before starting another job.` });
		}
		redirect(303, '/account/computers');
	}
};
