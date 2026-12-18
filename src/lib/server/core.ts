// gannet-core contract v1 outputs, vendored byte for byte at the pinned commit. Until M1 serves them
// over the API they are the only producer, and each one passes the parser a live response will.
import catalogJson from '../../../contract/gannet-core-v1/catalog.json' with { type: 'json' };
import pin from '../../../contract/gannet-core-v1.pin.json' with { type: 'json' };
import { ContractError, parseCatalog, parseReceipt, type Catalog, type Receipt } from '../contract.ts';

export const source = { repository: pin.repository, commit: pin.commit } as const;

// The catalog is the site's build input, so an incompatible catalog fails every request loudly.
export const catalog: Catalog = parseCatalog(catalogJson);

const examples = Object.values(
	import.meta.glob<unknown>('../../../contract/gannet-core-v1/fixtures/*.json', { eager: true, import: 'default' })
);

// The one synthetic negative: Rust's settled example without `charged.total`. The receipt page must refuse it.
const settled = examples.find((r) => (r as { request: string }).request === 'req-settled');
const incompatible = structuredClone(settled) as { request: string; event: string; charged: { total?: string } };
incompatible.request = incompatible.event = 'req-incompatible';
delete incompatible.charged.total;

const raw = new Map<string, unknown>(
	[...examples, incompatible].map((r) => [(r as { request: string }).request, r])
);

export const requests = [...raw.keys()];

export type Loaded<T> = { readonly state: 'ok'; readonly value: T } | { readonly state: 'incompatible'; readonly detail: string };

function admit(value: unknown): Loaded<Receipt> {
	try {
		return { state: 'ok', value: parseReceipt(value) };
	} catch (e) {
		if (e instanceof ContractError) return { state: 'incompatible', detail: e.message };
		throw e;
	}
}

export const rawReceipt = (request: string): unknown => raw.get(request);

export function receipt(request: string): Loaded<Receipt> | undefined {
	const value = raw.get(request);
	return value === undefined ? undefined : admit(value);
}

export const receipts = (): Receipt[] =>
	requests.flatMap((r) => {
		const found = receipt(r);
		return found?.state === 'ok' ? [found.value] : [];
	});
