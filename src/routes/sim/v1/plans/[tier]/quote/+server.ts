import { seatsFrom } from '#lib/contract.ts';
import { catalog, errorText, quoteExamples, quoteText, substituteQuoteText } from '#lib/server/core.ts';
import { text } from '#lib/server/text.ts';

// Replays gannet-core's example quotes. Any other seat count is answered as not simulated, never computed.
export const GET = ({ params, request, url }) => {
	if (!catalog.plans?.some((p) => p.id === params.tier)) {
		return text(JSON.stringify({ code: 'unknown_tier', message: `No tier ${params.tier}.` }), 404);
	}
	const seats = seatsFrom(url.searchParams.get('seats'));
	if (seats === null) return text(errorText.invalid_seats, 400);
	if (request.headers.get('gannet-simulate') === 'substitute') return text(substituteQuoteText(params.tier, seats));
	const quote = quoteText(params.tier, seats);
	if (quote !== undefined) return text(quote);
	const known = quoteExamples.filter((q) => q.tier === params.tier).map((q) => q.seats);
	return text(
		JSON.stringify({
			code: 'quote_not_simulated',
			message: `The simulation only has gannet-core's example quotes for ${params.tier}: ${known.join(', ')} seats.`
		}),
		501
	);
};
