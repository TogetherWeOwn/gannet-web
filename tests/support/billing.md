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
HTTP-only cookie for the billing page. Until its result is clear, the server sends no other
purchase, downgrade or reload amount, also not from an older tab, and no retry with any
other field. The page hides those forms, says what a retry would do and links to a plain
read of the account. Core records a checkout only at the revision of its quote, and that
raises the revision. So its cookie goes once a later revision shows its invoice with the
same kind and amount due, a later revision shows no invoice with its key, or Core says
that it recorded nothing. Any other refusal, such as an expired grant, keeps it. A reading
that is older than the quote, that already has the invoice at the revision of the quote,
or that shows its key with another kind or amount, decides nothing. Neither does a timeout
or a failed read. The page then hides the amounts. The answer to a checkout or to a retry
needs the same proof before the page calls it recorded.

Turning off auto-reload and canceling at renewal do not wait for that. They buy nothing.
Each one goes to Core with its own key and the revision of the page, and Core decides.
It always turns auto-reload off. It refuses to cancel while credit is held or a plan
invoice awaits payment. It refuses both if the account has changed since the page was read.
Neither withdraws the checkout. If Core recorded it, the invoice stays and can be paid. If
not, the new revision means that Core can no longer take it, and the next reading says so.
Web reports such a change only if Core's answer shows it at a later revision and fits the
open checkout. Any other answer is unknown, and the checkout stays open.

A browser can also lose that cookie, or never get the answer that sets it. So a missing cookie
proves nothing. The account does: it has every order that Core took. Before a purchase, the quote
names each order that waits for payment, and the last other one of the same kind. Before a top-up it
also names the last one of the same amount. The owner checks them and ticks a box to buy another one. Both the quote and the checkout carry the names, and the server
refuses a checkout without the list, or without the tick if the list has any. Core takes a checkout
only at the revision of its quote, so no order can be missing from the list of a checkout that it
takes. That needs no other request. The page also shows each order that waits for payment.

Only that tick counts as the owner's word. An answer does not, because its headers and their cookies
arrive before its page. The connection can break in between, the owner can close the tab, and a
browser loads a page in advance when the pointer rests on a link. None of that shows that somebody
read anything. A page that was read is not enough either. It may have said that an order waits for
payment, and the payment came later. So an owner who buys the same kind again on purpose ticks the
box each time.

A tick speaks for the one checkout that had the box. If Core records that checkout, its order is the
last one of its kind, and the page names that one from then on instead of the orders before it. If Core
never records it, or its order is refunded or is a seat whose payment failed, the page names the
earlier orders again. A tick for a seat never answers for a top-up, or the other way around. A retry of
the same checkout needs no new tick, because Core records it at most once.

A tick for a top-up never answers for one of another amount. An owner who lost the page of a $200 top-up
can buy one for $50 on purpose and then try the $200 again. The $50 order alone would look like no reason
to stop, so that quote names both. The tick for the $50 still counts for other amounts. So after purchases
that were all ticked, a quote names two paid orders at most. The page compares the amount due of an order
with the amount of the quote, and Core never reduces a top-up. The account does not say how many seats an
order added, so for seats only the kind counts.

The second cookie, `gannet_orders_` and the account, has a pair of short hashes for each order that a
ticked checkout named: the checkout and the order. It keeps the last 170 pairs for 400 days. It only
keeps older orders off the list, so without it the page names all orders of the kind. If a late answer
puts an older list back, the page names an order once more. Orders from another browser are all named
until a tick here. Earlier builds wrote orders into the same cookie without a checkout: first those that
they had answered, then those that any ticked checkout named, even one that Core refused. This build
hashes another text, so it counts neither.

Core still takes a late payment for a top-up whose payment failed, and then adds its credit. So a
failed top-up is named before another one, and the page says why. The tick covers an order in that
state only. If an order fails after the tick, or is paid after it was ticked as failed, the page names
it again. Core does not fulfill another kind of order after a failed payment, so those are not named.
Neither are reloads, renewals and refunded orders.

What became of a checkout is news too, and any reading can be one that nobody sees. So the reading
that settles a checkout moves it to a third cookie, `gannet_settled_`, the account and the reference.
Every page shows it until the owner sends a form from a page that shows it. If there are several, a
recorded checkout comes first. The page says when it finds a checkout cookie that it cannot read, and
leaves the cookie for a build that can.

A form can be on its way twice. So a refusal by this page never says that nothing was sent. It says
that the page did not pass this copy on, and what the account shows about the checkout. A setting
without an answer has no invoice, so the page sends the owner to the setting.

Core takes one command for each revision. So a stop and a checkout that were sent at the same
revision cannot both be recorded. If the answer to the stop also has the invoice, Web reports
neither. The cookie keeps the name of each such stop that Core did not refuse. If the very next
revision then shows the invoice and that stop, a refresh or a retry settles nothing, and the
retry stays. A later revision can have both, because a stop can be sent again.

Tabs overlap, and the browser applies their answers in the order in which they arrive. So each
answer saves a checkout in a cookie with a name of its own, and removes only the cookies that
its own request carried. A late answer about one checkout cannot touch another one, or a later
attempt of the same one. The name also has the time at which the checkout was last sent. If
two tabs sent checkouts at one revision and neither has a clear answer, the page offers both,
the later one first, and Core takes only one. If a late answer brings back a checkout that was
settled, the next reading settles it again. The next reading also joins the cookies that
overlapping answers left for one checkout.

An earlier build kept one checkout for each account, in `gannet_checkout_` and the account.
This build reads that cookie too, and replaces it when the checkout is sent again. An earlier
build does not read the new names. After a rollback its page does not offer those checkouts
and does not hold back other purchases, so it can sell the same thing again. Do not roll back
to it.

Roll back to `npm run build:paused` instead. It is this source with purchases switched off. It
reads the same cookies, sends both stops, and refuses every other purchase, quote, downgrade and
reload amount before a request, also from an older tab. Answers may cross the change in either
direction. An owner can write any cookie, so an open checkout carries a proof that the selling build
sent it. The proof is an HMAC of the cookie's text with `GANNET_BILLING_KEY`, under a prefix that no
request to Core has. The paused build sends a checkout again only with that proof. It shows one
without it, and keeps it for the selling build. That is a checkout of a build before the proof, or
one from before a change of the key. Do not change the key during a pause. A form that the owner
sends again after its first answer was lost for good is refused too, and names the reference to look
for in the invoices. The proof names one checkout at one revision, so a copy of it can buy nothing
else. This build cannot replace a mistake in the cookies themselves, because both share them.

The proof also covers the field `asked=all`, which says that this build named every order beside the
checkout before it was first sent. Earlier builds left some out, also the last one, which wrote
`asked=yes`. So the page takes a checkout without that field and value like a new one, and names the
orders of the account beside it before it is sent again. The paused build does the same for one that has
the proof. A form from a page that an earlier build served has no list of orders, or one that leaves some
out. It has no `shown` field, so it is refused once, and the owner starts again from the page.

A pause does not turn off auto-reload. If an owner left it on, Core still buys credit by itself.

An owner does not have to retry. Nothing expires, and nothing can withdraw the checkout.
Only Core can say that it will never take it, and it has no command for that. So the
checkout stays open in that browser until one of the events above. Until then the owner
can use those two controls there, but not buy or change anything else. Closing the browser
drops the cookies and settles nothing.

A confirmation returns all four quoted amounts, including the future invoice
credit for removed seats. A form without one of them is refused before any
request. If an amount changed, Core refuses the checkout and the owner previews
the change again.

In the test build, sign in as the first fictional team's owner and open
`/account/billing?billing=upgrade`. Preview the $100 plan. The shared
[billing example](billing.json) expects $5 credit toward the invoice and $95 due.
Confirm the test checkout and reload. One pending invoice remains with zero granted
and $5 monthly balance. This test double records a pending reference per fictional
team in memory. Stopping the runner discards it. Preview a top-up to see the page name that invoice
first.

The other browser examples use `billing=usd20` through `billing=usd2000`,
`declines`, `declined`, `settlement`, `refunded` and `review`. `declined` has a top-up whose payment
failed. The two top-up previews use $200 and $10,000.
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

The [consent test](../billing-consent.test.ts) does not know this rule. Its [buyer](billing-buyer.ts)
decides for each purchase whether it is a wish from before or a new one. For a new one the buyer ticks
the box. For an old one the buyer reads the list, and ticks only if no order on it has the kind and
amount of that wish. The test then compares the orders that Core has with those decisions. No wish may
give two orders that count. No order may follow another one of its kind, or another top-up of its amount,
without a tick that named the last such order. It does so for each pair of steps between two purchases,
such as a refused seat and a late payment.

Do not work out its expected orders from the ticks that the page keeps. An earlier test did, and passed
while a tick for a refused seat hid a paid top-up. Do not let the buyer stop at every box either. The
buyer of the test after that did, so it never bought a $200 top-up again beside a box that named only
a $50 one. It also had one amount only.

The Boat suite checks this form adapter with a controlled binding. The Core
suite checks the same Web signer and response decoder with a built Rust Worker.
Only a run of the command above exercises the page and Worker together.
A browser connected to deployed services and a real isolated processor
destination require separate evidence.
