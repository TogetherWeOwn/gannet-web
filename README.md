# gannet-web

The Gannet website. It runs SvelteKit on Cloudflare Workers through `@sveltejs/adapter-cloudflare`. A developer can check a model's price, the plan's caps and the model's capacity before the first request, then read the receipt afterward.

## gannet-core contract

Rust is the price authority. The site reads prices and receipt histories through the generated `@gannet/contract` client. Private sessions and key controls use a separate signed Worker binding. Web shows the amounts Rust sends. It checks machine receipt sums and wallet coverage in exact trillionths of a dollar before display. Only Rust determines prices and charges.

- Web uses `@gannet/contract` 1.1.2-rc.4 from the [gannet-core main build at `71e326e`](https://github.com/TogetherWeOwn/gannet-core/actions/runs/50321520619/artifacts/17238624185). Its source tree matches the revision reviewed in gannet-core #15 (`bb53d05`). The pin in `contract/gannet-contract.pin.json` records both commits and the SHA-256 of the tarball inside the artifact.
- `npm run contract` checks the tarball against the pin and the installed package against the tarball. It also checks every embedded contract file against its `SHA256SUMS`, and the 1.0.0 manifest against the hash reviewed at `b14ab82`. It checks the 1.1.2-rc.2, 1.1.2-rc.1 and 1.1.1 comparison tarballs against their pins and requires every example they ship to be byte-identical in the installed package; only the manifest, the OpenAPI text and the decoder case list may differ.
- `src/lib/contract.ts` re-exports the decoders and client unchanged, including their amount range check, and adds seat parsing and formatting. The client resolves only to the quote for the tier and seats asked for, and only to a non-empty history of the request asked for in sequence order. Anything else is a `ContractError` with its JSONPath, which the pages show as contract damage.

The catalog does not yet publish snapshot pricing, model context and capability, machine specs or supply. A settled computer receipt can include the actual fee paid.

## Private developer journey

Use a private test ticket at `/signin`. Choose the personal account or a team by ID.
Open **First request** for model prices, plan limits and the simulated capacity check.
Open **Account** and select **Create models key**. Store the key once. In Bash run
`set +x` and `read -rs GANNET_KEY`, paste the key and press Enter. Run the exact
command on the dashboard. This example uses a fixed request ID for replay.

```bash
printf 'Authorization: Bearer %s\n' "$GANNET_KEY" | \
  curl -q -sS -N -H @- "$GANNET_ORIGIN/v1/chat" \
    -H 'Content-Type: application/json' \
    -d '{"request":"first-visit","model":"deepseek-v4.1-flash-1214","messages":[{"role":"user","content":"What is the capital of France?"}],"max_output_tokens":2000}'
```

Set `GANNET_ORIGIN` to the private Web origin before using this example.
The generated command includes the origin, your question and a fresh request ID.
Keep that ID. Core measures the question, holds its highest possible cost and
refuses a token count beside it. The supplier is simulated. It answers by quoting
the question, so the stream shows what arrived and not what a model would say.
If the stream stops, look up the ID on **Receipts**. For the example run

```bash
printf 'Authorization: Bearer %s\n' "$GANNET_KEY" | \
  curl -q -sS -N -H @- "$GANNET_ORIGIN/v1/receipts/first-visit"
unset GANNET_KEY
```

A pending receipt shows the disputed hold and spendable balance. Wait for usage
evidence. Replaying the same command returns the recorded outcome. A changed
payload conflicts. Use **Rotate** or **Revoke** to retire a key. An admitted
request can still settle. If a key action loses its response, check the list
and revoke any unused key before issuing another.

### Environment

The `integration` environment binds `GATEWAY` to the private Rust Worker. Both
Workers need a dedicated `WEB_KEY`. Only Core and the controller receive
`SYSTEM_KEY`. Only Web receives `GANNET_ACCESS`, a secret JSON map from SHA-256
hex digests of random 32-byte hex tickets to `{user, expires, accounts}`.
Expiry is Unix milliseconds. Each account grant is `{id, generation}` with
a decimal string generation. The rehearsal keeps tickets in memory for 15
minutes. Signing out clears the HttpOnly cookie. Remove the grant or expire
the ticket to prevent another sign-in. Rust checks the grant on every read
and key operation. This is a private synthetic identity source.

For owner billing, `GANNET_BILLING` points to the same private integration
Worker as `GATEWAY`. Give Web's `GANNET_BILLING_KEY` and Core's
`BILLING_OWNER_KEY` the same independent value, distinct from `WEB_KEY`
and `SYSTEM_KEY`. The rehearsal generates all three keys in memory. It checks
member denial and previews a $200 top-up as the owner without posting credit.

The built Worker forwards only bearer chat, status, balance and receipt requests
to Core before SvelteKit parses the URL. The rc.4 API and curl use the original
encoded segment. On the dashboard, SvelteKit treats `__data.json`, `__route.js`
and their `.html` suffix forms as framework requests. Receipt links escape one
underscore in those IDs. For example, `x.html__data.json` opens at
`/receipts/x.html%5F_data.json`. Direct document loads of the original path
also work. SvelteKit data fetches and script imports keep their normal routes.
The generated Worker entry is part of the build. Use it for integration checks.

The dashboard loads the latest 20 visible requests and supports older lookups
by ID. Rust supplies the current balance independently of the visible history.
For a machine settlement, a single `computer_fee.start` or
`computer_fee.snapshot_day` explains the wallet fee already included in
`charged.total`. A snapshot day can have no runtime lines. The dashboard
shows the fee once under **Charges** and uses Rust's total unchanged.
The reviewed package supplies the catalog and quotes. Upstreams, capacity
and credit are synthetic. No public route, remote provisioning or real funds.

### Reproduce the paired check

Use an isolated Boat sandbox with no inherited credentials or public ingress.
Use Node 24, Bash, curl, the locked dependencies and Chromium. Build the paired
Core gateway with `worker-build --release` in `crates/gateway`. With
`GANNET_CORE` set to the absolute Core checkout, run from Web

```sh
umask 077
npm ci --no-audit --no-fund
npm run build
node scripts/previous-reader.ts
node scripts/receipt-routing.ts
node scripts/private-journey.ts "$(mktemp -d)/receipts" --receipts
node scripts/private-journey.ts "$(mktemp -d)/questions" --questions
node scripts/private-journey.ts "$(mktemp -d)/proof"
```

The routing check records the exact paths sent to a test binding. The
`--receipts` run uses the paired Rust Worker to compare distinct charges on
the same account through the API, links, direct loads, reloads and curl.

The `--questions` run types different questions on the dashboard, runs each
rendered command in Bash and follows it to the supplier, the receipt and one
debit. It also covers an interruption, a changed body, refused prompts, wrong
credentials, another tenant and failover. It checks that no question and no key
is stored.

The previous reader step needs Git history through `ca103d5`. It builds that
revision's receipt component and pinned client. The harness supplies current
page data in place of M3's fixed fixture index. The test starts both Worker
artifacts and SQLite objects locally, limits supplier URLs to loopback and
checks the rendered command against persisted entries. It removes its state
on exit. Keep the redacted comparisons and screenshots in private storage.
The ordinary hosted Web job runs the single-repository checks separately.

## Fixture mode

Capacity and API replies are simulated, and every page says so. No model is called and nothing is on sale.

- `GET /sim/v1/catalog`, `/sim/v1/plans/<tier>/quote?seats=` and `/sim/v1/receipts/<request>` serve the package's own Rust texts, so the pages exercise the generated client. Quotes exist only for Rust's examples. Other seat counts get `quote_not_simulated` and are never computed. `Gannet-Simulate: contract-1.0.0` on the catalog serves the 1.0.0 catalog. `Gannet-Simulate: substitute` on a quote (or `?sim=substitute-quote` on `/start`) answers with Rust's quote for another tier and seat count. The generated client refuses it.
- A request key is any printable text, so a URL path can lose it: `.` and `..` resolve away, and `%2e` would decode into another key. Those two keys are read at `/receipts?request=<key>` and `GET /sim/v1/receipts?request=<key>`, which take exactly one `request` and serve no other key. Every other key has its own path, encoded once: `%2e` is `/receipts/%252e` and `a/b` is `/receipts/a%2Fb`. The lookup form moves any other key to its path unchanged, never trimmed, and refuses two keys or an empty one. The simulated receipts routes refuse, as `400 invalid_request`, every target gannet-core refuses that reaches them: a second or other parameter, an encoded `%2E`, a non-dot key in the query, and a query or a dot key on the path.
- Receipts belong to an account. The simulation indexes every history by the account and request its receipts name, never by file name (Rust stores `.` as `receipts/dot.json`). Each simulated key reads one account: `gnt_sim_public_placeholder` reads Rust's example account, `acct_fixture`. A receipt page reads the signed-in account's gannet-core account, or `acct_fixture` when nobody is signed in, and shows its key in the displayed command. A key that account doesn't hold is a 404, whoever else holds it. The test build adds a second account, `acct_keys` (key `gnt_sim_test_keys`, the Key Lab team), with its own `.` and `..`, the literal names `dot` and `dot-dot`, and `%2e`, `%2E%2E`, `a/b`, `a+b` and `a&b`.
- Each opening event uses the request ID. Two accounts can share an opening ID. The client checks that a history stays within one account and that corrections refer to its settlement. Web checks the expected account and every event against that account's manifest.
- `POST /sim/v1/chat/completions` and `/sim/v1/machines` reply with the latest receipt of the first Rust history for that item and state. A later history with the same item and state (`.` repeats `req-settled`, `..` repeats `req-released`) and the correction are read back by key instead.
- `Gannet-Simulate` on `/sim/v1/receipts/<request>` (or `?sim=` on `/account`, `/account/billing` and `/receipts/<request>`) takes `<kind>:<request>` with kind `damage`, `missing`, `refuse`, `empty`, `truncate`, `duplicate`, `reorder`, `substitute`, `mix`, `foreign`, `foreign-first`, `foreign-last`, `wrong-settle`, `rename` or `zero`, or `fail-all`. It applies to that request of the account the key reads, and to no other account's. `unsafe:req-settled` serves Rust's damaged history, a reply for `req-settled` with an unsafe sequence. `substitute` and `mix` use another of the same account's histories. The generated client refuses `empty`, `duplicate`, `reorder`, `substitute` and `mix` itself. The site checks every reply it accepts against the simulated core's index of each request's account and events, which refuses `truncate`, `foreign` and `rename`. The receipt page shows a history only when it is exactly that request's; otherwise it shows none of it. An account's balance shows only when every history its ledger needs is exactly that history; otherwise both pages say which failed and why, show no balance, and leave out that reply's receipts. `zero` is a genuine $0 balance and shows as money.

To check error details, open `/receipts?request=.&sim=foreign-first:.` or `/receipts/req-corrected?sim=wrong-settle:req-corrected`. The alert identifies the failing field without repeating the substituted account or event. The same scenarios work on the account and billing pages in the test build.


## Accounts and sessions

`/account` shows one account's balance and receipts, and `/account/billing` shows owners the monthly credit and wallet. Both read gannet-core through the same generated client as first use and keep only receipts whose `account` matches. Every request re-checks its session, so removal, re-adding or recovery ends access at once on every tab and device. Account pages are `no-store` with `Vary: Cookie`.

Without an integration binding an ordinary build has no accounts. `npm run build:test` (`GANNET_TEST_IDENTITY=1`) compiles in fictional users, two teams named Acme Robotics, a Key Lab team for `acct_keys`, and `POST /sim/v1/identity/worlds` and `/events` for removal, re-adding and recovery. `node scripts/test-routes.ts excluded|included` scans the built server to prove where they are present.

## Commands

```sh
npm ci
npm run check            # wrangler types, svelte-check
npm run contract         # tarball, installed package and embedded SHA256SUMS match the pin
npm run test:contract    # node --test: all 51 Rust cases, the client, ±(2^53 - 1), the amount range,
                         # 1.0.0 and 1.1.1 compatibility and quotes for all six tiers
npm run build
npx playwright install chromium
npm run build:test       # adds the fictional identities; npm test checks both builds with scripts/test-routes.ts
npm run test:e2e         # T4 on desktop and mobile: every receipt state, six plans, keyboard, no-JS, failures, axe
                         # T5 web sessions: removal, re-add, recovery, same-name teams, owner billing
```

CI runs `npm ci`, `npm run check` and `npm test` (the same commands as above) on a Boat runner. It has read-only repository access and no secrets. Its one check is `gannet-web-ci`, posted by GitHub Actions on every pull request to `main`. No path filters apply, so a PR that changes only a form or a workflow still gets the check. Nothing here deploys.
