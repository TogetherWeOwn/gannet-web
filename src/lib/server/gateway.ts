import { error } from '@sveltejs/kit';
import { createClient, type Balance, type Receipts } from '../contract.ts';
import { refusal } from './text.ts';
import type { Access, Account, Role } from './session.ts';
import type { Manifest } from './core.ts';

type Bindings = Cloudflare.Env & { WEB_KEY?: string; GANNET_ACCESS?: string };
type Grant = { id: string; generation: string };
type Ticket = { user: string; expires: number; accounts: Grant[] };
type Dashboard = {
	account: string;
	user: string;
	kind: Account['kind'];
	name: string;
	role: Role;
	balance: Balance;
	keys: string[];
	requests: (Manifest & { request: string })[];
};
type Action = 'issue' | 'rotate' | 'revoke';
type Operation = 'dashboard' | 'receipts' | `keys/${Action}`;
type Signer = (op: Operation, extra?: { request?: string; key?: string }) => Promise<Response>;
export type Membership = { dashboard: Dashboard; send: Signer };

const origin = 'https://gateway.internal';
const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, '0')).join('');
const digest = async (value: string) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const keyId = /^[a-f0-9]{24}$/;
const unavailable = (): never => error(503, 'The private gateway is unavailable. Check your request ID before trying again.');

// Only bearer operations cross from the command. Neither browser cookies, signed operations,
// synthetic fault controls nor the gateway's internal response headers cross this boundary.
export async function forward(env: Bindings, request: Request, url: URL) {
	const { pathname, search } = url;
	const allowed = request.method === 'POST'
		? pathname === '/v1/chat'
		: request.method === 'GET' && (/^\/v1\/receipts(?:\/[^/]+)?$/.test(pathname)
			|| /^\/v1\/requests\/[^/]+$/.test(pathname) || pathname === '/v1/balance');
	if (!allowed) return refusal(404, 'no_route', 'Unavailable.');
	if (!env.GATEWAY) return refusal(503, 'unavailable', 'Check the request ID before retrying.');
	const authorization = request.headers.get('authorization');
	if (!authorization?.startsWith('Bearer ')) return refusal(401, 'unauthenticated', 'A key is required.');
	try {
		const response = await env.GATEWAY.fetch(origin + pathname + search, {
			method: request.method,
			headers: { authorization, 'content-type': 'application/json' },
			body: request.body,
			redirect: 'manual',
			signal: request.signal
		});
		if (response.status >= 500 && ![502, 503].includes(response.status)) {
			return refusal(502, 'gateway_error', 'Check the request ID before retrying.');
		}
		return new Response(response.body, {
			status: response.status,
			headers: { 'content-type': response.headers.get('content-type') ?? 'application/json' }
		});
	} catch {
		return refusal(503, 'unavailable', 'Check the request ID before retrying.');
	}
}

function signer(gateway: Fetcher, key: CryptoKey, by: string, grant: Grant): Signer {
	return async (op, extra) => {
		const path = '/web/' + op;
		const body = JSON.stringify({ by, generation: grant.generation, ...extra });
		const at = String(Date.now());
		const nonce = crypto.randomUUID();
		const message = ['gannet-system-v1', 'POST', path, grant.id, at, nonce, await digest(body)].join('\n');
		const signature = hex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
		return gateway.fetch(origin + path, {
			method: 'POST', body, redirect: 'manual',
			headers: {
				'content-type': 'application/json', 'x-gannet-account': grant.id, 'x-gannet-time': at,
				'x-gannet-nonce': nonce, 'x-gannet-signature': signature
			}
		}).catch(unavailable);
	};
}

function validate(d: Dashboard, account: string, user: string) {
	if (d.account !== account || d.user !== user || !['owner', 'member'].includes(d.role)
		|| !['personal', 'team'].includes(d.kind) || typeof d.name !== 'string'
		|| !d.keys.every((id) => keyId.test(id)) || !Array.isArray(d.requests)
		|| ![d.balance.monthly, d.balance.wallet, d.balance.held, d.balance.spendable].every(
			(s) => typeof s === 'string' && /^\d{1,7}\.\d{12}$/.test(s) && s.padStart(20, '0') <= '9223372.036854775807'
		)) unavailable();
	return d;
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
		const dashboard = validate(await response.json<Dashboard>(), grant.id, entry.user);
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
	const { account, user } = member.dashboard;
	const refresh = await member.send('dashboard');
	if (!refresh.ok) return unavailable();
	member.dashboard = validate(await refresh.json<Dashboard>(), account, user);
	if (action === 'revoke') return {};
	const { id, token, scope } = await result.json<{ id: string; token: string; scope: string }>();
	if (scope !== 'models' || !member.dashboard.keys.includes(id) || !keyId.test(id) || token.split('.').length !== 4
		|| !token.startsWith(`gnt.${account}.${id}.`) || !/^[a-f0-9]{64}$/.test(token.split('.')[3])) return unavailable();
	return { issued: { id, token } };
}

export async function history(member: Membership, request: string): Promise<Receipts | null> {
	const { account, user, requests } = member.dashboard;
	let expected = requests.find((r) => r.request === request);
	if (!expected && requests.length === 20) {
		const reply = await member.send('dashboard', { request });
		if (!reply.ok) return unavailable();
		expected = validate(await reply.json<Dashboard>(), account, user).requests.find((r) => r.request === request);
	}
	if (!expected) return null;
	const client = createClient({ baseUrl: origin, fetch: () => member.send('receipts', { request }) });
	const receipts = await client.listReceipts(request);
	if (receipts.length !== expected.events.length || receipts.some((r, i) => r.account !== account
		|| r.sequence !== expected.events[i].sequence || r.event !== expected.events[i].event)) return unavailable();
	return receipts;
}
