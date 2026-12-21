// gannet-core#32: a computer history can be larger than a Worker can hold. Web names the largest reply it reads. Core
// answers with the whole view if it fits, and otherwise with the jobs that can still be stopped.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { intent, type Command } from '../src/lib/server/computers.ts';
import { fixtureView } from '../src/lib/server/test/computers.ts';
import { Directory, seed } from '../src/lib/server/test/identity.ts';

const directory = new Directory();
const { users, teams } = seed(directory, 'scope');
const access = directory.switchTo(directory.signIn(users.ana)!, teams.first);
assert(access && access !== 'not_found');
const owner = access;
const core = 'acct_fixture', key = `gnt.${core}.${'a'.repeat(24)}.${'b'.repeat(64)}`;
const env: Record<string, unknown> = { GANNET_COMPUTER_KEYS: JSON.stringify([{ account: teams.first, user: users.ana, core, key }]) };
(globalThis as any).boundedEnv = env;
registerHooks({ resolve: (spec, context, next) => spec === 'cloudflare:workers'
	? { shortCircuit: true, url: 'data:text/javascript,export const env = globalThis.boundedEnv' } : next(spec, context) });
const { load, actions } = await import('../src/routes/account/computers/+page.server.ts');

const MOST_BYTES = 4 * 1024 * 1024;
const zero = '0.000000000000';
const stop: Command = { request: 'end', action: { op: 'stop', source: 'one' } };
// What Core sends when the whole view is too large: some of its jobs, and none of its other records.
const jobs = (view: any, only: (run: any) => boolean = r => r.state === 'running' || r.state === 'pending'): any => ({
	contract: 'gannet.computers.jobs.v1', account: view.account, user: users.ana, as_of: view.as_of, active: view.active,
	blocked: view.blocked, runs: view.runs.filter(only), next: null as string | null
});
const named = (r: any): boolean => r.id === 'one';
const running = jobs(fixtureView('one'));
const lost = jobs(fixtureView('one', true), named);
// The fixture's kept job stopped at its limit. This one stopped earlier, because someone asked.
const settled = (() => {
	const view = jobs(fixtureView(), r => r.id === 'machine2');
	return { ...view, runs: view.runs.map((r: any) => ({ ...r, expires: r.expires + 120 })) };
})();

// Sends a body the way a service binding does, in chunks.
const body = (text: string, end = (c: ReadableStreamDefaultController) => c.close()) => {
	const bytes = new TextEncoder().encode(text);
	let at = 0;
	return new Response(new ReadableStream({
		pull(controller) {
			if (at >= bytes.length) return end(controller);
			controller.enqueue(bytes.slice(at, at += 65521));
		}
	}, { highWaterMark: 0 }), { headers: { 'content-type': 'application/json' } });
};
// What a browser gets for a read and for a command, from the routes themselves.
async function browse(reply: () => Response, input?: Command, search = '', role: 'owner' | 'member' = 'owner') {
	const sent: Request[] = [];
	env.GATEWAY = { fetch: async (request: Request) => { sent.push(request); return reply(); } };
	const locals = { access: { ...owner, role } } as any, url = new URL('https://web.example/account/computers' + search);
	if (!input) return { read: await load({ locals, url } as any) as any, sent };
	const form = new URLSearchParams({ request: input.request, intent: await intent(locals.access, input.request), ...(input.action as object) });
	const answer: any = await actions.default({ request: new Request(url, { method: 'POST', body: form }), locals } as any).catch(e => e);
	return { status: answer.status, message: answer.data?.message, sent };
}
const refused = async (reply: () => Response, why: string) => {
	for (const role of ['owner', 'member'] as const) {
		const { read, sent } = await browse(reply, undefined, '', role);
		assert.deepEqual([read.state, read.view, sent.length], ['unknown', null, 1], why);
	}
	const { status, message, sent } = await browse(reply, stop);
	assert.deepEqual([status, sent.length], [503, 1], why);
	assert.match(message!, /No confirmation for request end/);
};

test('every read and command names the largest reply that Web reads', async () => {
	const whole = () => Response.json({ ...fixtureView('one'), user: users.ana });
	const read = await browse(whole);
	assert.equal(read.read.view.limited, false);
	const command = await browse(whole, { request: 'one', action: { op: 'create', size: 'default', seconds: 3600, max_fee: zero } });
	assert.equal(command.status, 303);
	for (const [sent] of [read.sent, command.sent]) assert.equal(sent.url, 'https://gateway.internal/v1/computers?max_bytes=' + MOST_BYTES);
	assert.equal(command.sent[0].headers.get('authorization'), 'Bearer ' + key);
});

test('a history too long for one reply keeps its jobs and Stop, and shows no amount', async () => {
	for (const role of ['owner', 'member'] as const) {
		const { read } = await browse(() => body(JSON.stringify(running)), undefined, '', role);
		const { id, size, start, expires } = running.runs[0];
		assert.deepEqual(read.view, { account: core, as_of: running.as_of, limited: 'jobs', next: null, runs: [{ id, size, state: 'running', start, expires }] });
		assert.equal(read.state, 'ready');
		// Both are random text, which can spell anything.
		const { request, intent, ...shown } = read;
		assert(request && intent);
		assert.doesNotMatch(JSON.stringify(shown), /\d\.\d{12}|balance|receipt|fee/);
	}
	const target = { request: 'end', action: { op: 'stop', source: 'machine2' } } as const;
	for (const role of ['owner', 'member'] as const) {
		const { status, sent } = await browse(() => body(JSON.stringify(settled)), target, '', role);
		assert.deepEqual([status, sent.length], [303, 1]);
	}
});

test('a lost stop is confirmed as pending and stays listed as pending', async () => {
	const { status, sent } = await browse(() => body(JSON.stringify(lost)), stop);
	assert.deepEqual([status, sent.length], [303, 1]);
	const { read } = await browse(() => body(JSON.stringify(lost)));
	assert.deepEqual(read.view.runs.map((r: any) => [r.id, r.state]), [['one', 'pending']]);
});

test('more jobs than one reply holds are read page by page', async () => {
	const { read } = await browse(() => body(JSON.stringify({ ...running, active: 2, next: 'one' })));
	assert.equal(read.view.next, 'one');
	const following = await browse(() => body(JSON.stringify(running)), undefined, '?after=before-one');
	assert.deepEqual([following.read.state, following.read.view?.runs.length], ['ready', 1]);
	assert.equal(following.sent[0].url, `https://gateway.internal/v1/computers?max_bytes=${MOST_BYTES}&after=before-one`);
	const forged = await browse(() => body(JSON.stringify(running)), undefined, '?after=' + encodeURIComponent('one&max_bytes=9'));
	assert.deepEqual([forged.read.state, forged.sent.length], ['unknown', 0]);
});

test('Web stops reading at its limit, so a larger reply from an older Core is never parsed', async () => {
	// Each chunk is made when Web asks for it. A reader that ignores the limit gets to the end, eight times as far.
	const chunk = new TextEncoder().encode('x'.repeat(65536));
	for (const input of [undefined, stop]) {
		const seen = { bytes: 0, cancelled: false };
		const long = () => new Response(new ReadableStream({
			pull(controller) {
				if (seen.bytes >= 8 * MOST_BYTES) return controller.close();
				seen.bytes += chunk.length;
				controller.enqueue(chunk);
			},
			cancel() { seen.cancelled = true; }
		}, { highWaterMark: 0 }));
		const { read, status, sent } = await browse(long, input);
		assert.deepEqual([read?.state ?? status, sent.length], [input ? 503 : 'unknown', 1]);
		assert.deepEqual(seen, { bytes: MOST_BYTES + chunk.length, cancelled: true });
	}
});

test('an interrupted reply confirms nothing and is not sent again', async () => {
	for (const text of [JSON.stringify(lost), JSON.stringify({ ...fixtureView('one', true), user: users.ana })]) {
		await refused(() => body(text.slice(0, -40)), 'cut short');
		await refused(() => body(text, c => c.error(new Error('connection lost'))), 'broken at the end');
	}
	await refused(() => new Response(null), 'empty');
	await refused(() => new Response(new Blob([JSON.stringify(lost), new Uint8Array([0xc3])])), 'half a character after the end');
	await refused(() => { throw new Error('no reply'); }, 'lost');
});

test('a contradiction in the jobs withholds them all', async () => {
	const change = (changes: object, run: object = {}) => JSON.stringify({ ...lost, ...changes, runs: lost.runs.map((r: any) => ({ ...r, ...run })) });
	const { receipts, start } = lost.runs[0];
	await browse(() => body(change({})), stop).then(({ status }) => assert.equal(status, 303));
	for (const [why, text] of Object.entries({
		'another account': change({ account: 'acct_other' }),
		'another user': change({ user: users.ben }),
		'an unknown contract': change({ contract: 'gannet.computers.jobs.v2' }),
		'a pending job while Core sells': change({ blocked: false }),
		'fewer active jobs than listed': change({ active: 0 }),
		'a next page after another job': change({ active: 3, next: 'two' }),
		'a next page with no other active job': change({ next: 'one' }),
		'a next page after no job': JSON.stringify({ ...lost, runs: [], next: 'one' }),
		'no word on a next page': change({ next: undefined }),
		'a balance that is not a count': change({ active: '1' }),
		'a start after the time limit': change({}, { start: lost.runs[0].expires + 1 }),
		'a running job that awaits its stop': change({}, { state: 'running' }),
		'a pending job with a stop': change({}, { stop: start + 1 }),
		'another size than its receipts': change({}, { size: 'large' }),
		'a fee its receipts do not cover': change({}, { fee: '99.000000000000' }),
		'a missing receipt': change({}, { receipts: receipts.slice(1) }),
		'receipts of another job': change({}, { id: 'other' }),
		'one job twice': JSON.stringify({ ...lost, active: 2, runs: [...lost.runs, ...lost.runs] }),
		'one ledger number twice': JSON.stringify({ ...lost, active: 3, runs: [...lost.runs, { ...running.runs[0], id: 'two', receipts: running.runs[0].receipts.map((r: any) => ({ ...r, request: 'two', event: 'two' })) }] }),
		'a repeated key': change({}).replace('"active":', '"active":7,"active":'),
		'other bytes than Core writes': change({}) + ' '
	})) await refused(() => body(text), why);
});

test('a flag that is not a boolean withholds the jobs and confirms nothing', async () => {
	const target: Command = { request: 'end', action: { op: 'stop', source: 'machine2' } };
	const asked: [object, Command | undefined][] = [[lost, stop], [settled, target], [running, undefined], [lost, undefined]];
	for (const blocked of ['false', 'true', '', 0, 1, null, [], [false], {}, undefined]) {
		const why = 'blocked is ' + JSON.stringify(blocked);
		for (const [view, command] of asked) {
			const { read, status, sent } = await browse(() => body(JSON.stringify({ ...view, blocked })), command);
			assert.deepEqual([read?.state ?? status, sent.length], [command ? 503 : 'unknown', 1], why);
		}
	}
	// The same flag in a whole view.
	const { status } = await browse(() => body(JSON.stringify({ ...fixtureView('one', true), user: users.ana, blocked: 'false' })), stop);
	assert.equal(status, 503);
});

test('a Stop is confirmed only by a reply with that one job and no next page', async () => {
	const target: Command = { request: 'end', action: { op: 'stop', source: 'machine2' } };
	const one = running.runs[0];
	for (const [why, view, input] of [
		['a next page after the stopped job', { ...settled, active: 9, next: 'machine2' }, target],
		['a next page after the pending job', { ...lost, active: 9, next: 'one' }, stop],
		['another job beside the stopped one', { ...settled, active: 9, runs: [...settled.runs, one] }, target],
		['another job beside the pending one', { ...lost, active: 9, runs: [settled.runs[0], ...lost.runs] }, stop]
	] as [string, object, Command][]) {
		const { status, message, sent } = await browse(() => body(JSON.stringify(view)), input);
		assert.deepEqual([status, sent.length], [503, 1], why);
		assert.match(message!, /No confirmation for request end/);
	}
});

test('a page lists open jobs in ID order after the job that it was asked for', async () => {
	const { runs: [one] } = running;
	const renamed = (id: string, by: number) => ({ ...one, id, receipts: one.receipts.map((r: any) => ({ ...r, request: id, event: id, sequence: r.sequence + by })) });
	const page = (...runs: object[]) => () => body(JSON.stringify({ ...running, active: 9, runs }));
	const state = async (reply: () => Response, search = '') => (await browse(reply, undefined, search)).read.state;
	assert.equal(await state(page(one, renamed('two', 50))), 'ready');
	assert.equal(await state(page(renamed('two', 50), one)), 'unknown', 'out of order');
	assert.equal(await state(page(one), '?after=one'), 'unknown', 'the job before the page');
	assert.equal(await state(page(one), '?after=two'), 'unknown', 'a job from an earlier page');
	assert.equal(await state(() => body(JSON.stringify(settled))), 'unknown', 'a job that has ended');
	assert.equal(await state(() => body(JSON.stringify({ ...running, active: 9, runs: [], next: 'two' })), '?after=two'), 'unknown', 'the same page again');
});

test('jobs confirm only the Stop of a job they show, never another command', async () => {
	const reply = (view: object) => () => body(JSON.stringify(view));
	const machine2 = { request: 'end', action: { op: 'stop', source: 'machine2' } } as const;
	for (const [why, view, input] of [
		['the job still runs', running, stop],
		['the job is not shown', settled, stop],
		['no job is shown', { ...running, active: 0, runs: [] }, stop],
		['the job reached its time limit by itself', jobs(fixtureView(), r => r.id === 'machine2'), machine2],
		['the ID is a job', settled, { ...machine2, request: 'machine2' }],
		['create', running, { request: 'one', action: { op: 'create', size: 'default', seconds: 3600, max_fee: zero } }],
		['remove', { ...settled, runs: settled.runs.map((r: any) => ({ ...r, state: 'removed' })) }, { request: 'end', action: { op: 'remove', source: 'machine2' } }],
		['delete a snapshot', running, { request: 'end', action: { op: 'delete_snapshot', source: 'snap' } }],
		['snapshot', running, { request: 'end', action: { op: 'snapshot', source: 'one', name: 'build', max_fee: zero } }],
		['renew', running, { request: 'end', action: { op: 'renew', source: 'snap', max_fee: '0.080000000000' } }]
	] as [string, object, Command][]) {
		const { status, sent } = await browse(reply(view), input);
		assert.deepEqual([status, sent.length], [503, 1], why);
	}
});
