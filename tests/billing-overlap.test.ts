import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { actions, load } from '../src/routes/account/billing/+page.server.ts';
import { sealed, unread } from './support/billing-browser.ts';
import upgrade from './support/billing.json' with { type: 'json' };

const ticket = 'e'.repeat(64);
const digest = createHash('sha256').update(ticket).digest('hex');
const url = new URL('https://web.example/account/billing');
const zero = '0.000000000000', due = '200.000000000000';
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
type Fields = Record<string, string>;
type Fate = 'answered' | 'lost before Core' | 'lost after Core';

const buy = (n: number, revision: number): Fields => ({ op: 'checkout', key: id(n), revision: String(revision), kind: 'topup', amount: due,
	expected_due: due, expected_offset: zero, expected_grant: '204.000000000000', expected_reclaim: zero });
// The open checkouts that a browser keeps. Other cookies have what its owner chose and has not seen yet.
const checkouts = (held: Map<string, string>) => [...held.keys()].filter((name) => name.startsWith('gannet_checkout_')).length;
const stop = (op: string, n: number, revision: number): Fields => ({ op, key: id(n), revision: String(revision) });

// Core takes a new command only at the current revision, and each one that it takes adds one. A repeated one changes nothing.
function core() {
	const state = { revision: 2, cancel: false, reload: true, bought: [] as string[], taken: new Set<string>(), full: false };
	const view = () => ({
		...upgrade, quote: null, stock: { ...upgrade.stock, revision: state.revision }, cancel_at_end: state.cancel,
		reload: { ...upgrade.reload, enabled: state.reload, amount: '10.000000000000', cap: '50.000000000000' },
		invoices: [...upgrade.invoices, ...state.bought.map((key) => ({ key, kind: 'topup', state: 'pending', due, grant: zero, refund: zero, settled: false }))]
	});
	return {
		state, view,
		answer({ action, expected_revision }: { action: { op: string; key: string }; expected_revision?: number }) {
			if (action.op === 'view' || state.taken.has(action.key)) return Response.json(view());
			if (expected_revision !== state.revision) return Response.json({ error: 'billing_conflict' }, { status: 409 });
			if (state.full) return Response.json({ error: 'no_capacity' }, { status: 409 });
			state.taken.add(action.key);
			state.revision++;
			if (action.op === 'cancel') state.cancel = true;
			else if (action.op === 'disable') state.reload = false;
			else if (action.op === 'checkout') state.bought.push(action.key);
			return Response.json(view());
		}
	};
}

// One browser with any number of tabs. A request carries the cookies of the moment it is sent, and its answer changes the
// cookies of the browser only when it arrives.
function browser(here = core(), account = 'team-one', user = 'owner-one', held = new Map<string, string>()) {
	// Each form carries the news of the page that this browser showed last.
	let news = '';
	async function send(fields: Fields | null, { fate = 'answered', reads = true, view = here.view }: { fate?: Fate; reads?: boolean; view?: () => object } = {}) {
		const carried = new Map(held), changes: (() => void)[] = [], sent: string[] = [];
		const cookies = {
			get: (name: string) => carried.get(name),
			getAll: () => [...carried].map(([name, value]) => ({ name, value })),
			set(name: string, value: string) { carried.set(name, value); changes.push(() => held.set(name, value)); },
			delete(name: string) { carried.delete(name); changes.push(() => held.delete(name)); }
		};
		const fetch = async (request: Request) => {
			const body = await request.text(), input = JSON.parse(body);
			if (input.action.op === 'view') {
				if (!reads) throw new Error('No reading');
				return Response.json(view());
			}
			sent.push(body);
			const reply = fate === 'lost before Core' ? null : here.answer(input);
			if (!reply || fate !== 'answered') throw new Error('No answer');
			return reply;
		};
		const grant = { user, expires: Date.now() + 60_000, accounts: [{ id: upgrade.account, generation: '7' }] };
		const event = {
			url, cookies, request: new Request(url, { method: 'POST', body: new URLSearchParams({ account, by: user, settled: news, ...(fields?.op === 'checkout' ? sealed(fields, { account, by: user }) : fields) }) }),
			platform: { env: { GANNET_ACCESS: JSON.stringify({ [digest]: grant }), GANNET_BILLING_KEY: 'synthetic-only-billing-test-vector', GANNET_BILLING: { fetch } } },
			locals: { access: { account: { core: upgrade.account, id: account }, user: { id: user }, role: 'owner', session: ticket + '.' + upgrade.account } }
		} as never;
		const result = fields && await actions.default(event);
		const page = await load(event);
		assert.ok(page.state === 'owner' || page.state === 'unavailable');
		news = ('settled' in page && page.settled?.key) || '';
		return {
			status: result && 'status' in result ? result.status : 200, sent, page, retry: ('retry' in page && page.retry) || null,
			others: ('others' in page && page.others) || [], settled: 'settled' in page ? page.settled : null, arrive: () => changes.splice(0).forEach((change) => change())
		};
	}
	return {
		core: here, held, send,
		async now(...request: Parameters<typeof send>) {
			const answer = await send(...request);
			answer.arrive();
			return answer;
		}
	};
}
const shown = ({ key, revision, kind, amount, op, ...expected }: Fields) => ({ action: { op, key, purchase: { kind, amount }, ...expected }, revision: Number(revision) });

// What the first tab sent while checkout A was open. A was quoted at revision 2.
const earlier: Record<string, [Fields | null, Parameters<ReturnType<typeof browser>['send']>[1]?]> = {
	'a cancellation, and then no reading': [stop('cancel', 9, 2), { reads: false }],
	'a cancellation': [stop('cancel', 9, 2)],
	'auto-reload turned off, and then no reading': [stop('disable', 9, 2), { reads: false }],
	'auto-reload turned off': [stop('disable', 9, 2)],
	'a cancellation that Core made and did not answer': [stop('cancel', 9, 2), { fate: 'lost after Core', reads: false }],
	'a cancellation that never reached Core': [stop('cancel', 9, 2), { fate: 'lost before Core', reads: false }],
	'a retry that Core recorded and did not answer': [buy(1, 2), { fate: 'lost after Core', reads: false }],
	'a recorded retry': [buy(1, 2)],
	'a retry that never reached Core': [buy(1, 2), { fate: 'lost before Core', reads: false }],
	'a refresh': [null],
	'a refresh without a reading': [null, { reads: false }]
};
for (const [name, request] of Object.entries(earlier)) test(`a late answer to ${name} leaves checkout B as it is`, async (t) => {
	t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
	for (const moved of [false, true]) for (const arrives of ['before B', 'while B is open', 'after B']) {
		const at = `${moved ? 'sent after the account moved on, ' : ''}arrives ${arrives}`;
		const { core, held, send, now } = browser();
		const move = () => core.answer({ action: { op: 'configure', key: id(8) }, expected_revision: 2 });
		assert.equal((await now(buy(1, 2), { fate: 'lost before Core' })).status, 503, at);
		if (moved) move();
		const late = await send(...request);
		if (core.state.revision === 2) move();
		if (arrives === 'before B') late.arrive();

		const took = core.state.bought.includes(id(1)), a = { key: id(1), recorded: took };
		// The page says once what became of A. A refused retry has said it already.
		const next = await now(null), before = arrives === 'before B';
		assert.deepEqual(before && late.settled || next.settled, before && late.status === 409 && request[0]?.op === 'checkout' ? null : a, at);
		const b = buy(2, 3), first = await now(b, { fate: 'lost before Core' });
		assert.deepEqual([first.status, first.retry], [503, shown(b)], at);
		if (arrives === 'while B is open') late.arrive();

		// B is offered with and without a reading, and nothing else is bought meanwhile. A page without a reading can still say what became of A.
		const offers = ({ page }: Awaited<ReturnType<typeof now>>) => {
			const { settled = null, ...rest } = page as { settled?: unknown };
			if (settled) assert.deepEqual(settled, a, at);
			assert.deepEqual(rest, unread(shown(b)), at);
		};
		offers(await now(null, { reads: false }));
		// The first tab may still offer A. Sending it again does not put it before B.
		t.mock.timers.tick(1);
		offers(await now(buy(1, 2), { fate: 'lost before Core', reads: false }));
		const other = await now(buy(3, 3));
		assert.deepEqual([other.status, other.sent, other.retry], [409, [], shown(b)], at);
		const read = await now(null);
		assert.deepEqual(read.retry, shown(b), at);
		for (const { settled } of [other, read]) if (settled) assert.deepEqual(settled, a, at);

		const again = await now(b);
		assert.deepEqual([again.status, again.sent, again.settled], [200, first.sent, { key: id(2), recorded: true }], at);
		if (arrives === 'after B') late.arrive();
		const last = await now(null);
		// The news of B stays until the owner sends a form from that page. A late answer can bring back the news of A.
		assert.ok([a, { key: id(2), recorded: true }].some(({ key, recorded }) => last.settled?.key === key && last.settled.recorded === recorded), at);
		assert.equal(checkouts(held), 0, at);
		assert.deepEqual(core.state.bought, took ? [id(1), id(2)] : [id(2)], at);
	}
});

test('an older refusal does not drop a checkout that was sent again since', async () => {
	for (const order of [[0, 1], [1, 0]]) {
		const { core, send, now } = browser(), a = buy(1, 2);
		await now(a, { fate: 'lost before Core' });
		core.state.full = true;
		const refused = await send(a);
		core.state.full = false;
		const unknown = await send(a, { fate: 'lost after Core', reads: false });
		assert.deepEqual([refused.status, unknown.status], [409, 503]);
		for (const i of order) [refused, unknown][i].arrive();
		assert.deepEqual((await now(null, { reads: false })).retry, shown(a));
		assert.deepEqual((await now(null)).settled, { key: id(1), recorded: true });
	}
});

test('two checkouts of one revision are both offered, the later one first. Core takes only one', async (t) => {
	t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
	for (const order of [[0, 1], [1, 0]]) for (const end of ['the later one is recorded', 'the earlier one is recorded', 'the later one is refused', 'Core had the earlier one']) {
		const { core, held, send, now } = browser(), a = buy(1, 2), c = buy(2, 2);
		const first = await send(a, { fate: end === 'Core had the earlier one' ? 'lost after Core' : 'lost before Core', reads: false });
		t.mock.timers.tick(1);
		const second = await send(c, { fate: 'lost before Core', reads: false });
		for (const i of order) {
			[first, second][i].arrive();
			for (const reads of end === 'Core had the earlier one' ? [false] : [false, true]) {
				const { retry, others } = await now(null, { reads });
				assert.deepEqual([retry, ...others], checkouts(held) === 2 ? [shown(c), shown(a)] : [shown([a, c][i])]);
			}
		}
		if (end === 'the later one is recorded' || end === 'the earlier one is recorded') {
			const [form, was] = end === 'the later one is recorded' ? [c, second] : [a, first], again = await now(form);
			assert.deepEqual([again.sent, again.settled, again.retry], [was.sent, { key: form.key, recorded: true }, null]);
		} else if (end === 'the later one is refused') {
			core.state.full = true;
			assert.deepEqual([(await now(c)).status, (await now(null)).retry], [409, shown(a)]);
			core.state.full = false;
			assert.deepEqual((await now(a)).settled, { key: id(1), recorded: true });
		} else {
			assert.deepEqual((await now(null)).settled, { key: id(1), recorded: true });
		}
		assert.deepEqual([checkouts(held), core.state.bought.length], [0, 1], end);
	}
});

test('stops that overlap are all remembered beside the checkout', async () => {
	for (const order of [[0, 1], [1, 0]]) for (const shows of [{ cancel_at_end: true }, { reload: { ...upgrade.reload, enabled: false } }]) {
		const { core, send, now } = browser(), a = buy(1, 2);
		await now(a, { fate: 'lost before Core' });
		const stops = [await send(stop('cancel', 8, 2), { fate: 'lost before Core' }), await send(stop('disable', 9, 2), { fate: 'lost before Core' })];
		for (const i of order) stops[i].arrive();
		assert.deepEqual((await now(null)).retry, shown(a));
		// Core takes one command at revision 2. An account at 3 with the invoice and either stop is false.
		core.state.revision = 3;
		core.state.bought.push(id(1));
		assert.deepEqual((await now(null, { view: () => ({ ...core.view(), ...shows }) })).page, unread(shown(a)));
		assert.deepEqual((await now(null)).settled, { key: id(1), recorded: true });
	}
});

test('each owner and account has its own checkouts in one browser', async () => {
	const held = new Map<string, string>(), a = buy(1, 2);
	const all = [['team', 'owner-one'], ['team', 'owner-two'], ['team+1', 'owner-one'], ['team.1', 'owner-one']].map(([account, user]) => browser(core(), account, user, held));
	for (const { now } of all) assert.deepEqual((await now(null)).retry, null);
	for (const { now } of all) await now(a, { fate: 'lost before Core' });
	assert.equal(checkouts(held), all.length);
	for (const [i, { now }] of all.entries()) {
		await now(stop('cancel', 9, 2), { fate: 'lost before Core' });
		assert.deepEqual((await now(a)).settled, { key: id(1), recorded: true });
		assert.equal(checkouts(held), all.length - i - 1);
		for (const other of all.slice(i + 1)) assert.deepEqual((await other.now(null)).retry, shown(a));
	}
});

test('a checkout that an earlier build saved can be sent again, and its late answers leave a later one alone', async () => {
	const a = buy(1, 2), name = 'gannet_checkout_team-one';
	const saved = new URLSearchParams({ account: 'team-one', by: 'owner-one', ...a, stop: 'cancel' }).toString();
	for (const [request, options] of [[null], [a, { fate: 'lost before Core' }], [a], [stop('cancel', 9, 2), { reads: false }]] as Parameters<ReturnType<typeof browser>['send']>[]) {
		const { core, held, send, now } = browser(), b = buy(2, 3);
		held.set(name, saved);
		assert.deepEqual((await now(null)).retry, shown(a));
		assert.deepEqual([...held], [[name, saved]]);
		const late = await send(request, options);
		if (core.state.revision === 2) core.answer({ action: { op: 'configure', key: id(8) }, expected_revision: 2 });
		await now(null);
		await now(b, { fate: 'lost before Core' });
		late.arrive();
		assert.deepEqual((await now(null)).retry, shown(b));
		assert.deepEqual((await now(b)).settled, { key: id(2), recorded: true });
		assert.equal(checkouts(held), 0);
	}
});

test('answers that overlap leave one cookie for a checkout after the next reading, and none once it is settled', async () => {
	const { held, send, now } = browser(), a = buy(1, 2);
	await now(a, { fate: 'lost before Core' });
	const answers = [];
	for (let i = 0; i < 10; i++) for (const request of [a, stop('cancel', 20 + i, 2), stop('disable', 40 + i, 2)]) answers.push(await send(request, { fate: 'lost before Core', reads: false }));
	for (const { arrive } of answers.reverse()) arrive();
	assert.deepEqual((await now(null)).retry, shown(a));
	assert.equal(checkouts(held), 1);
	for (let i = 0; i < 10; i++) for (const request of [a, stop('cancel', 60 + i, 2)]) await now(request, { fate: 'lost before Core', reads: false });
	assert.equal(checkouts(held), 1);
	await now(a);
	assert.equal(checkouts(held), 0);
});
