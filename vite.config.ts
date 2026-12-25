import { rename } from 'node:fs/promises';
import { resolve } from 'node:path';
import adapter from '@sveltejs/adapter-cloudflare';
import { sveltekit } from '@sveltejs/kit/vite';
import { build } from 'esbuild';
import { defineConfig } from 'vite';

const cloudflare = adapter();

export default defineConfig({
	define: {
		// The fictional identities and their event routes exist only in a test build. An ordinary build drops them.
		__GANNET_TEST_IDENTITY__: JSON.stringify(process.env.GANNET_TEST_IDENTITY === '1'),
		// A build to roll back to. It keeps every open checkout and sells nothing new.
		__GANNET_PURCHASES_PAUSED__: JSON.stringify(process.env.GANNET_PURCHASES_PAUSED === '1')
	},
	plugins: [
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: {
				...cloudflare,
				async adapt(builder) {
					await cloudflare.adapt(builder);
					const dir = resolve(builder.getBuildDirectory('cloudflare/worker'));
					// Keep Wrangler's index.js entry and leave the adapter's Worker intact.
					await rename(`${dir}/index.js`, `${dir}/kit.js`);
					await build({
						absWorkingDir: dir,
						stdin: {
							resolveDir: dir,
							contents: `import kit from './kit.js';
								import { worker } from ${JSON.stringify(resolve('src/worker.ts'))};
								export default worker(kit);`
						},
						bundle: true,
						external: ['./kit.js'],
						format: 'esm',
						outfile: 'index.js'
					});
				}
			}
		})
	]
});
