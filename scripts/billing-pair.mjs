// Run only on an isolated hosted runner with both reviewed checkouts.
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeOwner } from '../tests/support/billing-owner.ts';

const core = process.env.GANNET_CORE;
if (!core || !isAbsolute(core)) throw new Error('Set GANNET_CORE to the absolute path of the paired Core checkout.');
const tests = join(core, 'crates/gateway/test');
const web = readFileSync(new URL('../src/lib/server/billing-wire.ts', import.meta.url));
if (!web.equals(readFileSync(join(tests, 'web/billing-wire.ts')))) {
	throw new Error('The Web billing client differs from the client checked by Core.');
}
const { runPaired } = await import(pathToFileURL(join(tests, 'stripe.mjs')).href);
await runPaired(makeOwner);
