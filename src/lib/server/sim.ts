// Simulated chat endpoint for M3. It replays fixture receipts and never computes a price.
// M6 replaces it with the real gateway and compares request ID, cost and balance.
import { capacity, catalog, receipt } from './fixtures.ts';

export const SIM_KEY = 'gnt_sim_public_placeholder';

const OUTCOMES = ['final', 'pending', 'denied', 'no-capacity', 'failure'] as const;
type Outcome = (typeof OUTCOMES)[number];

const FIXTURE_RECEIPTS: Record<string, Partial<Record<Outcome, string>>> = {
	'deepseek-v4.1-flash-1214': {
		final: 'req_sim_ds_final',
		pending: 'req_sim_ds_pending',
		denied: 'req_sim_ds_denied_limit',
		'no-capacity': 'req_sim_ds_denied_capacity'
	},
	'qwen3.8-27b': { final: 'req_sim_qwen_final' }
};

type SimResponse = { status: number; body: Record<string, unknown> };

const error = (status: number, type: string, message: string, extra: Record<string, unknown> = {}): SimResponse => ({
	status,
	body: { error: { type, message, ...extra }, gannet: { synthetic: true } }
});

export async function simulate(
	authorization: string | null,
	simulateHeader: string | null,
	body: unknown,
	origin: string
): Promise<SimResponse> {
	if (authorization !== `Bearer ${SIM_KEY}`) {
		return error(401, 'invalid_api_key', 'Unknown or revoked key. Nothing was charged.');
	}
	const modelId = (body as { model?: unknown } | null)?.model;
	const model = catalog.models.find((m) => m.id === modelId);
	if (!model) return error(404, 'model_not_found', `No model with ID ${String(modelId)}.`);

	const outcome = OUTCOMES.find((o) => o === simulateHeader) ?? 'final';
	if (outcome === 'failure') {
		return error(503, 'service_unavailable', 'Simulated service failure. No hold was taken and nothing was charged.');
	}

	const cap = await capacity('default');
	const state = cap.state === 'ok' ? cap.value.models.find((c) => c.model_id === model.id)?.base : undefined;
	if (state === 'unverified') {
		return error(503, 'model_not_qualified', `${model.name} has no qualified supply yet. No hold was taken.`);
	}
	const id = FIXTURE_RECEIPTS[model.id]?.[outcome];
	const found = id === undefined ? undefined : receipt(id);
	if (found === undefined && (outcome === 'no-capacity' || state === 'none')) {
		return error(503, 'no_capacity', `${model.name} has no capacity right now. Nothing was charged.`);
	}
	if (found === undefined) {
		return error(400, 'no_simulation_fixture', `The simulation has no ${outcome} fixture for ${model.name}.`);
	}
	if (found.state === 'incompatible') return error(502, 'incompatible_receipt', found.detail);

	const r = found.value;
	const link = { status: r.status, url: `${origin}/receipts/${r.request_id}` };
	if (r.status !== 'final') {
		return {
			status: r.status === 'pending' ? 202 : r.cause === 'own_limit' ? 429 : 503,
			body: {
				id: r.request_id,
				error: r.status === 'denied' ? { type: r.cause, message: r.reason, retry_at: r.retry_at } : undefined,
				gannet: { synthetic: true, receipt: link }
			}
		};
	}
	return {
		status: 200,
		body: {
			id: r.request_id,
			object: 'chat.completion',
			model: model.id,
			choices: [
				{ index: 0, message: { role: 'assistant', content: 'Synthetic reply. No model was called.' }, finish_reason: 'stop' }
			],
			usage: { prompt_tokens: r.usage.input_tokens, completion_tokens: r.usage.output_tokens },
			gannet: { synthetic: true, receipt: { ...link, total: r.total.display } }
		}
	};
}
