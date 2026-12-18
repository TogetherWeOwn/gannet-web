// Money range regression matrix, from gannet-core's Rust Amount parser (combined/examples/money.rs):
// at most 9223372.036854775807 with leading zeros allowed, so 0009223372.036854775807 parses and
// 0009223372.036854775808 does not. Only Amount fields carry that limit. The same text in a request
// key or an additive field is just a string and must pass through untouched.
//
// Each case runs against the @gannet/contract decoders and against the site's boundary, which now
// re-exports them unchanged. Every case must pass: the 15 oversized amounts that the 1.1.0 candidate
// accepted and the 6 request and external_reference strings that the old web range scan refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as core from '@gannet/contract';
import { version } from '@gannet/contract';
import { ContractError } from '@gannet/contract';
import * as web from '../src/lib/contract.ts';

const files: Readonly<Record<string, string>> = core.fixtures[version];

type Decoder = 'parseReceipt' | 'parseReceipts' | 'parseCatalog' | 'parseQuote';
type Field = { file: string; path: (string | number)[]; decoder: Decoder; amount: boolean };

const FIELDS: Field[] = [
	{ file: 'fixtures/settled', path: ['balance', 'wallet'], decoder: 'parseReceipt', amount: true },
	{ file: 'fixtures/settled', path: ['lines', 0, 'unit_price'], decoder: 'parseReceipt', amount: true },
	{ file: 'receipts/req-settled', path: [0, 'held', 'monthly'], decoder: 'parseReceipts', amount: true },
	{ file: 'catalog', path: ['models', 0, 'input'], decoder: 'parseCatalog', amount: true },
	{ file: 'quotes/usd100x6', path: ['price'], decoder: 'parseQuote', amount: true },
	{ file: 'fixtures/settled', path: ['request'], decoder: 'parseReceipt', amount: false },
	{ file: 'fixtures/settled', path: ['external_reference'], decoder: 'parseReceipt', amount: false }
];

const MAX = ['9223372.036854775807', '0009223372.036854775807'];
const OVER = ['9223372.036854775808', '0009223372.036854775808', '9999999999999999999999.000000000000'];

const jsonPath = (path: (string | number)[]) =>
	'$' + path.map((k) => (typeof k === 'number' ? `[${k}]` : `.${k}`)).join('');

function mutate(field: Field, value: string): string {
	const doc = JSON.parse(files[`${field.file}.json`]);
	const parent = field.path.slice(0, -1).reduce((o, k) => o[k], doc);
	parent[field.path[field.path.length - 1]] = value;
	return JSON.stringify(doc);
}

const read = (doc: unknown, path: (string | number)[]) => path.reduce((o: any, k) => o[k], doc);

const SUBJECTS = { core, web } as const;
type Subject = keyof typeof SUBJECTS;

for (const subject of Object.keys(SUBJECTS) as Subject[]) {
	const decode = (field: Field, text: string) => SUBJECTS[subject][field.decoder](text);
	for (const field of FIELDS) {
		const where = `${field.file} ${jsonPath(field.path)}`;
		for (const value of MAX) {
			test(`${subject}: ${where} accepts ${value} and keeps it exact`, () => {
				assert.equal(read(decode(field, mutate(field, value)), field.path), value);
			});
		}
		for (const value of OVER) {
			if (field.amount) {
				test(`${subject}: ${where} rejects ${value} at its path`, () => {
					assert.throws(
						() => decode(field, mutate(field, value)),
						(e: unknown) => e instanceof ContractError && e.path === jsonPath(field.path)
					);
				});
			} else {
				test(`${subject}: ${where} accepts the same text ${value} as a plain string`, () => {
					assert.equal(read(decode(field, mutate(field, value)), field.path), value);
				});
			}
		}
	}
}
