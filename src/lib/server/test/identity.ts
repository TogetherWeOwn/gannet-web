// Test build only: fictional users, teams and identity events standing in for gannet-core M4, so the web can
// prove its own sessions end. An ordinary build never imports this file. Not an M4 or M6 contract.
import { json } from '@sveltejs/kit';
import type { Access, Account, Identity, Role } from '../session.ts';
import { KEY_ACCOUNT } from './keys.ts';

export type IdentityEvent =
	| { readonly type: 'member_removed'; readonly account: string; readonly user: string }
	| { readonly type: 'member_added'; readonly account: string; readonly user: string; readonly role: Role }
	| { readonly type: 'access_recovered'; readonly user: string };

export type Applied = 'applied' | 'not_found' | 'last_owner' | 'already_member';

// A grant names one membership. Removal deletes it and re-adding mints a new one, so a session bound to the
// old grant stays dead. A user's generation moves on recovery, which ends every session they hold.
type Membership = { readonly role: Role; readonly grant: string };
type Session = { readonly user: string; readonly generation: number; readonly account: string; readonly grant: string };
type User = { readonly id: string; readonly name: string; generation: number };

const token = (bytes: number): string => {
	const raw = crypto.getRandomValues(new Uint8Array(bytes));
	return btoa(String.fromCharCode(...raw)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};

export class Directory implements Identity {
	listed: readonly string[] = [];
	readonly #users = new Map<string, User>();
	readonly #accounts = new Map<string, Account>();
	readonly #members = new Map<string, Map<string, Membership>>();
	readonly #sessions = new Map<string, Session>();

	addUser(id: string, name: string): void {
		this.#users.set(id, { id, name, generation: 0 });
		this.addAccount({ id: this.personal(id), kind: 'personal', name: `${name} (personal)`, core: null });
		this.#grant(this.personal(id), id, 'owner');
	}

	addAccount(account: Account): void {
		this.#accounts.set(account.id, account);
		this.#members.set(account.id, new Map());
	}

	personal(user: string): string {
		return `${user}_personal`;
	}

	apply(event: IdentityEvent): Applied {
		const user = this.#users.get(event.user);
		if (!user) return 'not_found';
		if (event.type === 'access_recovered') {
			user.generation += 1;
			return 'applied';
		}
		const members = this.#members.get(event.account);
		if (!members || this.#accounts.get(event.account)?.kind !== 'team') return 'not_found';
		if (event.type === 'member_added') {
			if (members.has(event.user)) return 'already_member';
			this.#grant(event.account, event.user, event.role);
			return 'applied';
		}
		const membership = members.get(event.user);
		if (!membership) return 'not_found';
		const owners = [...members.values()].filter((m) => m.role === 'owner').length;
		if (membership.role === 'owner' && owners === 1) return 'last_owner';
		members.delete(event.user);
		return 'applied';
	}

	signIn(user: string): string | null {
		const u = this.#users.get(user);
		if (!u) return null;
		const account = this.personal(user);
		const id = token(32);
		this.#sessions.set(id, { user, generation: u.generation, account, grant: this.#membership(account, user)!.grant });
		return id;
	}

	signOut(session: string): void {
		this.#sessions.delete(session);
	}

	// The one authority check. Anything that no longer matches the directory ends the session.
	resolve(session: string): Access | null {
		const s = this.#sessions.get(session);
		const user = s && this.#users.get(s.user);
		const membership = s && this.#membership(s.account, s.user);
		if (!s || !user || user.generation !== s.generation || membership?.grant !== s.grant) {
			this.#sessions.delete(session);
			return null;
		}
		const accounts = [...this.#members]
			.filter(([, members]) => members.has(user.id))
			.map(([id, members]) => ({ account: this.#accounts.get(id)!, role: members.get(user.id)!.role }));
		return {
			session,
			user: { id: user.id, name: user.name },
			account: this.#accounts.get(s.account)!,
			role: membership.role,
			accounts
		};
	}

	// A missing account and one the user doesn't belong to give the same answer.
	switchTo(session: string, account: string): Access | 'not_found' | null {
		const current = this.resolve(session);
		if (!current) return null;
		const membership = this.#membership(account, current.user.id);
		if (!membership) return 'not_found';
		this.#sessions.set(session, { ...this.#sessions.get(session)!, account, grant: membership.grant });
		return this.resolve(session);
	}

	#membership(account: string, user: string): Membership | undefined {
		return this.#members.get(account)?.get(user);
	}

	#grant(account: string, user: string, role: Role): void {
		this.#members.get(account)!.set(user, { role, grant: token(16) });
	}
}

// Two fictional teams with the same display name. Only the first reads gannet-core's example account. A third,
// with its own member, reads the synthetic account whose request keys overlap the example account's.
export function seed(directory: Directory, world: string) {
	const id = (name: string) => `usr_${world}_${name}`;
	const users = { ana: id('ana'), ben: id('ben'), cy: id('cy'), fay: id('fay'), kim: id('kim') };
	directory.addUser(users.ana, 'Ana Ortiz');
	directory.addUser(users.ben, 'Ben Okafor');
	directory.addUser(users.cy, 'Cy Lindqvist');
	directory.addUser(users.fay, 'Fay Haddad');
	directory.addUser(users.kim, 'Kim Sato');
	const teams = { first: `acct_${world}_t1`, second: `acct_${world}_t2`, keys: `acct_${world}_keys` };
	directory.addAccount({ id: teams.first, kind: 'team', name: 'Acme Robotics', core: 'acct_fixture' });
	directory.addAccount({ id: teams.second, kind: 'team', name: 'Acme Robotics', core: null });
	directory.addAccount({ id: teams.keys, kind: 'team', name: 'Key Lab', core: KEY_ACCOUNT });
	const add = (account: string, user: string, role: Role) => directory.apply({ type: 'member_added', account, user, role });
	add(teams.first, users.ana, 'owner');
	add(teams.first, users.fay, 'owner');
	add(teams.first, users.ben, 'member');
	add(teams.second, users.cy, 'owner');
	add(teams.second, users.ben, 'member');
	add(teams.keys, users.kim, 'owner');
	return { users, teams };
}

export const directory = new Directory();
directory.listed = Object.values(seed(directory, 'demo').users);

function parse(v: unknown): IdentityEvent | null {
	const e = v as Record<string, unknown> | null;
	if (typeof e?.user !== 'string') return null;
	if (e.type === 'access_recovered') return { type: e.type, user: e.user };
	if (typeof e.account !== 'string') return null;
	if (e.type === 'member_removed') return { type: e.type, account: e.account, user: e.user };
	if (e.type === 'member_added' && (e.role === 'owner' || e.role === 'member')) {
		return { type: e.type, account: e.account, user: e.user, role: e.role };
	}
	return null;
}

const STATUS = { applied: 200, not_found: 404, last_owner: 409, already_member: 409 } as const;

// POST /sim/v1/identity/worlds makes a fresh fictional world, so parallel tests never share members.
// POST /sim/v1/identity/events applies one identity event.
export async function respond(request: Request, pathname: string): Promise<Response> {
	if (request.method === 'POST' && pathname === '/sim/v1/identity/worlds') {
		return json({ synthetic: true, ...seed(directory, crypto.randomUUID().slice(0, 8)) }, { status: 201 });
	}
	if (request.method !== 'POST' || pathname !== '/sim/v1/identity/events') {
		return json({ synthetic: true, result: 'not_found' }, { status: 404 });
	}
	const event = parse(await request.json().catch(() => null));
	if (!event) return json({ synthetic: true, result: 'invalid' }, { status: 400 });
	const result = directory.apply(event);
	return json({ synthetic: true, result }, { status: STATUS[result] });
}
