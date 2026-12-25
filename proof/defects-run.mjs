// Puts back each defect on its own, runs tests/history-budget.test.ts against it, and lists which tests fail.
import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { defects as all, helper } from './defects.mjs';

// Give a part and a count to share the defects between machines.
const [part = 0, parts = 1] = process.argv.slice(2).map(Number), defects = all.filter((_, i) => i % parts === part);

const dir = 'src/lib/server/', source = readFileSync(dir + 'computer-view.ts', 'utf8'), made = [dir + 'zz-helper.ts'];
writeFileSync(made[0], helper);
for (const [id, , ...edits] of defects) {
	let text = source;
	for (const [from, to] of edits) {
		if (text.split(from).length !== 2) throw new Error(`${id}: the old text occurs ${text.split(from).length - 1} times`);
		text = text.replace(from, () => to);
	}
	made.push(`${dir}zz-${id}.ts`);
	writeFileSync(made.at(-1), text);
}
const exec = (command, args, env = {}) => new Promise(done => {
	const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
	let out = '';
	for (const stream of [child.stdout, child.stderr]) stream.on('data', d => out += d);
	child.on('close', code => done({ code, out }));
});
const run = (view, ...args) => exec('node', ['--test', '--test-reporter=tap', '--experimental-test-module-mocks', ...args, 'tests/history-budget.test.ts'],
	{ NODE_OPTIONS: `--import=${new URL('./redirect.mjs', import.meta.url).pathname}`, PROOF_VIEW: view });
const results = (out, failed) => [...out.matchAll(failed ? /^\s*not ok \d+ - (.*)$/gm : /^\s*ok \d+ - (.*)$/gm)].map(m => m[1].replace(/ # (?!SKIP).*/, '')).filter(n => !/SKIP|\.test\.ts/.test(n));

const types = await exec('npx', ['svelte-check', '--tsconfig', './tsconfig.json', '--output', 'machine']);
console.log('type errors in a defect:', types.out.split('\n').filter(l => /ERROR/.test(l) && l.includes('zz-')).join('\n') || 'none');

const clean = await run('computer-view.ts');
console.log(`clean: exit ${clean.code}, passed ${JSON.stringify(results(clean.out))}`);
if (clean.code) console.log(clean.out);
for (const name of results(clean.out)) {
	const alone = await run('computer-view.ts', `--test-name-pattern=^${name}$`);
	console.log(`alone: exit ${alone.code}, passed ${JSON.stringify(results(alone.out))}`);
}
const old = ['a crowded history stops at the work budget', "an owner's long history does not read every job for each snapshot"];
const rows = [], queue = [...defects];
await Promise.all(Array.from({ length: 4 }, async () => {
	for (let next; (next = queue.shift());) {
		const [id, what] = next, start = Date.now(), { code, out } = await run(`zz-${id}.ts`), failed = results(out, true);
		const by = names => names.length ? names.join('; ') : '-';
		rows.push(`| ${id} | ${what} | ${by(failed.filter(n => old.includes(n)))} | ${by(failed.filter(n => !old.includes(n)))} | ${code ? 'caught' : 'MISSED'} |`);
		console.log(`${id} exit ${code} ${Math.round((Date.now() - start) / 1000)} s`, JSON.stringify([...out.matchAll(/(?:ran one block|no longer counts|\d+ !== \d+|more than 60)[^\n]*/g)].map(m => m[0]).slice(0, 6)));
	}
}));
console.log('| ID | Put back | CPU tests from main | New tests | Result |\n|---|---|---|---|---|\n' + rows.sort().join('\n'));
for (const file of made) rmSync(file);
console.log('Proof run only. This commit is not for merging.');
process.exitCode = 1;
