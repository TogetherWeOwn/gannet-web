import { browser, list, type Fate, type Page } from './billing-browser.ts';
import { named, type Attempt, type Order } from '../../src/lib/billing.ts';

// An owner who decides, over the small Core of billing-browser.ts. The owner has a wish for each purchase, and either tries the last wish
// of a kind again or makes a new one. Only a new wish is another purchase, so only then does the owner tick the box, and only if there is one.
// `judge` compares those decisions with the orders that Core has. Neither of them knows what the page keeps or when it should ask.
export const kinds = { topup: ['topup', { amount: '200.00' }], seat: ['add_seats', { seats: '1' }] } as const;
export type What = keyof typeof kinds;
export type Will = 'the same' | 'another';
// `moved`: the account changes between the quote and the click, so Core refuses. `gone`: Core answers, and nothing of the answer reaches the browser.
export type End = Fate | 'moved' | 'gone';
type Sold = { key: string; kind: string; wish: string; ticked: boolean; saw: string[]; earlier: string[]; again: boolean };

// Orders that the owner has paid, can still pay, or that a late payment can still buy. Core gives nothing for a seat order that failed.
const counts = ({ kind, state }: { kind: string; state: string }) => state !== 'refunded' && (state !== 'failed' || kind === 'topup');

export function buyer(here: ReturnType<typeof browser>) {
	const { state } = here.core, wishes = new Map<What, number>(), wishOf = new Map<string, string>(), decided = new Map<string, { ticked: boolean; saw: string[] }>(), sold: Sold[] = [];
	async function click(form: Record<string, string>, wish: string, ticked: boolean, saw: string[], end: End) {
		const live = state.orders.filter((order) => order.kind === form.kind && counts(order)).map(({ key }) => key), had = state.orders.length;
		const before = { earlier: live, again: sold.some((order) => order.wish === wish && live.includes(order.key)) };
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
			if (will === 'another' || !wishes.has(what)) wishes.set(what, (wishes.get(what) ?? 0) + 1);
			const wish = `${what} ${wishes.get(what)}`, [kind, more] = kinds[what], { form, beside } = await here.quote(kind, more);
			wishOf.set(form.key, wish);
			return { ...await click(form, wish, will === 'another' && beside.length > 0, beside, end), asked: beside };
		},
		// What Core sold against what the owner decided.
		judge() {
			const problems: string[] = [];
			for (const { wish, earlier, again, ticked, saw } of sold) {
				if (again) problems.push(`${wish} was sold twice`);
				if (earlier.length && !(ticked && saw.includes(earlier.at(-1)!))) problems.push(`${wish} was sold, and the owner was not asked about the order before it`);
			}
			return problems;
		}
	};
}

// Everything that can happen between two purchases, as steps of a history.
export const start = (page: Page) => { const here = browser(page); return { here, core: here.core, orders: here.core.state.orders, ...buyer(here) }; };
type Owner = ReturnType<typeof start>;
export const steps: Record<string, (owner: Owner) => unknown> = {};
for (const what of ['topup', 'seat'] as const) for (const will of ['the same', 'another'] as const) for (const end of ['answered', 'moved', 'lost before Core', 'lost after Core', 'gone'] as const) {
	steps[`${will} ${what}, ${end}`] = ({ tries }) => tries(what, will, end);
}
for (const [name, was] of [['pay', 'pending'], ['decline', 'pending'], ['refund', 'paid']] as const) steps[name] = ({ core, orders }) => {
	const order = orders.findLast(({ state }) => state === was);
	if (order) core[name](order.key);
};
steps['late payment'] = ({ core, orders }) => { const order = orders.findLast(({ state, kind }) => state === 'failed' && kind === 'topup'); if (order) core.pay(order.key); };
steps['the cookies are cleared'] = ({ here }) => here.held.clear();

// Every history of `depth` steps of an owner who has one paid order of each kind. At the end the owner tries both purchases again without a new decision.
export async function histories(page: Page, depth: number, first = Object.keys(steps)) {
	const bad: string[] = [];
	let count = 0, sold = 0;
	async function follow(path: string[]): Promise<void> {
		if (path.length < depth) { for (const step of Object.keys(steps)) await follow([...path, step]); return; }
		const owner = start(page);
		for (const what of ['topup', 'seat'] as const) await owner.tries(what, 'the same');
		for (const { key } of owner.orders) owner.core.pay(key);
		for (const step of path) await steps[step](owner);
		for (const what of ['topup', 'seat'] as const) await owner.tries(what, 'the same');
		count++;
		sold += owner.orders.length;
		const problems = owner.judge();
		if (problems.length) bad.push(`${path.join(' > ')}: ${[...new Set(problems)].join('; ')}`);
	}
	await Promise.all(first.map((step) => follow([step])));
	return { count, sold, bad: bad.sort() };
}
