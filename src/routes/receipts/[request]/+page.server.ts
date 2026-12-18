import { error } from '@sveltejs/kit';
import { catalog, receipt } from '#lib/server/core.ts';

export const load = ({ params }) => {
	const found = receipt(params.request);
	if (found === undefined) error(404, `No receipt for request ${params.request}.`);
	if (found.state === 'incompatible') return { request: params.request, receipt: null, incompatible: found.detail };
	const r = found.value;
	const model = r.item.kind === 'model' ? r.item.model : undefined;
	return {
		request: params.request,
		receipt: r,
		incompatible: null,
		modelName: catalog.models.find((m) => m.id === model)?.name ?? null
	};
};
