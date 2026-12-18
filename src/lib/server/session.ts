// Web sessions. Gannet's identity service (M4, reached in M6) owns users, memberships and recovery; the web
// owns only an opaque session id and re-checks it on every request, so an identity event ends access at once.
// Until M6 the only identity source is the fictional one a test build compiles in.
import { redirect, type Cookies } from '@sveltejs/kit';

export type Role = 'owner' | 'member';

export type Account = {
	readonly id: string;
	readonly kind: 'personal' | 'team';
	readonly name: string;
	// The gannet-core account whose receipts this account reads, or null when it has none.
	readonly core: string | null;
};

export type Access = {
	readonly session: string;
	readonly user: { readonly id: string; readonly name: string };
	readonly account: Account;
	readonly role: Role;
	readonly accounts: readonly { readonly account: Account; readonly role: Role }[];
};

export interface Identity {
	readonly listed: readonly string[];
	signIn(user: string): string | null;
	signOut(session: string): void;
	resolve(session: string): Access | null;
	switchTo(session: string, account: string): Access | 'not_found' | null;
}

export const identity = async (): Promise<Identity | null> =>
	__GANNET_TEST_IDENTITY__ ? (await import('./test/identity.ts')).directory : null;

export const COOKIE = 'gannet_session';

export function keep(cookies: Cookies, session: string): void {
	cookies.set(COOKIE, session, { path: '/', httpOnly: true, sameSite: 'lax' });
}

export function forget(cookies: Cookies): void {
	cookies.delete(COOKIE, { path: '/' });
}

// Every account page and action starts here, so no account data is read without current authority.
export function access(locals: App.Locals): Access {
	if (!locals.access) redirect(303, locals.ended ? '/signin?ended=1' : '/signin');
	return locals.access;
}

// Pages whose content depends on who is signed in. They are never stored by the browser or a shared cache.
export const isPrivate = (pathname: string): boolean => /^\/(account|signin|receipts)(\/|$)/.test(pathname);
