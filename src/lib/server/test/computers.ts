// Fixed T2/T9 browser replies. No clock, price calculation or supplier. One fictional
// world per browser test so two teams called Acme Robotics cannot share the same run.
import type { Command } from '../computers.ts';

const zero = '0.000000000000';
const hour = '0.100000000000';
const wallet = '0.800000000000';
const heldWallet = '0.700000000000';
const now = 1766000000;
const available = { monthly: zero, wallet, held: zero, spendable: wallet };
const reserved = { monthly: zero, wallet: heldWallet, held: hour, spendable: heldWallet };
const hold = { monthly: zero, wallet: hour, total: hour };
const item = { kind: 'machine', size: 'default' };
const base = { contract: 'gannet.receipt.v1', account: 'acct_fixture', price_version: '2026-12-18', item };

const first = {
	id: 'machine80', size: 'default', state: 'removed', start: now - 299000, stop: now - 11000, expires: now - 11000, fee: zero,
	receipts: [
		{
			...base, request: 'machine80', event: 'machine80', sequence: 5, recorded_at_ms: (now - 299000) * 1000, status: 'held',
			held: { monthly: '8.000000000000', wallet: zero, total: '8.000000000000' },
			balance: { monthly: zero, wallet: '1.000000000000', held: '8.000000000000', spendable: '1.000000000000' }
		},
		{
			...base, request: 'machine80', event: 'vm-settle:52b19c33d7f57b840cb1afe71bb5dee4', sequence: 6, recorded_at_ms: (now - 11000) * 1000, status: 'settled',
			lines: [{ meter: 'machine_seconds', quantity: 288000, per: 'hour', unit_price: hour, amount: '8.000000000000' }],
			charged: { monthly: '8.000000000000', wallet: zero, total: '8.000000000000' },
			released: { monthly: zero, wallet: zero, total: zero },
			balance: { monthly: zero, wallet: '1.000000000000', held: zero, spendable: '1.000000000000' }
		}
	]
};
const second = {
	id: 'machine2', size: 'default', state: 'kept', start: now - 10000, stop: now - 2800, expires: now - 2800, fee: zero,
	receipts: [
		{
			...base, request: 'machine2', event: 'machine2', sequence: 7, recorded_at_ms: (now - 10000) * 1000, status: 'held',
			held: { monthly: zero, wallet: '0.200000000000', total: '0.200000000000' },
			balance: { ...available, held: '0.200000000000' }
		},
		{
			...base, request: 'machine2', event: 'vm-settle:0041080381cf9b5240bf62364f9d5a05', sequence: 8, recorded_at_ms: (now - 2800) * 1000, status: 'settled',
			lines: [{ meter: 'machine_seconds', quantity: 7200, per: 'hour', unit_price: hour, amount: '0.200000000000' }],
			charged: { monthly: zero, wallet: '0.200000000000', total: '0.200000000000' },
			released: { monthly: zero, wallet: zero, total: zero }, balance: available
		}
	]
};

export function fixtureView(id?: string, pending = false) {
	const current = {
		id, size: 'default', state: pending ? 'pending' : 'running', start: now, stop: null, expires: now + 3600, fee: zero,
		receipts: [
			{ ...base, request: id, event: id, sequence: 9, recorded_at_ms: now * 1000, status: 'held', held: hold, balance: reserved },
			...(pending ? [{
				...base, request: id, event: 'lost-stop', sequence: 10, recorded_at_ms: (now + 11) * 1000,
				status: 'pending', reason: 'usage_unknown', disputed: hold, balance: reserved
			}] : [])
		]
	};
	return {
		contract: 'gannet.computers.v1', account: 'acct_fixture', as_of: pending ? now + 11 : now,
		balance: id ? reserved : available, active: id ? 1 : 0, limit: 1, saved_slots: 0,
		starts: { per_minute: 1, per_hour: 3, per_day: 8 },
		sizes: [{ size: 'default', hourly: hour }], next_fee: id ? null : zero,
		retry_at: null, snapshot_fee: zero, extra_day: '0.080000000000', blocked: pending,
		runs: [...(id ? [current] : []), second, first], snapshots: [], storage: []
	};
}

const runs = new Map<string, { id: string; state: 'running' | 'pending' | 'refused' | 'unknown' }>();

export function computerFixture(account: string, input?: Command) {
	const run = runs.get(account);
	if (input) {
		const { action, request } = input;
		if (action.op === 'create' && action.size === 'default' && action.seconds === 3600 && action.max_fee === zero && (!run || run.id === request)) {
			if (!run) runs.set(account, { id: request, state: 'running' });
		} else if (action.op === 'stop' && run && action.source === run.id && run.state === 'running') {
			run.state = 'pending';
		} else if (action.op === 'resume' && action.source === second.id && !run) {
			runs.set(account, { id: request, state: 'refused' });
		} else if (action.op === 'remove' && action.source === second.id && run?.state === 'refused') {
			// A later service version returned an unknown state on both the write and the next read.
			run.state = 'unknown';
		} else {
			return Response.json({ error: 'outside_fixture' }, { status: 409 });
		}
	}
	const current = runs.get(account);
	if (current?.state === 'unknown') {
		const view = fixtureView();
		return Response.json({ ...view, runs: [{ ...second, state: 'unexpected_state' }, first] });
	}
	if (current?.state === 'refused') {
		const view = fixtureView();
		const request = current.id;
		const attempt = {
			id: request, size: 'default', state: 'refused', start: null, stop: null, expires: now + 3600, fee: zero,
			receipts: [
				{ ...base, request, event: request, sequence: 9, recorded_at_ms: now * 1000, status: 'held', held: hold, balance: reserved },
				{ ...base, request, event: 'refusal', sequence: 10, recorded_at_ms: now * 1000, status: 'released',
					reason: 'not_dispatched', released: hold, balance: available }
			]
		};
		return Response.json({ ...view, runs: [attempt, ...view.runs] });
	}
	return Response.json(fixtureView(current?.id, current?.state === 'pending'));
}
