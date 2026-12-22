# Managed computers in the private simulation

`/account/computers` reads the shared AI and machine balance from the Rust account writer. The server checks the current session on each action. One rendered page uses one request ID tied to the session, user and account. A double submit repeats that ID. A reply that fails the checks under [What a confirmation means](#what-a-confirmation-means) counts as a missing confirmation. A missing confirmation leaves the user with the request ID for status or support. The page never retries a write. Core alone authorizes jobs and charges.

The service needs a private Cloudflare service binding named `GATEWAY` (shared with M6) to a synthetic Core Worker and a server-only `GANNET_COMPUTER_KEYS` secret. Its JSON array contains one record per authorized synthetic user and account. Each record maps `account` (Web account ID), `user` (Web user ID), `core` (Core account ID) and `key` (the corresponding user's scoped M4 machine key). Core checks the expected user before a write. Web checks both account and user on the reply. Never share a key between users. Provision no bindings or keys from this change. Core accepts only synthetic computer operations. No browser credential or supplier connection is needed.

Both GET and POST use `/v1/computers`. POST carries a request ID and a typed action. A start or retention request limits the fee to the quote shown. Every request names 4 MiB as the largest view that Web reads. [Histories too long for one reply](#histories-too-long-for-one-reply) says what happens above that. The server checks the compact `gannet.computers.v1` reply against the requested Core account, runs the pinned rc.4 client over every embedded receipt history and returns only the account view the browser needs. Owners see monthly and wallet subtotals. A failed read hides the balance and controls. The default build has no identity service or binding. M6 owns shared identity integration.

## What a confirmation means

A confirmation means that Core's reply shows the result of the command, and that one history fits the records Web compares together with the command. It doesn't prove anything the reply leaves out.

Web withholds the whole reply, for commands and status reads, when its records can't all be true. It checks that

- a job's state, start, stop, time limit and receipts fit together, and its size matches every receipt
- a time limit is at most seven days from the start, and a stopped machine is kept for less than a day
- no two receipts share a ledger sequence
- one clock that never runs backwards fits every receipt in ledger order, up to the time of the view
- nothing was opened while a visible job awaited reconciliation, or between a job's time limit and the receipt that records its end
- a job that a command ended early was settled in that second, and a stop that was lost was noted by the time the job ended
- a job past its time limit ended before any later command, and before Core answered for another job that it had marked pending after that limit
- a job without a start was refused or marked pending in the same step that opened it, and a pending one was refused at least a second later
- visible running and pending jobs don't exceed the active count
- snapshots have distinct IDs and names, and one size across all their paid days
- each paid day was charged in one step, and a snapshot's first paid day, where visible, comes before its renewals
- a paid snapshot lasts one day from its purchase and one more for each renewal, and each renewal came during the last paid day
- a listed paid snapshot has its first paid day, has not expired and is paid for at most two days ahead, and an included one has no charge
- for an owner, each snapshot has a job of its size that it can have been made from. A paid one was bought after that job opened and less than a day after it stopped
- a retry time is after the view and at most a day away.

These checks use ledger sequences and times, never the order of the rows. They cover deleted snapshots and jobs the command didn't name. If every paid day is visible, the expiry and the number of days give a listed snapshot's purchase time. For a deleted one, the records around its paid days must leave room for them.

An owner sees every paid day, so a missing one is a contradiction. A member doesn't see days that an owner bought. For a member, Web shows the reply only once it has found a whole history that explains it, with a time for every receipt and a place for every unseen day. Core gives the hold and the settlement of a paid day two ledger sequences in a row. So each unseen day needs two unused sequences in a row, at a time when Core could have sold it, and no two days can share them. Core sells nothing while a job is pending, so a member's own job can rule unseen days out. After the last receipt a member sees, there is room for any number of days. The search does a limited amount of work. If that ends without a history, Web withholds the reply, because an unfinished search proves nothing. Only a very large and crowded ledger can come near that limit.

The checks assume that Core's clock never goes backwards.

The reply doesn't show how long a job was asked to run. If it also hides the start, it's still a valid read, but Web can't date the job. The command supplies the missing fact. Core counts the time limit from the second it admits a job, even if it refuses the job or can't find its start. So Web takes the requested seconds off the time limit, gives the job that start and checks the whole ledger again. It then compares the reply with the command.

- A new job needs a start that fits every record before and after it, and a start fee within the authorized one. Its size must match the request or the source.
- A fork needs a source that had started and had not been stopped for a day. A resumed machine must have stopped first, within a day, and has no start fee. It must be given up unless the supplier refused the new job at once, so for an owner no later paid snapshot can need it as its source.
- A start from a paid snapshot must come after that snapshot's first paid day and, for an owner, before its paid time ended. For an owner, a start from an included one needs an earlier job that the snapshot was made from.
- A stop needs a source that started and no longer runs, with the stop recorded before its time limit. A removal needs a removed job whose stop was recorded within a day.
- A snapshot needs the requested name, the size of its source and a source that started. A paid one must be bought after its source job opened, less than a day after the source stopped and within the authorized fee.
- A renewal needs its own paid day for that snapshot, within the authorized fee. A member may not see the first paid day.
- A deletion needs the snapshot to be absent. Its ID must not belong to a job or a renewal.
- The ID of a stop, a removal or a deletion must not belong to another record.

A valid replay can arrive after its source was removed or a paid snapshot expired. Web checks the recorded history of the source, not only its current state.

The reply leaves some facts out, so Web can't prove

- which action or source created a job, or whether a reply is the first one or a replay
- when an included snapshot was saved, or that its source was still kept at that moment
- that a snapshot now gone had not been deleted yet when a job started from it, or that an included one was still there
- exactly when a lost stop, the end of a job at its time limit, a deleted snapshot's paid day or a removal was recorded. Receipts carry the Worker's clock, which can differ from the one behind job times
- why a job was marked pending, or whether the supplier could have lost that reply. Web applies the rules of Core's account writer, not the fault switches of its supplier simulation
- which unseen days a member's snapshots had, only that some could have fitted
- that the ledger has room for an unseen job that a member's snapshot was bought from
- that two renewals a member sees of a deleted snapshot fell in different paid days, when unseen days hide where those days began
- the exact start fee of an unsettled job, because its hold is one total
- that a job with a hidden start got the requested time limit, if a limit that differs gives a start that also fits the ledger
- that a deleted snapshot ever existed, unless it was paid, or who stopped a job.

Web doesn't add up job receipts to check the account balance. A replay of a snapshot command after that snapshot is gone stays unconfirmed, because receipts carry no name. So does a start from an included snapshot that is gone. Members see only their own jobs, so Web can't check them against other members' records. An owner who becomes a member no longer sees what others made, so a replay of a command on someone else's job or snapshot stays unconfirmed, except for a renewal or a deletion.

## Histories too long for one reply

A view repeats the whole history and grows without limit. Core needs about 60 MB of memory to build one of 4 MiB. Web can check four of those at once in a 64 MB heap. An owner reaches 4 MiB at about 3,400 paid storage days. If a view is larger, Core sends `gannet.computers.jobs.v1` instead. It holds up to 100 jobs that are running or await a confirmed stop, and `next` if there are more.

Web applies the checks above to these jobs, except those that need a record Core left out. An owner's view counts as incomplete here too. The page lists the jobs with their state and time limit, a Stop button for each running one and a link to more jobs. It shows no balance, fee, receipt or snapshot, because Web can't check them against the rest of the history.

A page counts only if its jobs are open, in ID order and after the job that Web asked for. It can offer more jobs only after its last one, and only if Core counts more open jobs than it lists. In both contracts `blocked` must be a boolean. If any of this is wrong, Web hides the whole reply.

A Stop is confirmed under the same rule as in a whole view. Core's reply to every Stop holds the one job that it ended, with every receipt. A reply with another job, no job or a next page confirms nothing. Web can't see in this reply whether the request ID also belongs to another record. Core refuses such an ID. No other command can be confirmed, so it ends with the request ID and no retry.

Web counts the bytes as they arrive. It cancels a reply above 4 MiB before it parses any of it, and hides everything. That happens with a Core that doesn't know `max_bytes` yet, and it hides Stop as well. So deploy Core first, and roll Web back first.

## Verification and rollback

Hosted Web CI runs `npm run check` and `npm test`. The latter runs `tests/computers.test.ts` with the contract tests and `tests/e2e/computers.e2e.ts` on desktop and mobile. The test build with no binding uses fixed replies for the fictional first team only. A removed job cost $8 for 80 hours and a kept job cost $0.20 for two hours after $12 of AI. The wallet shows $0.80. Starting one default hour reserves $0.10. A missing stop confirmation keeps $0.70 spendable, $0.10 held and starts paused after reload. Removing the member ends access.

A separate fixture refuses a kept-machine resume and releases $0.10. The next removal returns an unknown job state. Both the action and a fresh read must hide balances, receipts and controls. Browser fixtures use a fresh fictional world per test and disappear with the test process. They prove presentation only. The ordinary build excludes the fixture.

`tests/bounded-computers.test.ts` covers histories too long for one reply.

Rolling Web back removes the controls. Keep the Core writer, alarms, pending holds and receipts in place until all stops and retention have been reconciled. Web stores no financial or supplier state.
