# gannet-web

The Gannet website. It runs SvelteKit on Cloudflare Workers through `@sveltejs/adapter-cloudflare`. A developer can check a model's price, the plan's caps and the model's capacity before the first request, then read the receipt afterward.

## gannet-core contract

Rust is the price authority. The site reads gannet-core only through `@gannet/contract`, the decoders and client that gannet-core generates. It shows amounts as Rust sent them and does no arithmetic on money.

- `vendor/gannet-contract-1.1.0.tgz` is the package tarball from gannet-core CI. `contract/gannet-contract.pin.json` pins its SHA-256 and source, and says whether it has been reviewed. **This branch pins an unreviewed candidate (gannet-core PRs #7 and #10 at `e38b429`).**
- `npm run contract` checks the tarball against the pin and the installed package against the tarball. It also checks every embedded contract file against its `SHA256SUMS`, and the 1.0.0 manifest against the hash reviewed at `b14ab82`.
- `src/lib/contract.ts` re-exports the decoders and client. It adds one check the 1.1.0 decoders lack, refusing amounts above 9223372.036854775807, plus formatting.

Rust does not yet publish the snapshot fee, model context and capability, machine specs or supply. The site shows these as "Pending from gannet-core", "Not published" or "Not qualified".

## Simulation

Capacity and API replies are simulated, and every page says so. No model is called and nothing is on sale.

- `GET /sim/v1/catalog`, `/sim/v1/plans/<tier>/quote?seats=` and `/sim/v1/receipts/<request>` serve the package's own Rust texts, so the pages exercise the generated client. Quotes exist only for Rust's examples. Other seat counts get `quote_not_simulated` and are never computed. `Gannet-Simulate: contract-1.0.0` on the catalog serves the 1.0.0 catalog.
- `POST /sim/v1/chat/completions` and `/sim/v1/machines` reply with the latest receipt of the matching Rust history. `req-damaged` is Rust's history with an unsafe sequence, and the receipt page refuses it.

M6 points the client at the real API and compares request, cost and balance against the ledger.

## Commands

```sh
npm ci
npm run check            # wrangler types, svelte-check
npm run contract         # tarball, installed package and embedded SHA256SUMS match the pin
npm run test:contract    # node --test: all 44 Rust cases, the client, ±(2^53 - 1), the amount range,
                         # 1.0.0 and 1.1.0 compatibility and quotes for all six tiers
npm run build
npx playwright install chromium
npm run test:e2e         # T4 on desktop and mobile: every receipt state, six plans, keyboard, no-JS, failures, axe
```

CI runs `npm ci`, `npm run check` and `npm test` (the same commands as above) on a Boat runner. It has read-only repository access and no secrets. Its one check is `gannet-web-ci`, posted by GitHub Actions on every pull request to `main`. No path filters apply, so a PR that changes only a form or a workflow still gets the check. Nothing here deploys.
