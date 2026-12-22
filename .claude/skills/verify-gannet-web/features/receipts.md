# Receipts

A receipt shows what one request cost, where the money came from, each metered line, the balance after it and the whole history.

## Sub-features

- `receipt-latest` shows the amount of the latest event and its two sources.
- `receipt-lines` shows each quantity, unit price and amount, and a computer fee.
- `receipt-balance` shows the four balances after the event.
- `receipt-history` shows the amount of each event.
- `receipt-lookup` finds a receipt by its ID.

## How to get to it (user POV)

- Follow a request on the account overview.
- Choose **Receipts**, type the ID and choose **Find receipt**.
- Open `/receipts/<id>`. For the ID `.` open `/receipts?request=.`, and for the ID `..` open `/receipts?request=..`.

## Driving it with drive.ts

Preconditions: the doctor says `healthy`.

- **From the overview.** Run `drive usd100-team link=job-a`. The page has a **Computer start** row.
- **By ID.** Run `drive usd100-team link=Receipts fill='Request ID=job-b' press='Find receipt'`. The receipt shows a refund and the original charges.
- **The IDs that are dots.** Run `drive usd20-team link=. link=Account link=..`. The addresses end with `/receipts?request=.` and `/receipts?request=..`, and each page names its own ID.
- **On a phone without JavaScript.** Run `PHONE=1 NOJS=1 drive usd100-team link=job-a`. Every amount is still visible.

## Gotchas

- A receipt page has no account menu. Choose **Account** in the main menu to go on to computers or billing.
- `/receipts` itself has no amounts and no ledger, so its line says that there is nothing to compare with.
- A refunded model call hides its original lines. A refunded computer job shows them, because its start fee is on them.
- `/receipts/.` opens the list of receipts and `/receipts/..` opens the pricing page. Neither opens the request with that ID.
