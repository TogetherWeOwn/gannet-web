// Synthetic accounts for the amount checks. Each account has its own ledger in whole picodollars. The replies that the
// site reads and the rows that its pages must show both come from that ledger. Neither uses the site's code.
import { createHash } from 'node:crypto';
import { fixtures, version } from '@gannet/contract';

type Pico = bigint;
type Split = { monthly: Pico; wallet: Pico };
type Balance = Split & { held: Pico };
type Size = 'small' | 'default' | 'large' | 'extra_large';
type Item = { kind: 'model'; model: string } | { kind: 'machine'; size: Size };
type Meter = 'input_tokens' | 'output_tokens' | 'cached_tokens' | 'machine_seconds';
type Line = { meter: Meter; quantity: number; unit_price: Pico; amount: Pico };
type Fee = { kind: 'start' | 'snapshot_day'; amount: Pico };
type Fact =
	| { status: 'held'; held: Split }
	| { status: 'pending'; disputed: Split }
	| { status: 'settled'; lines: Line[]; fee?: Fee; charged: Split; released: Split }
	| { status: 'released'; reason: 'not_dispatched' | 'reconciled_no_charge'; released: Split }
	| { status: 'denied'; required: Pico; spendable: Pico }
	| { status: 'corrected'; corrects: { event: string; sequence: number }; refunded: Split };
type Entry = Fact & { event: string; sequence: number; at: number; balance: Balance };
type History = { request: string; item: Item; entries: Entry[] };
type RunState = 'running' | 'pending' | 'kept' | 'removed' | 'refused';
type Run = { id: string; size: Size; state: RunState; start: number | null; stop: number | null; expires: number; fee: Pico };
type Snapshot = { id: string; name: string; size: Size; expires: number; paid: boolean };

const DAY = 86_400;
const DOLLAR = 10n ** 12n;
const dollars = (text: string): Pico => {
	const [whole, fraction = ''] = text.split('.');
	return BigInt(whole) * DOLLAR + BigInt(fraction.padEnd(12, '0'));
};

// The approved prices, typed by hand. A wrong catalog must not agree with itself.
export const PLANS = {
	usd20: { price: '20', credit: '20', computers: 1, slots: 0, sizes: ['small', 'default'] },
	usd100: { price: '100', credit: '105', computers: 3, slots: 1, sizes: ['small', 'default', 'large'] },
	usd250: { price: '250', credit: '268', computers: 6, slots: 2, sizes: ['small', 'default', 'large', 'extra_large'] },
	usd500: { price: '500', credit: '545', computers: 10, slots: 4, sizes: ['small', 'default', 'large', 'extra_large'] },
	usd1000: { price: '1000', credit: '1110', computers: 16, slots: 8, sizes: ['small', 'default', 'large', 'extra_large'] },
	usd2000: { price: '2000', credit: '2250', computers: 24, slots: 16, sizes: ['small', 'default', 'large', 'extra_large'] }
} as const satisfies Record<string, { price: string; credit: string; computers: number; slots: number; sizes: readonly Size[] }>;
type PlanId = keyof typeof PLANS;
const HOURLY: Record<Size, string> = { small: '0.05', default: '0.10', large: '0.20', extra_large: '0.40' };
const START_FEES = ['0', '0.12', '0.15', '0.20'];
const SNAPSHOT_DAY = '0.08';
const LARGEST = dollars('9223372.036854775807');

// A row on a page: every amount in it, in order, and text that must be beside them.
export type Row = { amounts: string[]; labels: string[] };
const row = (amounts: Pico | Pico[], ...labels: string[]): Row => ({ amounts: [amounts].flat().map(show), labels });

export function show(amount: Pico): string {
	const [whole, fraction] = [amount / DOLLAR, String(amount % DOLLAR).padStart(12, '0')];
	return `$${whole.toLocaleString('en-US')}.${fraction.slice(0, 2)}${fraction.slice(2).replace(/0+$/, '')}`;
}

// Rust's own example text, with each amount as whole picodollars.
export const readRust = (text: string) =>
	JSON.parse(text, (_, value) => (typeof value === 'string' && /^\d+\.\d{12}$/.test(value) ? dollars(value) : value));

// Rust owns the token prices, so these come from its catalog text.
export const MODELS: { id: string; name: string; input: Pico; output: Pico; cached: Pico }[] = readRust(fixtures[version]['catalog.json']).models;

const SIZE: Record<Size, string> = { small: 'Small', default: 'Default', large: 'Large', extra_large: 'Extra large' };
const METER: Record<Meter, string> = {
	input_tokens: 'New input tokens', output_tokens: 'Output tokens', cached_tokens: 'Cached input tokens', machine_seconds: 'Machine seconds'
};
const total = (s: Split) => s.monthly + s.wallet;
const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);

const LABEL: Record<Entry['status'], string> = {
	held: 'Held', pending: 'Held while usage is reconciled', settled: 'Charged', released: 'Released', denied: 'Required', corrected: 'Refunded'
};

// The two sources of the amount that an event moved. A refused request moved none.
function moved(e: Exclude<Entry, { status: 'denied' }>): Split {
	switch (e.status) {
		case 'held': return e.held;
		case 'pending': return e.disputed;
		case 'settled': return e.charged;
		case 'released': return e.released;
		case 'corrected': return e.refunded;
	}
}
const headline = (e: Entry): [string, Pico] => [LABEL[e.status], e.status === 'denied' ? e.required : total(moved(e))];

function randomFrom(seed: number) {
	return (low: number, high: number): number => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return low + (((t ^ (t >>> 14)) >>> 0) % (high - low + 1));
	};
}

type Options = { wallet: string; seats?: number; role?: 'owner' | 'member'; zeros?: number };

export class Account {
	readonly id: string;
	readonly plan: PlanId;
	readonly histories: History[] = [];
	readonly runs: Run[] = [];
	readonly storage: { id: string; snapshot: string; fee: Pico }[] = [];
	readonly snapshots: Snapshot[] = [];
	readonly role: 'owner' | 'member';
	readonly seats: number;
	nextFee = 0n;
	snapshotFee = 0n;
	#balance: Balance;
	#sequence = 0;
	#now = 1_766_000_000;
	#zeros: number;

	constructor(id: string, plan: PlanId, { wallet, seats = 1, role = 'owner', zeros = 0 }: Options) {
		this.id = id;
		this.plan = plan;
		this.role = role;
		this.seats = seats;
		this.#zeros = zeros;
		const monthly = dollars(PLANS[plan].credit) * BigInt(seats);
		this.#balance = { monthly, wallet: wallet === 'largest' ? LARGEST - monthly : dollars(wallet), held: 0n };
	}

	find(request: string): History {
		return this.histories.find((h) => h.request === request)!;
	}

	#post(history: History, event: string, fact: Fact, change: Balance): void {
		const { monthly, wallet, held } = this.#balance;
		this.#balance = { monthly: monthly + change.monthly, wallet: wallet + change.wallet, held: held + change.held };
		if (Object.values(this.#balance).some((part) => part < 0n)) throw Error(`${history.request} overdraws ${this.id}`);
		history.entries.push({ ...fact, event, sequence: ++this.#sequence, at: this.#now, balance: this.#balance });
	}

	#hold({ entries }: History): Split {
		const [opening] = entries;
		if (opening.status !== 'held') throw Error('No hold');
		return opening.held;
	}

	// Usage comes from monthly credit first. A fixed fee comes only from the wallet.
	hold(request: string, item: Item, usage: Pico, fee = 0n): History {
		const history: History = { request, item, entries: [] };
		this.histories.push(history);
		const { monthly, wallet } = this.#balance;
		const held = { monthly: usage < monthly ? usage : monthly, wallet: fee };
		held.wallet += usage - held.monthly;
		if (held.wallet > wallet) {
			this.#post(history, request, { status: 'denied', required: usage + fee, spendable: monthly + wallet }, { monthly: 0n, wallet: 0n, held: 0n });
		} else this.#post(history, request, { status: 'held', held }, { monthly: -held.monthly, wallet: -held.wallet, held: total(held) });
		return history;
	}

	dispute(history: History): void {
		this.#post(history, `unknown:${hash(history.request)}`, { status: 'pending', disputed: this.#hold(history) }, { monthly: 0n, wallet: 0n, held: 0n });
	}

	release(history: History, reason: 'not_dispatched' | 'reconciled_no_charge'): void {
		const released = this.#hold(history);
		this.#post(history, `release:${hash(history.request)}`, { status: 'released', reason, released }, { ...released, held: -total(released) });
	}

	settle(history: History, lines: Line[], fee?: Fee): void {
		const held = this.#hold(history);
		const used = lines.reduce((sum, line) => sum + line.amount, 0n);
		const charged = { monthly: used < held.monthly ? used : held.monthly, wallet: fee?.amount ?? 0n };
		charged.wallet += used - charged.monthly;
		const released = { monthly: held.monthly - charged.monthly, wallet: held.wallet - charged.wallet };
		const name = fee?.kind === 'snapshot_day' ? 'vm-day' : history.item.kind === 'machine' ? 'vm-settle' : 'settle';
		this.#post(history, `${name}:${hash(history.request)}`, { status: 'settled', lines, fee, charged, released }, { ...released, held: -total(held) });
	}

	refund(history: History, amount: Pico): void {
		const settled = history.entries.find((e) => e.status === 'settled')!;
		const returned = history.entries.reduce((sum, e) => (e.status === 'corrected' ? sum + e.refunded.wallet : sum), 0n);
		const paid = settled.charged.wallet - returned;
		const refunded = { wallet: amount < paid ? amount : paid, monthly: 0n };
		refunded.monthly = amount - refunded.wallet;
		this.#post(history, `refund-${history.entries.length}:${hash(history.request)}`,
			{ status: 'corrected', corrects: { event: settled.event, sequence: settled.sequence }, refunded }, { ...refunded, held: 0n });
	}

	call(request: string, outcome: Outcome, random: Random): void {
		const model = MODELS[random(0, MODELS.length - 1)];
		// Paid bursts raise the price of the whole call.
		const burst = BigInt([100, 110, 125, 150][random(0, 3)]);
		const tokens = { input_tokens: random(1, 250_000), output_tokens: random(1, 60_000), cached_tokens: random(0, 1) * random(1, 900_000) };
		const prices = { input_tokens: model.input, output_tokens: model.output, cached_tokens: model.cached };
		const lines = (Object.keys(tokens) as (keyof typeof tokens)[]).filter((meter) => tokens[meter]).map((meter): Line => {
			const price = prices[meter] * burst / 100n;
			return { meter, quantity: tokens[meter], unit_price: price, amount: BigInt(tokens[meter]) * price / 1_000_000n };
		});
		const used = lines.reduce((sum, line) => sum + line.amount, 0n);
		const { monthly, wallet } = this.#balance;
		const most = outcome === 'denied' ? monthly + wallet + used : used + BigInt(random(0, 999_999_999));
		const history = this.hold(request, { kind: 'model', model: model.id }, most);
		this.#now += random(1, 60);
		if (outcome === 'pending' || outcome.startsWith('reconciled')) this.dispute(history);
		if (outcome === 'released') this.release(history, 'not_dispatched');
		if (outcome === 'reconciled free') this.release(history, 'reconciled_no_charge');
		if (['settled', 'reconciled', 'refunded', 'refunded twice'].includes(outcome)) this.settle(history, lines);
		if (outcome === 'refunded') this.refund(history, used);
		if (outcome === 'refunded twice') for (const part of [used / 3n, used / 7n]) this.refund(history, part);
	}

	job(id: string, size: Size, fee: Pico, seconds: number, end: { state: RunState; after?: number; refund?: boolean }): void {
		const hourly = dollars(HOURLY[size]);
		const cost = (time: number) => BigInt(time) * hourly / 3600n;
		const history = this.hold(id, { kind: 'machine', size }, cost(seconds), fee);
		const start = this.#now;
		const run: Run = { id, size, state: end.state, start, stop: null, expires: start + seconds, fee };
		this.runs.push(run);
		if (end.state === 'refused') {
			this.release(history, 'not_dispatched');
			Object.assign(run, { start: null, fee: 0n });
			return;
		}
		if (end.after === undefined) return;
		this.#now += end.after;
		if (end.state === 'pending') return this.dispute(history);
		run.stop = this.#now;
		this.settle(history, end.after ? [{ meter: 'machine_seconds', quantity: end.after, unit_price: hourly, amount: cost(end.after) }] : [],
			fee ? { kind: 'start', amount: fee } : undefined);
		if (end.refund && fee) this.refund(history, fee);
	}

	save(id: string, size: Size, renewed: boolean): void {
		const day = (request: string) => {
			const history = this.hold(request, { kind: 'machine', size }, 0n, dollars(SNAPSHOT_DAY));
			this.settle(history, [], { kind: 'snapshot_day', amount: dollars(SNAPSHOT_DAY) });
			this.storage.push({ id: request, snapshot: id, fee: dollars(SNAPSHOT_DAY) });
		};
		day(id);
		const bought = this.#now;
		if (renewed) {
			this.#now += 3600;
			day(id + '-more');
		}
		this.snapshots.push({ id, name: `named-${id}`, size, expires: bought + (renewed ? 2 : 1) * DAY, paid: true });
	}

	get blocked(): boolean {
		return this.runs.some((r) => r.state === 'pending');
	}
	get active(): number {
		return this.runs.filter((r) => r.state === 'running' || r.state === 'pending').length;
	}
	get offered(): Pico | null {
		return this.blocked || this.active >= PLANS[this.plan].computers ? null : this.nextFee;
	}
	// Core sends the 20 latest requests. Older ones are found by ID.
	get recent(): History[] {
		return this.histories.toReversed().slice(0, 20);
	}

	// The replies, as Core writes them.

	#amount(pico: Pico): string {
		return '0'.repeat(this.#zeros) + `${pico / DOLLAR}.${String(pico % DOLLAR).padStart(12, '0')}`;
	}
	#split(s: Split) {
		return { monthly: this.#amount(s.monthly), wallet: this.#amount(s.wallet), total: this.#amount(total(s)) };
	}
	#money({ monthly, wallet, held }: Balance) {
		return { monthly: this.#amount(monthly), wallet: this.#amount(wallet), held: this.#amount(held), spendable: this.#amount(monthly + wallet) };
	}

	#paid = <T extends { id: string; fee: Pico }>(item: T) => ({ ...item, fee: this.#amount(item.fee), receipts: this.receipts(item.id) });

	receipts(request: string): object[] {
		const { item, entries } = this.find(request);
		return entries.map((e) => {
			const base = {
				contract: 'gannet.receipt.v1', account: this.id, request, event: e.event, sequence: e.sequence,
				recorded_at_ms: e.at * 1000, price_version: '2026-12-18', item, status: e.status
			};
			const balance = this.#money(e.balance);
			switch (e.status) {
				case 'held': return { ...base, held: this.#split(e.held), balance };
				case 'pending': return { ...base, reason: 'usage_unknown', disputed: this.#split(e.disputed), balance };
				case 'released': return { ...base, reason: e.reason, released: this.#split(e.released), balance };
				case 'denied': return { ...base, reason: 'insufficient_funds', required: this.#amount(e.required), spendable: this.#amount(e.spendable), balance };
				case 'corrected': return { ...base, reason: 'billing_error', corrects: e.corrects, refunded: this.#split(e.refunded), balance };
				case 'settled': return {
					...base,
					lines: e.lines.map(({ meter, quantity, unit_price, amount }) => ({
						meter, quantity, unit_price: this.#amount(unit_price), per: meter === 'machine_seconds' ? 'hour' : 'million_tokens', amount: this.#amount(amount)
					})),
					charged: this.#split(e.charged), released: this.#split(e.released), balance,
					...(e.fee && { computer_fee: { [e.fee.kind]: this.#amount(e.fee.amount) } })
				};
			}
		});
	}

	dashboard(user: string, request?: string): object {
		const shown = request === undefined ? this.recent : this.histories.filter((h) => h.request === request);
		return {
			account: this.id, name: `Team ${this.id}`, kind: 'team', user, role: this.role, balance: this.#money(this.#balance), keys: [],
			requests: shown.map((h) => ({ request: h.request, events: h.entries.map(({ sequence, event }) => ({ sequence, event })) }))
		};
	}

	computers(user: string): object {
		const { computers, slots, sizes } = PLANS[this.plan];
		const { monthly, wallet, ...balance } = this.#money(this.#balance);
		const offered = this.offered;
		return {
			contract: 'gannet.computers.v1', account: this.id, user, as_of: this.#now,
			balance: this.role === 'owner' ? { ...balance, monthly, wallet } : balance,
			active: this.active, limit: computers, saved_slots: slots, starts: { per_minute: 1, per_hour: 3, per_day: 8 },
			sizes: sizes.map((size) => ({ size, hourly: this.#amount(dollars(HOURLY[size])) })),
			next_fee: offered === null ? null : this.#amount(offered), retry_at: null,
			snapshot_fee: this.#amount(this.snapshotFee), extra_day: this.#amount(dollars(SNAPSHOT_DAY)), blocked: this.blocked,
			runs: this.runs.toReversed().map(this.#paid),
			snapshots: this.snapshots,
			storage: this.storage.map(this.#paid)
		};
	}

	// What Core sends instead when the history is too long for one reply.
	openJobs(user: string): object {
		return {
			contract: 'gannet.computers.jobs.v1', account: this.id, user, as_of: this.#now, active: this.active, blocked: this.blocked, next: null,
			runs: this.runs.filter((r) => r.state === 'running' || r.state === 'pending').map(this.#paid)
		};
	}

	// The rows that each page must show.

	accountRows(unreadable: string[] = []): Row[] {
		const { monthly, wallet, held } = this.#balance;
		const sample = MODELS.find((m) => m.id === 'deepseek-v4.1-flash-1214')!;
		return [
			...(unreadable.length ? [] : [
				row(monthly + wallet, 'Spendable'), row(held, 'Held for requests in flight'),
				row([sample.input, sample.output], sample.name)
			]),
			...this.recent.filter((h) => !unreadable.includes(h.request)).map((h) => {
				const [label, amount] = headline(h.entries.at(-1)!);
				return row(amount, h.request, label);
			})
		];
	}

	billingRows(): Row[] {
		return [row(this.#balance.monthly, 'Monthly credit left'), row(this.#balance.wallet, 'Wallet')];
	}

	receiptRows(request: string): Row[] {
		return receiptRows(this.find(request).entries);
	}

	computerRows(): Row[] {
		const { monthly, wallet, held } = this.#balance;
		const { slots, sizes } = PLANS[this.plan];
		const next = this.offered;
		const day = dollars(SNAPSHOT_DAY);
		const hourly = (size: Size) => dollars(HOURLY[size]);
		const start = (op: string, label: string, fee: Pico) => [row(fee, 'max_fee', op), row(fee, label)];
		const events = (request: string) => this.find(request).entries.map((e) => {
			const [label, amount] = headline(e);
			return row(amount, label, e.event);
		});
		return [
			row(monthly + wallet, 'Spendable'), row(held, 'Held'),
			...(this.role === 'owner' ? [row(monthly, 'Monthly credit'), row(wallet, 'Wallet')] : []),
			...(next === null ? [] : [...sizes.map((size) => row(hourly(size), SIZE[size], '/ hour')), ...start('create', 'Start', next)]),
			...this.runs.toReversed().flatMap((r) => [
				row([hourly(r.size), r.fee], 'per hour', 'Start fee'),
				...events(r.id),
				...(r.state === 'running' && next !== null ? start('fork', 'Fork', next) : []),
				...(r.state === 'kept' && next !== null ? start('resume', 'Resume kept machine', 0n) : []),
				...(!this.blocked && (r.state === 'running' || r.state === 'kept') && slots
					? [row(this.snapshotFee, 'max_fee', 'snapshot'), ...(this.snapshotFee ? [row(this.snapshotFee, 'Save one day', 'from wallet')] : [])] : [])
			]),
			...(slots ? [row(day, 'An extra day costs')] : []),
			...this.snapshots.flatMap((s) => [
				row(hourly(s.size), 'New machine', 'per hour'),
				...(s.paid && !this.blocked && s.expires <= this.#now + DAY ? [row(day, 'max_fee', 'renew'), row(day, 'Add one day', 'from wallet')] : []),
				...(next === null ? [] : start('resume', 'Start from snapshot', next))
			]),
			...this.storage.flatMap((d) => [row(d.fee, 'Storage for', d.snapshot, d.id), ...events(d.id)])
		];
	}

	// A paid snapshot needs every included slot in use.
	fill(count: number, size: Size): void {
		for (let i = 0; i < count; i++) this.snapshots.push({ id: `kept-${i}`, name: `included-${i}`, size, expires: this.#now + DAY, paid: false });
		if (count === PLANS[this.plan].slots) this.snapshotFee = dollars(SNAPSHOT_DAY);
	}
}

export function receiptRows(entries: Entry[]): Row[] {
	const last = entries.at(-1)!;
	const settled = entries.find((e) => e.status === 'settled');
	const [label, amount] = headline(last);
	const split = last.status === 'denied' ? null : moved(last);
	const { monthly, wallet, held } = last.balance;
	return [
		row(amount, label),
		...(last.status === 'settled' ? [row(total(last.released), 'of the hold was released')] : []),
		...(last.status === 'denied' ? [row([last.required, last.spendable], 'needed', 'was spendable')] : []),
		...(split ? [row(split.monthly, 'Monthly credit'), row(split.wallet, 'Wallet'), row(total(split), 'Total')] : []),
		...(settled && (last === settled || settled.fee) ? [
			...settled.lines.map((l) => row([l.unit_price, l.amount], METER[l.meter], l.quantity.toLocaleString('en-US'), l.meter === 'machine_seconds' ? 'per hour' : 'per million tokens')),
			...(settled.fee ? [row(settled.fee.amount, settled.fee.kind === 'start' ? 'Computer start' : 'Snapshot day')] : [])
		] : []),
		row(monthly, 'Monthly credit'), row(wallet, 'Wallet'), row(held, 'Held'), row(monthly + wallet, 'Spendable'),
		...(entries.length > 1 ? entries.map((e) => row(headline(e)[1], String(e.sequence), e.event, headline(e)[0])) : [])
	];
}

type Random = ReturnType<typeof randomFrom>;
const OUTCOMES = ['settled', 'held', 'pending', 'released', 'denied', 'reconciled', 'reconciled free', 'refunded', 'refunded twice'] as const;
type Outcome = (typeof OUTCOMES)[number];

// One account for each plan, with every outcome and every kind of job that the plan allows. The seed changes only the
// models, quantities, durations and order. The other accounts hold the edges: no history yet, a member's view, the largest
// amount and leading zeros, which the contract allows.
export function accounts(seed: number): Account[] {
	const random = randomFrom(seed);
	const cents = () => `${random(5, 900)}.${String(random(0, 999_999)).padStart(6, '0')}`;
	const plans = (Object.keys(PLANS) as PlanId[]).map((plan, i) => {
		const account = new Account(`${plan}-team`, plan, { wallet: cents(), seats: random(1, 5) });
		return fill(account, i, random);
	});
	return [
		...plans,
		new Account('new-team', 'usd20', { wallet: '0' }),
		fill(new Account('member-team', 'usd250', { wallet: cents(), role: 'member' }), 1, random),
		fill(new Account('zeros-team', 'usd1000', { wallet: cents(), zeros: 3 }), 0, random),
		fill(new Account('largest-team', 'usd2000', { wallet: 'largest' }), 5, random)
	];
}

function fill(account: Account, turn: number, random: Random): Account {
	const { slots, sizes } = PLANS[account.plan];
	const fee = (n: number) => dollars(START_FEES[(turn + n) % START_FEES.length]);
	const size = (n: number) => sizes[(turn + n) % sizes.length];
	const calls = OUTCOMES.toSorted(() => random(0, 1) - 0.5);
	calls.slice(0, 5).forEach((outcome, i) => account.call(['.', '..'][i] ?? `call-${i}`, outcome, random));
	account.job('job-a', size(0), fee(1), random(60, 7200), { state: 'removed', after: random(1, 60) });
	account.job('job-b', size(1), fee(2), 3600, { state: 'removed', after: 0, refund: true });
	account.job('job-c', size(2), fee(3), 3600, { state: 'refused' });
	account.job('job-d', size(3), fee(4), 86_399, { state: 'kept', after: random(1, 40_000) });
	const full = slots > 0 && slots <= 4;
	if (slots) account.fill(full ? slots : 1, size(3));
	if (full) account.save('saved', size(3), turn % 2 === 0);
	calls.slice(5).forEach((outcome, i) => account.call(`late-${i}`, outcome, random));
	if (turn === 5) for (let i = 0; i < 12; i++) account.call(`more-${i}`, 'settled', random);
	if (turn % 3 === 1) account.job('job-e', size(4), fee(5), 7200, { state: 'running' });
	if (turn % 3 === 2) account.job('job-e', size(4), fee(5), 7200, { state: 'pending', after: 7200 });
	account.nextFee = fee(0);
	return account;
}

export function pricingRows(): Row[] {
	const plans = Object.values(PLANS);
	return [
		...plans.map((p) => row([dollars(p.price), dollars(p.credit)])),
		...plans.map((p) => row(dollars(p.price))),
		...MODELS.map((m) => row([m.input, m.output, m.cached], m.name, m.id)),
		...Object.entries(HOURLY).map(([size, hourly]) => row(dollars(hourly), SIZE[size as Size]))
	];
}

// Price and credit are per seat. A quote that is refused shows no amount of its own.
export function startRows(plan: PlanId, seats: number | null, model: (typeof MODELS)[number]): Row[] {
	const { price, credit } = PLANS[plan];
	return [
		...Object.values(PLANS).map((p) => row([dollars(p.price), dollars(p.credit)], 'seat', 'credit')),
		row(model.input, 'New input', 'per million tokens'), row(model.output, 'Output', 'per million tokens'), row(model.cached, 'Cache read', 'per million tokens'),
		row(dollars(price), 'Quote for the', 'seat'),
		...(seats === null ? [] : [row(dollars(price) * BigInt(seats), 'Price per month'), row(dollars(credit) * BigInt(seats), 'Monthly credit')])
	];
}
