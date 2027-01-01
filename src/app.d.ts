import type { Membership } from '#lib/server/gateway.ts';
import type { Access } from '#lib/server/session.ts';

declare global {
	// True only in `npm run build:test`: compiles in the fictional identities and their event routes.
	const __GANNET_TEST_IDENTITY__: boolean;
	// True only in `npm run build:paused`: sends stops and retries of open checkouts, but no new purchase or plan change.
	const __GANNET_PURCHASES_PAUSED__: boolean;

	namespace App {
		interface Locals {
			integration?: Cloudflare.Env;
			member?: Membership;
			unavailable?: boolean;
			// The session's current authority, re-checked on this request, or null.
			access: Access | null;
			// True when this request carried a session that has since ended.
			ended: boolean;
		}
	}
}

export {};
