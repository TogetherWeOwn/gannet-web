// The web boundary for @gannet/contract, the decoders and client gannet-core generates. The package
// decodes every response from its text; this file adds only the amount range check and formatting.
import * as core from '@gannet/contract';
import type { Amount, Catalog, Quote, Receipt, Receipts } from '@gannet/contract';

export { ApiError, ContractError, version } from '@gannet/contract';
export type * from '@gannet/contract';

const AMOUNT = /^0*(\d+)\.(\d{12})$/;
const MAX_WHOLE = '9223372';
const MAX_FRACTION = '036854775807';

function aboveMax(whole: string, fraction: string): boolean {
	if (whole.length !== MAX_WHOLE.length) return whole.length > MAX_WHOLE.length;
	return whole === MAX_WHOLE ? fraction > MAX_FRACTION : whole > MAX_WHOLE;
}

function rangeError(path: string): core.ContractError {
	const error = Object.create(core.ContractError.prototype) as core.ContractError;
	Object.assign(error, { name: 'ContractError', path, expected: 'an amount at most 9223372.036854775807' });
	error.message = `${path}: expected ${error.expected}`;
	return error;
}

// The contract documents 9223372.036854775807 as the largest amount, but the 1.1.0 decoders accept more.
function inRange<T>(value: T, path = '$'): T {
	if (typeof value === 'string') {
		const m = AMOUNT.exec(value);
		if (m && aboveMax(m[1], m[2])) throw rangeError(path);
	} else if (Array.isArray(value)) {
		value.forEach((v, i) => inRange(v, `${path}[${i}]`));
	} else if (typeof value === 'object' && value !== null) {
		for (const [k, v] of Object.entries(value)) inRange(v, `${path}.${k}`);
	}
	return value;
}

export const parseCatalog = (text: string): Catalog => inRange(core.parseCatalog(text));
export const parseQuote = (text: string): Quote => inRange(core.parseQuote(text));
export const parseReceipt = (text: string): Receipt => inRange(core.parseReceipt(text));
export const parseReceipts = (text: string): Receipts => inRange(core.parseReceipts(text));
export const parseError = core.parseError;

export function createClient(options: core.ClientOptions): core.Client {
	const client = core.createClient(options);
	return {
		getCatalog: async () => inRange(await client.getCatalog()),
		getQuote: async (tier, seats) => inRange(await client.getQuote(tier, seats)),
		listReceipts: async (request) => inRange(await client.listReceipts(request))
	};
}

// A seat count from a form field, without rounding: digits only, and exact as a JavaScript number.
export function seatsFrom(text: string | null): number | null {
	if (text === null || !/^[1-9]\d{0,15}$/.test(text)) return null;
	const seats = Number(text);
	return Number.isSafeInteger(seats) ? seats : null;
}

// Formatting only: the digits Rust sent, thousands grouped, trailing zeros trimmed down to cents.
export function usd(amount: Amount): string {
	const [whole, fraction] = amount.split('.');
	return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction.replace(/0+$/, '').padEnd(2, '0')}`;
}

export type Headline = { readonly label: string; readonly amount: Amount };

export function headline(r: Receipt): Headline {
	switch (r.status) {
		case 'settled':
			return { label: 'Charged', amount: r.charged.total };
		case 'held':
			return { label: 'Held', amount: r.held.total };
		case 'pending':
			return { label: 'Held while usage is reconciled', amount: r.disputed.total };
		case 'released':
			return { label: 'Released', amount: r.released.total };
		case 'denied':
			return { label: 'Required', amount: r.required };
		case 'corrected':
			return { label: 'Refunded', amount: r.refunded.total };
	}
}
