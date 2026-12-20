import { openapi } from '@gannet/contract';
import type { Amount, Receipt, Receipts, Split } from './contract.ts';

type ComputerFee = { kind: 'start' | 'snapshot_day'; amount: Amount };
const amountPattern = new RegExp((openapi.components.schemas.Amount as { pattern: string }).pattern, 'u');

// Compare only amounts already decoded as fixed 12-place decimals. Never price usage here.
const units = (amount: Amount) => BigInt(amount.replace('.', ''));
export const sameAmount = (a: Amount, b: Amount) => units(a) === units(b);
export const atMost = (fee: Amount, limit: Amount) => units(fee) <= units(limit);

function balanced(split: Split) {
	return units(split.monthly) + units(split.wallet) === units(split.total);
}

function invalid(): never {
	throw new Error('Invalid computer fee');
}

// rc.4 preserves additive members. Check the fee before comparing it to the decoded splits.
function detail(receipt: Receipt): ComputerFee | undefined {
	if (!('computer_fee' in receipt)) return;
	const fee = receipt.computer_fee;
	if (receipt.status !== 'settled' || receipt.item.kind !== 'machine'
		|| !fee || typeof fee !== 'object' || Array.isArray(fee)) return invalid();

	const entries: [string, unknown][] = Object.entries(fee);
	if (entries.length !== 1) return invalid();
	const [kind, amount] = entries[0];
	if ((kind !== 'start' && kind !== 'snapshot_day') || typeof amount !== 'string'
		|| !amountPattern.test(amount) || units(amount) === 0n) return invalid();
	return { kind, amount };
}

export function computerFee(receipt: Receipt): ComputerFee | undefined {
	const fee = detail(receipt);
	if (receipt.status !== 'settled' || receipt.item.kind !== 'machine') return;
	const { lines, charged, released } = receipt;
	if (fee?.kind === 'snapshot_day') {
		if (!/^vm-day:[a-f0-9]{32}$/.test(receipt.event) || lines.length !== 0) return invalid();
	} else if (receipt.event.startsWith('vm-day:') || (fee && !/^vm-settle:[a-f0-9]{32}$/.test(receipt.event))) {
		return invalid();
	}

	// A missing fee means zero. It must not hide an unexplained difference in the charge.
	const fixed = fee ? units(fee.amount) : 0n;
	if (!balanced(charged) || !balanced(released) || fixed > units(charged.wallet)
		|| lines.some(line => line.meter !== 'machine_seconds' || line.per !== 'hour')
		|| lines.reduce((sum, line) => sum + units(line.amount), fixed) !== units(charged.total)) return invalid();
	return fee;
}

// Both signed readers check the entire history, including a settlement followed by a refund.
export async function verifyComputerFees(receipts: Receipts) {
	let fixed: ComputerFee | undefined;
	for (const receipt of receipts) {
		const fee = computerFee(receipt);
		if (!fee) continue;
		// Core account::event uses the first 16 bytes of the request digest.
		const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(receipt.request));
		const suffix = Array.from(new Uint8Array(digest, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
		if (!receipt.event.endsWith(':' + suffix)) return invalid();
		fixed = fee;
	}
	return fixed;
}

export function coveredStartFee(receipt: Receipt, quote: Amount) {
	if (receipt.status === 'held') return units(quote) <= units(receipt.held.wallet);
	if (receipt.status === 'pending') return units(quote) <= units(receipt.disputed.wallet);
	return units(quote) === 0n;
}
