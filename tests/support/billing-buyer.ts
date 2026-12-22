import { browser, list, type Fate, type Fields, type Page } from './billing-browser.ts';
import { named, type Attempt, type Order } from '../../src/lib/billing.ts';

// An owner who decides, over the small Core of billing-browser.ts. The owner has a wish for each purchase, and either tries the last wish
// of a kind again or makes a new one. If the page has a box, the owner ticks it for a new wish. For an old wish the owner reads the list and
// ticks only if no order on it can be that wish, so an order that the page leaves out is bought again.
// `judge` compares those decisions with the orders that Core has. Neither of them knows what the page keeps or when it should ask.
export const kinds = { topup: ['topup', { amount: '200.00' }], small: ['topup', { amount: '50.00' }], seat: ['add_seats', { seats: '1' }] } as const;
export type What = keyof typeof kinds;
const all = Object.keys(kinds) as What[];
export type Will = 'the same' | 'another';
// `moved`: the account changes between the quote and the click, so Core refuses. `gone`: Core answers, and nothing of the answer reaches the browser.
export type End = Fate | 'moved' | 'gone';
type Sold = { key: string; kind: string; wish: string; ticked: boolean; saw: string[]; earlier: string[]; alike: string[]; again: boolean };

// What an owner reads in the list: the kind of an order, and the amount of a top-up. The page shows no number of seats.
const like = (form: Fields) => ({ kind, due }: { kind: string; due: string }) => kind === form.kind && (form.amount === undefined || due === form.amount);

// Orders that the owner has paid, can still pay, or that a late payment can still buy. Core gives nothing for a seat order that failed.
const counts = ({ kind, state }: { kind: string; state: string }) => state !== 'refunded' && (state !== 'failed' || kind === 'topup');

export function buyer(here: ReturnType<typeof browser>) {
	const { state } = here.core, wishes = new Map<What, number>(), wishOf = new Map<string, string>(), decided = new Map<string, { ticked: boolean; saw: string[] }>(), sold: Sold[] = [];
	async function click(form: Fields, wish: string, ticked: boolean, saw: string[], end: End) {
		const kept = state.orders.filter((order) => order.kind === form.kind && counts(order)), live = kept.map(({ key }) => key), had = state.orders.length;
		const before = { earlier: live, alike: kept.filter(like(form)).map(({ key }) => key), again: sold.some((order) => order.wish === wish && live.includes(order.key)) };
		if (end === 'moved') { const waits = state.orders.find((order) => order.state === 'pending'); if (waits) here.core.pay(waits.key); else state.revision++; }
		// A retry is the same purchase, so what the owner said when it was first sent still holds.
		if (!decided.get(form.key)?.ticked) decided.set(form.key, { ticked, saw });
		const jar = [...here.held], { status } = await here.send({ ...form, ...(ticked && { another: 'yes' }) }, { fate: end === 'moved' || end === 'gone' ? 'answered' : end, reads: end !== 'lost after Core' });
		if (end === 'gone') { here.held.clear(); for (const [name, value] of jar) here.held.set(name, value); }
		for (const { key, kind } of state.orders.slice(had)) sold.push({ key, kind, wish, ...decided.get(key)!, ...before });
		return { status, bought: state.orders.length - had };
	}
	return {
		sold,
		async tries(what: What, will: Will, end: End = 'answered') {
			const { page } = await here.send(null), retry = page.retry as Attempt | null;
			if (retry) {
				// The page offers one checkout again and sells nothing else. It stays the purchase that it was.
				if (will === 'another') return { status: 0, bought: 0, asked: [] };
				const { action: { purchase, ...action }, revision } = retry, asked = page.beside as Order[];
				const form = Object.fromEntries(Object.entries({ ...purchase, ...action, revision, [list]: asked.map(named).join() }).map(([name, value]) => [name, String(value)]));
				return { ...await click(form, wishOf.get(action.key)!, false, asked.map(({ key }) => key), end), asked: asked.map(({ key }) => key) };
			}
			const fresh = will === 'another' || !wishes.has(what);
			if (fresh) wishes.set(what, (wishes.get(what) ?? 0) + 1);
			const wish = `${what} ${wishes.get(what)}`, [kind, more] = kinds[what], { form, beside } = await here.quote(kind, more);
			wishOf.set(form.key, wish);
			const mine = state.orders.filter(({ key }) => beside.includes(key)).some(like(form));
			return { ...await click(form, wish, beside.length > 0 && (fresh || !mine), beside, end), asked: beside };
		},
		// What Core sold against what the owner decided.
		judge() {
			const problems: string[] = [];
			for (const { wish, earlier, alike, again, ticked, saw } of sold) {
				if (again) problems.push(`${wish} was sold twice`);
				for (const [orders, what] of [[earlier, 'the order before it'], [alike, 'the last order like it']] as const) {
					if (orders.length && !(ticked && saw.includes(orders.at(-1)!))) problems.push(`${wish} was sold, and the owner was not asked about ${what}`);
				}
			}
			return problems;
		}
	};
}

// Everything that can happen between two purchases, as steps of a history.
export const start = (page: Page) => { const here = browser(page); return { here, core: here.core, orders: here.core.state.orders, ...buyer(here) }; };
type Owner = ReturnType<typeof start>;
export const steps: Record<string, (owner: Owner) => unknown> = {};
for (const what of all) for (const will of ['the same', 'another'] as const) for (const end of ['answered', 'moved', 'lost before Core', 'lost after Core', 'gone'] as const) {
	steps[`${will} ${what}, ${end}`] = ({ tries }) => tries(what, will, end);
}
for (const [name, was] of [['pay', 'pending'], ['decline', 'pending'], ['refund', 'paid']] as const) steps[name] = ({ core, orders }) => {
	const order = orders.findLast(({ state }) => state === was);
	if (order) core[name](order.key);
};
steps['late payment'] = ({ core, orders }) => { const order = orders.findLast(({ state, kind }) => state === 'failed' && kind === 'topup'); if (order) core.pay(order.key); };
steps['the cookies are cleared'] = ({ here }) => here.held.clear();

// Every history of `depth` steps of an owner who has one paid order for each purchase. At the end the owner tries each purchase again without a new decision.
export async function histories(page: Page, depth: number, first = Object.keys(steps)) {
	const bad: string[] = [];
	let count = 0, sold = 0;
	async function follow(path: string[]): Promise<void> {
		if (path.length < depth) { for (const step of Object.keys(steps)) await follow([...path, step]); return; }
		const owner = start(page);
		for (const what of all) { await owner.tries(what, 'the same'); owner.core.pay(owner.orders.at(-1)!.key); }
		for (const step of path) await steps[step](owner);
		for (const what of all) await owner.tries(what, 'the same');
		count++;
		sold += owner.orders.length;
		const problems = owner.judge();
		if (problems.length) bad.push(`${path.join(' > ')}: ${[...new Set(problems)].join('; ')}`);
	}
	await Promise.all(first.map((step) => follow([step])));
	return { count, sold, bad: bad.sort() };
}
