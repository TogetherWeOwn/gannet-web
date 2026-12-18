import { error } from '@sveltejs/kit';
import { seatsFrom } from '#lib/contract.ts';
import { api, settle } from '#lib/server/api.ts';
import { checkCapacity, curl, scenarioFrom, SIM_KEY, simCalls } from '#lib/server/sim.ts';

// The original GLM links distinguished the same two routes by supply status.
const legacyModels = new Map([
	['glm-5.3-flash-conditional', 'glm-5.3-flash-fenrirone'],
	['glm-5.3-flash', 'glm-5.3-flash-openscale']
]);

// Catalog, quote and capacity are awaited here, not streamed, so the page is complete without JavaScript.
// During client navigation the layout shows a loading status until this load returns.
export const load = async (event) => {
	const { url } = event;
	const client = api(event);
	const loaded = await settle(client.getCatalog());
	if (loaded.state !== 'ok') error(502, `The price catalog can't be read: ${loaded.detail}`);
	const catalog = loaded.value;
	const plans = catalog.plans ?? [];
	if (!plans.length) error(502, 'The price catalog has no plans.');
	// Older links used the whole-dollar price, with or without the seat_ prefix.
	const requested = url.searchParams.getAll('plan');
	const id = requested[0]?.replace(/^(?:seat_)?([0-9]+)$/, 'usd$1');
	const plan = id === undefined ? plans[0] : plans.find((p) => p.id === id);
	if (!plan || requested.length > 1) error(400, 'Choose exactly one plan from the catalog.');
	const seatsText = url.searchParams.get('seats') ?? '1';
	const seats = seatsFrom(seatsText);
	const models = url.searchParams.getAll('model');
	const modelId = legacyModels.get(models[0]) ?? models[0];
	const model = models.length === 0 ? catalog.models[0] : catalog.models.find((m) => m.id === modelId);
	if (!model || models.length > 1) error(400, 'Choose exactly one model from the catalog.');
	const scenario = scenarioFrom(url.searchParams.get('sim'));
	// `?sim=substitute-quote` asks the simulated core for someone else's quote. The generated client resolves only to
	// the quote for this tier and seat count; its price is gannet-core's and is never recomputed here.
	const quoting = url.searchParams.get('sim') === 'substitute-quote' ? api(event, { simulate: 'substitute' }) : client;
	const quote = seats === null ? null : await settle(quoting.getQuote(plan.id, seats));
	return {
		catalog,
		plan,
		seatsText,
		quote,
		model,
		scenario,
		capacity: await checkCapacity(scenario, model),
		command: curl(
			url.origin,
			{
				method: 'POST',
				path: '/sim/v1/chat/completions',
				simulate: scenario === 'no-capacity' ? 'no-capacity' : undefined,
				body: { model: model.id, messages: [{ role: 'user', content: 'Say hello' }] }
			},
			SIM_KEY
		),
		examples: simCalls().map((c) => ({ request: c.request, status: c.status, command: curl(url.origin, c, SIM_KEY) }))
	};
};
