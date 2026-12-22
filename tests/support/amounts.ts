// Runs the built site as the private gateway sees it, with synthetic accounts behind the binding, and reads every
// amount that a page shows. The Worker can reach nothing else.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { Miniflare, Response as Reply, convertV4MiniflareOptions } from 'miniflare';
import type { Account, Row } from './accounts.ts';

const hex = (bytes: number) => randomBytes(bytes).toString('hex');
export const USER = 'synthetic-user';

// What the gateway answers in place of one reply. `undefined` leaves the reply as it is. The site reads every account of the
// user for each page, so a fault must name its account. Otherwise the site refuses the reply for the wrong reason.
export type Fault = (account: string, path: string, request?: string) => { status: number; body: string } | undefined;

export async function startSite(accounts: Account[]) {
	const built = resolve('.svelte-kit/cloudflare');
	const worker = join(built, 'worker');
	const settings = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
	const ticket = hex(32);
	const keys = accounts.map(({ id }) => ({ account: id, core: id, user: USER, key: `gnt.${id}.${hex(12)}.${hex(32)}` }));
	const state: { fault?: Fault } = {};
	const mf = new Miniflare(convertV4MiniflareOptions({
		host: '127.0.0.1', port: 0, cf: false,
		workers: [{
			name: settings.name, compatibilityDate: settings.compatibility_date, modulesRoot: worker,
			modules: ['index.js', ...readdirSync(worker, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js') && f !== 'index.js')]
				.map((file) => ({ type: 'ESModule', path: join(worker, file) })),
			bindings: {
				...settings.env.integration.vars, WEB_KEY: hex(32), GANNET_COMPUTER_KEYS: JSON.stringify(keys),
				GANNET_ACCESS: JSON.stringify({
					[createHash('sha256').update(ticket).digest('hex')]: {
						user: USER, expires: Date.now() + 3_600_000, accounts: accounts.map(({ id }) => ({ id, generation: '0' }))
					}
				})
			},
			serviceBindings: {
				GATEWAY: async (request) => {
					const { pathname } = new URL(request.url);
					const key = keys.find((k) => request.headers.get('authorization') === `Bearer ${k.key}`);
					const account = accounts.find(({ id }) => id === (key?.account ?? request.headers.get('x-gannet-account')))!;
					const body = request.method === 'POST' ? await request.json() as { request?: string } : {};
					const fault = state.fault?.(account.id, pathname, body.request);
					if (fault) return new Reply(fault.body, { status: fault.status });
					switch (pathname) {
						case '/web/dashboard': return Reply.json(account.dashboard(USER, body.request));
						case '/web/receipts': return Reply.json(account.receipts(body.request!));
						case '/v1/computers': return Reply.json(account.computers(USER));
						default: return new Reply(null, { status: 404 });
					}
				}
			},
			assets: { directory: join(built, 'client'), binding: 'ASSETS', routerConfig: { has_user_worker: true } },
			outboundService: () => { throw Error('Unexpected egress'); }
		}]
	}));
	return { url: `http://localhost:${(await mf.ready).port}`, ticket, state, close: () => mf.dispose() };
}

// Every amount on the page in reading order, with the text of the row that it is in. An amount that a form sends counts
// too. A sign is part of its amount. A row is wrong if its amount is not visible, or if the exact value behind the text is
// another one.
export async function readRows(page: Page): Promise<{ text: string; amounts: string[] }[]> {
	return page.evaluate(() => {
		const rows = new Map<Element, { text: string; amounts: string[] }>();
		const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
		const plain = (text: string) => text.replace(/\s+/g, ' ').trim();
		// The text that the page must show for an exact value. A value that the contract does not allow has none.
		const shown = (value: string) => {
			const [, whole, fraction] = /^(\d+)\.(\d{12})$/.exec(value) ?? [];
			return whole && `$${BigInt(whole).toLocaleString('en-US')}.${fraction.slice(0, 2)}${fraction.slice(2).replace(/0+$/, '')}`;
		};
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const el = node instanceof HTMLElement ? node : node.parentElement!;
			if (node instanceof HTMLInputElement && node.type === 'hidden' && /^-?\d+\.\d{12}$/.test(node.value)) {
				const op = node.form?.querySelector<HTMLInputElement>('input[name=op]')?.value;
				rows.set(node, { text: `${node.name} ${op}`, amounts: [shown(node.value) ?? node.value] });
			}
			const money = node instanceof HTMLDataElement || (node instanceof Text && /\p{Sc}(?!\.\D|[:[])/u.test(node.data) && !el.closest('pre, script, style'));
			if (!money) continue;
			const box = el.closest<HTMLElement>('option, button, tr, li, dd, p, h1, h2, h3') ?? el;
			if (rows.has(box)) continue;
			const term = box.tagName === 'DD' ? (box.previousElementSibling as HTMLElement).innerText + ' ' : '';
			const text = plain(term + box.innerText);
			const amounts = (text.match(/\(\p{Sc}[\d.,]*\d\)|(?:[\p{Pd}\p{Sm}]\s?)?\p{Sc}\s?-?[\d.,]*\d/gu) ?? []).map(String);
			for (const data of box.querySelectorAll('data')) {
				if (data.innerText !== shown(data.value)) amounts.push(`${data.innerText} stands for ${data.value}`);
			}
			if (!(box.closest('select') ?? box).checkVisibility()) amounts.push('not visible');
			rows.set(box, { text, amounts });
		}
		return [...rows.values()];
	});
}

// The rows as read, in the form of the expected ones. A row without its labels keeps its whole text, so a failure shows it.
export const against = (expected: Row[], actual: Awaited<ReturnType<typeof readRows>>): Row[] =>
	actual.map(({ text, amounts }, i) => {
		const labels = expected[i]?.labels;
		return { amounts, labels: labels?.every((label) => text.includes(label)) ? labels : [text] };
	});
