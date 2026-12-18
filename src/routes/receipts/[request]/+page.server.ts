import { receipt } from '#lib/server/receipt.ts';

export const load = (event) => receipt(event, event.params.request);
