import { error } from '@sveltejs/kit';
import { catalog, receipt } from '#lib/server/fixtures.ts';

export const load = ({ params }) => {
	const found = receipt(params.id);
	if (found === undefined) error(404, `No receipt with request ID ${params.id}.`);
	if (found.state === 'incompatible') return { id: params.id, receipt: null, incompatible: found.detail };
	const r = found.value;
	return {
		id: params.id,
		receipt: r,
		incompatible: null,
		modelName: catalog.models.find((m) => m.id === r.model_id)?.name ?? r.model_id,
		planName: catalog.plans.find((p) => p.id === r.plan_id)?.name ?? r.plan_id
	};
};
