import { json } from '@sveltejs/kit';
import { simulateMachine } from '#lib/server/sim.ts';

export const POST = async ({ request, url }) => {
	const body: unknown = await request.json().catch(() => null);
	const { status, body: payload } = simulateMachine(
		request.headers.get('authorization'),
		request.headers.get('gannet-simulate'),
		body,
		url.origin
	);
	return json(payload, { status });
};
