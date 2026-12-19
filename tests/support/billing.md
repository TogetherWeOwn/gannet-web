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
A checkout with no clear answer keeps its original key, amounts and revision in an
HTTP-only cookie for the billing page. The owner can refresh and retry it. The cookie
goes once the invoice appears, the account moves past that revision, or Core says
that it recorded nothing. Any other refusal, such as an expired grant, keeps it.
A confirmation returns all four quoted amounts, including the future invoice
credit for removed seats. A form without one of them is refused before any
request. If an amount changed, Core refuses the checkout and the owner previews
the change again.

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
The SHA-256 of CommerceProof's `expected.json`, the source of these steps, is
`7a5dee5e29c72c2e19ba3de15ff3532264e295afe118c9d0176f6d536eff5ce8`.
Append `-seat` or `-end` to a plan example to check the repeated half-term grant
or the final subscription replay after cancellation. Both show the failed addition with
zero issued, the winning addition once and the original wallet purchase.

## Paired owner driver

Use a private hosted runner with Node 24, both reviewed M7 checkouts, their
locked dependencies, and the Core gateway's exact Worker build. Set
`GANNET_CORE` to the absolute path of that checkout. From the Web checkout run

```sh
node scripts/billing-pair.mjs
```

The driver refuses a different Web client in the Core checkout. It sends
real forms through the SvelteKit owner action and reads each balance back
through the page loader. The synthetic runtime supplies a fictional owner,
a session grant in M6's format and a private service binding. Nothing in
this script registers a webhook, opens a Web listener or signs in a real user.
The Core driver owns the temporary Worker, controlled API and scratch storage
and closes them on exit. Keep only the redacted comparisons.

The Boat suite checks this form adapter with a controlled binding. The Core
suite checks the same Web signer and response decoder with a built Rust Worker.
Only a run of the command above exercises the page and Worker together.
A browser connected to deployed services and a real isolated processor
destination require separate evidence.
