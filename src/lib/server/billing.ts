import { openapi } from '@gannet/contract';
import type { Cookies } from '@sveltejs/kit';
import { seatsFrom, type Amount } from '../contract.ts';
import { invoiceKind, invoiceState, type Action, type Attempt, type Purchase } from '../billing.ts';
import { sameAmount } from '../computer-fee.ts';
import {
	createBillingClient, createBillingReader, invalid, parseAmount, parseTier, type BillingBindings
} from './billing-wire.ts';
import { catalog } from './core.ts';

export const plans = (catalog.plans ?? []).map(({ id, seat_price, monthly_credit }) => ({ id, seat_price, monthly_credit }));
const pattern = new RegExp((openapi.components.schemas.Amount as { pattern: string }).pattern);

const money = (value: unknown) => parseAmount(value, pattern);
const tier = (value: unknown) => parseTier(value, catalog);
export const readBilling = createBillingReader(catalog, pattern, invoiceKind, invoiceState);

// JSON.parse keeps the last of two members and rounds numbers, and Response.json drops a byte order mark.
// Only whitespace between tokens may differ from what Rust writes.
export async function exactJson(response: Response): Promise<unknown> {
	const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await response.arrayBuffer());
	const value: unknown = JSON.parse(text);
	return JSON.stringify(value) === text.replace(/("(?:[^"\\]|\\.)*")|\s+/g, '$1') ? value : invalid();
}

type Billing = ReturnType<typeof readBilling>;
type Stop = Extract<Action, { op: 'cancel' | 'disable' }>;
const stopped = (billing: Billing, op: Stop['op']) => op === 'cancel' ? billing.cancel_at_end : !billing.reload.enabled;

// What one reading of the account says about a checkout. Core takes a checkout only at its own revision and moves on with
// it, lists every invoice, and never changes the kind or the amount due of one. So only a later account can prove it, and
// a reading that does not fit these rules says nothing. `sent` has the stops that were sent at the same revision. Core took
// at most one of all these commands, so the very next account cannot show the checkout and such a stop.
export function verdict(billing: Billing, { action, revision }: Attempt, sent: Stop['op'][] = []): 'recorded' | 'refused' | 'open' | 'unclear' {
	if (billing.revision < revision) return 'unclear';
	const invoice = billing.invoices.find((i) => i.key === action.key);
	if (billing.revision === revision) return invoice ? 'unclear' : 'open';
	if (!invoice) return 'refused';
	if (billing.revision === revision + 1 && sent.some((op) => stopped(billing, op))) return 'unclear';
	return invoice.kind === action.purchase.kind && sameAmount(invoice.due, action.expected_due) ? 'recorded' : 'unclear';
}

// Both sides come from `command`, so the same checkout always gives the same text.
export function repeats(open: Attempt, action: Action, revision?: number): boolean {
	return JSON.stringify(open) === JSON.stringify({ action, revision });
}

// These two buy nothing and only end later charges, so they do not wait for the result of a checkout.
export function stops(action: Action): action is Stop {
	return action.op === 'cancel' || action.op === 'disable';
}

// Core answers an accepted change with the whole account. The change is confirmed only if that account shows it.
// Beside open checkouts it must also be later than the change and fit each of them. If both were sent at one revision,
// Core took only one of them, and a stop that it took leaves no invoice for that checkout.
export function confirms(billing: Billing, action: Action, revision: number, open: Saved[]): boolean {
	const { reload } = billing;
	if (stops(action)) for (const { attempt } of open) {
		const said = verdict(billing, attempt);
		if (billing.revision <= revision || said === 'unclear' || (said === 'recorded' && attempt.revision === revision)) return false;
	}
	switch (action.op) {
		case 'view': return true;
		case 'quote': return billing.quote !== null;
		case 'checkout': return verdict(billing, { action, revision }, open.find((o) => repeats(o.attempt, action, revision))?.sent) === 'recorded';
		case 'cancel':
		case 'disable': return stopped(billing, action.op);
		case 'downgrade': return billing.downgrade === action.tier;
		case 'configure': return reload.enabled && sameAmount(reload.amount, action.amount) && sameAmount(reload.cap, action.cap);
	}
}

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
// What the same codes mean for a stop. It has no quote, and an open checkout is no reason to refuse it.
const unstopped = {
	...refusals,
	billing_conflict: 'The account changed first, so billing did not make this change. Check the account as it is now before you try again.',
	resolve_holds: 'Billing did not cancel the plan, because credit is held for work or a plan invoice awaits payment. Try again after that.'
};

export async function refusal(response: Response, action: Action): Promise<{ message: string; recorded: 'no' | 'unknown' }> {
	const body: unknown = await exactJson(response).catch(() => null);
	const code = body && typeof body === 'object' && 'error' in body ? body.error : null;
	const messages = stops(action) ? unstopped : refusals;
	return typeof code === 'string' && Object.hasOwn(messages, code)
		? { message: messages[code as keyof typeof refusals], recorded: 'no' }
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

// A checkout with no clear answer, as this request found it in the owner's browser. `sent` has the stops that were sent at its
// revision and not refused, `at` is when the checkout was last sent, and `names` are the cookies that hold it.
export type Saved = { attempt: Attempt; sent: Stop['op'][]; at: string; names: string[] };

// Checkouts with no clear answer, kept in the owner's browser. Each can only be sent again with the same reference, amounts
// and revision, so Core records it at most once. Tabs overlap, and their answers can arrive in any order. So an answer never
// writes over a cookie: it saves under a name that nothing else uses, and removes only the names that its own request carried.
// Then the browser ends up with the same checkouts in every order.
// An earlier build kept one checkout, under the plain name. It is read like the others and goes the same way. A caller that
// cannot list its cookies has only that name.
export function uncertain(cookies: Pick<Cookies, 'get' | 'set' | 'delete'> & Partial<Pick<Cookies, 'getAll'>>, account: string, by: string) {
	const plain = 'gannet_checkout_' + encodeURIComponent(account);
	const options = { path: '/account/billing', httpOnly: true, sameSite: 'lax' } as const;
	function parse(text: string | undefined): Pick<Saved, 'attempt' | 'sent'> | null {
		try {
			const fields = new URLSearchParams(text), form = new FormData();
			for (const [field, value] of fields) form.append(field, value);
			const action = command(form, account, by);
			const sent = fields.getAll('stop').filter((op) => op === 'cancel' || op === 'disable');
			return action.op === 'checkout' ? { attempt: { action, revision: revision(form) }, sent } : null;
		} catch {
			return null;
		}
	}
	// The latest first. Core takes one command for each revision, so only checkouts of the last revision can still be taken.
	const open: Saved[] = [], now = Date.now();
	for (const { name, value } of cookies.getAll?.() ?? [{ name: plain, value: cookies.get(plain) }]) {
		// `encodeURIComponent` leaves no plus sign, so this never matches the cookie of another account.
		const found = name === plain || name.startsWith(plain + '+') ? parse(value) : null;
		if (!found) continue;
		const [at] = name.slice(plain.length + 1).split('-', 1);
		const same = open.find(({ attempt: { action, revision } }) => repeats(found.attempt, action, revision));
		if (!same) open.push({ ...found, at, names: [name] });
		else Object.assign(same, { sent: [...new Set([...same.sent, ...found.sent])], at: same.at > at ? same.at : at, names: [...same.names, name] });
	}
	open.sort((a, b) => b.attempt.revision - a.attempt.revision || b.at.localeCompare(a.at));

	function forget({ names }: Pick<Saved, 'names'>) {
		for (const name of names) cookies.delete(name, options);
	}
	function save({ attempt: { action: { purchase, ...action }, revision }, sent, at, names }: Saved) {
		const fields = Object.entries({ account, by, revision, ...purchase, ...action }).map(([field, value]) => [field, String(value)]);
		forget({ names });
		cookies.set(cookies.getAll ? `${plain}+${at}-${crypto.randomUUID()}` : plain,
			new URLSearchParams([...fields, ...sent.map((op) => ['stop', op])]).toString(), options);
	}
	return {
		open, forget,
		keep(attempt: Attempt) {
			const same = open.find((o) => repeats(o.attempt, attempt.action, attempt.revision));
			save({ sent: [], names: [], ...same, attempt, at: String(now) });
		},
		stop(op: Stop['op'], revision: number) {
			for (const o of open) if (o.attempt.revision === revision && !o.sent.includes(op)) save({ ...o, sent: [...o.sent, op] });
		},
		// Overlapping answers can leave the same checkout under several names.
		merge(o: Saved) {
			if (o.names.length > 1) save(o);
		}
	};
}

// `npm run build:paused` sells nothing new. It replaces a selling build without losing the checkouts that build left open.
export const paused = typeof __GANNET_PURCHASES_PAUSED__ === 'boolean' && __GANNET_PURCHASES_PAUSED__;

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
