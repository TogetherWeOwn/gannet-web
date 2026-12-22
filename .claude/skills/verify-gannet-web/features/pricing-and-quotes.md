# Pricing and quotes

Anyone can see the price and credit of each plan, the token prices and the hourly computer prices. A quote multiplies a plan by a number of seats.

## Sub-features

- `price-plans` shows six plans with price and monthly credit.
- `price-models` shows new input, output and cached input prices.
- `price-computers` shows four hourly prices.
- `quote-seats` shows the price and credit for the seats.
- `quote-refused` shows no quote for a number of seats that is not valid.

## How to get to it (user POV)

- Choose **Pricing** or **First request** in the main menu.
- Choose **Show price and limits** after a change to the plan, seats or model.

## Driving it with drive.ts

Preconditions: the doctor says `healthy`. Any account works.

- **Prices.** Run `drive new-team link=Pricing`. The second line ends with `match the ledger`.
- **Quote.** Run `drive new-team link='First request' choose=Plan=usd2000 fill=Seats=3 press='Show price and limits'`. The last page shows $6,000.00 and $6,750.00.
- **Refused quote.** Run `drive new-team link='First request' fill=Seats=1.5 press='Show price and limits'`. The page says that nothing was quoted, and has no price for the seats.

## Gotchas

- A quote comes only from an example of Rust. Without one for the plan and seats, the page refuses the quote. The files in `quotes/` of `@gannet/contract` name them.
- `fill` and `choose` change only the form. The page still shows the old quote until the button is pressed, so those two lines compare the old quote.
- The approved prices are typed by hand in `tests/support/accounts.ts`. A price change must change them too.
