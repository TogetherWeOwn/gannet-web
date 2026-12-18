// The simulated gannet-core API serves the exact texts that ship inside @gannet/contract. Until M1 serves
// the real API, the site reaches them through the generated client, as it will reach the real one.
import { fixtures } from '@gannet/contract';
import { parseCatalog, parseReceipts, type Receipt } from '../contract.ts';

export const CONTRACTS = ['1.1.0', '1.0.0'] as const;
export type ContractVersion = (typeof CONTRACTS)[number];

const files: Readonly<Record<string, string>> = fixtures['1.1.0'];

export const catalogText = (v: ContractVersion): string => fixtures[v]['catalog.json'];

// Decoded once for the simulation's own lookups of models and machine sizes.
export const catalog = parseCatalog(catalogText('1.1.0'));

const names = (dir: string) =>
	Object.keys(files)
		.filter((k) => k.startsWith(`${dir}/`))
		.map((k) => k.slice(dir.length + 1, -'.json'.length));

// One synthetic negative: Rust's own damaged history whose second receipt has an unsafe sequence.
const DAMAGED = 'req-damaged';
export const requests = [...names('receipts'), DAMAGED];

export const receiptsText = (request: string): string | undefined =>
	request === DAMAGED ? files['damaged/receipts-unsafe-sequence.json'] : files[`receipts/${request}.json`];

export const quoteText = (tier: string, seats: number): string | undefined => files[`quotes/${tier}x${seats}.json`];

export const quoteExamples = names('quotes').map((n) => {
	const [tier, seats] = n.split('x');
	return { tier, seats };
});

export const errorText = {
	unknown_request: files['errors/unknown-request.json'],
	invalid_seats: files['errors/invalid-seats.json']
} as const;

// The latest receipt of every valid history, which is what a request's reply reports.
export const latest = (): Receipt[] =>
	names('receipts').map((request) => {
		const history = parseReceipts(files[`receipts/${request}.json`]);
		return history[history.length - 1];
	});
