// The simulated API. It replays gannet-core's receipt examples and never computes a price.
// M6 replaces it with the real gateway and compares request, cost and balance against the ledger.
import { headline, type ModelPrice, type Receipt } from '../contract.ts';
import { catalog, rawReceipt, receipt, receipts } from './core.ts';

export const SIM_KEY = 'gnt_sim_public_placeholder';

// Capacity is web-owned simulation data until gannet-core publishes supply. Pilot models simulate
// available capacity, and every other model simulates supply that is not qualified.
export const SCENARIOS = ['default', 'slow', 'no-capacity', 'failure'] as const;
export type Scenario = (typeof SCENARIOS)[number];
export type Supply = 'available' | 'none' | 'unverified';
export type CapacityCheck = { readonly state: 'checked'; readonly supply: Supply } | { readonly state: 'failure' };

export const scenarioFrom = (value: string | null): Scenario => SCENARIOS.find((s) => s === value) ?? 'default';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const simulatedSupply = (model: ModelPrice): Supply => (model.status === 'pilot' ? 'available' : 'unverified');

export async function checkCapacity(scenario: Scenario, model: ModelPrice): Promise<CapacityCheck> {
	switch (scenario) {
		case 'default':
			return { state: 'checked', supply: simulatedSupply(model) };
		case 'slow':
			await wait(1500);
			return { state: 'checked', supply: simulatedSupply(model) };
		case 'no-capacity':
			return { state: 'checked', supply: 'none' };
		case 'failure':
			await wait(300);
			return { state: 'failure' };
	}
}

// One call per Rust example, so every receipt state has a command that produces it.
export type SimCall = {
	readonly request: string;
	readonly status: Receipt['status'];
	readonly method: 'GET' | 'POST';
	readonly path: string;
	readonly simulate?: string;
	readonly body?: Record<string, unknown>;
};

export function simCall(r: Receipt): SimCall {
	const simulate = r.status === 'settled' ? undefined : r.status;
	if (r.status === 'corrected') {
		return { request: r.request, status: r.status, method: 'GET', path: `/sim/v1/receipts/${r.request}` };
	}
	if (r.item.kind === 'machine') {
		return { request: r.request, status: r.status, method: 'POST', path: '/sim/v1/machines', simulate, body: { size: r.item.size } };
	}
	return {
		request: r.request,
		status: r.status,
		method: 'POST',
		path: '/sim/v1/chat/completions',
		simulate,
		body: { model: r.item.model, messages: [{ role: 'user', content: 'Say hello' }] }
	};
}

export const simCalls = (): SimCall[] => receipts().map(simCall);

export function curl(origin: string, call: Omit<SimCall, 'request' | 'status'>): string {
	const lines = [`curl -sS ${call.method === 'GET' ? '' : '-X POST '}${origin}${call.path}`, `-H 'Authorization: Bearer ${SIM_KEY}'`];
	if (call.simulate) lines.push(`-H 'Gannet-Simulate: ${call.simulate}'`);
	if (call.body) lines.push(`-H 'Content-Type: application/json'`, `-d '${JSON.stringify(call.body)}'`);
	return lines.join(' \\\n  ');
}

type SimResponse = { status: number; body: Record<string, unknown> };

const error = (status: number, type: string, message: string): SimResponse => ({
	status,
	body: { error: { type, message }, gannet: { synthetic: true } }
});

const HTTP_STATUS: Record<Receipt['status'], number> = {
	settled: 200,
	held: 202,
	pending: 202,
	released: 503,
	denied: 402,
	corrected: 200
};

function respond(request: string, origin: string): SimResponse {
	const found = receipt(request);
	if (found === undefined) return error(404, 'receipt_not_found', `No receipt for request ${request}.`);
	if (found.state === 'incompatible') return error(502, 'incompatible_receipt', found.detail);
	const r = found.value;
	const head = headline(r);
	const failure =
		r.status === 'denied'
			? { type: r.reason, message: 'Not enough spendable credit for this request. Nothing was charged.' }
			: r.status === 'released'
				? { type: r.reason, message: 'The machine was not started. The hold was released and nothing was charged.' }
				: undefined;
	return {
		status: HTTP_STATUS[r.status],
		body: {
			id: r.request,
			...(r.status === 'settled' && r.item.kind === 'model'
				? {
						object: 'chat.completion',
						model: r.item.model,
						choices: [{ index: 0, message: { role: 'assistant', content: 'Synthetic reply. No model was called.' }, finish_reason: 'stop' }]
					}
				: {}),
			...(failure ? { error: failure } : {}),
			gannet: {
				synthetic: true,
				receipt: {
					request: r.request,
					status: r.status,
					url: `${origin}/receipts/${r.request}`,
					label: head.label,
					amount: head.amount,
					balance: r.balance
				}
			}
		}
	};
}

const authorized = (authorization: string | null) => authorization === `Bearer ${SIM_KEY}`;
const unauthorized = () => error(401, 'invalid_api_key', 'Unknown or revoked key. Nothing was charged.');

// Without a Gannet-Simulate header the reply is the settled example, or the only state Rust has an example for.
function replay(match: (r: Receipt) => boolean, simulate: string | null, what: string, origin: string): SimResponse {
	const candidates = receipts().filter(match);
	const outcome = simulate ?? (candidates.find((c) => c.status === 'settled') ?? candidates[0])?.status ?? 'settled';
	const r = candidates.find((c) => c.status === outcome);
	if (r) return respond(r.request, origin);
	const known = candidates.map((c) => c.status).join(', ') || 'none';
	return error(400, 'no_simulation_example', `gannet-core has no ${outcome} example for ${what}. Examples: ${known}.`);
}

export async function simulateChat(authorization: string | null, simulate: string | null, body: unknown, origin: string) {
	if (!authorized(authorization)) return unauthorized();
	if (simulate === 'failure') {
		return error(503, 'service_unavailable', 'Simulated service failure. No hold was taken and nothing was charged.');
	}
	const id = (body as { model?: unknown } | null)?.model;
	const model = catalog.models.find((m) => m.id === id);
	if (!model) return error(404, 'model_not_found', `No model with ID ${String(id)}.`);
	const capacity = await checkCapacity(simulate === 'no-capacity' ? 'no-capacity' : 'default', model);
	if (capacity.state === 'checked' && capacity.supply === 'none') {
		return error(503, 'no_capacity', `${model.name} has no capacity right now. No hold was taken and nothing was charged.`);
	}
	if (capacity.state === 'checked' && capacity.supply === 'unverified') {
		return error(503, 'model_not_qualified', `${model.name} has no qualified supply yet. No hold was taken.`);
	}
	return replay((r) => r.item.kind === 'model' && r.item.model === model.id && r.status !== 'corrected', simulate, model.id, origin);
}

export function simulateMachine(authorization: string | null, simulate: string | null, body: unknown, origin: string) {
	if (!authorized(authorization)) return unauthorized();
	const size = (body as { size?: unknown } | null)?.size;
	const machine = catalog.machines.find((m) => m.size === size);
	if (!machine) return error(404, 'size_not_found', `No machine size ${String(size)}.`);
	return replay((r) => r.item.kind === 'machine' && r.item.size === machine.size, simulate, `${machine.size} machines`, origin);
}

export function simulateReceipt(authorization: string | null, request: string): SimResponse {
	if (!authorized(authorization)) return unauthorized();
	const value = rawReceipt(request);
	if (value === undefined) return error(404, 'receipt_not_found', `No receipt for request ${request}.`);
	return { status: 200, body: value as Record<string, unknown> };
}
