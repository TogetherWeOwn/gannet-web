// Usage: node scripts/check-contract.ts <file-or-dir>...
// Parses every JSON fixture with the same parser the site uses. Exits 1 if any fixture is incompatible.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseCapacity, parseCatalog, parseReceipt } from '../src/lib/contract.ts';

function files(path: string): string[] {
	if (!statSync(path).isDirectory()) return [path];
	return readdirSync(path).flatMap((name) => files(join(path, name)));
}

function parserFor(file: string): (v: unknown) => unknown {
	const name = basename(file);
	if (name.startsWith('catalog')) return parseCatalog;
	if (name.startsWith('capacity')) return parseCapacity;
	return parseReceipt;
}

let failed = 0;
for (const file of process.argv.slice(2).flatMap(files).filter((f) => f.endsWith('.json'))) {
	try {
		parserFor(file)(JSON.parse(readFileSync(file, 'utf8')));
		console.log(`ok    ${file}`);
	} catch (e) {
		failed++;
		console.log(`FAIL  ${file}  ${(e as Error).message}`);
	}
}
process.exit(failed ? 1 : 0);
