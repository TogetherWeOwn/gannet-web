import { api, settle } from '#lib/server/api.ts';

// `?sim=contract-1.0.0` reads the previous catalog, to show the page still works without plans or bursts.
export const load = async (event) => {
	const simulate = event.url.searchParams.get('sim') === 'contract-1.0.0' ? 'contract-1.0.0' : undefined;
	return { simulate, catalog: await settle(api(event, { simulate }).getCatalog()) };
};
