import { error } from '@sveltejs/kit';
import { api, settle } from '#lib/server/api.ts';

export const load = async (event) => {
	const { request } = event.params;
	const client = api(event);
	const history = await settle(client.listReceipts(request));
	if (history.state === 'refused' && history.code === 'unknown_request') error(404, `No receipt for request ${request}.`);
	const catalog = await client.getCatalog();
	return { request, history, models: catalog.models.map((m) => ({ id: m.id, name: m.name })) };
};
