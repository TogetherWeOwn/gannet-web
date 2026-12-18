import { redirect } from '@sveltejs/kit';
import { receiptIds } from '#lib/server/fixtures.ts';

export const load = ({ url }) => {
	const id = url.searchParams.get('id')?.trim();
	if (id) redirect(303, `/receipts/${encodeURIComponent(id)}`);
	return { receiptIds };
};
