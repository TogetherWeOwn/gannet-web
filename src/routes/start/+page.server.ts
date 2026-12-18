import { error } from '@sveltejs/kit';
import { seatsFrom } from '#lib/contract.ts';
import { api, settle } from '#lib/server/api.ts';
import { checkCapacity, curl, scenarioFrom, simCalls } from '#lib/server/sim.ts';

// Catalog, quote and capacity are awaited here, not streamed, so the page is complete without JavaScript.
// During client navigation the layout shows a loading status until this load returns.
export const load = async (event) => {
	const { url } = event;
	const client = api(event);
	const loaded = await settle(client.getCatalog());
	if (loaded.state !== 'ok') error(502, `The price catalog can't be read: ${loaded.detail}`);
	const catalog = loaded.value;
	const plans = catalog.plans ?? [];
	const plan = plans.find((p) => p.id === url.searchParams.get('plan')) ?? plans[0];
	if (!plan) error(502, 'The price catalog has no plans.');
	const seatsText = url.searchParams.get('seats') ?? '1';
	const seats = seatsFrom(seatsText);
	const model = catalog.models.find((m) => m.id === url.searchParams.get('model')) ?? catalog.models[0];
	const scenario = scenarioFrom(url.searchParams.get('sim'));
	return {
		catalog,
		plan,
		seatsText,
		quote: seats === null ? null : await settle(client.getQuote(plan.id, seats)),
		model,
		scenario,
		capacity: await checkCapacity(scenario, model),
		command: curl(url.origin, {
			method: 'POST',
			path: '/sim/v1/chat/completions',
			simulate: scenario === 'no-capacity' ? 'no-capacity' : undefined,
			body: { model: model.id, messages: [{ role: 'user', content: 'Say hello' }] }
		}),
		examples: simCalls().map((c) => ({ request: c.request, status: c.status, command: curl(url.origin, c) }))
	};
};
