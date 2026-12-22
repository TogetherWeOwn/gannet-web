// One in-process workerd network, two independently built Workers. Only Web listens.
// Control requests go to Miniflare's in-process handle, never through SvelteKit.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseReceipt } from '@gannet/contract';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

// Only the parts of the paired Core test API that this journey exercises.
type Provider = {
	port: number;
	close(): Promise<void>;
	log: { ev: string; attempt: string; route: string; model: string; p_ts: number; id?: string }[];
	scenarios: Map<string, Record<string, object>>;
	attempts: Map<string, { evidence(): { state: string; usage?: { input: number; output: number; cached: number } } }>;
	received: Map<string, { route: string; headers: Record<string, string>; input: { messages?: { role: string; content: string }[] } }>;
};
type Line = {
	type: string; request: string; attempt: string; band: string; seq: number; recv_ts: number;
	receipt: unknown; result: string; sequence: number; status: { request: string; receipts: unknown }; id: string;
};
type Chat = (
	base: string, account: string | null, body: object, options: { token: string; onLine?(line: Line): void }
) => Promise<{
	status: number; lines: Line[]; chunks: number;
	body: { type: string; state: string; error: string; retry_after_ms: number; receipts: unknown;
		receipt: { reason: string; released: { total: string } } };
}>;

const random = () => randomBytes(32).toString('hex');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
if (!process.env.GANNET_CORE) throw Error('GANNET_CORE must point to the paired checkout');
const gateway = resolve(process.env.GANNET_CORE, 'crates/gateway');
const { startProvider } = await import(join(gateway, 'test/provider.mjs'));
export const { chat }: { chat: Chat } = await import(join(gateway, 'test/runtime.mjs'));

export async function runtime() {
	const routes = JSON.parse(readFileSync(join(gateway, 'wrangler.toml'), 'utf8').split("'''")[1]);
	// Throwaway credentials that only Core and the simulated suppliers share. Web never sees one.
	const supplierKeys: Record<string, string> = Object.fromEntries(routes.map((r: { id: string }) => [r.id, random()]));
	const provider: Provider = await startProvider(0, undefined, supplierKeys);
	const persist = mkdtempSync(join(tmpdir(), 'gannet-m6-'));
	const systemKey = random();
	const webKey = random();
	const billingKey = random();
	const promptKey = random();
	const directory: Record<string, object> = {};
	const ticket = (user: string, ...accounts: string[]) => {
		const value = random();
		directory[hash(value)] = {
			user, expires: Date.now() + 900_000, accounts: accounts.map((id) => ({ id, generation: '0' }))
		};
		return value;
	};
	const tickets = {
		ben: ticket('ben', 'personal', 'east', 'west'),
		ana: ticket('ana', 'east'),
		lee: ticket('lee', 'mobile'),
		cy: ticket('cy', 'west'),
		dev: ticket('dev', 'interruptions'),
		kim: ticket('kim', 'prompts')
	};
	for (const r of routes) r.url = `http://127.0.0.1:${provider.port}/${r.id}`;
	const built = resolve('.svelte-kit/cloudflare');
	const worker = join(built, 'worker');
	const settings = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
	const { services, vars } = settings.env.integration;
	const bindings: Record<string, string> = {};
	for (const { binding, service } of services) bindings[binding] = service;
	function options(connected: boolean) {
		return convertV4MiniflareOptions({
			host: '127.0.0.1', port: 0, cf: false, resourcePersistencePath: persist,
			workers: [{
				name: settings.name, compatibilityDate: settings.compatibility_date,
				modulesRoot: worker,
				modules: ['index.js', ...readdirSync(worker, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js') && f !== 'index.js')]
					.map((file) => ({ type: 'ESModule', path: join(worker, file) })),
				bindings: { ...vars, WEB_KEY: webKey, GANNET_BILLING_KEY: billingKey, GANNET_ACCESS: JSON.stringify(directory) },
				serviceBindings: connected ? bindings : {},
				assets: { directory: join(built, 'client'), binding: 'ASSETS', routerConfig: { has_user_worker: true } },
				outboundService: () => { throw new Error('Unexpected Web egress'); }
			}, {
				name: bindings.GATEWAY, compatibilityDate: settings.compatibility_date,
				modulesRoot: join(gateway, 'build'),
				modules: [
					{ type: 'ESModule', path: join(gateway, 'build/index.js') },
					{ type: 'CompiledWasm', path: join(gateway, 'build/index_bg.wasm') }
				],
				durableObjects: { ACCOUNT: { className: 'Account', useSQLite: true }, CAPACITY: { className: 'Capacity', useSQLite: true } },
				bindings: {
					SYSTEM_KEY: systemKey, WEB_KEY: webKey, BILLING_OWNER_KEY: billingKey,
					GANNET_MODE: 'synthetic', CLOCK: 'controlled', ROUTES: JSON.stringify(routes),
					PROMPT_KEY: promptKey,
					...Object.fromEntries(Object.entries(supplierKeys).map(([id, key]) => [`SUPPLIER_KEY_${id.toUpperCase().replaceAll('-', '_')}`, key])),
					LEASE_MS: '5000', RENEW_MS: '1000', KEEPALIVE_MS: '1000', FIRST_BYTE_TIMEOUT_MS: '1500', SUPPLY_RETRY_MS: '30000'
				},
			}]
		});
	}
	let mf: Miniflare;
	async function close() {
		await mf?.dispose();
		await provider.close();
		rmSync(persist, { recursive: true, force: true });
	}
	async function system(account: string, op: string, data: object) {
		const target = '/system/' + op;
		const at = String(Date.now());
		const nonce = random();
		const body = JSON.stringify(data);
		const message = ['gannet-system-v1', 'POST', target, account, at, nonce, hash(body)].join('\n');
		const signature = createHmac('sha256', systemKey).update(message).digest('hex');
		const core = await mf.getWorker(bindings.GATEWAY);
		const r = await core.fetch('https://gateway.internal' + target, {
			method: 'POST', body,
			headers: { 'x-gannet-account': account, 'x-gannet-nonce': nonce, 'x-gannet-time': at, 'x-gannet-signature': signature }
		});
		if (!r.ok) throw new Error(`${account} ${op} returned ${r.status}`);
		return { status: r.status, json: await r.json() };
	}
	/** How many stored files hold this text, write-ahead logs included. */
	const found = (text: string) => readdirSync(persist, { recursive: true, encoding: 'utf8', withFileTypes: true })
		.filter((f) => f.isFile() && readFileSync(join(f.parentPath, f.name)).includes(text)).length;
	function stored(account: string, request: string) {
		for (const file of readdirSync(persist, { recursive: true, encoding: 'utf8' }).filter((s) => s.endsWith('.sqlite'))) {
			const db = new DatabaseSync(join(persist, file), { readOnly: true, readBigInts: true });
			try {
				if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='account'").get()
					|| db.prepare('SELECT account FROM account').get()?.account !== account) continue;
				const history = db.prepare(`SELECT e.receipt FROM entry e JOIN entry h ON h.seq=coalesce(e.hold_seq,e.seq)
					WHERE h.event_key=? AND h.kind IN ('hold','deny') ORDER BY e.seq`).all(request).map((r) => parseReceipt(String(r.receipt)));
				for (const r of history) {
					const row = db.prepare(`SELECT SUM(monthly_available) AS monthly, SUM(wallet_available) AS wallet,
						SUM(monthly_held) AS mh, SUM(wallet_held) AS wh FROM entry WHERE seq<=?`).get(r.sequence) as Record<string, bigint>;
					// Compare each stored integer to Rust's wire digits. No floating point or price calculation.
					if (row.monthly !== BigInt(r.balance.monthly.replace('.', '')) || row.wallet !== BigInt(r.balance.wallet.replace('.', ''))
						|| row.mh + row.wh !== BigInt(r.balance.held.replace('.', ''))
						|| row.monthly + row.wallet !== BigInt(r.balance.spendable.replace('.', ''))) throw Error('SQLite balance mismatch');
				}
				return history;
			} finally {
				db.close();
			}
		}
		throw new Error('Missing account SQLite database');
	}
	try {
		mf = new Miniflare(options(true));
		const base = (await mf.ready).origin;
		async function reconnect(connected: boolean) {
			await mf.dispose();
			mf = new Miniflare({ ...options(connected), port: Number(new URL(base).port) });
			await mf.ready;
		}
		for (const [id, owner, member, amount] of [
			['personal', 'ben', null, '0.001140000001'],
			['mobile', 'lee', null, '0.001900000001'],
			['east', 'ana', 'ben', '20.000000000000'],
			['west', 'cy', 'ben', '0.000000004800'],
			['interruptions', 'ana', 'dev', '9007.199254740995'],
			['prompts', 'kim', null, '1.000000000000']
		] as const) {
			await system(id, 'create', { owner, kind: member ? 'team' : 'personal', name: member ? 'Acme Robotics' : 'Personal' });
			if (member) await system(id, 'members/add', { by: owner, user: member, role: 'member' });
			await system(id, 'ledger/credit', { event: 'initial', credit: { source: 'monthly', amount } });
			await system(id, 'plan', {
				seat_price: id === 'interruptions' || id === 'prompts' ? '2000.000000000000' : '20.000000000000', members: member ? 2 : 1,
				purchased: member ? 2 : 1, burst_enabled: false, burst_cap: '0.000000000000'
			});
		}
		return { base, tickets, system, stored, found, keys: [promptKey, ...Object.values(supplierKeys)], provider, close, reconnect, core: () => mf.getWorker(bindings.GATEWAY) };
	} catch (e) {
		await close();
		throw e;
	}
}
