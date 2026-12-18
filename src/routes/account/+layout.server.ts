import { access } from '#lib/server/session.ts';

export const load = ({ locals }) => {
	const { user, account, role, accounts } = access(locals);
	return { user, account, role, accounts };
};
