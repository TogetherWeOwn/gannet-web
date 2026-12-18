import { version } from '@gannet/contract';
import { catalogText } from '#lib/server/core.ts';
import { text } from '#lib/server/text.ts';

// `Gannet-Simulate: contract-1.0.0` serves the previous catalog, which has no plans or burst bands.
export const GET = ({ request }) =>
	text(catalogText(request.headers.get('gannet-simulate') === 'contract-1.0.0' ? '1.0.0' : version));
