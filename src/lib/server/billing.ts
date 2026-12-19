import { openapi } from '@gannet/contract';
import type { Cookies } from '@sveltejs/kit';
import { seatsFrom, type Amount } from '../contract.ts';
import { invoiceKind, invoiceState, type Action, type Purchase } from '../billing.ts';
import {
	createBillingClient, createBillingReader, invalid, parseAmount, parseTier, type BillingBindings
} from './billing-wire.ts';
import { catalog } from './core.ts';

export const plans = (catalog.plans ?? []).map(({ id, seat_price, monthly_credit }) => ({ id, seat_price, monthly_credit }));
const pattern = new RegExp((openapi.components.schemas.Amount as { pattern: string }).pattern);

const money = (value: unknown) => parseAmount(value, pattern);
const tier = (value: unknown) => parseTier(value, catalog);
export const readBilling = createBillingReader(catalog, pattern, invoiceKind, invoiceState);

const declined = 'Billing declined this change. Check your current plan and amounts before you try again.';
// The account writer and the seat pool answer with these codes before they record anything.
const refusals = {
	no_capacity: 'No seats are available. Wait for capacity before starting a new checkout.',
	resolve_holds: 'Resolve open holds and pending payments before you change plans.',
	membership_floor: 'Keep enough seats for all active members.',
	reload_cap: 'Set a monthly cap that covers at least one reload.',
	billing_conflict: 'The quote or account changed. Refresh billing and request a new quote.',
	reconcile_first: 'A payment is pending. Check its invoice before making another change.',
	review_required: 'Contact billing support to review the balance before making this change.',
	invalid_billing_request: declined,
	amount_overflow: declined
};

export async function refusal(response: Response): Promise<{ message: string; recorded: 'no' | 'unknown' }> {
	const body: unknown = await response.json().catch(() => null);
	const code = body && typeof body === 'object' && 'error' in body ? body.error : null;
	return typeof code === 'string' && Object.hasOwn(refusals, code)
		? { message: refusals[code as keyof typeof refusals], recorded: 'no' }
		: { message: declined, recorded: 'unknown' };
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
				expected_offset: money(field(form, 'expected_offset')),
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

type Checkout = Extract<Action, { op: 'checkout' }>;

// A checkout with no clear answer, kept in the owner's browser. It can only be sent again
// with the same reference, amounts and revision, so Core records it at most once.
export function uncertain(cookies: Cookies, account: string, by: string) {
	const name = 'gannet_checkout_' + encodeURIComponent(account);
	const options = { path: '/account/billing', httpOnly: true, sameSite: 'lax' } as const;
	function read(): { action: Checkout; revision: number } | null {
		try {
			const form = new FormData();
			for (const [field, value] of new URLSearchParams(cookies.get(name))) form.append(field, value);
			const action = command(form, account, by);
			return action.op === 'checkout' ? { action, revision: revision(form) } : null;
		} catch {
			return null;
		}
	}
	return {
		read,
		keep({ purchase, ...action }: Checkout, revision: number) {
			const fields = Object.entries({ account, by, revision, ...purchase, ...action });
			cookies.set(name, new URLSearchParams(fields.map(([field, value]) => [field, String(value)])).toString(), options);
		},
		forget(key: string) {
			if (read()?.action.key === key) cookies.delete(name, options);
		}
	};
}

export function transport({ platform, locals, url }: { platform?: unknown; locals: App.Locals; url: URL }) {
	if (typeof __GANNET_TEST_IDENTITY__ === 'boolean' && __GANNET_TEST_IDENTITY__) {
		const example = url.searchParams.get('billing');
		const world = locals.access?.account.id;
		if (!example || !world) return null;
		return async (account: string, _by: string, action: Action, expected?: number) =>
			(await import('./test/billing.ts')).example(world, account, example, action, expected);
	}
	const env = (locals as { integration?: BillingBindings }).integration ?? (platform as { env?: BillingBindings } | undefined)?.env;
	if (!env || (!env.GANNET_BILLING && !env.GANNET_BILLING_KEY)) return null;
	return createBillingClient(env, locals.access?.session);
}
