import { registerHooks } from 'node:module';
const view = process.env.PROOF_VIEW;
registerHooks({ resolve: (specifier, context, next) => {
	const found = next(specifier, context);
	return view ? { ...found, url: found.url.replace(/\/computer-view\.ts(?=\?|$)/, `/${view}`) } : found;
} });
