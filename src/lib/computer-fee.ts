import { openapi } from '@gannet/contract';
import type { Amount, Receipt } from './contract.ts';

type ComputerFee = { kind: 'start' | 'snapshot_day'; amount: Amount };
const amountPattern = new RegExp((openapi.components.schemas.Amount as { pattern: string }).pattern, 'u');

// rc.4 keeps additive members but does not check this one.
export function computerFee(receipt: Receipt): ComputerFee | undefined {
	if (!('computer_fee' in receipt)) return;
	const fee = receipt.computer_fee;
	if (receipt.status !== 'settled' || receipt.item.kind !== 'machine'
		|| !fee || typeof fee !== 'object' || Array.isArray(fee)) throw new Error('Invalid computer fee');

	const entries: [string, unknown][] = Object.entries(fee);
	if (entries.length !== 1) throw new Error('Invalid computer fee');
	const [kind, amount] = entries[0];
	if ((kind !== 'start' && kind !== 'snapshot_day') || typeof amount !== 'string'
		|| !amountPattern.test(amount) || !/[1-9]/.test(amount)) throw new Error('Invalid computer fee');
	return { kind, amount };
}
