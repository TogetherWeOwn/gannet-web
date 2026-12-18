import { catalog } from '#lib/server/fixtures.ts';

export const load = () => ({ synthetic: catalog.synthetic, priceVersion: catalog.price_version });
