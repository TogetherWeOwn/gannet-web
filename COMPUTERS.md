# Managed computers in the private simulation

`/account/computers` reads the shared AI and machine balance from the Rust account writer. The server checks the current session on each action. One rendered page uses one request ID tied to the session, user and account. A double submit repeats that ID. A reply counts as a missing confirmation unless it shows the requested change with the same size, time limit, source and snapshot name, at no more than the authorized fee. A missing confirmation leaves the user with the request ID for status or support. The page never retries a write. Core alone authorizes jobs and charges.

The service needs a private Cloudflare service binding named `GATEWAY` (shared with M6) to a synthetic Core Worker and a server-only `GANNET_COMPUTER_KEYS` secret. Its JSON array contains one record per authorized synthetic user and account. Each record maps `account` (Web account ID), `user` (Web user ID), `core` (Core account ID) and `key` (the corresponding user's scoped M4 machine key). Core checks the expected user before a write. Web checks both account and user on the reply. Never share a key between users. Provision no bindings or keys from this change. Core accepts only synthetic computer operations. No browser credential or supplier connection is needed.

Both GET and POST use `/v1/computers`. POST carries a request ID and a typed action. A start or retention request limits the fee to the quote shown. The server checks the compact `gannet.computers.v1` reply against the requested Core account, runs the pinned rc.4 client over every embedded receipt history and returns only the account view the browser needs. Owners see monthly and wallet subtotals. A failed read hides the balance and controls. The default build has no identity service or binding. M6 owns shared identity integration.

## Verification and rollback

Hosted Web CI runs `npm run check` and `npm test`. The latter runs `tests/computers.test.ts` with the contract tests and `tests/e2e/computers.e2e.ts` on desktop and mobile. The test build with no binding uses fixed replies for the fictional first team only. A removed job cost $8 for 80 hours and a kept job cost $0.20 for two hours after $12 of AI. The wallet shows $0.80. Starting one default hour reserves $0.10. A missing stop confirmation keeps $0.70 spendable, $0.10 held and starts paused after reload. Removing the member ends access.

A separate fixture refuses a kept-machine resume and releases $0.10. The next removal returns an unknown job state. Both the action and a fresh read must hide balances, receipts and controls. Browser fixtures use a fresh fictional world per test and disappear with the test process. They prove presentation only. The ordinary build excludes the fixture.

Rolling Web back removes the controls. Keep the Core writer, alarms, pending holds and receipts in place until all stops and retention have been reconciled. Web stores no financial or supplier state.
