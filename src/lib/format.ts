import type { CapacityState, ModelStatus } from './contract.ts';

export const count = (n: number): string => n.toLocaleString('en-US');

const utc = new Intl.DateTimeFormat('en-GB', {
	timeZone: 'UTC',
	day: 'numeric',
	month: 'short',
	year: 'numeric',
	hour: '2-digit',
	minute: '2-digit'
});
export const time = (iso: string): string => `${utc.format(new Date(iso))} UTC`;

export const MODEL_STATUS: Record<ModelStatus, string> = {
	pilot: 'Pilot',
	pilot_after_version_check: 'Pilot after version check',
	conditional: 'Conditional',
	find_cheaper_supply: 'Price under review',
	suitable_workloads_only: 'Suitable workloads only',
	hold_general_offer: 'On hold'
};

export const CAPACITY: Record<CapacityState, string> = {
	available: 'Capacity available',
	none: 'No capacity',
	unverified: 'Capacity not yet qualified'
};
