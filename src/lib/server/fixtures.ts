// The only data source until gannet-core publishes the M1 contract. Every response passes the
// same parser a real response will, so an incompatible fixture shows up as a typed state.
import catalogJson from '../../../fixtures/v0/catalog.json';
import capacityJson from '../../../fixtures/v0/capacity.json';
import capacityNoneJson from '../../../fixtures/v0/capacity-none.json';
import {
	ContractError,
	parseCapacity,
	parseCatalog,
	parseReceipt,
	type Capacity,
	type Catalog,
	type Receipt
} from '../contract.ts';

export type Loaded<T> = { readonly state: 'ok'; readonly value: T } | { readonly state: 'incompatible'; readonly detail: string };

function admit<T>(parse: (v: unknown) => T, raw: unknown): Loaded<T> {
	try {
		return { state: 'ok', value: parse(raw) };
	} catch (e) {
		if (e instanceof ContractError) return { state: 'incompatible', detail: e.message };
		throw e;
	}
}

// The catalog is the site's own build input, so an incompatible catalog fails the request loudly.
export const catalog: Catalog = parseCatalog(catalogJson);

export const SCENARIOS = ['default', 'slow', 'no-capacity', 'failure'] as const;
export type Scenario = (typeof SCENARIOS)[number];

export function scenarioFrom(value: string | null): Scenario {
	return SCENARIOS.find((s) => s === value) ?? 'default';
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function capacity(scenario: Scenario): Promise<Loaded<Capacity>> {
	switch (scenario) {
		case 'default':
			return admit(parseCapacity, capacityJson);
		case 'slow':
			await wait(1500);
			return admit(parseCapacity, capacityJson);
		case 'no-capacity':
			return admit(parseCapacity, capacityNoneJson);
		case 'failure':
			await wait(300);
			throw new Error('Simulated service failure: the capacity service did not answer.');
	}
}

const receiptFiles = import.meta.glob<unknown>(['../../../fixtures/v0/receipts/*.json', '../../../fixtures/incompatible/*.json'], {
	eager: true,
	import: 'default'
});

const receiptsById = new Map<string, unknown>(
	Object.values(receiptFiles).map((raw) => [(raw as { request_id: string }).request_id, raw])
);

export const receiptIds = [...receiptsById.keys()];

export function receipt(id: string): Loaded<Receipt> | undefined {
	const raw = receiptsById.get(id);
	return raw === undefined ? undefined : admit(parseReceipt, raw);
}
