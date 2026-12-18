import { apiReceiptsPath } from './receipts.ts';

const quote = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'";

// Keep the credential out of curl's arguments. Ignore local curl settings such as trace or retries.
function curl(url: string) {
	return `printf 'Authorization: Bearer %s\\n' "$GANNET_KEY" | \\\n  curl -q -sS -N -H @- ${quote(url)}`;
}

export function chatCommand(origin: string, request: string): string {
	const body = JSON.stringify({ request, model: 'deepseek-v4.1-flash-1214', input_tokens: 4000, max_output_tokens: 2000 });
	return `${curl(origin + '/v1/chat')} \\\n    -H 'Content-Type: application/json' \\\n    -d ${quote(body)}`;
}

export function receiptCommand(origin: string, request: string): string {
	return curl(origin + apiReceiptsPath(request));
}
