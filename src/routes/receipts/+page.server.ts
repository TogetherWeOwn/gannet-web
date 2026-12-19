import { error, redirect } from '@sveltejs/kit';
import { isDotKey, receiptHref } from '#lib/receipts.ts';
import { access } from '#lib/server/session.ts';
import { requestsOf } from '#lib/server/core.ts';
import { readerOf, receipt } from '#lib/server/receipt.ts';

// A lookup names one request key, exactly as typed. "." and ".." render here, since no path can carry them; any
// other key moves once to its own page. Nothing is trimmed, and two keys at once are refused, not guessed between.
export const load = async (event) => {
	if (event.locals.integration) access(event.locals);
	const reader = readerOf(event.locals);
	const requests = event.locals.member?.dashboard.requests.map((r) => r.request) ?? (reader === null ? [] : requestsOf(reader));
	const params = event.url.searchParams;
	const keys = [...params.getAll('request'), ...params.getAll('id')];
	if (keys.length === 0) return { requests, receipt: null };
	if (keys.length > 1 || keys[0] === '') error(400, 'Look up exactly one request ID.');
	const [request] = keys;
	if (params.has('id') || !isDotKey(request)) redirect(303, receiptHref(request));
	return { requests, receipt: await receipt(event, request) };
};
