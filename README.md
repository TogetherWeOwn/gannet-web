# gannet-web

The Gannet website. It runs SvelteKit on Cloudflare Workers through `@sveltejs/adapter-cloudflare`. A developer can check a model's price, the plan's caps and the model's capacity before the first request, then read the receipt afterward.

## gannet-core contract v1

Rust is the price authority. The site reads gannet-core's contract v1 and shows its amounts as sent. It does no arithmetic on money.

- `contract/gannet-core-v1/` is a byte-for-byte copy of gannet-core `contract/v1`, with its `SHA256SUMS`. It holds the catalog, both JSON Schemas and seven receipt examples.
- `contract/gannet-core-v1.pin.json` pins the reviewed commit and the SHA-256 of that manifest.
- `src/lib/contract/*.gen.ts` are TypeScript types generated from the vendored schemas. Do not edit them.
- `src/lib/contract.ts` is the parser. It checks the contract version, refuses any integer JSON could have rounded, refuses amounts above 9223372.036854775807, and then validates against the vendored schema. Additive fields pass.

To move to a new reviewed commit, check it out in a gannet-core clone and run `node scripts/contract.ts sync <path>`. The command refuses a checkout that is not at the pinned commit or whose files do not match `SHA256SUMS`. Edit the pin first.

Rust does not yet publish ceilings, machine start windows, burst price bands, the snapshot fee, seat pooling, model context and capability, machine specs or supply. The site shows these as "Pending from gannet-core", "Not published" or "Not qualified". It does not fill them in.

## Simulation

Capacity and API replies are simulated, and every page says so. No model is called and nothing is on sale.

- `POST /sim/v1/chat/completions` and `POST /sim/v1/machines` replay the Rust receipt example for the model or machine size. The `Gannet-Simulate` header picks the state (`held`, `pending`, `denied`, `released`) or a failure (`no-capacity`, `failure`). The reply carries the request ID, amount, balance and receipt URL.
- `GET /sim/v1/receipts/<request>` returns the raw Rust receipt.
- `/start` shows a `curl` command for every receipt state. `req-incompatible` is Rust's settled example without `charged.total`, and the receipt page refuses it.

M6 replaces the simulation with the real gateway and compares request, cost and balance against the ledger. Main at `457ff27` is the last build of the v0 client.

## Commands

```sh
npm ci
npm run check            # wrangler types, svelte-check
npm run contract         # vendored bytes match the pinned manifest, generated types are current
npm run test:contract    # node --test: Rust examples parse; missing totals, numeric money, other versions,
                         # unsafe integers and out-of-range amounts are refused; added fields pass
npm run build
npx playwright install chromium
npm run test:e2e         # T4 on desktop and mobile: every receipt state, six plans, keyboard, no-JS, failures, axe
```

CI runs `npm ci`, `npm run check` and `npm test` (the same commands as above) on a Boat runner. It has read-only repository access and no secrets. Its one check is `gannet-web-ci`, posted by GitHub Actions on every pull request to `main`. No path filters apply, so a PR that changes only a form or a workflow still gets the check. Nothing here deploys.
