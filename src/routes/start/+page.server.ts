import { capacity, catalog, scenarioFrom } from '#lib/server/fixtures.ts';
import { SIM_KEY } from '#lib/server/sim.ts';

export const load = ({ url }) => {
	const plan = catalog.plans.find((p) => p.id === url.searchParams.get('plan')) ?? catalog.plans[0];
	const model = catalog.models.find((m) => m.id === url.searchParams.get('model')) ?? catalog.models[0];
	const scenario = scenarioFrom(url.searchParams.get('sim'));
	return {
		catalog,
		plan,
		model,
		scenario,
		origin: url.origin,
		simKey: SIM_KEY,
		capacity: capacity(scenario)
	};
};
