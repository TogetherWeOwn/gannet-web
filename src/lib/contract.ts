// The web boundary for @gannet/contract, the decoders and client gannet-core generates. The package
// decodes every response from its text, amount range included; this file adds only seat parsing and formatting.
import type { Amount, Receipt } from '@gannet/contract';

export {
	ApiError,
	ContractError,
	createClient,
	parseCatalog,
	parseError,
	parseQuote,
	parseReceipt,
	parseReceipts,
	version
} from '@gannet/contract';
export type * from '@gannet/contract';

// A seat count from a form field, without rounding: digits only, and exact as a JavaScript number.
export function seatsFrom(text: string | null): number | null {
	if (text === null || !/^[1-9]\d{0,15}$/.test(text)) return null;
	const seats = Number(text);
	return Number.isSafeInteger(seats) ? seats : null;
}

// Formatting only: the digits Rust sent, thousands grouped, padding zeros trimmed down to cents.
export function usd(amount: Amount): string {
	const [whole, fraction] = amount.replace(/^0+(?=\d)/, '').split('.');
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
