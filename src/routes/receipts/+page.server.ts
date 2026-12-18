import { redirect } from '@sveltejs/kit';
import { requests } from '#lib/server/core.ts';

export const load = ({ url }) => {
	const request = url.searchParams.get('request')?.trim();
	if (request) redirect(303, `/receipts/${encodeURIComponent(request)}`);
	return { requests };
};
