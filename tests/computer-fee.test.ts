import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fixtures, parseReceipts, version, type Receipts } from '@gannet/contract';
import { history, type Membership } from '../src/lib/server/gateway.ts';

// Stored T9 histories from Core 849d617. The snapshot settlement has no runtime lines.
const paid = JSON.parse(readFileSync(new URL('./support/paid-computers.json', import.meta.url), 'utf8'));
const start = parseReceipts(JSON.stringify(paid.start));
const day = parseReceipts(JSON.stringify(paid.snapshot_day));
const ordinary = parseReceipts(fixtures[version]['receipts/req-split.json']);

function read(rows: Receipts) {
	const { account, request, balance } = rows[rows.length - 1];
	const member: Membership = {
		dashboard: {
			account, user: 'ana', name: 'Test', kind: 'team', role: 'owner', keys: [], balance,
			requests: [{ request, events: rows.map(({ event, sequence }) => ({ event, sequence })) }]
		},
		send: async () => Response.json(rows)
	};
	return history(member, request);
}

test('the signed dashboard reader preserves starts, snapshot days and ordinary receipts', async () => {
	assert.deepEqual(await read(start), paid.start);
	assert.deepEqual(await read(day), paid.snapshot_day);
	assert.deepEqual(await read(ordinary), ordinary);
});

test('invalid fee details withhold the history even when the rc.4 fields decode', async () => {
	const amount = '0.150000000000';
	for (const computer_fee of [
		null, {}, [], { start: 0.15 }, { start: '0.000000000000' }, { start: '0.15' }, { start: '9223372.036854775808' },
		{ start: amount, snapshot_day: amount }, { start: amount, private_note: 'internal' }, { unknown: amount }
	]) {
		const damaged = { ...start[1], computer_fee };
		await assert.rejects(read([start[0], damaged]), /Invalid computer fee/);
	}
	const early = { ...start[0], computer_fee: { start: amount } };
	await assert.rejects(read([early, start[1]]), /Invalid computer fee/);
	const model = parseReceipts(fixtures[version]['receipts/req-settled.json']);
	const wrongItem = { ...model[1], computer_fee: { start: amount } };
	await assert.rejects(read([model[0], wrongItem]), /Invalid computer fee/);
});
