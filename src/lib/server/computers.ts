import { seatsFrom as positiveInteger } from '../contract.ts';
import { amount, computerView, identifier, size } from './computer-view.ts';
import type { Access } from './session.ts';

type Binding = {
	GATEWAY?: { fetch(request: Request): Promise<Response> };
	GANNET_COMPUTER_KEYS?: string;
};

function duration(fields: FormData) {
	const text = fields.get('seconds');
	const seconds = positiveInteger(typeof text === 'string' ? text : null);
	if (seconds === null || seconds > 604800) throw new Error('Invalid duration');
	return seconds;
}

// The customer authorizes at most the quoted fee. Core rechecks the price, allowance,
// entitlement, funds and supply at admission. No client-supplied account or fault switches.
export function command(fields: FormData) {
	const request = identifier(fields.get('request'));
	const op = fields.get('op');
	if (op === 'create') {
		return { request, action: { op, seconds: duration(fields), size: size(fields.get('size')), max_fee: amount(fields.get('max_fee')) } } as const;
	}
	const source = identifier(fields.get('source'));
	switch (op) {
		case 'stop':
		case 'remove':
		case 'delete_snapshot':
			return { request, action: { op, source } } as const;
		case 'fork':
		case 'resume':
			return { request, action: { op, source, seconds: duration(fields), max_fee: amount(fields.get('max_fee')) } } as const;
		case 'snapshot':
			return { request, action: { op, source, name: identifier(fields.get('name')), max_fee: amount(fields.get('max_fee')) } } as const;
		case 'renew':
			return { request, action: { op, source, max_fee: amount(fields.get('max_fee')) } } as const;
		default:
			throw new Error('Unknown action');
	}
}

export type Command = ReturnType<typeof command>;

// One command per rendering. A repeated submission has the same request ID, while a
// different tab switching accounts or signing in again invalidates the old form.
export async function intent(access: Access, request: string) {
	const bytes = new TextEncoder().encode(JSON.stringify([access.session, access.account.id, access.user.id, request]));
	const hash = await crypto.subtle.digest('SHA-256', bytes);
	return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

function credential(text: string, { account, user }: Access): string {
	const keys = JSON.parse(text);
	if (!Array.isArray(keys)) throw new Error('Missing binding');
	const matches = keys.filter(k => k.account === account.id && k.core === account.core && k.user === user.id);
	const key = matches[0]?.key;
	if (matches.length !== 1 || typeof key !== 'string' || !/^gnt\.[a-z0-9_-]{1,64}\.[a-f0-9]{24}\.[a-f0-9]{64}$/.test(key)
		|| key.split('.')[1] !== account.core) throw new Error('Missing key');
	return key;
}

async function call(env: Binding, access: Access, input?: Command) {
	const { GATEWAY: service, GANNET_COMPUTER_KEYS: keys } = env;
	if (service && keys) {
		const key = credential(keys, access);
		const response = await service.fetch(new Request('https://gateway.internal/v1/computers', {
			method: input ? 'POST' : 'GET',
			headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
			body: input ? JSON.stringify({ ...input, expected_user: access.user.id }) : undefined,
			// Workers supports manual redirects here. Only a direct 200 can supply a view.
			redirect: 'manual'
		}));
		return { response, fixture: false };
	}
	if (!service && keys === undefined && typeof __GANNET_TEST_IDENTITY__ === 'boolean' && __GANNET_TEST_IDENTITY__ && access.account.core === 'acct_fixture') {
		const { computerFixture } = await import('./test/computers.ts');
		return { response: computerFixture(JSON.stringify([access.account.id, access.user.id]), input), fixture: true };
	}
	return null;
}

type View = Awaited<ReturnType<typeof computerView>>;

// Core answers an accepted command or its replay with a view that shows the change.
function confirms({ runs, snapshots, storage }: View, { request, action }: Command) {
	switch (action.op) {
		case 'create':
		case 'fork':
		case 'resume':
			return runs.some(r => r.id === request);
		case 'stop':
			return runs.some(r => r.id === action.source && r.state !== 'running');
		case 'remove':
			return runs.some(r => r.id === action.source && r.state === 'removed');
		case 'snapshot':
			return snapshots.some(s => s.id === request) || storage.some(s => s.id === request);
		case 'renew':
			return storage.some(s => s.id === request);
		case 'delete_snapshot':
			return !snapshots.some(s => s.id === action.source);
	}
}

export async function computers(platform: unknown, access: Access, input?: Command) {
	const core = access.account.core;
	if (!core) return { state: 'unavailable' } as const;
	try {
		const result = await call((platform as { env?: Binding } | undefined)?.env ?? {}, access, input);
		if (!result) return { state: 'unavailable' } as const;
		const { response, fixture } = result;
		if (response.status >= 400 && response.status < 500) return { state: 'refused', status: response.status } as const;
		if (response.status !== 200) return { state: 'unknown' } as const;
		const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await response.arrayBuffer());
		const view = await computerView(text, core, access.role, fixture ? undefined : access.user.id);
		if (input && !confirms(view, input)) return { state: 'unknown' } as const;
		return { state: 'ready', view, fixture } as const;
	} catch {
		return { state: 'unknown' } as const;
	}
}
