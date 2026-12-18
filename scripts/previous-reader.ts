// Build the supported M3 receipt component and its own pinned reader from a read-only
// archive. Supply live histories as page data in place of its fixed example manifest.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { compile } from 'svelte/compiler';

const revision = 'ca103d5265813503a60f1c086598af6e24c2026d';
const dir = mkdtempSync(resolve('.svelte-kit/prior-'));
try {
	const files = execFileSync('git', ['archive', revision, 'src/lib', 'vendor', 'contract']);
	execFileSync('tar', ['-xf', '-', '-C', dir], { input: files });
	const pin = JSON.parse(readFileSync(resolve(dir, 'contract/gannet-contract.pin.json'), 'utf8'));
	const pkg = resolve(dir, pin.tarball);
	if (createHash('sha256').update(readFileSync(pkg)).digest('hex') !== pin.sha256) throw Error('Wrong prior pin');
	execFileSync('tar', ['-xzf', pkg, '-C', dir]);
	await build({
		stdin: {
			contents: `
				import { render } from 'svelte/server';
				import { fixtures } from '@gannet/contract';
				import Receipt from '#lib/Receipt.svelte';
				import { createClient, version, parseCatalog } from '#lib/contract.ts';
				export async function previous(baseUrl, token, request) {
					const client = createClient({ baseUrl, fetch: (url) => fetch(url, { headers: { authorization: 'Bearer ' + token } }) });
					const value = await client.listReceipts(request);
					const models = parseCatalog(fixtures[version]['catalog.json']).models;
					const data = { request, href: '', command: '', history: {state: 'ok', value}, models };
					return { value, html: render(Receipt, { props: { data } }).body };
				}
			`,
			resolveDir: dir
		},
		plugins: [{
			name: 'prior-receipt',
			setup(ctx) {
				ctx.onLoad({ filter: /\.svelte$/ }, ({ path }) => ({
					contents: compile(readFileSync(path, 'utf8'), { filename: path, generate: 'server', runes: true }).js.code
				}));
			}
		}],
		alias: { '#lib': resolve(dir, 'src/lib'), '@gannet/contract': resolve(dir, 'package/index.js') },
		bundle: true, format: 'esm', platform: 'node', outfile: '.svelte-kit/previous.mjs'
	});
} finally {
	rmSync(dir, { recursive: true, force: true });
}
