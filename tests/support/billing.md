# Owner billing checks

The server signs `POST /system/billing/owner` on a private `GANNET_BILLING` service binding.
`GANNET_BILLING_KEY` must match the isolated gateway's owner-only `BILLING_OWNER_KEY`.
Use M6's server session and its private GANNET_ACCESS ticket directory. Web rechecks
the expiry, account and user before signing the membership generation. Missing,
ambiguous and expired grants fail closed. The gateway rechecks the owner and
generation in the account transaction. Keep the system, billing and Web keys distinct.
The branch provisions no bindings, keys, processor destination or deployment.
An unconfigured build keeps the rc.4 receipt view. An incomplete binding or a failed
response hides controls and amounts.

The hosted Boat job runs `npm run check` and `npm test`. Its Node tests use a fake
binding to verify the HMAC, account, revision and retry key. They refuse a stale
account, changed owner, invalid amount, duplicate invoice and unknown contract.
The checkout fault leaves the original key available for reconciliation.

In the test build, sign in as the first fictional team's owner and open
`/account/billing?billing=upgrade`. Preview the $100 plan. The shared
[billing example](billing.json) expects $5 credit toward the invoice and $95 due.
Confirm the test checkout and reload. One pending invoice remains with zero granted
and $5 monthly balance. This test double records a pending reference per fictional
team in memory. Stopping the runner discards it.

The other browser examples use `billing=usd20` through `billing=usd2000`,
`declines`, `settlement`, `refunded` and `review`. The two top-up previews use $200 and $10,000.
These fixtures reproduce the approved CommerceProof examples for display.
They make no processor or service calls. Keep the paired gateway, owner session,
signed processor events and deployed reconciliation open until verified together.

The six [replay projections](tier-replays.json) use CommerceProof steps 2, 6, 8, 9, 10 and 16.
The expected file digest is `7a5dee5e29c72c2e19ba3de15ff3532264e295afe118c9d0176f6d536eff5ce8`.
Append `-seat` or `-end` to a plan example to check the repeated half-term grant
or the final subscription replay after cancellation. Both show the failed addition with
zero issued, the winning addition once and the original wallet purchase.
