// The selling build beside the paused one in one process. The query makes Node load the page and its library a second time.
import { registerHooks } from 'node:module';

const hooks = registerHooks({
	resolve(specifier, context, next) {
		const found = next(specifier, context);
		return found.url.includes('/src/') && context.parentURL?.includes('?selling') ? { ...found, url: found.url + '?selling' } : found;
	}
});
const page = await import(new URL('../../src/routes/account/billing/+page.server.ts?selling', import.meta.url).href) as typeof import('../../src/routes/account/billing/+page.server.ts');
hooks.deregister();
export const { actions, load } = page;
