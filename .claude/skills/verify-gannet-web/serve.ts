#!/usr/bin/env node
// Serves the built Worker with the synthetic accounts until it gets SIGTERM.
//   node .claude/skills/verify-gannet-web/serve.ts <run-folder> [seed]
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { accounts } from '../../../tests/support/accounts.ts';
import { startSite } from '../../../tests/support/amounts.ts';

const [folder, seed = '1'] = process.argv.slice(2);
if (!folder) throw Error('Name a folder for this run');
mkdirSync(folder, { recursive: true });
const file = join(folder, 'site.json');
const all = accounts(Number(seed));
// Miniflare stops the Worker and ends this process on the same signal, so this handler must come before it.
process.once('SIGTERM', () => rmSync(file, { force: true }));
const { url, ticket } = await startSite(all);
writeFileSync(file, JSON.stringify({ url, ticket, seed: Number(seed), pid: process.pid }), { mode: 0o600, flag: 'wx' });
console.log(`ready ${url} with ${all.map((a) => a.id).join(', ')}`);
