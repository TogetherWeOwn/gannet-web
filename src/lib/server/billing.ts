import { openapi } from '@gannet/contract';
import type { Cookies } from '@sveltejs/kit';
import { seatsFrom, type Amount } from '../contract.ts';
import { invoiceKind, invoiceState, named, type Action, type Attempt, type Order, type Purchase } from '../billing.ts';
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

type Jar = Pick<Cookies, 'get' | 'set' | 'delete'> & Partial<Pick<Cookies, 'getAll'>>;
const encode = (text: string) => new TextEncoder().encode(text);
const hex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');

// What the owner ticked: a short hash of the checkout that had the box, and one of an order that the page named there. A tick speaks for that
// checkout alone, so it counts only while the account has the order of that checkout, and only for orders of the same kind. The page then
// names the newer order instead. An answer never adds a tick: its headers arrive before its page, and a browser loads pages that nobody opens.
// Losing this cookie, or a late answer that writes an older list over it, only makes the page name more orders. Earlier builds kept orders
// here without a checkout. They hashed another text, so those count for nothing.
export async function chosen(cookies: Jar, account: string, by: string) {
	const name = 'gannet_orders_' + encodeURIComponent(account), size = 10, most = 170;
	const text = cookies.get(name) ?? '';
	let ticks: string[] = /^([0-9a-f]{20})*$/.test(text) ? text.match(/.{20}/g) ?? [] : [];
	const mark = async (order: string) => hex(await crypto.subtle.digest('SHA-256', encode('beside\n' + by + '\n' + order))).slice(0, size);
	return {
		async add(checkout: string, orders: string[]) {
			const own = await mark(checkout), marks = await Promise.all(orders.slice(-most).map(mark));
			ticks = [...new Set([...ticks, ...marks.map((order) => own + order)])].slice(-most);
			cookies.set(name, ticks.join(''), { path: '/account/billing', httpOnly: true, sameSite: 'lax', maxAge: 400 * 86400 });
		},
		// The orders that an owner should see before this purchase: each one that waits for payment, and each one of the same kind
		// without a newer one that the owner ticked beside it. A top-up of another amount is no such newer one for a top-up of this
		// amount. So the last order of the kind and the last top-up of this amount are always here. Either may be the very purchase
		// that the owner is trying to make. Core never reduces a top-up, so the amount due of its order is its amount.
		// Core still takes a late payment for a declined top-up, and for no other declined order.
		// Without a purchase, the orders that wait for payment. The scheduler makes renewals and reloads.
		async beside({ invoices }: Billing, purchase?: Purchase): Promise<Order[]> {
			const orders = invoices.filter(({ kind, state }) => kind !== 'renew' && kind !== 'reload' && state !== 'refunded' && (state !== 'failed' || kind === 'topup'))
				.map(({ key, kind, state, due }): Order => ({ key, kind, state, due }));
			const repeated = ({ kind, due }: Order) => purchase?.kind === 'topup' && kind === 'topup' && sameAmount(due, purchase.amount);
			const ticked = new Map(await Promise.all(orders.map(async (order) => [await mark(order.key), order] as const)));
			const waiting: Order[] = [], made: Order[] = [];
			for (const order of orders) {
				const own = await mark(named(order));
				const fresh = !ticks.some((tick) => {
					const newer = tick.endsWith(own) && ticked.get(tick.slice(0, size));
					return newer && newer.kind === order.kind && (repeated(newer) || !repeated(order));
				});
				if (order.state === 'pending' ? fresh || purchase : fresh && order.kind === purchase?.kind) (order.state === 'pending' ? waiting : made).push(order);
			}
			return [...waiting, ...made];
		}
	};
}

// A checkout with no clear answer, as this request found it in the owner's browser. `proven` says that a selling build sent it, and `asked`
// that this build first named every order beside it. Earlier builds left some out, also those that wrote `asked=yes`. `sent` has the stops
// that were sent at its revision and not refused, `at` is when the checkout was last sent, and `names` are the cookies that hold it.
export type Saved = { attempt: Attempt; proven: false | 'sent' | 'asked'; sent: Stop['op'][]; at: string; names: string[] };

// Checkouts with no clear answer, kept in the owner's browser. Each can only be sent again with the same reference, amounts
// and revision, so Core records it at most once. Tabs overlap, and their answers can arrive in any order. So an answer never
// writes over a cookie: it saves under a name that nothing else uses, and removes only the names that its own request carried.
// Then the browser ends up with the same checkouts in every order.
// An earlier build kept one checkout, under the plain name. It is read like the others and goes the same way. A caller that
// cannot list its cookies has only that name.
// The owner can write any cookie, so a checkout that the selling build sent carries a proof. It is made with the key that signs
// requests to Core, over text that no such request can have. An earlier build made none, and ignores it.
export async function uncertain(cookies: Jar, account: string, by: string, secret?: string) {
	const plain = 'gannet_checkout_' + encodeURIComponent(account), result = 'gannet_settled_' + encodeURIComponent(account) + '+';
	const options = { path: '/account/billing', httpOnly: true, sameSite: 'lax' } as const;
	const key = secret ? await crypto.subtle.importKey('raw', encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']) : null;
	const signed = (text: string) => encode('gannet-web-checkout-v1\n' + text);
	async function proves(text: string) {
		const [, body, proof] = /^(.*)&proof=([\w-]{43})$/s.exec(text) ?? [];
		if (!key || !proof) return false;
		const bytes = Uint8Array.from(atob(proof.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
		return crypto.subtle.verify('HMAC', key, bytes, signed(body));
	}
	function parse(fields: URLSearchParams): Pick<Saved, 'attempt' | 'sent'> | null {
		try {
			const form = new FormData();
			for (const [field, value] of fields) form.append(field, value);
			const action = command(form, account, by);
			const sent = fields.getAll('stop').filter((op) => op === 'cancel' || op === 'disable');
			return action.op === 'checkout' ? { attempt: { action, revision: revision(form) }, sent } : null;
		} catch {
			return null;
		}
	}
	// The latest first. Core takes one command for each revision, so only checkouts of the last revision can still be taken.
	const open: Saved[] = [], settled = new Map<string, boolean>(), now = Date.now();
	let unreadable = false;
	for (const { name, value = '' } of cookies.getAll?.() ?? [{ name: plain, value: cookies.get(plain) }]) {
		if (name.startsWith(result)) {
			const said = new URLSearchParams(value);
			if (said.get('by') === by) settled.set(name.slice(result.length), said.get('recorded') === 'yes');
		}
		// `encodeURIComponent` leaves no plus sign, so this never matches the cookie of another account.
		if (name !== plain && !name.startsWith(plain + '+')) continue;
		const fields = new URLSearchParams(value), found = parse(fields);
		if (!found) {
			// It is kept, because another build may be able to read it. A checkout of another owner is none of this one's business.
			if (cookies.getAll || value) unreadable ||= !fields.get('by') || fields.get('by') === by;
			continue;
		}
		const [at] = name.slice(plain.length + 1).split('-', 1), proven = await proves(value) && (fields.get('asked') === 'all' ? 'asked' : 'sent');
		const same = open.find(({ attempt: { action, revision } }) => repeats(found.attempt, action, revision));
		if (!same) open.push({ ...found, proven, at, names: [name] });
		else Object.assign(same, {
			proven: proven === 'asked' ? proven : same.proven || proven, sent: [...new Set([...same.sent, ...found.sent])], at: same.at > at ? same.at : at, names: [...same.names, name]
		});
	}
	open.sort((a, b) => b.attempt.revision - a.attempt.revision || b.at.localeCompare(a.at));

	function forget({ names }: Pick<Saved, 'names'>) {
		for (const name of names) cookies.delete(name, options);
	}
	async function save({ attempt: { action: { purchase, ...action }, revision }, proven, sent, at, names }: Saved) {
		const fields = Object.entries({ account, by, revision, ...purchase, ...action }).map(([field, value]) => [field, String(value)]);
		const text = new URLSearchParams([...fields, ...(proven === 'asked' ? [['asked', 'all']] : []), ...sent.map((op) => ['stop', op])]).toString();
		const proof = proven && key && btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, signed(text)))));
		forget({ names });
		cookies.set(cookies.getAll ? `${plain}+${at}-${crypto.randomUUID()}` : plain,
			proof ? text + '&proof=' + proof.replaceAll('+', '-').replaceAll('/', '_').replace('=', '') : text, options);
	}
	return {
		open, unreadable, forget,
		// Only a checkout that was just sent. The paused build sends none that has no proof yet.
		async keep(attempt: Attempt) {
			const same = open.find((o) => repeats(o.attempt, attempt.action, attempt.revision));
			await save({ sent: [], names: [], ...same, proven: 'asked', attempt, at: String(now) });
		},
		async stop(op: Stop['op'], revision: number) {
			for (const o of open) if (o.attempt.revision === revision && !o.sent.includes(op)) await save({ ...o, sent: [...o.sent, op] });
		},
		// A reading said what became of this checkout. That stays in the browser until the owner sends a form from a page that shows it,
		// because any reading can be one that nobody sees.
		settle({ attempt: { action: { key } }, names }: Saved, recorded: boolean) {
			forget({ names });
			settled.set(key, recorded);
			cookies.set(result + key, new URLSearchParams({ by, recorded: recorded ? 'yes' : 'no' }).toString(), options);
		},
		seen(key: string) {
			if (settled.delete(key)) cookies.delete(result + key, options);
		},
		// A purchase that was made matters more to the owner than one that was not.
		news() {
			const all = [...settled].map(([key, recorded]) => ({ key, recorded }));
			return all.find(({ recorded }) => recorded) ?? all[0] ?? null;
		},
		// Overlapping answers can leave the same checkout under several names.
		async merge(o: Saved) {
			if (o.names.length > 1) await save(o);
		}
	};
}

// `npm run build:paused` sells nothing new. It replaces a selling build without losing the checkouts that build left open.
export const paused = typeof __GANNET_PURCHASES_PAUSED__ === 'boolean' && __GANNET_PURCHASES_PAUSED__;

type Source = { platform?: unknown; locals: App.Locals };
const bindings = ({ platform, locals }: Source) =>
	(locals as { integration?: BillingBindings }).integration ?? (platform as { env?: BillingBindings } | undefined)?.env;
const examples = typeof __GANNET_TEST_IDENTITY__ === 'boolean' && __GANNET_TEST_IDENTITY__;
export const secret = (event: Source) => bindings(event)?.GANNET_BILLING_KEY ?? (examples ? 'fictional' : undefined);

export function transport(event: Source & { url: URL }) {
	const { locals, url } = event;
	if (examples) {
		const example = url.searchParams.get('billing');
		const world = locals.access?.account.id;
		if (!example || !world) return null;
		return async (account: string, _by: string, action: Action, expected?: number) =>
			(await import('./test/billing.ts')).example(world, account, example, action, expected);
	}
	const env = bindings(event);
	if (!env || (!env.GANNET_BILLING && !env.GANNET_BILLING_KEY)) return null;
	return createBillingClient(env, locals.access?.session);
}
