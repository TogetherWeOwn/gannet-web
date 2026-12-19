// Proves where the fictional identities and their event routes are compiled in, by scanning the built server.
//   node scripts/test-routes.ts excluded   after `npm run build`: none of the markers may appear
//   node scripts/test-routes.ts included   after `npm run build:test`: every marker must appear
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MARKERS = ['/sim/v1/identity/', 'member_removed', 'access_recovered', 'Ana Ortiz', 'Acme Robotics', 'acct_keys', 'evt-keys-', 'gnt_sim_test_keys', 'outside_fixture'];
const ROOTS = ['.svelte-kit/output', '.svelte-kit/cloudflare'];

const mode = process.argv[2];
if (mode !== 'excluded' && mode !== 'included') {
	console.error('usage: node scripts/test-routes.ts excluded|included');
	process.exit(2);
}

const walk = (dir: string): string[] =>
	readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? walk(path) : [path];
	});

const files = ROOTS.flatMap(walk).filter((f) => /\.(js|mjs|json|html)$/.test(f));
const found = new Map(MARKERS.map((m) => [m, files.filter((f) => readFileSync(f, 'utf8').includes(m))]));
for (const [marker, where] of found) console.log(`${where.length ? 'present' : 'absent '} ${JSON.stringify(marker)} ${where.join(' ')}`);

const wrong = [...found].filter(([, where]) => (mode === 'excluded' ? where.length > 0 : where.length === 0));
console.log(`${wrong.length ? 'FAIL' : 'ok'} test identity ${mode}: scanned ${files.length} files in ${ROOTS.join(', ')}`);
process.exit(wrong.length ? 1 : 0);
