// T5 · Fictional identity events end web sessions (M4, web side only, test build layer).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Directory, seed } from '../src/lib/server/test/identity.ts';

function world() {
	const directory = new Directory();
	const { users, teams } = seed(directory, 'w');
	const on = (user: string, account?: string) => {
		const session = directory.signIn(user)!;
		if (account) assert.notEqual(directory.switchTo(session, account), 'not_found');
		return session;
	};
	return { directory, users, teams, on };
}

test('a fresh session reaches the personal account, then a team the user belongs to', () => {
	const { directory, users, teams, on } = world();
	const session = on(users.ben);
	assert.equal(directory.resolve(session)?.account.kind, 'personal');
	const team = directory.switchTo(session, teams.first);
	assert.ok(team && team !== 'not_found');
	assert.equal(team.account.id, teams.first);
	assert.equal(team.role, 'member');
});

test('removal ends every session on that team, and only those', () => {
	const { directory, users, teams, on } = world();
	const phone = on(users.ben, teams.first);
	const laptop = on(users.ben, teams.first);
	const personal = on(users.ben);
	const other = on(users.ben, teams.second);
	const owner = on(users.ana, teams.first);

	assert.equal(directory.apply({ type: 'member_removed', account: teams.first, user: users.ben }), 'applied');

	assert.equal(directory.resolve(phone), null);
	assert.equal(directory.resolve(laptop), null);
	assert.equal(directory.resolve(personal)?.account.kind, 'personal');
	assert.equal(directory.resolve(other)?.account.id, teams.second);
	assert.equal(directory.resolve(owner)?.account.id, teams.first);
	assert.deepEqual(
		directory.resolve(personal)?.accounts.map((a) => a.account.id).sort(),
		[`${users.ben}_personal`, teams.second].sort()
	);
});

test("recovery ends every session the user holds and no one else's", () => {
	const { directory, users, teams, on } = world();
	const held = [on(users.ana), on(users.ana, teams.first), on(users.ana, teams.first)];
	const fay = on(users.fay, teams.first);
	const cy = on(users.cy, teams.second);

	assert.equal(directory.apply({ type: 'access_recovered', user: users.ana }), 'applied');

	for (const s of held) assert.equal(directory.resolve(s), null);
	assert.equal(directory.resolve(fay)?.role, 'owner');
	assert.equal(directory.resolve(cy)?.account.id, teams.second);
	assert.equal(directory.resolve(on(users.ana, teams.first))?.role, 'owner', 'a new sign-in works');
});

test('re-adding a removed member does not revive the old session', () => {
	const { directory, users, teams, on } = world();
	const stale = on(users.ben, teams.first);
	directory.apply({ type: 'member_removed', account: teams.first, user: users.ben });
	directory.apply({ type: 'member_added', account: teams.first, user: users.ben, role: 'member' });

	assert.equal(directory.resolve(stale), null);
	assert.equal(directory.resolve(stale), null, 'stays ended');
	assert.equal(directory.resolve(on(users.ben, teams.first))?.account.id, teams.first);
});

test('a missing account and one the user is not in give the same answer', () => {
	const { directory, users, teams, on } = world();
	const session = on(users.cy);
	assert.equal(directory.switchTo(session, teams.first), 'not_found');
	assert.equal(directory.switchTo(session, 'acct_w_nope'), 'not_found');
	assert.equal(directory.resolve(session)?.account.kind, 'personal', 'a refused switch keeps the current account');
});

test('a removed member cannot switch back to the team from another session', () => {
	const { directory, users, teams, on } = world();
	const personal = on(users.ben);
	directory.apply({ type: 'member_removed', account: teams.first, user: users.ben });
	assert.equal(directory.switchTo(personal, teams.first), 'not_found');
});

test('a team always keeps an owner', () => {
	const { directory, users, teams } = world();
	assert.equal(directory.apply({ type: 'member_removed', account: teams.second, user: users.cy }), 'last_owner');
	assert.equal(directory.apply({ type: 'member_removed', account: teams.first, user: users.fay }), 'applied');
	assert.equal(directory.apply({ type: 'member_removed', account: teams.first, user: users.ana }), 'last_owner');
});

test('personal accounts take no membership events', () => {
	const { directory, users } = world();
	const personal = `${users.ana}_personal`;
	assert.equal(directory.apply({ type: 'member_added', account: personal, user: users.ben, role: 'owner' }), 'not_found');
	assert.equal(directory.apply({ type: 'member_removed', account: personal, user: users.ana }), 'not_found');
});

test('unknown and signed-out sessions resolve to nothing', () => {
	const { directory, users, on } = world();
	assert.equal(directory.resolve('made-up'), null);
	const session = on(users.ana);
	directory.signOut(session);
	assert.equal(directory.resolve(session), null);
	assert.equal(directory.signIn('usr_w_nobody'), null);
});

test('two teams with the same name stay separate', () => {
	const { directory, users, teams, on } = world();
	const first = directory.resolve(on(users.ana, teams.first))!;
	const second = directory.resolve(on(users.cy, teams.second))!;
	assert.equal(first.account.name, second.account.name);
	assert.notEqual(first.account.id, second.account.id);
	assert.equal(first.account.core, 'acct_fixture');
	assert.equal(second.account.core, null);
});
