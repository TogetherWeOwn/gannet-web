import type { Amount, TierId } from './contract.ts';

export type Purchase =
	| { kind: 'subscribe'; tier: TierId; seats: number }
	| { kind: 'add_seats' | 'remove_seats'; seats: number }
	| { kind: 'upgrade'; tier: TierId }
	| { kind: 'topup'; amount: Amount };

export type Action =
	| { op: 'view' }
	| { op: 'quote'; purchase: Purchase }
	| {
		op: 'checkout'; purchase: Purchase; key: string;
		expected_due: Amount; expected_offset: Amount; expected_grant: Amount; expected_reclaim: Amount;
	}
	| { op: 'cancel' | 'disable'; key: string }
	| { op: 'downgrade'; key: string; tier: TierId }
	| { op: 'configure'; key: string; amount: Amount; cap: Amount };

// A checkout as it was sent, with the revision of its quote.
export type Attempt = { action: Extract<Action, { op: 'checkout' }>; revision: number };

// An order of the account that an owner should see before another purchase.
export type Order = { key: string; kind: keyof typeof invoiceKind; state: keyof typeof invoiceState; due: Amount };

export const invoiceKind = {
	subscribe: 'Subscription',
	add_seats: 'Add seats',
	remove_seats: 'Remove seats',
	upgrade: 'Upgrade',
	renew: 'Renewal',
	topup: 'Wallet top-up',
	reload: 'Auto-reload'
} as const;

// Core gives a plan or seats only for a payment that comes in time and fits the account as it is then, and never says when that time ends. A payment for the
// wallet has no such limit. During the review of another order, no payment gives anything.
export const forPlan = ({ kind }: Pick<Order, 'kind'>) => kind !== 'topup' && kind !== 'reload';

export const invoiceState = {
	pending: 'Awaiting payment',
	paid: 'Paid',
	failed: 'Payment failed',
	refunded: 'Refunded',
	review: 'Under review'
} as const;
