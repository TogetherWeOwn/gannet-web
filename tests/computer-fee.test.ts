import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fixtures, parseReceipts, version, type Receipts } from '@gannet/contract';
import { computerFee } from '../src/lib/computer-fee.ts';
import { computerView } from '../src/lib/server/computer-view.ts';
import { history, type Membership } from '../src/lib/server/gateway.ts';
import { fixtureView } from '../src/lib/server/test/computers.ts';

// Stored T9 histories from Core 849d617. The snapshot settlement has no runtime lines.
const paid = JSON.parse(readFileSync(new URL('./support/paid-computers.json', import.meta.url), 'utf8'));
const start = parseReceipts(JSON.stringify(paid.start));
const day = parseReceipts(JSON.stringify(paid.snapshot_day));
const ordinary = parseReceipts(fixtures[version]['receipts/req-split.json']);
const zero = '0.000000000000';

function computers(rows: Receipts, fee: string, storage = false) {
	const { account, request: id } = rows[0];
	const row = { id, fee, receipts: rows };
	const job = { size: 'default', state: 'removed', start: 0, stop: 1, expires: 1 };
	// The snapshot was made from the job before it.
	const source = { ...job, id: start[0].request, fee: '0.150000000000', receipts: paid.start };
	return computerView(JSON.stringify({
		...fixtureView(), account,
		runs: [storage ? source : { ...row, ...job }],
		storage: storage ? [{ ...row, snapshot: id }] : []
	}), account);
}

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

for (const kind of ['start', 'snapshot_day'] as const) {
	const storage = kind === 'snapshot_day';
	const fee = paid[kind][1].computer_fee[kind];
	test(`${kind} must balance even when both copies of the fee agree`, async (t) => {
		for (const fault of ['inflated', 'missing', 'wrong kind', 'wallet short', 'charge split', 'release split', 'wrong request']) {
			await t.test(fault, async () => {
				const rows = structuredClone(paid[kind]);
				const s = rows[1];
				let rowFee = fee;
				switch (fault) {
					case 'inflated': rowFee = s.computer_fee[kind] = '0.200000000000'; break;
					case 'missing': delete s.computer_fee; rowFee = zero; break;
					case 'wrong kind': s.computer_fee = { [storage ? 'start' : 'snapshot_day']: fee }; break;
					case 'wallet short':
						s.charged.wallet = storage ? '0.079999999999' : '0.149999999999';
						s.charged.monthly = storage ? '0.000000000001' : '0.000027777778';
						break;
					case 'charge split': s.charged.wallet = '0.210000000000'; break;
					case 'release split': s.released.wallet = '0.000000000001'; break;
					case 'wrong request': s.event = s.event.split(':')[0] + ':' + '0'.repeat(32); break;
				}
				await assert.rejects(read(rows), /Invalid computer fee/);
				await assert.rejects(computers(rows, rowFee, storage));
			});
		}
	});

	test(`${kind} is checked on the original settlement even after correction`, async () => {
		const rows = structuredClone(paid[kind]);
		const { held, ...base } = rows[0];
		const { event, sequence, charged } = rows[1];
		rows.push({
			...base, status: 'corrected', event: 'refund', sequence: sequence + 1,
			reason: 'billing_error', corrects: { event, sequence }, refunded: charged, balance: rows[1].balance
		});
		assert.deepEqual(await read(rows), rows);
		const view = await computers(rows, fee, storage);
		assert(!view.limited);
		assert.equal((storage ? view.storage : view.runs)[0].status, 'corrected');
		await assert.rejects(computers(rows, zero, storage));
		rows[1].computer_fee[kind] = '0.200000000000';
		await assert.rejects(computers(rows, '0.200000000000', storage));
		await assert.rejects(read(rows), /Invalid computer fee/);
	});
}

test('one unit in the twelfth place matters even above the safe integer range', async () => {
	const rows = structuredClone(paid.start);
	const s = rows[1];
	s.charged.monthly = s.lines[0].amount = '90000.000027777777';
	s.charged.total = '90000.150027777777';
	rows[0].held = { ...s.charged };
	assert.equal(computerFee(s)?.amount, '0.150000000000');
	await computers(rows, s.computer_fee.start);
	s.lines[0].amount = '90000.000027777778';
	assert.throws(() => computerFee(s), /Invalid computer fee/);
	await assert.rejects(computers(rows, s.computer_fee.start));
	await assert.rejects(read(rows), /Invalid computer fee/);
});

test('no fee on included runtime or a pending hold, even when a start fee is reserved', async () => {
	const data = fixtureView('waiting', true);
	data.runs[0].fee = '0.080000000000';
	const view = await computerView(JSON.stringify(data), data.account);
	assert(!view.limited);
	assert.deepEqual(view.runs.map(r => r.status), ['pending', 'settled', 'settled']);
	for (const run of data.runs) {
		const rows = parseReceipts(JSON.stringify(run.receipts));
		assert.deepEqual(await read(rows), rows);
		assert.equal(computerFee(rows[1]), undefined);
	}
	data.runs[0].fee = '0.100000000001';
	await assert.rejects(computerView(JSON.stringify(data), data.account));
	data.runs[0].fee = zero;
	Object.assign(data.runs[0].receipts[1], { computer_fee: { start: '0.080000000000' } });
	await assert.rejects(computerView(JSON.stringify(data), data.account));
});
