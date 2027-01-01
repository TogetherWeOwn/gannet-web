// What the owner reads: the real page component, over the data that the server returned for it. It needs no build and no browser, so it can also show
// the paused build, which the browser suite does not run.
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier !== '$app/state') return next(specifier, context);
		return { shortCircuit: true, url: 'data:text/javascript,export const page = { url: new URL("https://web.example/account/billing") };' };
	},
	load(url, context, next) {
		if (!url.endsWith('.svelte')) return next(url, context);
		const filename = fileURLToPath(url);
		return { shortCircuit: true, format: 'module', source: compile(readFileSync(filename, 'utf8'), { filename, generate: 'server', runes: true }).js.code };
	}
});
const { default: Page } = await import(new URL('../../src/routes/account/billing/+page.svelte', import.meta.url).href);

// The visible text, the text of one marked part or null if the page does not have it, the buttons, and what the forms send in a hidden field.
export function read(data: Record<string, unknown>, form: Record<string, unknown> | null = null) {
	const { body } = render(Page, { props: { data: { account: { id: 'team-one' }, user: { id: 'owner-one' }, role: 'owner', ...data }, form, params: {} } });
	const words = (html: string) => html.replace(/<!--.*?-->|<[^>]*>/gs, ' ').replaceAll('&nbsp;', ' ').replace(/\s+/g, ' ').replace(/ ([.,])/g, '$1').trim();
	const part = (id: string) => {
		const from = body.indexOf(`data-testid="${id}"`);
		if (from < 0) return null;
		const start = body.lastIndexOf('<', from), [tag] = /[a-z]+/.exec(body.slice(start))!;
		let depth = 0;
		for (const { 0: found, index } of body.slice(start).matchAll(new RegExp(`</?${tag}[\\s>]`, 'g'))) if (!(depth += found[1] === '/' ? -1 : 1)) return words(body.slice(start, start + index));
		return null;
	};
	const fields = (name: string) => [...body.matchAll(new RegExp(`<input type="hidden" name="${name}" value="([^"]*)"`, 'g'))].map(([, value]) => value);
	return { text: words(body), part, fields, buttons: [...body.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map(([, label]) => words(label)) };
}
