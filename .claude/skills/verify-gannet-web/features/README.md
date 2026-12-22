# Feature map of gannet-web

This folder says how a person reaches each page with money on it, and what proves that the page works. Read this file first. Then use the file of the feature.

## Before every recipe

- Launch the site and run the doctor as [SKILL.md](../SKILL.md) says. `$RUN` is the folder of the run.
- `drive` below stands for `node .claude/skills/verify-gannet-web/drive.ts "$RUN"`.
- Each recipe signs in again, so recipes can run in any order.

## Accounts

| Account | What it is for |
|---|---|
| `usd20-team` to `usd2000-team` | An owner on each of the six plans, with every request outcome and every kind of job that the plan allows |
| `new-team` | An owner with no history. The monthly credit is the full $20.00 and the wallet is empty |
| `member-team` | A member, who sees no billing page and no split of the credit |
| `zeros-team` | Amounts with leading zeros, which the contract allows |
| `largest-team` | A balance of $9,223,372.036854775807, the largest amount |

## Features

- [Pricing and quotes](pricing-and-quotes.md)
- [Account overview](account.md)
- [Receipts](receipts.md)
- [Computers](computers.md)
- [Billing](billing.md)
