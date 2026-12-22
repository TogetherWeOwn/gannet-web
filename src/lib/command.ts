import { apiReceiptsPath } from './receipts.ts';

export const SAMPLE_QUESTION = 'What is the capital of France?';

const quote = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'";

// Keep the credential out of curl's arguments. Ignore local curl settings such as trace or retries.
function curl(url: string) {
	return `printf 'Authorization: Bearer %s\\n' "$GANNET_KEY" | \\\n  curl -q -sS -N -H @- ${quote(url)}`;
}

// Core measures the question itself, so the command carries no token count for it.
export function chatCommand(origin: string, request: string, question: string): string {
	const body = JSON.stringify({
		request, model: 'deepseek-v4.1-flash-1214', messages: [{ role: 'user', content: question }], max_output_tokens: 2000
	});
	return `${curl(origin + '/v1/chat')} \\\n    -H 'Content-Type: application/json' \\\n    -d ${quote(body)}`;
}

export function receiptCommand(origin: string, request: string): string {
	return curl(origin + apiReceiptsPath(request));
}
