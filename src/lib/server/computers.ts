import { atMost } from '../computer-fee.ts';
import { seatsFrom as positiveInteger, type Amount, type MachineSize } from '../contract.ts';
import { amount, computerView, DAY, fitsTimeline, identifier, opened, size, type Use } from './computer-view.ts';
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

// The largest reply Web reads. Core takes 60 MB to build one, and Web can check four at once in a 64 MB heap. Each
// is about half of a Worker's memory.
const MOST_BYTES = 4 * 1024 * 1024;

async function call(env: Binding, access: Access, input?: Command, after?: string | null) {
	const { GATEWAY: service, GANNET_COMPUTER_KEYS: keys } = env;
	if (service && keys) {
		const key = credential(keys, access);
		const page = after ? '&after=' + identifier(after) : '';
		const response = await service.fetch(new Request(`https://gateway.internal/v1/computers?max_bytes=${MOST_BYTES}${page}`, {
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

// An older Core ignores the limit in the request, so count here too. Leaving the loop cancels the rest of the body.
async function read(response: Response) {
	const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
	let text = '', bytes = 0;
	for await (const chunk of response.body ?? []) {
		if ((bytes += chunk.byteLength) > MOST_BYTES) throw new Error('Reply too large');
		text += decoder.decode(chunk, { stream: true });
	}
	return text + decoder.decode();
}

type Records = Pick<Extract<Awaited<ReturnType<typeof computerView>>, { limited: false }>, 'as_of' | 'runs' | 'storage' | 'snapshots'>;

const keptUntil = (stop: number | null) => stop === null ? undefined : stop + DAY;

// Core answers a command, and any replay of it, with the account's current view. It doesn't repeat
// the reply it gave when it accepted the command. So find the command's result in today's records and
// check every term the customer set. The source may since have been removed or expired. Check from its
// history that it was usable then, not that it is now. computerView has checked the records alone. Here
// one timeline must fit the records and the command together.
function confirms(view: Records, { request, action }: Command, complete: boolean): boolean {
	const { snapshots, storage } = view;
	const run = view.runs.find(r => r.id === request);
	const day = storage.find(d => d.id === request);
	const saved = snapshots.find(s => s.id === request);
	const source = 'source' in action ? view.runs.find(r => r.id === action.source) : undefined;
	const settled = source?.receipts.find(r => r.status === 'settled')?.sequence;

	// Core counts the time limit from the second it admits a job. It sets the limit even when it refuses
	// the job or can't find its start. So the requested seconds give the start that the reply leaves out.
	const seconds = 'seconds' in action ? action.seconds : undefined;
	const began = run && seconds ? run.expires - seconds : undefined;
	// A resumed job takes over its machine, unless the supplier refused it at once.
	const refused = run?.state === 'refused' && !run.receipts.some(r => r.status === 'pending');
	const takenBy = action.op === 'resume' && run && !refused ? opened(run) : undefined;
	const runs = view.runs.map(r => r === run ? { ...r, began } : r === source ? { ...r, takenBy } : r);
	const fits = (sequence: number, use?: Use) => fitsTimeline({ ...view, runs, complete }, { sequence, ...use }) === true;
	const started = (size: MachineSize, max_fee: Amount, use?: Use) =>
		run !== undefined && run.size === size && atMost(run.fee, max_fee)
		&& (run.start ?? began) === began && fits(opened(run), use);

	switch (action.op) {
		case 'create':
			return started(action.size, action.max_fee);
		case 'fork':
			return run !== undefined && source !== undefined && source.start !== null && opened(source) < opened(run)
				&& started(source.size, action.max_fee, { before: keptUntil(source.stop) });
		case 'resume': {
			if (!run) return false;
			if (source) {
				// Core charges no start fee for a machine it already keeps.
				return (source.state === 'removed' || (source.state === 'kept' && refused)) && settled !== undefined && settled < opened(run)
					&& started(source.size, '0.000000000000', { before: keptUntil(source.stop) });
			}
			// A paid snapshot can expire before a replay. Its first paid day still names the size.
			const first = storage.find(d => d.id === action.source && d.snapshot === action.source);
			const from = snapshots.find(s => s.id === action.source) ?? first;
			// The snapshot came before the job, and an included one needs an earlier job that it was made from.
			const before = first ? opened(first) < opened(run)
				: !complete || view.runs.some(r => r.start !== null && r.size === from?.size && opened(r) < opened(run));
			return from !== undefined && before
				&& started(from.size, action.max_fee, { snapshot: action.source });
		}
		case 'snapshot': {
			// A receipt has no name, so it can't confirm a snapshot that is no longer listed.
			if (!saved || !source || source.start === null || saved.name !== action.name || saved.size !== source.size) return false;
			// Core keeps a stopped source for a day.
			return !saved.paid || (day !== undefined && opened(source) < opened(day) && atMost(day.fee, action.max_fee)
				&& fits(opened(day), { before: keptUntil(source.stop) }));
		}
		case 'renew':
			return day !== undefined && day.snapshot === action.source && day.id !== day.snapshot && atMost(day.fee, action.max_fee);
	}
	// The other commands open nothing, so no record has their ID.
	if (run || day || saved) return false;
	switch (action.op) {
		case 'stop':
			// Core ends a job at its time limit itself. A stop it accepted was recorded before then.
			return source !== undefined && source.start !== null && source.state !== 'running'
				&& fits(source.receipts[1].sequence, { before: source.expires });
		case 'remove':
			// Core removes a machine itself a day after it stopped, so it was recorded as kept before then.
			return source?.state === 'removed' && settled !== undefined && fits(settled, { before: keptUntil(source.stop) });
		case 'delete_snapshot':
			return !source && !snapshots.some(s => s.id === action.source)
				&& !storage.some(d => d.id === action.source && d.snapshot !== d.id);
	}
}

export async function computers(platform: unknown, access: Access, input?: Command, after?: string | null) {
	const core = access.account.core;
	if (!core) return { state: 'unavailable' } as const;
	try {
		const result = await call((platform as { env?: Binding } | undefined)?.env ?? {}, access, input, after);
		if (!result) return { state: 'unavailable' } as const;
		const { response, fixture } = result;
		if (response.status >= 400 && response.status < 500) return { state: 'refused', status: response.status } as const;
		if (response.status !== 200) return { state: 'unknown' } as const;
		const stop = input?.action.op === 'stop' ? input.action.source : undefined;
		const view = await computerView(await read(response), core, access.role, fixture ? undefined : access.user.id, { stop, after });
		if (view.limited === 'jobs') {
			// Core left out its other records, so this can confirm only a Stop. The job that it ended proves it.
			if (input && !(input.action.op === 'stop' && confirms({ ...view, storage: [], snapshots: [] }, input, false))) return { state: 'unknown' } as const;
			const runs = view.runs.map(({ id, size, state, start, expires }) => ({ id, size, state, start, expires }));
			return { state: 'ready', view: { ...view, runs }, fixture } as const;
		}
		if (input && (view.limited || !confirms(view, input, access.role === 'owner'))) return { state: 'unknown' } as const;
		return { state: 'ready', view, fixture } as const;
	} catch {
		return { state: 'unknown' } as const;
	}
}
