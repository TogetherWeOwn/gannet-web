# gannet-web

The Gannet website. It runs SvelteKit on Cloudflare Workers through `@sveltejs/adapter-cloudflare`. A developer can check a model's price, the plan's caps and the model's capacity before the first request, then read the receipt afterward.

## Synthetic until the M1 contract

All data comes from hand-written fixtures in `fixtures/`, and every page says so. The fixtures copy the approved six-tier pricing of 18 December 2026. No model is called and nothing is on sale.

- `fixtures/v0/` holds the catalog, capacity and receipts the site serves.
- `fixtures/compatible/` holds a response that gained a field. It must still parse.
- `fixtures/incompatible/` holds a receipt without `total`. It must be refused.

gannet-core owns every amount. The site renders the `display` string of each money value and does no arithmetic on money. `src/lib/contract.ts` parses each response at the boundary. When M1 publishes its contract, replace these fixtures with its examples and point the loaders at the API. M6 checks the real request ID, cost and balance.

`/sim/v1/chat/completions` replays fixture receipts. `/start` shows a `curl` command for it. The `Gannet-Simulate` header selects `pending`, `denied`, `no-capacity` or `failure`.

## Commands

```sh
npm ci
npm run check            # wrangler types, svelte-check
npm run contract         # parse fixtures/v0 and fixtures/compatible; exits 1 on an incompatible fixture
npm run test:contract    # node --test: compatible passes, missing field is refused
npm run build
npx playwright install chromium
npm run test:e2e         # T4 on desktop and mobile: keyboard, states, axe, command against the simulation
```

Run `node scripts/check-contract.ts fixtures/incompatible` to see the incompatible receipt rejected.

CI runs `npm ci`, `npm run check` and `npm test` (the same commands as above) on a Boat runner. It has read-only repository access and no secrets. Its one check is `gannet-web-ci`, posted by GitHub Actions on every pull request to `main`. No path filters apply, so a PR that changes only a form or a workflow still gets the check. Nothing here deploys.
