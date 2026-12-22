# Billing

An owner sees the monthly credit that is left and the wallet.

## Sub-features

- `billing-sources` shows the two amounts.
- `billing-incomplete` hides them if one history cannot be read.
- `billing-member` gives a member a page that was not found.

## How to get to it (user POV)

- Choose **Billing** in the account menu. Only an owner has this link.

## Driving it with drive.ts

Preconditions: the doctor says `healthy`.

- **Owner.** Run `drive usd1000-team link=Billing`. The two amounts add up to **Spendable** on the overview.
- **Member.** Run `drive member-team goto=/account/billing`. The page is not found and has no amounts.
- **Incomplete history.** Run `npx playwright test tests/e2e/amounts.e2e.ts -g 'a history that is'` on the test build.

## Gotchas

- Invoices and checkout are not on `main`. This file needs their journeys when they are.
