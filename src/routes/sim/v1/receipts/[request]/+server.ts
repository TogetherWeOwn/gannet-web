import { isDotKey } from '#lib/receipts.ts';
import { accountOfKey, receiptFault, receiptsReply } from '#lib/server/core.ts';
import { refusal, text } from '#lib/server/text.ts';

// GET /v1/receipts/<key>, the key percent-encoded once. A segment that decodes to "." or ".." and a query are
// malformed targets, as gannet-core reads them. The key reads one account's ledger.
export const GET = ({ params, request, url }) => {
	const account = accountOfKey(request.headers.get('authorization'));
	if (account === undefined) return refusal(401, 'invalid_api_key', 'Unknown or revoked key.');
	if (url.search !== '' || isDotKey(params.request)) {
		return refusal(400, 'invalid_request', 'Read "." and ".." at /v1/receipts?request=, with no other parameter.');
	}
	const { status, body } = receiptsReply(account, params.request, receiptFault(request.headers.get('gannet-simulate'), account));
	return text(body, status);
};
