---
name: verify-gannet-web
description: Drives the built gannet-web Worker in a real browser with synthetic accounts, and compares every amount on the page with an independent ledger. Use it to prove a change to pricing, quotes, receipts, the account, computers or billing pages, or to capture evidence for a pull request.
---

# Verify gannet-web

The site is a SvelteKit Worker. People use it in a browser. This skill runs the built Worker in Miniflare behind a synthetic gateway. Nothing in it can reach a network, a real account or real money.

`tests/support/accounts.ts` has the accounts. Each one keeps its own ledger, and both the gateway's replies and the expected page rows come from it. The site's code takes no part in the expected values.

Run every command from the repository root. Do builds and browser work in an isolated sandbox.

## Launch

Node 24 and the locked packages are needed.

```sh
npm ci --no-audit --no-fund
npx playwright install --with-deps chromium
npm run build
RUN=$(mktemp -d)
node .claude/skills/verify-gannet-web/serve.ts "$RUN" > "$RUN/serve.log" 2>&1 &
until grep -qs ^ready "$RUN/serve.log"; do kill -0 $! || { cat "$RUN/serve.log"; break; }; sleep 0.2; done
```

The site is ready when `serve.log` has a line that starts with `ready`. The line has the URL and the account names. Add a number after `"$RUN"` for other accounts. The port is free and random, so runs can work side by side. Each run needs its own folder.

Use `npm run build`, not `npm run build:test`. The test build has no ticket sign-in.

## Doctor

```sh
node .claude/skills/verify-gannet-web/drive.ts "$RUN" doctor
```

It signs in through the real form and prints `healthy` with the process, the seed and the time of the build. It changes nothing. If the build is older than your change, stop the site, build and launch again.

## Drive

```sh
node .claude/skills/verify-gannet-web/drive.ts "$RUN" usd100-team link=job-a link=Account link=Computers link=Billing
```

The first argument after the folder is the account. Every other one is a step, and the page is recorded after each.

| Step | What the user does |
|---|---|
| `link=Billing` | Follows the link with exactly this name |
| `press='Find receipt'` | Presses a button that opens a page |
| `fill='Request ID=job-a'` | Types into the field with this label |
| `choose=Plan=usd500` | Picks the option with this value |
| `goto=/receipts?request=.` | Opens an address |

`PHONE=1` uses a phone. `NOJS=1` turns JavaScript off. Read [the feature map](features/README.md) for the steps of each page.

To check every account on every page, with damaged replies too, run the browser test. It needs the test build.

```sh
npm run build:test
npx playwright test tests/e2e/amounts.e2e.ts
```

`GANNET_SEED=7` before the command picks other accounts.

## Evidence

Each step leaves two files in `$RUN`, such as `02-usd100-team.png` and `02-usd100-team.json`. Later drives in the same folder go on with the numbers. The JSON has the step, the address, every amount with the text beside it, and the verdict. It also has the expected rows if an amount is wrong. The command prints one line for each step and exits with 1 if an amount or a step is wrong.

- Take the steps that a person takes. Use `goto` only for a page that has no link.
- Keep the page before an action and the page after it.
- `have no ledger page to compare with` is not a pass. It means that nothing was compared.
- Show that the check can fail. Put the mistake back, build, and drive the same steps.
- `site.json` has the ticket of this run. It opens only this synthetic site. Do not publish it.

## Cleanup

```sh
kill "$(node -p "JSON.parse(fs.readFileSync('$RUN/site.json')).pid")"
```

This stops the site that this run started, and the site removes `site.json`. The pictures, the JSON files and `serve.log` stay in `$RUN`. Copy them before you delete the sandbox.
