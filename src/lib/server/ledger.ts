// Only show a balance after verifying every history in the account snapshot.
// The gateway supplies the current balance directly. Fixture mode uses the latest event.
import { history, type Membership, type Shown } from './gateway.ts';
import type { Client, Receipt, Receipts } from '../contract.ts';
import { api, check, settle, type Checked } from './api.ts';
import { manifestOf, receiptFault, requestsOf } from './core.ts';

export type Failure = {
	readonly request: string;
	readonly problem: 'incompatible' | 'refused' | 'mismatch';
	readonly detail: string;
};

export type Ledger =
	| { readonly state: 'complete'; readonly receipts: readonly Receipt[]; readonly balance: Shown | null }
	| {
			readonly state: 'incomplete';
			readonly required: number;
			readonly receipts: readonly Receipt[];
			readonly failures: readonly Failure[];
	  };

// Why a decoded reply is not this request's whole history, or null when it is. The generated client has already
// refused an empty reply, a receipt for another request and any sequence out of order; what it can't know is the
// account and every event the core's ledger holds for that account's request. Details never name another request
// or account. A request with no history in the account's ledger has no reply that can be believed.
function mismatch(account: string, request: string, history: Receipts): string | null {
	const expected = manifestOf(account, request);
	if (!expected) return 'gannet-core holds no history for this request';
	if (history.some((r) => r.account !== account)) return 'the reply held receipts for a different account';
	const got = history.map((r) => `${r.sequence} ${r.event}`);
	const want = expected.events.map((e) => `${e.sequence} ${e.event}`);
	if (got.length < want.length) return `the reply had ${got.length} of ${want.length} events`;
	if (got.join('\n') !== want.join('\n')) return "the reply's events don't match the ledger";
	return null;
}

// Page data must never include a refusal's free-form message or an arbitrary code from the reply.
export async function readHistory(client: Client, account: string, request: string): Promise<Checked<Receipts>> {
	const result = await settle(client.listReceipts(request));
	if (result.state === 'refused') {
		const unknown = result.status === 404 && result.code === 'unknown_request';
		return {
			state: 'refused',
			status: result.status,
			code: unknown ? 'unknown_request' : 'request_refused',
			detail: unknown ? 'Unknown request.' : 'The receipt request was refused.'
		};
	}
	return check(result, (h) => mismatch(account, request, h));
}

type Event = Parameters<typeof api>[0] & { locals: App.Locals };

export async function ledger(event: Event, account: string | null, simulate?: string): Promise<Ledger> {
	if (event.locals.integration) {
		const member = event.locals.member;
		if (!member || member.dashboard.account !== account) throw Error('Account unavailable');
		return overview(member);
	}
	if (account === null) return { state: 'complete', receipts: [], balance: null };
	const client = api(event, { simulate, account });
	const required = requestsOf(account);
	const read = await Promise.all(
		required.map(async (request) => {
			const history = await readHistory(client, account, request);
			if (history.state === 'ok') return { request, receipts: history.value };
			const detail = history.state === 'refused' ? `${history.status} ${history.code}` : history.detail;
			return { request, failure: { problem: history.state, detail } };
		})
	);
	const receipts = read.flatMap((r) => r.receipts ?? []).sort((a, b) => b.sequence - a.sequence);
	const failures = read.flatMap((r): Failure[] => (r.failure ? [{ request: r.request, ...r.failure }] : []));
	if (failures.length) return { state: 'incomplete', required: required.length, receipts, failures };
	return { state: 'complete', receipts, balance: receipts[0]?.balance ?? null };
}

// Read exactly the histories in the Rust snapshot. A concurrent settlement can invalidate
// the manifest. Withhold the balance and let a fresh read take a new snapshot.
async function overview(member: Membership): Promise<Ledger> {
	const { requests, balance } = member.dashboard;
	const receipts: Receipt[] = [];
	const failures: Failure[] = [];
	for (const { request } of requests) {
		const latest = (await history(member, request).catch(() => null))?.at(-1);
		if (latest) receipts.push(latest);
		else failures.push({ request, problem: 'mismatch', detail: 'Receipt unavailable. Refresh to check again.' });
	}
	if (failures.length) return { state: 'incomplete', required: requests.length, receipts, failures };
	return { state: 'complete', receipts, balance };
}

// A page's `?sim=` receipt scenario, passed on as `Gannet-Simulate` only when it names one for this account.
export function receiptScenario(url: URL, account: string | null): string | undefined {
	const value = url.searchParams.get('sim');
	return account !== null && receiptFault(value, account) ? (value ?? undefined) : undefined;
}
