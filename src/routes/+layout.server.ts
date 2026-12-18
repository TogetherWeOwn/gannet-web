import { catalog, source } from '#lib/server/core.ts';

export const load = () => ({ priceVersion: catalog.price_version, source });
