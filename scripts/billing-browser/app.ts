// Private paired build only. Supply the missing M6 Identity and platform bindings.
// Keep the application hooks, cookie helpers, route guards and billing transport.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { createBuilder, preview, type InlineConfig } from 'vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { Directory } from '../../src/lib/server/test/identity.ts';
import type { Identity } from '../../src/lib/server/session.ts';
import type { BillingBindings } from '../../src/lib/server/billing-wire.ts';
import type { readBilling } from '../../src/lib/server/billing.ts';

type Pair = { env: Required<BillingBindings>; session: string };
type Runtime = { owner(account: string, handler: (pair: Pair) => Pair): Pair };
type View = ReturnType<typeof readBilling> & { stock: { units: number } };
export type Grants = Record<string, { user: string; expires: number; accounts: { id: string; generation: string }[] }>;
export const fixtures = globalThis as typeof globalThis & { fixtureIdentity?: Identity };

export async function serve(env: BillingBindings) {
	const session = resolve('src/lib/server/session.ts');
	const config = (): InlineConfig => ({
		configFile: false,
		logLevel: 'error',
		define: {
			__GANNET_TEST_IDENTITY__: 'false',
			__GANNET_PURCHASES_PAUSED__: JSON.stringify(process.env.GANNET_PURCHASES_PAUSED === '1')
		},
		plugins: [
			{
				name: 'paired-test-identity', enforce: 'pre',
				// Only the Cloudflare adapter knows this module. Nothing is bound to this build.
				resolveId: (id) => (id === 'cloudflare:workers' ? '\0' + id : null),
				load(id) {
					if (id === '\0cloudflare:workers') return 'export const env = {};';
					if (id !== session) return;
					return `export * from './session.ts?original';
						export const identity = async () => globalThis.fixtureIdentity;`;
				}
			},
			sveltekit({
				compilerOptions: { runes: ({ filename }) => filename.split(/[/\\]/).includes('node_modules') ? undefined : true },
				adapter: {
					name: 'private-billing-test',
					async adapt() {},
					emulate: () => ({ platform: () => ({ env }) })
				}
			})
		]
	});
	const builder = await createBuilder(config());
	await builder.buildApp();
	const server = await preview({ ...config(), preview: { host: '127.0.0.1', port: 4173, strictPort: true } });
	const bound = server.httpServer.address();
	assert(bound && typeof bound === 'object' && bound.address === '127.0.0.1');
	return server;
}

// A fresh test directory represents one team. Its own session and grant checks
// still run on every request. The opaque cookie has the ticket.account shape
// required by the Web signer. No ticket, key or directory goes into the page.
export function team(rt: Runtime, env: BillingBindings, account: string) {
	const directory = new Directory();
	directory.addAccount({ id: account, kind: 'team', name: 'Fictional team', core: account });
	for (const [user, role] of [['owner', 'owner'], ['reader', 'member']] as const) {
		directory.addUser(user, 'Fictional ' + user);
		assert.equal(directory.apply({ type: 'member_added', account, user, role }), 'applied');
	}
	const sessions = new Map<string, string>();
	const calls: { status: number; view: View | null }[] = [];
	const grants: Grants = {};
	fixtures.fixtureIdentity = {
		listed: ['owner', 'reader'],
		signIn(user) {
			const token = directory.signIn(user);
			if (!token) return null;
			const active = directory.switchTo(token, account);
			assert(active && active !== 'not_found' && active.account.id === account);
			const pair = rt.owner(account, value => value);
			const [[digest, grant]] = Object.entries(JSON.parse(pair.env.GANNET_ACCESS) as Grants);
			grant.user = user;
			grants[digest] = grant;
			env.GANNET_ACCESS = JSON.stringify(grants);
			env.GANNET_BILLING_KEY = pair.env.GANNET_BILLING_KEY;
			env.GANNET_BILLING = {
				async fetch(request) {
					const response = await pair.env.GANNET_BILLING.fetch(request);
					const view = response.ok ? await response.clone().json() as View : null;
					calls.push({ status: response.status, view });
					return response;
				}
			};
			sessions.set(pair.session, token);
			return pair.session;
		},
		resolve(session) {
			const current = directory.resolve(sessions.get(session) ?? '');
			return current && { ...current, session };
		},
		signOut(session) {
			directory.signOut(sessions.get(session) ?? '');
			sessions.delete(session);
		},
		switchTo(session, id) {
			return directory.switchTo(sessions.get(session) ?? '', id);
		}
	};
	return { directory, calls };
}
