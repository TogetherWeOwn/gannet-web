import { errorText, receiptsText } from '#lib/server/core.ts';
import { text } from '#lib/server/text.ts';

export const GET = ({ params }) => {
	const body = receiptsText(params.request);
	return body === undefined ? text(errorText.unknown_request, 404) : text(body);
};
