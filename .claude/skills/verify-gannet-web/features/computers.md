# Computers

The page shows the shared credit, the hourly prices, each job with its fee and history, saved snapshots and paid storage. A button that starts something says its fee, and its form sends the same fee.

## Sub-features

- `computers-credit` shows spendable and held amounts, and the two sources to an owner.
- `computers-start` shows hourly prices and the start fee.
- `computers-jobs` shows the rate, fee and event amounts of each job.
- `computers-snapshots` shows storage and renewal prices.
- `computers-hidden` hides every amount if the reply is damaged or too long.

## How to get to it (user POV)

- Choose **Computers** in the account menu.

## Driving it with drive.ts

Preconditions: the doctor says `healthy`.

- **Running job.** Run `drive usd100-team link=Computers`. The **Fork** button and its form have the same fee.
- **Pending job.** Run `drive usd250-team link=Computers`. New starts are paused, so no button has a fee. Each job still shows its own **Start fee**.
- **Included snapshot.** Run `drive zeros-team link=Computers`. The button says **Save included snapshot**, not a price of $0.00.
- **Member.** Run `drive member-team link=Computers`. The page has no **Monthly credit** and no **Wallet**.
- **Hidden amounts.** Run `npx playwright test tests/e2e/amounts.e2e.ts -g 'no amount is shown'` on the test build.

## Gotchas

- `serve.ts` answers reads only. A button that starts, stops or saves something gets no confirmation.
- The two storage fees and the start fee are separate wallet charges. They are not part of the hourly price.
