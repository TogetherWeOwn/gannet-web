import { openapi } from '@gannet/contract';
import { seatsFrom, type Amount, type TierId } from '../contract.ts';
import { invoiceKind, invoiceState, type Action, type Purchase } from '../billing.ts';
import { catalog } from './core.ts';

export const plans = (catalog.plans ?? []).map(({ id, seat_price, monthly_credit }) => ({ id, seat_price, monthly_credit }));
const pattern = new RegExp((openapi.components.schemas.Amount as { pattern: string }).pattern);

function invalid(): never {
	throw new Error('Invalid billing data');
}

function money(value: unknown): Amount {
	return typeof value === 'string' && pattern.test(value) ? value : invalid();
}

function tier(value: unknown): TierId {
	return plans.find((p) => p.id === value)?.id ?? invalid();
}

function count(value: unknown): number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : invalid();
}

function timestamp(value: unknown): number {
	const ms = count(value);
	return count(new Date(ms).getTime());
}

function flag(value: unknown): boolean {
	return typeof value === 'boolean' ? value : invalid();
}

function label<T extends object>(labels: T, value: unknown): keyof T {
	if (typeof value !== 'string' || !Object.hasOwn(labels, value)) invalid();
	return value as keyof T;
}

function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
	return value as Record<string, unknown>;
}

// The private owner route is separate from the published receipt contract. Return only owner fields.
export function readBilling(value: unknown, account: string, action: Action) {
	const v = record(value);
	if (v.contract !== 'gannet.billing.v1' || v.price_version !== catalog.price_version || v.account !== account) invalid();
	const r = record(v.reload);
	const q = v.quote === null ? null : record(v.quote);
	if ((action.op === 'quote') !== (q !== null) || !Array.isArray(v.invoices)) invalid();
	const seen = new Set<string>();
	const invoices = v.invoices.map((item: unknown) => {
		const i = record(item);
		if (typeof i.key !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(i.key) || seen.has(i.key)) invalid();
		seen.add(i.key);
		return {
			key: i.key, kind: label(invoiceKind, i.kind), state: label(invoiceState, i.state),
			due: money(i.due), grant: money(i.grant), refund: money(i.refund), settled: flag(i.settled)
		};
	});
	return {
		account, revision: count(record(v.stock).revision), as_of_ms: timestamp(v.as_of_ms), price_version: v.price_version,
		monthly: money(v.monthly), wallet: money(v.wallet), held: money(v.held),
		tier: v.tier === null ? null : tier(v.tier), seats: count(v.seats), members: count(v.members),
		renew_at_ms: v.renew_at_ms === null ? null : timestamp(v.renew_at_ms),
		cancel_at_end: flag(v.cancel_at_end), downgrade: v.downgrade === null ? null : tier(v.downgrade),
		burst_enabled: flag(v.burst_enabled), review: flag(v.review),
		invoice_credit: money(v.invoice_credit), liability: money(v.liability),
		reload: {
			amount: money(r.amount), cap: money(r.cap), spent: money(r.spent),
			declines: count(r.declines), enabled: flag(r.enabled), pending: flag(r.pending)
		},
		quote: q && {
			bill: money(q.bill), offset: money(q.offset), due: money(q.due),
			grant: money(q.grant), reclaim: money(q.reclaim)
		},
		invoices
	};
}

export async function refusal(response: Response): Promise<string> {
	const body: unknown = await response.json().catch(() => null);
	const code = body && typeof body === 'object' && 'error' in body ? body.error : null;
	switch (code) {
		case 'no_capacity': return 'No seats are available. Wait for capacity before starting a new checkout.';
		case 'resolve_holds': return 'Resolve open holds and pending payments before you change plans.';
		case 'membership_floor': return 'Keep enough seats for all active members.';
		case 'reload_cap': return 'Set a monthly cap that covers at least one reload.';
		case 'billing_conflict': return 'The quote or account changed. Refresh billing and request a new quote.';
		case 'reconcile_first': return 'A payment is pending. Check its invoice before making another change.';
		case 'review_required': return 'Contact billing support to review the balance before making this change.';
		default: return 'Billing declined this change. Check your current plan and amounts before you try again.';
	}
}

function field(form: FormData, name: string): string {
	const values = form.getAll(name);
	return values.length === 1 && typeof values[0] === 'string' ? values[0] : invalid();
}

// Preserve the entered digits. Rust decides whether the amount and purchase are allowed.
function dollars(form: FormData, name: string): Amount {
	const text = field(form, name);
	if (!/^(0|[1-9]\d{0,6})(\.\d{1,2})?$/.test(text)) invalid();
	const [whole, fraction = ''] = text.split('.');
	return money(whole + '.' + fraction.padEnd(12, '0'));
}

function purchase(form: FormData, confirmed = false): Purchase {
	const kind = field(form, 'kind');
	const seats = () => seatsFrom(field(form, 'seats')) ?? invalid();
	switch (kind) {
		case 'subscribe': return { kind, tier: tier(field(form, 'tier')), seats: seats() };
		case 'add_seats':
		case 'remove_seats': return { kind, seats: seats() };
		case 'upgrade': return { kind, tier: tier(field(form, 'tier')) };
		case 'topup': return { kind, amount: confirmed ? money(field(form, 'amount')) : dollars(form, 'amount') };
		default: return invalid();
	}
}

export function revision(form: FormData): number {
	const value = field(form, 'revision');
	// Revisions have the same exact whole-number bounds as seats, with zero for a fresh account.
	return value === '0' ? 0 : seatsFrom(value) ?? invalid();
}

export function command(form: FormData, account: string, by: string): Action {
	if (field(form, 'account') !== account || field(form, 'by') !== by) invalid();
	const op = field(form, 'op');
	if (op === 'quote') return { op, purchase: purchase(form) };
	const key = field(form, 'key');
	if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(key)) invalid();
	switch (op) {
		case 'checkout':
			return {
				op, key, purchase: purchase(form, true),
				expected_due: money(field(form, 'expected_due')),
				expected_grant: money(field(form, 'expected_grant')),
				expected_reclaim: money(field(form, 'expected_reclaim'))
			};
		case 'cancel':
		case 'disable': return { op, key };
		case 'downgrade': return { op, key, tier: tier(field(form, 'tier')) };
		case 'configure': return { op, key, amount: dollars(form, 'amount'), cap: dollars(form, 'cap') };
		default: return invalid();
	}
}

type Binding = { fetch(request: Request): Promise<Response> };
type Bindings = { GANNET_BILLING?: Binding; GANNET_BILLING_KEY?: string; GANNET_ACCESS?: string };

const hex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');

// Read the grant from the same private ticket that established the active session.
// Rust checks its generation again inside the owner transaction after any pool round trip.
async function generationFor(directory: string, session: string, account: string, by: string) {
	const [ticket, selected] = session.split('.');
	if (!/^[a-f0-9]{64}$/.test(ticket) || selected !== account) invalid();
	const digest = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ticket)));
	const entry = record(record(JSON.parse(directory))[digest]);
	if (entry.user !== by || timestamp(entry.expires) <= Date.now() || !Array.isArray(entry.accounts)) invalid();
	const grants = entry.accounts.map(record).filter(g => g.id === account);
	const generation = grants[0]?.generation;
	if (grants.length !== 1 || typeof generation !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(generation)) invalid();
	return generation;
}

async function signedRequest(account: string, by: string, generation: string, action: Action, secret: string, expected_revision?: number): Promise<Request> {
	const encoder = new TextEncoder();
	const raw = encoder.encode(secret);
	if (raw.length < 32) invalid();
	const body = JSON.stringify({ by, generation, action, expected_revision });
	const path = '/system/billing/owner';
	const at = String(Date.now());
	const nonce = crypto.randomUUID();
	const digest = hex(await crypto.subtle.digest('SHA-256', encoder.encode(body)));
	const message = ['gannet-system-v1', 'POST', path, account, at, nonce, digest].join('\n');
	const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const signature = hex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
	return new Request('https://billing.internal' + path, {
		method: 'POST', body, redirect: 'manual',
		headers: {
			'content-type': 'application/json', 'x-gannet-account': account, 'x-gannet-time': at,
			'x-gannet-nonce': nonce, 'x-gannet-signature': signature
		}
	});
}

export function transport({ platform, locals, url }: { platform?: unknown; locals: App.Locals; url: URL }) {
	if (typeof __GANNET_TEST_IDENTITY__ === 'boolean' && __GANNET_TEST_IDENTITY__) {
		const example = url.searchParams.get('billing');
		const world = locals.access?.account.id;
		if (!example || !world) return null;
		return async (account: string, _by: string, action: Action, expected?: number) =>
			(await import('./test/billing.ts')).example(world, account, example, action, expected);
	}
	const env = (locals as { integration?: Bindings }).integration ?? (platform as { env?: Bindings } | undefined)?.env;
	const { GANNET_BILLING: service, GANNET_BILLING_KEY: key, GANNET_ACCESS: directory } = env ?? {};
	if (!service && !key) return null;
	return async (account: string, by: string, action: Action, expected?: number) => {
		if (!service || !key || !directory || !locals.access) invalid();
		const generation = await generationFor(directory, locals.access.session, account, by);
		return service.fetch(await signedRequest(account, by, generation, action, key, expected));
	};
}
