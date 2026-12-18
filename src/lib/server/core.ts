// The simulated gannet-core API serves the exact texts that ship inside @gannet/contract. Until M6 serves the real
// API, the site reaches them through the generated client, as it will reach the real one.
import { fixtures, version } from '@gannet/contract';
import { parseCatalog, parseReceipts, type Receipt, type Receipts } from '../contract.ts';
import { KEY_ACCOUNT, KEY_SIM_KEY, keyHistories } from './test/keys.ts';

export const CONTRACTS = [version, '1.0.0'] as const;
export type ContractVersion = (typeof CONTRACTS)[number];

const files: Readonly<Record<string, string>> = fixtures[version];
const TEST_BUILD = typeof __GANNET_TEST_IDENTITY__ === 'boolean' && __GANNET_TEST_IDENTITY__;

export const catalogText = (v: ContractVersion): string => fixtures[v]['catalog.json'];

// Decoded once for the simulation's own lookups of models and machine sizes.
export const catalog = parseCatalog(catalogText(version));

const names = (dir: string) =>
	Object.keys(files)
		.filter((k) => k.startsWith(`${dir}/`))
		.map((k) => k.slice(dir.length + 1, -'.json'.length));

// One stored history: whose it is and which request it answers, as its receipts say. A file name is never an
// identity: Rust stores "." as receipts/dot.json.
type History = { readonly account: string; readonly request: string; readonly text: string; readonly receipts: Receipts };

function decode(text: string): History {
	const receipts = parseReceipts(text);
	const { account, request } = receipts[0];
	if (receipts.some((r) => r.account !== account || r.request !== request)) throw new Error('a stored history mixes requests');
	return { account, request, text, receipts };
}

const rust = names('receipts')
	.map((name) => decode(files[`receipts/${name}.json`]))
	.sort((a, b) => a.receipts[0].sequence - b.receipts[0].sequence);
const synthetic = TEST_BUILD ? Object.values(keyHistories(files['receipts/req-settled.json'])).map(decode) : [];

// gannet-core's ledger: each account's own requests. Two accounts may hold the same key; one account never holds
// it twice.
const ledgers = new Map<string, Map<string, History>>();
for (const h of [...rust, ...synthetic]) {
	const own = ledgers.get(h.account) ?? new Map<string, History>();
	if (own.has(h.request)) throw new Error(`two stored histories for ${h.account} ${JSON.stringify(h.request)}`);
	ledgers.set(h.account, own.set(h.request, h));
}

// The account Rust's examples belong to: the one first use reads when nobody is signed in.
export const FIRST_USE = rust[0].account;
if (rust.some((h) => h.account !== FIRST_USE)) throw new Error("Rust's examples span more than one account");

const historyOf = (account: string, request: string): History | undefined => ledgers.get(account)?.get(request);
export const requestsOf = (account: string): string[] => [...(ledgers.get(account)?.keys() ?? [])];

// What the simulated core's ledger holds for one account's request: every event in sequence order. The contract has
// no per-account listing yet (M1, M6), so this trusted index stands in for the one the real core will publish.
export type Manifest = { readonly events: readonly { readonly sequence: number; readonly event: string }[] };

export function manifestOf(account: string, request: string): Manifest | undefined {
	const h = historyOf(account, request);
	return h && { events: h.receipts.map(({ sequence, event }) => ({ sequence, event })) };
}

// Simulated API keys. Each reads exactly one account, as a gannet-core credential will.
export const SIM_KEY = 'gnt_sim_public_placeholder';
const KEY_OF = new Map<string, string>([[FIRST_USE, SIM_KEY], ...(TEST_BUILD ? [[KEY_ACCOUNT, KEY_SIM_KEY] as const] : [])]);
export const simKeyOf = (account: string): string | undefined => KEY_OF.get(account);
export const accountOfKey = (authorization: string | null): string | undefined =>
	[...KEY_OF].find(([, key]) => authorization === `Bearer ${key}`)?.[0];

// Rust's damaged history: an unsafe sequence in a reply for one of its own requests. It can't be decoded, so its
// identity is read from the raw JSON, and it is served only as a damaged reply for that account and request.
const UNSAFE_TEXT = files['damaged/receipts-unsafe-sequence.json'];
const UNSAFE: { readonly account: string; readonly request: string } = JSON.parse(UNSAFE_TEXT)[0];

// `Gannet-Simulate` scenarios for a receipts reply, as `<kind>:<request>` or `fail-all`. Each alters only the named
// request of the account the key reads, the way a broken or substituted reply would arrive. `zero` is a genuine
// all-zero balance, not a failure.
type Json = Record<string, any>;
const ALTER = {
	damage: (h: Json[]) => (h.at(-1)!.charged ? delete h.at(-1)!.charged.total : delete h.at(-1)!.balance.spendable),
	missing: (h: Json[]) => delete h.at(-1)!.balance,
	zero: (h: Json[]) => Object.keys(h.at(-1)!.balance).forEach((k) => (h.at(-1)!.balance[k] = '0.000000000000')),
	empty: (h: Json[]) => h.splice(0),
	truncate: (h: Json[]) => h.pop(),
	duplicate: (h: Json[]) => h.push(structuredClone(h.at(-1)!)),
	reorder: (h: Json[]) => h.reverse(),
	substitute: (h: Json[], other: Json[]) => h.splice(0, h.length, ...other),
	mix: (h: Json[], other: Json[]) => h.push(...other),
	rename: (h: Json[]) => (h.at(-1)!.event = 'evt-not-in-ledger'),
	'foreign-first': (h: Json[]) => (h[0].account = 'acct_unrelated_example'),
	'foreign-last': (h: Json[]) => (h.at(-1)!.account = 'acct_unrelated_example'),
	'wrong-settle': (h: Json[]) => (h.find((r) => r.status === 'settled')!.event = 'evt_other_example'),
	foreign: (h: Json[]) => h.forEach((r) => (r.account = 'acct_other'))
} as const;

export type ReceiptFault =
	| { readonly kind: 'refuse' | 'unsafe' | keyof typeof ALTER; readonly request: string }
	| { readonly kind: 'fail-all' };

// A scenario that applies to this account: one of its own requests, or every request.
export function receiptFault(value: string | null, account: string): ReceiptFault | undefined {
	if (value === 'fail-all') return { kind: 'fail-all' };
	// Split at the first colon only: a request key may itself hold one.
	const colon = value?.indexOf(':') ?? -1;
	if (value === null || colon < 0) return undefined;
	const kind = value.slice(0, colon);
	const request = value.slice(colon + 1);
	const history = historyOf(account, request);
	if (!history) return undefined;
	if (kind === 'wrong-settle' && !history.receipts.some((r) => r.status === 'corrected')) return undefined;
	if (kind === 'unsafe') return account === UNSAFE.account && request === UNSAFE.request ? { kind, request } : undefined;
	if (kind === 'refuse' || Object.hasOwn(ALTER, kind)) return { kind: kind as 'refuse' | keyof typeof ALTER, request };
	return undefined;
}

export const errorText = {
	unknown_request: files['errors/unknown-request.json'],
	invalid_seats: files['errors/invalid-seats.json']
} as const;

export function receiptsReply(account: string, request: string, fault: ReceiptFault | undefined): { status: number; body: string } {
	const h = historyOf(account, request);
	if (!h) return { status: 404, body: errorText.unknown_request };
	if (fault?.kind === 'fail-all') return { status: 200, body: '[{}]' };
	if (fault?.request !== request) return { status: 200, body: h.text };
	if (fault.kind === 'refuse') return { status: 404, body: errorText.unknown_request };
	if (fault.kind === 'unsafe') return { status: 200, body: UNSAFE_TEXT };
	const history: Json[] = JSON.parse(h.text);
	// Another of this account's own histories, for a reply that substitutes or mixes one in.
	const other: Json[] = JSON.parse(historyOf(account, requestsOf(account).find((r) => r !== request)!)!.text);
	ALTER[fault.kind](history, other);
	return { status: 200, body: JSON.stringify(history) };
}

export const quoteText = (tier: string, seats: number): string | undefined => files[`quotes/${tier}x${seats}.json`];

export const quoteExamples = names('quotes').map((n) => {
	const [tier, seats] = n.split('x');
	return { tier, seats };
});

// `Gannet-Simulate: substitute` on a quote: Rust's example for another tier and seat count, the way a substituted
// reply would arrive.
export const substituteQuoteText = (tier: string, seats: number): string => {
	const other = quoteExamples.find((q) => q.tier !== tier && q.seats !== `${seats}`)!;
	return files[`quotes/${other.tier}x${other.seats}.json`];
};

// The latest receipt of each of Rust's histories, in ledger order: what a request's reply reports.
export const latest = (): Receipt[] => rust.map((h) => h.receipts[h.receipts.length - 1]);
