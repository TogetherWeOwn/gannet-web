import { openapi } from '@gannet/contract';
import { coveredStartFee, sameAmount, verifyComputerFees } from '../computer-fee.ts';
import { createClient, headline, type Amount, type MachineSize } from '../contract.ts';
import { MACHINE_SIZE } from '../format.ts';

const amountPattern = new RegExp((openapi.components.schemas.Amount as { pattern: string }).pattern);

function requireValid(value: unknown): asserts value {
	if (!value) throw new Error('Invalid computer reply');
}

export function object(value: unknown) {
	requireValid(value && typeof value === 'object' && !Array.isArray(value));
	return value as Record<string, unknown>;
}

export function rows(value: unknown) {
	requireValid(Array.isArray(value));
	return value.map(object);
}

export function count(value: unknown) {
	requireValid(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
	return value;
}

function instant(value: unknown) {
	const seconds = count(value);
	requireValid(seconds <= 8640000000000);
	return seconds;
}

function flag(value: unknown) {
	requireValid(typeof value === 'boolean');
	return value;
}

export function amount(value: unknown): Amount {
	requireValid(typeof value === 'string' && amountPattern.test(value));
	return value;
}

export function size(value: unknown): MachineSize {
	requireValid(typeof value === 'string' && Object.hasOwn(MACHINE_SIZE, value));
	return value as MachineSize;
}

export function identifier(value: unknown) {
	requireValid(typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value));
	return value;
}

type RunState = 'running' | 'pending' | 'kept' | 'removed' | 'refused';

function runState(value: unknown): RunState {
	requireValid(value === 'running' || value === 'pending' || value === 'kept' || value === 'removed' || value === 'refused');
	return value;
}

// Core embeds rc.4 histories in a compact JSON envelope. Reject lossy numbers and duplicate
// keys before re-encoding each history for the generated client's ordering and identity checks.
export async function computerView(text: string, account: string, role: 'owner' | 'member' = 'owner', expectedUser?: string) {
	const data = object(JSON.parse(text));
	requireValid(JSON.stringify(data) === text && data.contract === 'gannet.computers.v1' && data.account === account);
	if (expectedUser !== undefined) requireValid(data.user === expectedUser);
	const balance = object(data.balance);
	const starts = object(data.starts);
	const seen = new Set<string>();
	async function history(row: Record<string, unknown>, machine?: MachineSize) {
		const id = identifier(row.id);
		requireValid(!seen.has(id));
		seen.add(id);
		const receipts = await createClient({
			baseUrl: 'https://embedded.invalid',
			fetch: async () => Response.json(row.receipts)
		}).listReceipts(id);
		const { item } = receipts[0];
		requireValid(item.kind === 'machine');
		const billed = machine ?? item.size;
		requireValid(receipts.every(r => r.account === account && r.item.kind === 'machine' && r.item.size === billed));
		const last = receipts[receipts.length - 1];
		const fee = amount(row.fee);
		const fixed = await verifyComputerFees(receipts);
		const settlement = receipts.find(r => r.status === 'settled');
		if (!machine) {
			requireValid(fixed?.kind === 'snapshot_day' && sameAmount(fixed.amount, fee));
		} else if (settlement) {
			requireValid(fixed ? fixed.kind === 'start' && sameAmount(fixed.amount, fee) : sameAmount(fee, '0.000000000000'));
			const seconds = instant(row.stop) - instant(row.start);
			const { lines } = settlement;
			requireValid(seconds === 0 ? lines.length === 0 : lines.length === 1 && lines[0].quantity === seconds);
		} else {
			requireValid(coveredStartFee(last, fee));
		}
		return {
			id,
			fee,
			size: billed,
			status: last.status,
			receipts: receipts.map(r => ({ sequence: r.sequence, event: r.event, status: r.status, ...headline(r) }))
		};
	}
	const runs = await Promise.all(rows(data.runs).map(async row => {
		const state: RunState = runState(row.state);
		const machine = size(row.size);
		const result = await history(row, machine);
		if (state === 'pending') requireValid(data.blocked && result.status === 'pending');
		if (state === 'running') requireValid(result.status === 'held');
		if (state === 'refused') requireValid(result.status === 'released' || result.status === 'denied');
		if (state === 'kept' || state === 'removed') requireValid(result.status === 'settled' || result.status === 'corrected');
		return {
			...result, state, expires: instant(row.expires),
			start: row.start === null ? null : instant(row.start),
			stop: row.stop === null ? null : instant(row.stop)
		} as const;
	}));
	const storage = await Promise.all(rows(data.storage).map(async row => ({
		...await history(row), snapshot: identifier(row.snapshot)
	})));
	const snapshots = rows(data.snapshots).map(row => ({
		id: identifier(row.id), name: identifier(row.name), size: size(row.size), expires: instant(row.expires), paid: flag(row.paid)
	}));
	requireValid(new Set(snapshots.map(s => s.id)).size === snapshots.length);
	return {
		account, as_of: instant(data.as_of),
		balance: {
			spendable: amount(balance.spendable), held: amount(balance.held),
			monthly: role === 'owner' ? amount(balance.monthly) : null,
			wallet: role === 'owner' ? amount(balance.wallet) : null
		},
		active: count(data.active), limit: count(data.limit), saved_slots: count(data.saved_slots),
		starts: { per_minute: count(starts.per_minute), per_hour: count(starts.per_hour), per_day: count(starts.per_day) },
		sizes: rows(data.sizes).map(row => ({ size: size(row.size), hourly: amount(row.hourly) })),
		next_fee: data.next_fee === null ? null : amount(data.next_fee),
		retry_at: data.retry_at === null ? null : instant(data.retry_at),
		snapshot_fee: amount(data.snapshot_fee), extra_day: amount(data.extra_day),
		blocked: flag(data.blocked), runs, storage, snapshots
	};
}
