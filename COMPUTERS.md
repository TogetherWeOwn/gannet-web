# Managed computers in the private simulation

`/account/computers` reads the shared AI and machine balance from the Rust account writer. The server checks the current session on each action. One rendered page uses one request ID tied to the session, user and account. A double submit repeats that ID. A reply that fails the checks under [What a confirmation means](#what-a-confirmation-means) counts as a missing confirmation. A missing confirmation leaves the user with the request ID for status or support. The page never retries a write. Core alone authorizes jobs and charges.

The service needs a private Cloudflare service binding named `GATEWAY` (shared with M6) to a synthetic Core Worker and a server-only `GANNET_COMPUTER_KEYS` secret. Its JSON array contains one record per authorized synthetic user and account. Each record maps `account` (Web account ID), `user` (Web user ID), `core` (Core account ID) and `key` (the corresponding user's scoped M4 machine key). Core checks the expected user before a write. Web checks both account and user on the reply. Never share a key between users. Provision no bindings or keys from this change. Core accepts only synthetic computer operations. No browser credential or supplier connection is needed.

Both GET and POST use `/v1/computers`. POST carries a request ID and a typed action. A start or retention request limits the fee to the quote shown. The server checks the compact `gannet.computers.v1` reply against the requested Core account, runs the pinned rc.4 client over every embedded receipt history and returns only the account view the browser needs. Owners see monthly and wallet subtotals. A failed read hides the balance and controls. The default build has no identity service or binding. M6 owns shared identity integration.

## What a confirmation means

A confirmation means that Core's reply shows the result of the command and that the records Web compares don't contradict it or each other. It doesn't prove anything the reply leaves out.

Web withholds the whole reply, for commands and status reads, when its records can't all be true. It checks that

- a job's state, start, stop, time limit and receipts fit together, and its size matches every receipt
- a time limit is at most seven days from the start, and a stopped machine is kept for less than a day
- no two receipts share a ledger sequence
- one clock that never runs backwards fits every receipt in ledger order, up to the time of the view
- nothing was opened while a visible job awaited reconciliation, or between a job's end and the receipt that records it
- visible running and pending jobs don't exceed the active count
- snapshots have distinct IDs and names, and one size across all their paid days
- each paid day was charged in one step, and a snapshot's first paid day, where visible, comes before its renewals
- a paid snapshot lasts one day from its purchase and one more for each renewal, and each renewal came during the last paid day
- a listed paid snapshot has its first paid day, has not expired and is paid for at most two days ahead, and an included one has no charge
- a retry time is after the view and at most a day away.

These checks use ledger sequences and times, never the order of the rows. They cover deleted snapshots and jobs the command didn't name. If every paid day is visible, the expiry and the number of days give a listed snapshot's purchase time. For a deleted one, the records around its paid days must leave room for them.

An owner sees every paid day, so a missing one is a contradiction. A member doesn't see days that an owner bought. For a member, Web withholds the reply only if no unseen renewals could explain it.

The checks assume that Core's clock never goes backwards.

Web then compares the reply with the command.

- A new job needs the requested time limit and a start fee within the authorized one. Its size must match the request or the source.
- A fork needs a source that had started and had not been stopped for a day. A resumed machine must have stopped first, within a day, and must be given up unless the supplier refused the new job.
- A start from a paid snapshot must come after that snapshot's first paid day and, for an owner, before its paid time ended.
- A stop needs a source that started and no longer runs. A removal needs a removed job.
- A snapshot needs the requested name, the size of its source and a source that started. A paid one must be bought after its source job opened, less than a day after the source stopped and within the authorized fee.
- A renewal needs its own paid day for that snapshot, within the authorized fee. A member may not see the first paid day.
- A deletion needs the snapshot to be absent.

A valid replay can arrive after its source was removed or a paid snapshot expired. Web checks the recorded history of the source, not only its current state.

The reply leaves some facts out, so Web can't prove

- which action or source created a job, or whether a reply is the first one or a replay
- when an included snapshot was saved, or that its source was still kept at that moment
- that a snapshot now gone had not been deleted yet when a job started from it, or that an included one was still there
- exactly when a stop, a deleted snapshot's paid day or a removal was recorded. Receipts carry the Worker's clock, which can differ from the one behind job times
- which days a member can't see, or that the ledger has room for them
- that two renewals a member sees of a deleted snapshot fell in different paid days, when unseen days hide where those days began
- the exact start fee of an unsettled job, because its hold is one total
- a time limit that is too short while the start is unknown
- that a deleted snapshot ever existed, unless it was paid, or who stopped a job.

Web doesn't add up job receipts to check the account balance. A replay of a snapshot command after that snapshot is gone stays unconfirmed, because receipts carry no name. So does a start from an included snapshot that is gone. Members see only their own jobs, so Web can't check them against other members' records. An owner who becomes a member no longer sees what others made, so a replay of a command on someone else's job or snapshot stays unconfirmed, except for a renewal or a deletion.

## Verification and rollback

Hosted Web CI runs `npm run check` and `npm test`. The latter runs `tests/computers.test.ts` with the contract tests and `tests/e2e/computers.e2e.ts` on desktop and mobile. The test build with no binding uses fixed replies for the fictional first team only. A removed job cost $8 for 80 hours and a kept job cost $0.20 for two hours after $12 of AI. The wallet shows $0.80. Starting one default hour reserves $0.10. A missing stop confirmation keeps $0.70 spendable, $0.10 held and starts paused after reload. Removing the member ends access.

A separate fixture refuses a kept-machine resume and releases $0.10. The next removal returns an unknown job state. Both the action and a fresh read must hide balances, receipts and controls. Browser fixtures use a fresh fictional world per test and disappear with the test process. They prove presentation only. The ordinary build excludes the fixture.

Rolling Web back removes the controls. Keep the Core writer, alarms, pending holds and receipts in place until all stops and retention have been reconciled. Web stores no financial or supplier state.
