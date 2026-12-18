// Verifies the vendored @gannet/contract tarball against its pin, and that the installed package is
// exactly that tarball, with every embedded contract file matching its own SHA256SUMS.
//   node scripts/contract.ts check
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtures, version } from '@gannet/contract';

const PIN = 'contract/gannet-contract.pin.json';
const pin = JSON.parse(readFileSync(PIN, 'utf8')) as {
	package: string;
	version: string;
	tarball: string;
	sha256: string;
	reviewed: boolean;
	source: Record<string, unknown>;
	previous_manifest_sha256: Record<string, string>;
};

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const fail = (message: string): never => {
	console.error(`contract: ${message}`);
	process.exit(1);
};

const tarball = readFileSync(pin.tarball);
if (sha256(tarball) !== pin.sha256) fail(`${pin.tarball} sha256 ${sha256(tarball)} is not the pinned ${pin.sha256}`);
if (version !== pin.version) fail(`installed @gannet/contract ${version} is not the pinned ${pin.version}`);

const unpacked = mkdtempSync(join(tmpdir(), 'gannet-contract-'));
execFileSync('tar', ['-xzf', pin.tarball, '-C', unpacked]);
for (const file of readdirSync(join(unpacked, 'package'))) {
	const installed = readFileSync(join('node_modules/@gannet/contract', file));
	if (!installed.equals(readFileSync(join(unpacked, 'package', file)))) fail(`node_modules/@gannet/contract/${file} differs from ${pin.tarball}`);
}

for (const [v, files] of Object.entries(fixtures) as [string, Record<string, string>][]) {
	const sums = files['SHA256SUMS'];
	for (const line of sums.trim().split('\n')) {
		const [hash, file] = line.split(/\s+/);
		if (sha256(files[file]) !== hash) fail(`${v}/${file} does not match its SHA256SUMS`);
	}
	const listed = sums.trim().split('\n').length;
	if (listed !== Object.keys(files).length - 1) fail(`${v} has files missing from SHA256SUMS`);
	const previous = pin.previous_manifest_sha256[v];
	if (previous !== undefined && sha256(sums) !== previous) fail(`${v} SHA256SUMS changed since it was pinned (${previous})`);
	console.log(`ok ${v}: ${listed} files match SHA256SUMS ${sha256(sums)}`);
}

console.log(`ok ${pin.package} ${pin.version} ${pin.sha256} ${pin.reviewed ? 'reviewed' : 'CANDIDATE, NOT REVIEWED'}`);
