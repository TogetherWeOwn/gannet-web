import { accountOfKey, receiptFault, receiptsReply } from '#lib/server/core.ts';
import { refusal, text } from '#lib/server/text.ts';

// GET /v1/receipts?request=. and ?request=.. reach the two keys a path can't carry, written as is and as the only
// parameter, as gannet-core reads them. Anything else is a malformed target. The key reads one account's ledger.
const DOT_TARGETS: Readonly<Record<string, string>> = { '?request=.': '.', '?request=..': '..' };

export const GET = ({ request, url }) => {
	const account = accountOfKey(request.headers.get('authorization'));
	if (account === undefined) return refusal(401, 'invalid_api_key', 'Unknown or revoked key.');
	const key = Object.hasOwn(DOT_TARGETS, url.search) ? DOT_TARGETS[url.search] : undefined;
	if (key === undefined) return refusal(400, 'invalid_request', 'Name exactly one request, . or .., as the only parameter.');
	const { status, body } = receiptsReply(account, key, receiptFault(request.headers.get('gannet-simulate'), account));
	return text(body, status);
};
