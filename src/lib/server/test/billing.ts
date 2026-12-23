import type { Action } from '../../billing.ts';
import replay from '../../../../tests/support/tier-replays.json' with { type: 'json' };
import upgrade from '../../../../tests/support/billing.json' with { type: 'json' };

// Fictional owner snapshots for the test build. No processor, service binding or balance writer.
const pending = new Map<string, string>();
const interrupted = new Set<string>();
const stopped = new Map<string, Set<Action['op']>>();
const zero = '0.000000000000';
// Years of purchases. One of five top-ups is for $200, and every third order is for seats.
const history = Array.from({ length: 300 }, (_, n) => ({
	key: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'), kind: n % 3 ? 'topup' : 'add_seats', state: 'paid',
	due: (n % 3 ? n % 5 ? '75' : '200' : '10') + '.000000000000', grant: zero, refund: zero, settled: true
}));

export function example(world: string, account: string, name: string, action: Action, revision?: number): Response {
	const refuse = () => Response.json({ error: 'billing_conflict' }, { status: 409 });
	if (account !== upgrade.account) return refuse();
	const ended = (name === 'interrupted' && stopped.get(world)) || new Set<Action['op']>();
	const key = name === 'interrupted' || name === 'upgrade' || name === 'unread' ? pending.get(world) : undefined;
	// Billing takes the checkout of this example, and then cannot be read.
	if (name === 'unread' && key && action.op === 'view') return new Response(null, { status: 503 });
	const open = (key: string, kind: string, due: string) => ({ key, kind, state: 'pending', due, grant: zero, refund: zero, settled: false });
	const view = {
		...upgrade, quote: null, cancel_at_end: ended.has('cancel'), stock: { ...upgrade.stock, revision: upgrade.stock.revision + ended.size + (key ? 1 : 0) },
		reload: { ...upgrade.reload, enabled: name === 'interrupted' && !ended.has('disable') },
		...(name === 'lapsed' && { as_of_ms: upgrade.renew_at_ms, monthly: zero, liability: upgrade.wallet }),
		invoices: key ? [...upgrade.invoices, open(key, 'upgrade', upgrade.quote.due)] : name === 'lapsed' ? [...upgrade.invoices, open('renewal', 'renew', '20.000000000000')] : name === 'declined' ? [...upgrade.invoices, {
			key: 'late', kind: 'topup', state: 'failed', due: '200.000000000000', grant: zero, refund: zero, settled: false
		}] : name === 'history' ? [...upgrade.invoices, ...history] : upgrade.invoices
	};
	const plan = replay.find(p => p.tier === name);
	if (action.op === 'view' && plan) {
		return Response.json({
			...view, tier: plan.tier, monthly: plan.initial, wallet: zero, liability: plan.initial,
			invoices: [{ ...upgrade.invoices[0], due: plan.price, grant: plan.initial }]
		});
	}
	const row = replay.find(p => name === p.tier + '-seat' || name === p.tier + '-end');
	if (action.op === 'view' && row) {
		const ended = name.endsWith('-end');
		const paid = upgrade.invoices[0];
		return Response.json({
			...view, tier: ended ? null : row.tier, renew_at_ms: ended ? null : view.renew_at_ms,
			monthly: ended ? zero : row.monthly, wallet: ended ? row.carry : row.wallet,
			liability: ended ? row.carry : row.liability, seats: ended ? 1 : 2, members: 2,
			stock: { revision: ended ? 16 : 10, units: ended ? 0 : 2 },
			invoices: [
				{ ...paid, due: row.price, grant: row.initial },
				{ ...paid, key: 'pack', kind: 'topup', due: '200.000000000000', grant: row.wallet },
				{ ...paid, key: 'add0', kind: 'add_seats', state: 'failed', due: row.seatDue, grant: zero, settled: false },
				{ ...paid, key: 'add1', kind: 'add_seats', due: row.seatDue, grant: row.seatGrant }
			]
		});
	}
	if (action.op === 'view' && (name === 'settlement' || name === 'refunded')) {
		const pending = name === 'settlement';
		return Response.json({
			...view, tier: null, renew_at_ms: null, monthly: pending ? '20.000000000000' : zero,
			wallet: pending ? '204.000000000000' : zero, liability: pending ? '224.000000000000' : zero,
			invoices: [{
				key: 'buy', kind: 'topup', state: pending ? 'paid' : 'refunded', due: '200.000000000000',
				grant: '204.000000000000', refund: pending ? zero : '200.000000000000', settled: !pending
			}]
		});
	}
	if (action.op === 'view' && name === 'review') {
		return Response.json({
			...view, monthly: zero, wallet: '4.000000000000', liability: '4.000000000000', review: true,
			invoices: [{
				key: 'partial', kind: 'topup', state: 'review', due: '200.000000000000',
				grant: '204.000000000000', refund: '50.000000000000', settled: false, disputed: '50.000000000000'
			}]
		});
	}
	if (action.op === 'view' && name === 'unused') {
		return Response.json({
			...view, review: true, invoices: [...upgrade.invoices, { ...open('seat', 'add_seats', '10.000000000000'), state: 'review', settled: true, disputed: '10.000000000000' }]
		});
	}
	if (action.op === 'view' && name === 'canceled') {
		return Response.json({
			...view, tier: null, renew_at_ms: null, monthly: zero, wallet: '204.000000000000', liability: '204.000000000000', review: true,
			invoices: [{
				key: 'returned', kind: 'topup', state: 'paid', due: '200.000000000000',
				grant: '204.000000000000', refund: zero, settled: true, disputed: '200.000000000000'
			}]
		});
	}
	if (action.op === 'view' && name === 'earlier') return Response.json({ ...view, stock: { revision: 1, units: 1 } });
	if (action.op === 'view' && name === 'declines') {
		return Response.json({
			...view, reload: { ...view.reload, amount: '200.000000000000', cap: '400.000000000000', declines: 3 }
		});
	}
	if (!['upgrade', 'interrupted', 'unread', 'lapsed', 'declined', 'history'].includes(name)) return refuse();
	if (action.op === 'quote' || action.op === 'checkout') {
		const p = action.purchase;
		if (p.kind === 'topup' && action.op === 'quote') {
			const grant = p.amount === '200.000000000000' ? '204.000000000000'
				: p.amount === '10000.000000000000' ? '12500.000000000000' : null;
			if (grant) return Response.json({ ...view, quote: { bill: p.amount, offset: zero, due: p.amount, grant, reclaim: zero } });
		}
		if (name === 'history' && p.kind === 'add_seats' && action.op === 'quote') return Response.json({ ...view, quote: { ...upgrade.quote, reclaim: zero } });
		if (name === 'declined' || name === 'history' || name === 'lapsed' || p.kind !== 'upgrade' || p.tier !== 'usd100') return refuse();
		if (action.op === 'quote') return Response.json({ ...view, quote: upgrade.quote });
		if (key === action.key) return Response.json(view);
		if (key || revision !== view.stock.revision || action.expected_due !== upgrade.quote.due
			|| action.expected_offset !== upgrade.quote.offset
			|| action.expected_grant !== upgrade.quote.grant || action.expected_reclaim !== upgrade.quote.reclaim) return refuse();
		// The first checkout in this example gets no answer.
		if (name === 'interrupted' && interrupted.size < interrupted.add(world).size) return new Response(null, { status: 503 });
		pending.set(world, action.key);
		return example(world, account, 'upgrade', { op: 'view' });
	}
	if (action.op !== 'view') {
		if (name !== 'interrupted' || (action.op !== 'cancel' && action.op !== 'disable')) return refuse();
		if (revision !== view.stock.revision) return refuse();
		if (action.op === 'cancel' && key) return Response.json({ error: 'resolve_holds' }, { status: 409 });
		stopped.set(world, new Set(ended).add(action.op));
		return example(world, account, name, { op: 'view' });
	}
	return Response.json(view);
}
