import { planId } from '#lib/format.ts';
import { catalog } from '#lib/server/core.ts';
import { checkCapacity, curl, scenarioFrom, simCalls } from '#lib/server/sim.ts';

// Capacity is awaited here, not streamed, so the page is complete without JavaScript. During
// client navigation the layout shows a loading status until this load returns.
export const load = async ({ url }) => {
	const plan = catalog.tiers.find((t) => planId(t) === url.searchParams.get('plan')) ?? catalog.tiers[0];
	const model = catalog.models.find((m) => m.id === url.searchParams.get('model')) ?? catalog.models[0];
	const scenario = scenarioFrom(url.searchParams.get('sim'));
	return {
		catalog,
		plan,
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
