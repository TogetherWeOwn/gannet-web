import type { Action } from '../../billing.ts';
import { catalog } from '../core.ts';
import upgrade from '../../../../tests/support/billing.json' with { type: 'json' };

// Fictional owner snapshots for the test build. No processor, service binding or balance writer.
const pending = new Map<string, string>();
const zero = '0.000000000000';

export function example(world: string, account: string, name: string, action: Action, revision?: number): Response {
	const refuse = () => new Response(null, { status: 409 });
	if (account !== upgrade.account) return refuse();
	const view = { ...upgrade, quote: null };
	const plan = catalog.plans?.find((p) => p.id === name);
	if (action.op === 'view' && plan) {
		return Response.json({
			...view, tier: plan.id, monthly: plan.monthly_credit, wallet: zero, liability: plan.monthly_credit,
			invoices: [{ ...upgrade.invoices[0], due: plan.seat_price, grant: plan.monthly_credit }]
		});
	}
	if (action.op === 'view' && name === 'cancelled') {
		return Response.json({
			...view, tier: null, renew_at_ms: null, monthly: zero, wallet: '203.000000000000', liability: '203.000000000000',
			invoices: [...view.invoices, {
				key: 'pack', kind: 'topup', state: 'paid', due: '200.000000000000',
				grant: '204.000000000000', refund: zero, settled: true
			}]
		});
	}
	if (action.op === 'view' && name === 'review') {
		return Response.json({
			...view, monthly: zero, wallet: '4.000000000000', liability: '4.000000000000', review: true,
			invoices: [{
				key: 'partial', kind: 'topup', state: 'review', due: '200.000000000000',
				grant: '204.000000000000', refund: '50.000000000000', settled: false
			}]
		});
	}
	if (action.op === 'view' && name === 'declines') {
		return Response.json({
			...view, reload: { ...view.reload, amount: '200.000000000000', cap: '400.000000000000', declines: 3 }
		});
	}
	if (name !== 'upgrade') return refuse();
	if (action.op === 'quote' || action.op === 'checkout') {
		const p = action.purchase;
		if (p.kind === 'topup' && action.op === 'quote') {
			const grant = p.amount === '200.000000000000' ? '204.000000000000'
				: p.amount === '10000.000000000000' ? '12500.000000000000' : null;
			if (grant) return Response.json({ ...view, quote: { bill: p.amount, offset: zero, due: p.amount, grant, reclaim: zero } });
		}
		if (p.kind !== 'upgrade' || p.tier !== 'usd100') return refuse();
		if (action.op === 'quote') return Response.json(upgrade);
		if (revision !== view.stock.revision || action.expected_due !== upgrade.quote.due
			|| action.expected_grant !== upgrade.quote.grant || action.expected_reclaim !== upgrade.quote.reclaim
			|| (pending.has(world) && pending.get(world) !== action.key)) return refuse();
		pending.set(world, action.key);
	} else if (action.op !== 'view') return refuse();

	const key = pending.get(world);
	if (!key) return Response.json(view);
	return Response.json({
		...view, stock: { revision: 3, units: 1 },
		invoices: [...view.invoices, {
			key, kind: 'upgrade', state: 'pending', due: upgrade.quote.due, grant: zero, refund: zero, settled: false
		}]
	});
}
