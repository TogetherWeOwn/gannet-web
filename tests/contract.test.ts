import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { ContractError, parseCapacity, parseCatalog, parseReceipt } from '../src/lib/contract.ts';

const read = (path: string): unknown => JSON.parse(readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8'));
const receiptFiles = readdirSync(new URL('../fixtures/v0/receipts', import.meta.url));

test('every v0 fixture parses and references the catalog', () => {
	const catalog = parseCatalog(read('v0/catalog.json'));
	const plans = new Set(catalog.plans.map((p) => p.id));
	const models = new Set(catalog.models.map((m) => m.id));
	assert.equal(plans.size, 6);
	for (const file of ['v0/capacity.json', 'v0/capacity-none.json']) {
		assert.deepEqual(new Set(parseCapacity(read(file)).models.map((m) => m.model_id)), models, file);
	}
	for (const file of receiptFiles) {
		const r = parseReceipt(read(`v0/receipts/${file}`));
		assert.equal(`${r.request_id}.json`, file);
		assert.ok(plans.has(r.plan_id), `${file} plan`);
		assert.ok(models.has(r.model_id), `${file} model`);
	}
});

test('a field added by a newer core is still readable', () => {
	assert.equal(parseReceipt(read('compatible/receipt-extra-field.json')).status, 'final');
});

test('a receipt missing its total is rejected at the boundary', () => {
	assert.throws(() => parseReceipt(read('incompatible/receipt-missing-total.json')), (e: unknown) => {
		return e instanceof ContractError && e.path === 'receipt.total';
	});
});

test('a different contract major is rejected', () => {
	const r = read('v0/receipts/req_sim_ds_final.json') as Record<string, unknown>;
	assert.throws(() => parseReceipt({ ...r, contract: 'gannet.first-use/v1' }), ContractError);
	assert.equal(parseReceipt({ ...r, contract: 'gannet.first-use/v0.3' }).status, 'final');
});
