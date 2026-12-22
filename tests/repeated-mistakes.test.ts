// Each rule stops a mistake that was made more than once, and keeps lines from past commits that it must still catch.
// src/lib/server/test simulates Core and is not in the product build.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
	.filter((f) => /\.(ts|svelte)$/.test(f) && !f.startsWith('lib/server/test/'))
	.map((f) => [`src/${f}`, readFileSync(`src/${f}`, 'utf8')] as const);

for (const [name, fix, pattern, past] of [
	[
		'no reply is read with json()',
		'json() keeps the last of two members with one name and rounds numbers. Read the reply with exactJson, as src/lib/server/gateway.ts does.',
		/(?<!\brequest)\.json\s*(?:<[^()]*>)?\s*\(\s*\)/g,
		[
			'const { id, token, scope } = await result.json<{ id: string; token: string; scope: string }>();',
			'const billing = readBilling(await response.json(), account.core, action);'
		]
	],
	[
		'no two amounts are compared as text',
		'The contract allows leading zeros, so equal amounts can differ as text. Use sameAmount from src/lib/computer-fee.ts.',
		/(?:fee|amount)\s*[!=]==(?!\s*(?:null|undefined|'[a-z]))|[!=]==\s*(?:'\d+\.\d{12}'|(?:zero|[\w.]*(?:fee|amount))\b(?![.?]))/gi,
		[
			"<button>{view.snapshot_fee === zero ? 'Save included snapshot' : 'Save one day for ' + usd(view.snapshot_fee) + ' from wallet'}</button>",
			"requireValid(fixed?.kind === 'snapshot_day' && fixed.amount === fee);",
			"if (fee !== '0.000000000000' || fixed !== undefined) {"
		]
	],
	[
		'no receipt link is built by hand',
		'A request ID can be "." or hold "?", so a plain path opens the wrong page. Use receiptHref, apiReceiptsPath or simReceiptsPath from src/lib/receipts.ts.',
		/\/receipts(?:\/|\?request=)(?:\$?\{|['"`]\s*\+)/g,
		[
			'<li><a href="/receipts/{request}"><code>{request}</code></a></li>',
			"return { request: r.request, status: r.status, method: 'GET', path: `/sim/v1/receipts/${r.request}` };",
			'if (request) redirect(303, `/receipts/${encodeURIComponent(request)}`);'
		]
	]
] as const) {
	test(name, () => {
		for (const line of past) assert.ok(line.match(pattern), `The rule no longer catches: ${line}`);
		const found = files.flatMap(([file, text]) =>
			[...text.matchAll(pattern)].map((m) => `${file}:${text.slice(0, m.index).split('\n').length} ${m[0]}`));
		assert.deepEqual(found, [], fix);
	});
}
