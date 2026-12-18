// Wire types for the first-use surfaces and the parser that admits them.
// Rust owns every amount: the site renders `display` and never does arithmetic on money.
// Until gannet-core publishes the M1 contract, the only producer is the synthetic fixtures.

export const CONTRACT_MAJOR = 'gannet.first-use/v0';

export type Money = { readonly exact: string; readonly display: string };

export type Envelope = { readonly contract: string; readonly synthetic: boolean };

export type StartWindow = { readonly minute: number; readonly hour: number; readonly day: number };

export type MachineSize = 'small' | 'default' | 'large' | 'extra_large';

export type Plan = {
	readonly id: string;
	readonly name: string;
	readonly seat_price: Money;
	readonly monthly_credit: Money;
	readonly bonus: string;
	readonly limits: {
		readonly calls_per_minute: number;
		readonly tokens_per_minute: number;
		readonly streams: number;
		readonly running_machines: number;
		readonly saved_slots: number;
		readonly starts: StartWindow;
	};
	readonly ceilings: {
		readonly calls_per_minute: number;
		readonly tokens_per_minute: number;
		readonly starts: StartWindow;
	};
	readonly machines: readonly MachineSize[];
	readonly unlocks: readonly string[];
	readonly supply: { readonly state: 'qualified' | 'unqualified'; readonly note: string };
};

export const MODEL_STATUSES = [
	'pilot',
	'pilot_after_version_check',
	'conditional',
	'find_cheaper_supply',
	'suitable_workloads_only',
	'hold_general_offer'
] as const;
export type ModelStatus = (typeof MODEL_STATUSES)[number];

export type Model = {
	readonly id: string;
	readonly name: string;
	readonly status: ModelStatus;
	readonly status_note: string;
	readonly per_million_tokens: { readonly input: Money; readonly output: Money; readonly cache_read: Money };
	readonly standard_workload: Money;
};

export type BurstBand = {
	readonly ratio: string;
	readonly ai_price: string | null;
	readonly extra_start_fee: Money | null;
	readonly note: string;
};

export type Machine = {
	readonly size: MachineSize;
	readonly name: string;
	readonly cpu_ram: string;
	readonly per_hour: Money;
	readonly from_plan: string;
};

export type Catalog = Envelope & {
	readonly price_version: string;
	readonly plans: readonly Plan[];
	readonly models: readonly Model[];
	readonly burst: {
		readonly default: 'off' | 'on';
		readonly requires: readonly string[];
		readonly bands: readonly BurstBand[];
		readonly note: string;
	};
	readonly machines: readonly Machine[];
	readonly extra_snapshot_per_day: Money;
};

export const CAPACITY_STATES = ['available', 'none', 'unverified'] as const;
export type CapacityState = (typeof CAPACITY_STATES)[number];

export type ModelCapacity = {
	readonly model_id: string;
	readonly base: CapacityState;
	readonly burst_spare: boolean;
	readonly retry_at: string | null;
	readonly note: string;
};

export type Capacity = Envelope & {
	readonly observed_at: string;
	readonly models: readonly ModelCapacity[];
};

export type Balance = { readonly monthly: Money; readonly wallet: Money };

type ReceiptBase = Envelope & {
	readonly request_id: string;
	readonly created_at: string;
	readonly account_id: string;
	readonly plan_id: string;
	readonly model_id: string;
	readonly price_version: string;
	readonly balance_after: Balance;
};

export type FinalReceipt = ReceiptBase & {
	readonly status: 'final';
	readonly usage: {
		readonly input_tokens: number;
		readonly cached_input_tokens: number;
		readonly output_tokens: number;
	};
	readonly lines: readonly { readonly label: string; readonly amount: Money }[];
	readonly burst_band: string;
	readonly funded_by: readonly { readonly source: 'monthly' | 'wallet'; readonly amount: Money }[];
	readonly total: Money;
};

export type PendingReceipt = ReceiptBase & {
	readonly status: 'pending';
	readonly pending_amount: Money;
	readonly reason: string;
	readonly remedy: string;
};

export type DeniedReceipt = ReceiptBase & {
	readonly status: 'denied';
	readonly cause: 'own_limit' | 'no_capacity';
	readonly reason: string;
	readonly charged: Money;
	readonly retry_at: string;
	readonly remedy: string;
};

export type Receipt = FinalReceipt | PendingReceipt | DeniedReceipt;

export class ContractError extends Error {
	readonly path: string;
	constructor(path: string, expected: string) {
		super(`${path}: expected ${expected}`);
		this.path = path;
	}
}

type Json = unknown;
type Fields = Record<string, Json>;

function obj(v: Json, path: string): Fields {
	if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ContractError(path, 'object');
	return v as Fields;
}
function str(o: Fields, k: string, path: string): string {
	const v = o[k];
	if (typeof v !== 'string' || v === '') throw new ContractError(`${path}.${k}`, 'non-empty string');
	return v;
}
function count(o: Fields, k: string, path: string): number {
	const v = o[k];
	if (!Number.isSafeInteger(v) || (v as number) < 0) throw new ContractError(`${path}.${k}`, 'non-negative integer');
	return v as number;
}
function bool(o: Fields, k: string, path: string): boolean {
	const v = o[k];
	if (typeof v !== 'boolean') throw new ContractError(`${path}.${k}`, 'boolean');
	return v;
}
function oneOf<T extends string>(o: Fields, k: string, allowed: readonly T[], path: string): T {
	const v = o[k];
	if (!allowed.includes(v as T)) throw new ContractError(`${path}.${k}`, allowed.join(' | '));
	return v as T;
}
function list<T>(o: Fields, k: string, path: string, item: (v: Json, p: string) => T): T[] {
	const v = o[k];
	if (!Array.isArray(v)) throw new ContractError(`${path}.${k}`, 'array');
	return v.map((x, i) => item(x, `${path}.${k}[${i}]`));
}
function nullable<T>(o: Fields, k: string, path: string, read: (o: Fields, k: string, p: string) => T): T | null {
	return o[k] === null ? null : read(o, k, path);
}

const EXACT_USD = /^\d+(\.\d+)?$/;
function money(o: Fields, k: string, path: string): Money {
	const m = obj(o[k], `${path}.${k}`);
	const exact = str(m, 'exact', `${path}.${k}`);
	if (!EXACT_USD.test(exact)) throw new ContractError(`${path}.${k}.exact`, 'decimal string');
	return { exact, display: str(m, 'display', `${path}.${k}`) };
}
function startWindow(o: Fields, k: string, path: string): StartWindow {
	const w = obj(o[k], `${path}.${k}`);
	const p = `${path}.${k}`;
	return { minute: count(w, 'minute', p), hour: count(w, 'hour', p), day: count(w, 'day', p) };
}

function envelope(v: Json, path: string): Fields & Envelope {
	const o = obj(v, path);
	const contract = str(o, 'contract', path);
	if (contract !== CONTRACT_MAJOR && !contract.startsWith(`${CONTRACT_MAJOR}.`)) {
		throw new ContractError(`${path}.contract`, CONTRACT_MAJOR);
	}
	return { ...o, contract, synthetic: bool(o, 'synthetic', path) };
}

const MACHINE_SIZES: readonly MachineSize[] = ['small', 'default', 'large', 'extra_large'];

function plan(v: Json, path: string): Plan {
	const o = obj(v, path);
	const l = obj(o.limits, `${path}.limits`);
	const c = obj(o.ceilings, `${path}.ceilings`);
	const s = obj(o.supply, `${path}.supply`);
	const lp = `${path}.limits`;
	const cp = `${path}.ceilings`;
	return {
		id: str(o, 'id', path),
		name: str(o, 'name', path),
		seat_price: money(o, 'seat_price', path),
		monthly_credit: money(o, 'monthly_credit', path),
		bonus: str(o, 'bonus', path),
		limits: {
			calls_per_minute: count(l, 'calls_per_minute', lp),
			tokens_per_minute: count(l, 'tokens_per_minute', lp),
			streams: count(l, 'streams', lp),
			running_machines: count(l, 'running_machines', lp),
			saved_slots: count(l, 'saved_slots', lp),
			starts: startWindow(l, 'starts', lp)
		},
		ceilings: {
			calls_per_minute: count(c, 'calls_per_minute', cp),
			tokens_per_minute: count(c, 'tokens_per_minute', cp),
			starts: startWindow(c, 'starts', cp)
		},
		machines: list(o, 'machines', path, (x, p) => {
			if (!MACHINE_SIZES.includes(x as MachineSize)) throw new ContractError(p, MACHINE_SIZES.join(' | '));
			return x as MachineSize;
		}),
		unlocks: list(o, 'unlocks', path, (x, p) => str({ x }, 'x', p)),
		supply: {
			state: oneOf(s, 'state', ['qualified', 'unqualified'], `${path}.supply`),
			note: str(s, 'note', `${path}.supply`)
		}
	};
}

function model(v: Json, path: string): Model {
	const o = obj(v, path);
	const p = obj(o.per_million_tokens, `${path}.per_million_tokens`);
	const pp = `${path}.per_million_tokens`;
	return {
		id: str(o, 'id', path),
		name: str(o, 'name', path),
		status: oneOf(o, 'status', MODEL_STATUSES, path),
		status_note: str(o, 'status_note', path),
		per_million_tokens: {
			input: money(p, 'input', pp),
			output: money(p, 'output', pp),
			cache_read: money(p, 'cache_read', pp)
		},
		standard_workload: money(o, 'standard_workload', path)
	};
}

export function parseCatalog(v: Json): Catalog {
	const o = envelope(v, 'catalog');
	const b = obj(o.burst, 'catalog.burst');
	return {
		contract: o.contract,
		synthetic: o.synthetic,
		price_version: str(o, 'price_version', 'catalog'),
		plans: list(o, 'plans', 'catalog', plan),
		models: list(o, 'models', 'catalog', model),
		burst: {
			default: oneOf(b, 'default', ['off', 'on'], 'catalog.burst'),
			requires: list(b, 'requires', 'catalog.burst', (x, p) => str({ x }, 'x', p)),
			bands: list(b, 'bands', 'catalog.burst', (x, p) => {
				const band = obj(x, p);
				return {
					ratio: str(band, 'ratio', p),
					ai_price: nullable(band, 'ai_price', p, str),
					extra_start_fee: nullable(band, 'extra_start_fee', p, money),
					note: str(band, 'note', p)
				};
			}),
			note: str(b, 'note', 'catalog.burst')
		},
		machines: list(o, 'machines', 'catalog', (x, p) => {
			const m = obj(x, p);
			return {
				size: oneOf(m, 'size', MACHINE_SIZES, p),
				name: str(m, 'name', p),
				cpu_ram: str(m, 'cpu_ram', p),
				per_hour: money(m, 'per_hour', p),
				from_plan: str(m, 'from_plan', p)
			};
		}),
		extra_snapshot_per_day: money(o, 'extra_snapshot_per_day', 'catalog')
	};
}

export function parseCapacity(v: Json): Capacity {
	const o = envelope(v, 'capacity');
	return {
		contract: o.contract,
		synthetic: o.synthetic,
		observed_at: str(o, 'observed_at', 'capacity'),
		models: list(o, 'models', 'capacity', (x, p) => {
			const m = obj(x, p);
			return {
				model_id: str(m, 'model_id', p),
				base: oneOf(m, 'base', CAPACITY_STATES, p),
				burst_spare: bool(m, 'burst_spare', p),
				retry_at: nullable(m, 'retry_at', p, str),
				note: str(m, 'note', p)
			};
		})
	};
}

function balance(o: Fields, k: string, path: string): Balance {
	const b = obj(o[k], `${path}.${k}`);
	return { monthly: money(b, 'monthly', `${path}.${k}`), wallet: money(b, 'wallet', `${path}.${k}`) };
}

export function parseReceipt(v: Json): Receipt {
	const o = envelope(v, 'receipt');
	const p = 'receipt';
	const base = {
		contract: o.contract,
		synthetic: o.synthetic,
		request_id: str(o, 'request_id', p),
		created_at: str(o, 'created_at', p),
		account_id: str(o, 'account_id', p),
		plan_id: str(o, 'plan_id', p),
		model_id: str(o, 'model_id', p),
		price_version: str(o, 'price_version', p),
		balance_after: balance(o, 'balance_after', p)
	};
	const status = oneOf(o, 'status', ['final', 'pending', 'denied'], p);
	switch (status) {
		case 'final': {
			const u = obj(o.usage, `${p}.usage`);
			return {
				...base,
				status,
				usage: {
					input_tokens: count(u, 'input_tokens', `${p}.usage`),
					cached_input_tokens: count(u, 'cached_input_tokens', `${p}.usage`),
					output_tokens: count(u, 'output_tokens', `${p}.usage`)
				},
				lines: list(o, 'lines', p, (x, lp) => {
					const line = obj(x, lp);
					return { label: str(line, 'label', lp), amount: money(line, 'amount', lp) };
				}),
				burst_band: str(o, 'burst_band', p),
				funded_by: list(o, 'funded_by', p, (x, fp) => {
					const f = obj(x, fp);
					return { source: oneOf(f, 'source', ['monthly', 'wallet'], fp), amount: money(f, 'amount', fp) };
				}),
				total: money(o, 'total', p)
			};
		}
		case 'pending':
			return {
				...base,
				status,
				pending_amount: money(o, 'pending_amount', p),
				reason: str(o, 'reason', p),
				remedy: str(o, 'remedy', p)
			};
		case 'denied':
			return {
				...base,
				status,
				cause: oneOf(o, 'cause', ['own_limit', 'no_capacity'], p),
				reason: str(o, 'reason', p),
				charged: money(o, 'charged', p),
				retry_at: str(o, 'retry_at', p),
				remedy: str(o, 'remedy', p)
			};
	}
}
