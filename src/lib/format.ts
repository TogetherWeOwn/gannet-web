// Labels and number formatting. Money is formatted by `usd` in contract.ts from Rust's strings, never here.
import type { Factor, Feature, Item, MachineSize, Meter, ModelStatus, Receipt, Tier } from './contract.ts';

export const count = (n: number): string => n.toLocaleString('en-US');

const utc = new Intl.DateTimeFormat('en-GB', {
	timeZone: 'UTC',
	day: 'numeric',
	month: 'short',
	year: 'numeric',
	hour: '2-digit',
	minute: '2-digit'
});
export const time = (ms: number): string => `${utc.format(new Date(ms))} UTC`;

// 1.0.0 tiers carry no ID, so that catalog's plans are known by their whole-dollar seat price.
export const tierKey = (t: Tier): string => t.seat_price.split('.')[0];

// A Rust multiplier string such as "1.25", shown as sent.
export const factor = (f: Factor): string => `×${f}`;

export const FEATURE: Record<Feature, string> = {
	large_machines: 'Large machines',
	named_snapshots: 'Named snapshots',
	extra_large_machines: 'Extra large machines',
	event_notifications: 'Event notifications',
	usage_export: 'Usage export',
	network_controls: 'Network controls',
	scoped_credentials: 'Scoped credentials',
	priority_support: 'Priority support'
};

export const MODEL_STATUS: Record<ModelStatus, string> = {
	pilot: 'Pilot',
	pilot_after_version_check: 'Pilot after version check',
	conditional: 'Conditional',
	find_cheaper_supply: 'Price under review',
	only_for_suitable_workloads: 'Suitable workloads only',
	hold_general_offer: 'On hold'
};

export const MACHINE_SIZE: Record<MachineSize, string> = {
	small: 'Small',
	default: 'Default',
	large: 'Large',
	extra_large: 'Extra large'
};

export const METER: Record<Meter, string> = {
	input_tokens: 'New input tokens',
	output_tokens: 'Output tokens',
	cached_tokens: 'Cached input tokens',
	machine_seconds: 'Machine seconds'
};

export const STATUS: Record<Receipt['status'], string> = {
	held: 'Held',
	pending: 'Pending',
	settled: 'Settled',
	released: 'Released',
	denied: 'Denied',
	corrected: 'Corrected'
};

export const item = (i: Item): string => (i.kind === 'model' ? i.model : `${MACHINE_SIZE[i.size]} machine`);

// Published by neither gannet-core nor the approval, so the site says so instead of filling them in.
export const NOT_PUBLISHED = 'Not published';
export const NOT_QUALIFIED = 'Not qualified';
export const PENDING_FROM_CORE = 'Pending from gannet-core';
