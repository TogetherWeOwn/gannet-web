import { error } from '@sveltejs/kit';
import { verifyComputerFees } from '../computer-fee.ts';
import { createClient, type Amount, type Balance, type Receipts } from '../contract.ts';
import { amount, count, object, rows } from './computer-view.ts';
import { gatewayOrigin } from './forward.ts';
import type { Access, Account, Role } from './session.ts';
import type { Manifest } from './core.ts';

type Bindings = Cloudflare.Env & { WEB_KEY?: string; GANNET_ACCESS?: string };
type Grant = { id: string; generation: string };
type Ticket = { user: string; expires: number; accounts: Grant[] };
// The balance as it can be used now. Only an owner gets the amount under review, and an earlier gateway sends none.
export type Shown = Balance & { readonly disputed?: Amount };
type Dashboard = {
	account: string;
	user: string;
	kind: Account['kind'];
	name: string;
	role: Role;
	balance: Shown;
	keys: string[];
	requests: (Manifest & { request: string })[];
};
type Action = 'issue' | 'rotate' | 'revoke';
type Operation = 'dashboard' | 'receipts' | `keys/${Action}`;
type Signer = (op: Operation, extra?: { request?: string; key?: string }) => Promise<Response>;
export type Membership = { dashboard: Dashboard; send: Signer };

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, '0')).join('');
const digest = async (value: string) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const keyId = /^[a-f0-9]{24}$/;
const unavailable = (): never => error(503, 'The private gateway is unavailable. Check your request ID before trying again.');

function signer(gateway: Fetcher, key: CryptoKey, by: string, grant: Grant): Signer {
	return async (op, extra) => {
		const path = '/web/' + op;
		const body = JSON.stringify({ by, generation: grant.generation, ...extra });
		const at = String(Date.now());
		const nonce = crypto.randomUUID();
		const message = ['gannet-system-v1', 'POST', path, grant.id, at, nonce, await digest(body)].join('\n');
		const signature = hex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
		return gateway.fetch(gatewayOrigin + path, {
			method: 'POST', body, redirect: 'manual',
			headers: {
				'content-type': 'application/json', 'x-gannet-account': grant.id, 'x-gannet-time': at,
				'x-gannet-nonce': nonce, 'x-gannet-signature': signature
			}
		}).catch(unavailable);
	};
}

// JSON.parse keeps the last of two members, rounds numbers and repairs a damaged name.
// Only whitespace between tokens may differ from what Rust writes.
async function exactJson(response: Response): Promise<unknown> {
	const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await response.arrayBuffer());
	const value: unknown = JSON.parse(text);
	if (JSON.stringify(value) !== text.replace(/("(?:[^"\\]|\\.)*")|\s+/g, '$1')) throw Error('Inexact reply');
	return value;
}

const distinct = (ids: unknown[]): ids is string[] =>
	ids.every((id) => typeof id === 'string') && new Set(ids).size === ids.length;

async function readDashboard(response: Response, account: string, user: string): Promise<Dashboard> {
	try {
		const d = object(await exactJson(response)) as Dashboard;
		const balance = object(d.balance);
		for (const part of ['monthly', 'wallet', 'held', 'spendable']) amount(balance[part]);
		if ('disputed' in balance) amount(balance.disputed);
		const requests = rows(d.requests);
		const complete = requests.every((r) => {
			const events = rows(r.events);
			events.forEach((e) => count(e.sequence));
			return events.length > 0 && distinct(events.map((e) => e.event));
		});
		if (d.account === account && d.user === user && ['owner', 'member'].includes(d.role)
			&& ['personal', 'team'].includes(d.kind) && typeof d.name === 'string'
			&& Array.isArray(d.keys) && distinct(d.keys) && d.keys.every((id) => keyId.test(id))
			&& complete && distinct(requests.map((r) => r.request))) return d;
	} catch {
		// A damaged reply gets the same answer as a wrong one.
	}
	return unavailable();
}

// Private rehearsal only. GANNET_ACCESS maps SHA-256 digests of random tickets to expiring
// grants. Rust checks the membership generation again inside every read and key transaction.
export async function resolveTicket(env: Bindings, session: string, choice?: string) {
	if (!env.GATEWAY || !env.GANNET_ACCESS || !env.WEB_KEY || env.WEB_KEY.length < 32) return unavailable();
	const [ticket, selected] = session.split('.');
	if (!/^[a-f0-9]{64}$/.test(ticket)) return null;
	const directory: Record<string, Ticket> = JSON.parse(env.GANNET_ACCESS);
	const entry = directory[await digest(ticket)];
	if (!entry || !Number.isSafeInteger(entry.expires) || entry.expires <= Date.now()) return null;
	const key = await crypto.subtle.importKey('raw', encoder.encode(env.WEB_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const accounts: Access['accounts'][number][] = [];
	let current: Membership | undefined;
	const id = choice ?? selected ?? entry.accounts[0]?.id;
	for (const grant of entry.accounts) {
		const send = signer(env.GATEWAY, key, entry.user, grant);
		const response = await send('dashboard');
		if (response.status === 401 || response.status === 404) continue;
		if (!response.ok) return unavailable();
		const dashboard = await readDashboard(response, grant.id, entry.user);
		const { kind, name, role } = dashboard;
		accounts.push({ account: { id: grant.id, kind, name, core: grant.id }, role });
		if (grant.id === id) current = { dashboard, send };
	}
	const active = accounts.find((a) => a.account.id === id);
	if (!active || !current) return null;
	const access: Access = {
		session: ticket + '.' + id, user: { id: entry.user, name: entry.user }, accounts, ...active
	};
	return { access, current };
}

export async function changeKey(locals: App.Locals, form: FormData, action: Action) {
	const member = locals.member;
	if (!member || form.get('account') !== member.dashboard.account) return null;
	const key = String(form.get('key') ?? '');
	if (action !== 'issue' && !member.dashboard.keys.includes(key)) return null;
	const result = await member.send(`keys/${action}`, action === 'issue' ? {} : { key });
	if (!result.ok) return null;
	const { account, user, keys: before } = member.dashboard;
	const refresh = await member.send('dashboard');
	if (!refresh.ok) return unavailable();
	member.dashboard = await readDashboard(refresh, account, user);
	// Null means unconfirmed. The page then lists the keys Rust still holds.
	const { keys } = member.dashboard;
	if (action !== 'issue' && keys.includes(key)) return null;
	if (action === 'revoke') return {};
	const { id, token, scope } = await exactJson(result).then(object).catch((): Record<string, unknown> => ({}));
	if (scope !== 'models' || typeof id !== 'string' || typeof token !== 'string') return null;
	// Rust never reuses an ID, so a key that was already listed is not the new one.
	if (before.includes(id) || !keys.includes(id)) return null;
	const prefix = `gnt.${account}.${id}.`;
	if (!token.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(token.slice(prefix.length))) return null;
	return { issued: { id, token } };
}

export async function history(member: Membership, request: string): Promise<Receipts | null> {
	const { account, user, requests } = member.dashboard;
	let expected = requests.find((r) => r.request === request);
	if (!expected && requests.length === 20) {
		const reply = await member.send('dashboard', { request });
		if (!reply.ok) return unavailable();
		expected = (await readDashboard(reply, account, user)).requests.find((r) => r.request === request);
	}
	if (!expected) return null;
	const client = createClient({ baseUrl: gatewayOrigin, fetch: () => member.send('receipts', { request }) });
	const receipts = await client.listReceipts(request);
	if (receipts.length !== expected.events.length || receipts.some((r, i) => r.account !== account
		|| r.sequence !== expected.events[i].sequence || r.event !== expected.events[i].event)) return unavailable();
	await verifyComputerFees(receipts);
	return receipts;
}
