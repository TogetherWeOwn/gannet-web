import { json } from '@sveltejs/kit';
import { simulateReceipt } from '#lib/server/sim.ts';

export const GET = ({ request, params }) => {
	const { status, body } = simulateReceipt(request.headers.get('authorization'), params.request);
	return json(body, { status });
};
