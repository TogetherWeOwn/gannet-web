// Private paired build only. Supply the missing M6 Identity and platform bindings.
// Keep the application hooks, cookie helpers, route guards and billing transport.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { createBuilder, preview } from 'vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { Directory } from '../../src/lib/server/test/identity.ts';

export async function serve(env) {
	const session = resolve('src/lib/server/session.ts');
	const config = () => ({
		configFile: false,
		logLevel: 'error',
		define: { __GANNET_TEST_IDENTITY__: 'false' },
		plugins: [
			{
				name: 'paired-test-identity', enforce: 'pre',
				load(id) {
					if (id !== session) return;
					return `export * from './session.ts?original';
						export const identity = async () => globalThis.fixtureIdentity;`;
				}
			},
			sveltekit({
				compilerOptions: { runes: ({ filename }) => filename.split(/[/\\]/).includes('node_modules') ? undefined : true },
				adapter: {
					name: 'private-billing-test',
					adapt() {},
					emulate: () => ({ platform: () => ({ env }) })
				}
			})
		]
	});
	const builder = await createBuilder(config());
	await builder.buildApp();
	const server = await preview({ ...config(), preview: { host: '127.0.0.1', port: 4173, strictPort: true } });
	assert.equal(server.httpServer.address().address, '127.0.0.1');
	return server;
}

// A fresh test directory represents one team. Its own session and grant checks
// still run on every request. The opaque cookie has the ticket.account shape
// required by the Web signer. No ticket, key or directory goes into the page.
export function team(rt, env, account) {
	const directory = new Directory();
	directory.addAccount({ id: account, kind: 'team', name: 'Fictional team', core: account });
	for (const [user, role] of [['owner', 'owner'], ['reader', 'member']]) {
		directory.addUser(user, 'Fictional ' + user);
		assert.equal(directory.apply({ type: 'member_added', account, user, role }), 'applied');
	}
	const sessions = new Map();
	const calls = [];
	const grants = {};
	globalThis.fixtureIdentity = {
		listed: ['owner', 'reader'],
		signIn(user) {
			const token = directory.signIn(user);
			if (!token) return null;
			const active = directory.switchTo(token, account);
			assert.equal(active.account.id, account);
			const pair = rt.owner(account, value => value);
			const [[digest, grant]] = Object.entries(JSON.parse(pair.env.GANNET_ACCESS));
			grant.user = user;
			grants[digest] = grant;
			env.GANNET_ACCESS = JSON.stringify(grants);
			env.GANNET_BILLING_KEY = pair.env.GANNET_BILLING_KEY;
			env.GANNET_BILLING = {
				async fetch(request) {
					const response = await pair.env.GANNET_BILLING.fetch(request);
					const view = response.ok ? await response.clone().json() : null;
					calls.push({ status: response.status, view });
					return response;
				}
			};
			sessions.set(pair.session, token);
			return pair.session;
		},
		resolve(session) {
			const current = directory.resolve(sessions.get(session));
			return current && { ...current, session };
		},
		signOut(session) {
			directory.signOut(sessions.get(session));
			sessions.delete(session);
		},
		switchTo(session, id) {
			return directory.switchTo(sessions.get(session), id);
		}
	};
	return { directory, calls };
}
