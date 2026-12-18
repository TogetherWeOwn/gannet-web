// The boundary for gannet-core contract v1. Validation uses the vendored schemas that Rust generates,
// and the types are generated from the same schemas, so this file holds no schema of its own.
import { Validator, type Schema } from '@cfworker/json-schema';
import catalogSchema from '../../contract/gannet-core-v1/catalog.schema.json' with { type: 'json' };
import receiptSchema from '../../contract/gannet-core-v1/receipt.schema.json' with { type: 'json' };
import type { Catalog } from './contract/catalog.gen.ts';
import type { Amount, Receipt } from './contract/receipt.gen.ts';

export type { Catalog, MachineSize, ModelPrice, ModelStatus, Tier } from './contract/catalog.gen.ts';
export type { Amount, Item, Line, Meter, Receipt, Split } from './contract/receipt.gen.ts';

export type ContractFailure = 'version' | 'unsafe_integer' | 'amount_range' | 'schema';

export class ContractError extends Error {
	readonly kind: ContractFailure;
	readonly path: string;
	constructor(kind: ContractFailure, path: string, message: string) {
		super(`${path}: ${message}`);
		this.kind = kind;
		this.path = path;
	}
}

const AMOUNT = /^0*(\d+)\.(\d{12})$/;
const MAX_WHOLE = '9223372';
const MAX_FRACTION = '036854775807';

function aboveMax(whole: string, fraction: string): boolean {
	if (whole.length !== MAX_WHOLE.length) return whole.length > MAX_WHOLE.length;
	return whole === MAX_WHOLE ? fraction > MAX_FRACTION : whole > MAX_WHOLE;
}

// JSON.parse rounds any integer past 2^53 - 1 to a float that is still an integer but not a safe one,
// so refusing those refuses every integer that may have been rounded. Fractions are left to the schema.
function refuseInexact(value: unknown, path: string): void {
	if (typeof value === 'number') {
		if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
			throw new ContractError('unsafe_integer', path, `${value} is not an exact integer, refused rather than rounded`);
		}
	} else if (typeof value === 'string') {
		const m = AMOUNT.exec(value);
		if (m && aboveMax(m[1], m[2])) throw new ContractError('amount_range', path, 'amount above 9223372.036854775807');
	} else if (Array.isArray(value)) {
		value.forEach((v, i) => refuseInexact(v, `${path}[${i}]`));
	} else if (typeof value === 'object' && value !== null) {
		for (const [k, v] of Object.entries(value)) refuseInexact(v, `${path}.${k}`);
	}
}

const COMPOSITE = new Set(['$ref', 'properties', 'items', 'oneOf', 'anyOf', 'allOf']);

function admitter<T>(schema: unknown, contract: string, label: string): (value: unknown) => T {
	const validator = new Validator(schema as Schema, '2020-12', false);
	return (value) => {
		const found = (value as { contract?: unknown } | null)?.contract;
		if (found !== contract) {
			throw new ContractError('version', `${label}.contract`, `expected ${contract}, got ${JSON.stringify(found)}`);
		}
		refuseInexact(value, label);
		const result = validator.validate(value);
		if (!result.valid) {
			// Report the innermost failed rule: for a status union that is the branch the receipt claims to be.
			const leaf = result.errors
				.filter((e) => !COMPOSITE.has(e.keyword))
				.reduce((a, b) => (b.keywordLocation.length > a.keywordLocation.length ? b : a));
			throw new ContractError('schema', label + leaf.instanceLocation.slice(1).replace(/\/(\d+)(?=\/|$)/g, '[$1]').replaceAll('/', '.'), leaf.error);
		}
		return value as T;
	};
}

export const parseCatalog = admitter<Catalog>(catalogSchema, 'gannet.catalog.v1', 'catalog');
export const parseReceipt = admitter<Receipt>(receiptSchema, 'gannet.receipt.v1', 'receipt');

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
