# Account overview

The overview shows what the account can spend, what is held for running requests, and the latest amount of each of the 20 newest requests.

## Sub-features

- `account-balance` shows the spendable and held amounts.
- `account-requests` shows one amount for each request, with what happened to it.
- `account-switch` shows another account of the same user.
- `account-incomplete` hides the balance if one history cannot be read.

## How to get to it (user POV)

- Sign in with a ticket.
- Choose **Account** in the main menu or **Overview** in the account menu.
- Pick an account beside **Switch**.

## Driving it with drive.ts

Preconditions: the doctor says `healthy`.

- **Owner.** Run `drive usd2000-team`. The page has 20 requests, although the account has more.
- **New account.** Run `drive new-team link=Billing`. **Spendable** is $20.00, **Held** is $0.00 and there are no requests. The billing page shows that all of it is monthly credit and the wallet has $0.00.
- **Largest amount.** Run `drive largest-team`. No digit is lost.
- **Incomplete history.** Run `npx playwright test tests/e2e/amounts.e2e.ts -g 'a history that is'` on the test build. `serve.ts` sends no damaged replies.

## Gotchas

- The site reads every account of the user for each page. One damaged reply makes all pages unavailable.
- Requests older than the newest 20 are not listed. Open them by ID under [Receipts](receipts.md).
