<script lang="ts">
	import { page } from '$app/state';
	import Money from '#lib/Money.svelte';
	import Scroll from '#lib/Scroll.svelte';
	import Unreadable from '#lib/Unreadable.svelte';
	import { invoiceKind, invoiceState, type Purchase } from '#lib/billing.ts';
	import { usd, type TierId } from '#lib/contract.ts';
	import { time } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const plans = $derived(data.state === 'owner' ? data.plans : []);
	const price = (tier: TierId) => usd(plans.find((p) => p.id === tier)!.seat_price);
	const result = $derived(form && 'account' in form && form.account === data.account.id && form.by === data.user.id ? form : null);
</script>

<svelte:head><title>Billing · Gannet</title></svelte:head>

<h1>Billing</h1>
<p>Only owners of this account can see this page.</p>

{#snippet context(op: string, key?: string, revision?: number)}
	<input type="hidden" name="op" value={op} />
	<input type="hidden" name="account" value={data.account.id} />
	<input type="hidden" name="by" value={data.user.id} />
	{#if key}
		<input type="hidden" name="key" value={key} />
		<input type="hidden" name="revision" value={revision} />
	{/if}
{/snippet}

{#snippet checkout(p: Purchase, due: string, offset: string, grant: string, reclaim: string, key: string, revision: number | undefined, button: string)}
	<form method="POST">
		{@render context('checkout', key, revision)}
		<input type="hidden" name="kind" value={p.kind} />
		{#if 'tier' in p}<input type="hidden" name="tier" value={p.tier} />{/if}
		{#if 'seats' in p}<input type="hidden" name="seats" value={p.seats} />{/if}
		{#if 'amount' in p}<input type="hidden" name="amount" value={p.amount} />{/if}
		<input type="hidden" name="expected_due" value={due} />
		<input type="hidden" name="expected_offset" value={offset} />
		<input type="hidden" name="expected_grant" value={grant} />
		<input type="hidden" name="expected_reclaim" value={reclaim} />
		<button type="submit">{button}</button>
		<a href={page.url.pathname + page.url.search} data-sveltekit-reload>Back to billing</a>
	</form>
{/snippet}

{#snippet selectPlan(title: string, choices: typeof plans)}
	<label>{title}
		<select name="tier" required>
			{#each choices as p (p.id)}
				<option value={p.id}>{usd(p.seat_price)} · {usd(p.monthly_credit)} credit</option>
			{/each}
		</select>
	</label>
{/snippet}

{#if form && 'message' in form}
	<p class="panel alert" role="alert">
		{form.message}
		{#if result && 'reference' in result && result.reference}<code>{result.reference}</code>{/if}
	</p>
{/if}

{#if data.state === 'owner'}
	{@const b = data.billing}
	{@const current = plans.findIndex((p) => p.id === b.tier)}
	<p class="updated">
		<span class="state warn">Test billing</span>
		Updated {time(b.as_of_ms)} · Prices {b.price_version}
		<a href={page.url.pathname + page.url.search} data-sveltekit-reload>Refresh billing</a>
	</p>
	{#if b.review}
		{@const disputed = b.invoices.filter((i) => i.disputed !== null)}
		<div role="alert" class="panel alert">
			<h2>Billing is under review</h2>
			<p>New spending is paused. Your credit stays on the account, and work in progress can still finish.</p>
			<dl class="facts" data-testid="review">
				{#each disputed as invoice (invoice.key)}
					<dt>Under review on invoice <code>{invoice.key}</code></dt>
					<dd><Money amount={invoice.disputed!} /></dd>
				{:else}
					<dt>Amount under review</dt><dd>Not available. Ask billing support.</dd>
				{/each}
				<dt>Spendable now</dt><dd><Money amount="0.000000000000" /></dd>
			</dl>
			<p>
				The payment processor's records do not explain {disputed.length > 1 ? 'these payments' : 'this payment'} yet.
				Send billing support the invoice reference and ask them to check the records again.
				Spending resumes after the records settle the payment. Waiting alone does not end the review.
			</p>
		</div>
	{:else if result && 'quote' in result && result.quote && result.purchase && result.key}
		{@const p = result.purchase}
		{@const q = result.quote}
		<section class="panel quote" aria-labelledby="review">
			<h2 id="review">Review {invoiceKind[p.kind].toLowerCase()}</h2>
			<p>
				{#if 'tier' in p}{price(p.tier)} per seat each month.{/if}
				{#if 'seats' in p} Seats requested {p.seats}.{/if}
				{#if 'amount' in p}<Money amount={p.amount} /> for the wallet.{/if}
			</p>
			<dl class="facts" data-testid="quote">
				<dt>Invoice</dt><dd><Money amount={q.bill} /></dd>
				<dt>{p.kind === 'remove_seats' ? 'Future invoice credit' : 'Credit applied'}</dt><dd><Money amount={q.offset} /></dd>
				<dt>Due now</dt><dd><strong><Money amount={q.due} /></strong></dd>
				<dt>Credit to add</dt><dd><Money amount={q.grant} /></dd>
				<dt>Credit to remove</dt><dd><Money amount={q.reclaim} /></dd>
			</dl>
			<p>Credit and seats change only after confirmation. No real money moves.</p>
			{#if p.kind === 'subscribe'}<p>You pay for the greater of active members and reserved seats.</p>{/if}
			{@render checkout(p, q.due, q.offset, q.grant, q.reclaim, result.key, result.revision, 'Confirm test checkout')}
		</section>
	{:else if data.retry}
		{@const { action: retry, revision } = data.retry}
		<p>
			Retry the same checkout for {usd(retry.expected_due)} with the same invoice reference.
			{#if retry.purchase.kind === 'remove_seats'}Future invoice credit {usd(retry.expected_offset)}.{/if}
			<code>{retry.key}</code>
		</p>
		{@render checkout(retry.purchase, retry.expected_due, retry.expected_offset, retry.expected_grant, retry.expected_reclaim, retry.key, revision, 'Retry this checkout')}
	{:else if result && 'accepted' in result}
		<p class="panel" role="status">
			{#if result.accepted === 'checkout'}
				Checkout recorded. Check invoice <code>{result.key}</code> for payment status.
			{:else}
				Billing settings updated.
			{/if}
		</p>
	{/if}

	<div class="summary" data-testid="billing">
		<section class="panel">
			<h2>{b.review ? 'Credit under review' : 'Account credit'}</h2>
			<dl class="facts">
				<dt>Monthly</dt><dd><Money amount={b.monthly} /></dd>
				<dt>Wallet</dt><dd><Money amount={b.wallet} /></dd>
				<dt>Held</dt><dd><Money amount={b.held} /></dd>
				<dt>Total credit owed</dt><dd><Money amount={b.liability} /></dd>
				<dt>Invoice credit</dt><dd><Money amount={b.invoice_credit} /></dd>
			</dl>
		</section>
		<section class="panel">
			<h2>Subscription</h2>
			<dl class="facts">
				<dt>Plan</dt><dd>{b.tier ? price(b.tier) + ' per seat' : 'No subscription'}</dd>
				<dt>Paid seats</dt><dd>{b.tier ? b.seats : 0}</dd>
				<dt>Members</dt><dd>{b.members}</dd>
				<dt>Paid bursts</dt><dd>{b.burst_enabled ? 'On' : 'Off'}</dd>
				{#if b.renew_at_ms !== null}
					<dt>{b.cancel_at_end ? 'Ends' : 'Renews'}</dt><dd>{time(b.renew_at_ms)}</dd>
				{/if}
			</dl>
			{#if b.downgrade}<p>Next plan {price(b.downgrade)} per seat.</p>{/if}
			{#if !b.review && (b.cancel_at_end || !b.tier)}<p>Wallet credit stays available at single Starter limits.</p>{/if}
		</section>
	</div>

	<h2 id="invoices">Invoices</h2>
	{#if b.invoices.length}
		<Scroll labelledby="invoices">
			<table>
				<thead>
					<tr><th>Reference</th><th>Change</th><th>Payment</th><th>Due</th><th>Credit</th><th>Refund</th></tr>
				</thead>
				<tbody>
					{#each b.invoices as invoice (invoice.key)}
						<tr>
							<th scope="row"><code>{invoice.key}</code></th>
							<td>{invoiceKind[invoice.kind]}</td>
							<td>
								{invoiceState[invoice.state]}
								{#if invoice.state === 'paid' && !invoice.settled} · Settlement pending{/if}
								{#if invoice.state !== 'review' && invoice.disputed !== null} · Under review{/if}
							</td>
							<td><Money amount={invoice.due} /></td>
							<td><Money amount={invoice.grant} /></td>
							<td><Money amount={invoice.refund} /></td>
						</tr>
					{/each}
				</tbody>
			</table>
		</Scroll>
	{:else}
		<p>No invoices yet.</p>
	{/if}

	{#if !b.review}
		<h2>Plan and seats</h2>
		<p>Resolve open holds before a plan change. New seats receive prorated credit. Remove only unused seats.</p>
		{#if !b.tier}
			<form method="POST">
				{@render context('quote')}
				<input type="hidden" name="kind" value="subscribe" />
				{@render selectPlan('Monthly plan', plans)}
				<label>Reserved seats <input name="seats" inputmode="numeric" required value="1" /></label>
				<button type="submit">Preview subscription</button>
			</form>
		{:else if !b.cancel_at_end}
			{#if !b.downgrade && current < plans.length - 1}
				<form method="POST">
					{@render context('quote')}
					<input type="hidden" name="kind" value="upgrade" />
					{@render selectPlan('Upgrade to', plans.slice(current + 1))}
					<button type="submit">Preview upgrade</button>
				</form>
			{/if}
			{#if !b.downgrade}
				<form method="POST">
					{@render context('quote')}
					<label>Seat change
						<select name="kind"><option value="add_seats">Add seats</option><option value="remove_seats">Remove seats</option></select>
					</label>
					<label>Number of seats <input name="seats" inputmode="numeric" value="1" required /></label>
					<button type="submit">Preview seat change</button>
				</form>
			{/if}
			{#if current > 0}
				<form method="POST">
					{@render context('downgrade', data.key, b.revision)}
					{@render selectPlan('Lower plan at renewal', plans.slice(0, current))}
					<button type="submit">Schedule downgrade</button>
				</form>
			{/if}
			<details>
				<summary>Cancel subscription</summary>
				<p>Monthly credit expires at renewal. Keep using the wallet at single Starter limits.</p>
				<form method="POST">
					{@render context('cancel', data.key, b.revision)}
					<button type="submit">Cancel at renewal</button>
				</form>
			</details>
		{/if}
		<h2>Wallet top-up</h2>
		<p>Check the bonus for this purchase before you confirm. Wallet funds carry over each month.</p>
		<form method="POST">
			{@render context('quote')}
			<input type="hidden" name="kind" value="topup" />
			<label>Top-up in USD <input name="amount" inputmode="decimal" required /></label>
			<button type="submit">Preview top-up</button>
		</form>
	{/if}

	<h2>Auto-reload</h2>
	<p>Reload when the wallet falls below 10% of the reload amount or $5, whichever is higher. Three consecutive declines suspend reloads.</p>
	<dl class="facts" data-testid="reload">
		<dt>Status</dt>
		<dd>{b.reload.enabled ? 'On' : b.reload.declines >= 3 ? 'Suspended' : 'Off'}</dd>
		<dt>Reload</dt><dd><Money amount={b.reload.amount} /></dd>
		<dt>Monthly cap</dt><dd><Money amount={b.reload.cap} /></dd>
		<dt>This month</dt><dd><Money amount={b.reload.spent} /></dd>
		<dt>Declines</dt><dd>{b.reload.declines}</dd>
	</dl>
	{#if b.reload.pending}
		<p role="status">Reload pending. Wait for payment confirmation before changing the settings.</p>
	{:else if !b.review && !b.cancel_at_end && b.tier}
		<form method="POST">
			{@render context('configure', data.key, b.revision)}
			<label>Reload amount in USD <input name="amount" inputmode="decimal" required /></label>
			<label>Monthly cap in USD <input name="cap" inputmode="decimal" required /></label>
			<button type="submit">Enable auto-reload</button>
		</form>
	{/if}
	{#if b.reload.enabled}
		<form method="POST">
			{@render context('disable', data.key, b.revision)}
			<button type="submit">Disable auto-reload</button>
		</form>
	{/if}
{:else}
	<div data-testid="billing">
		{#if data.state === 'unavailable'}
			<p role="alert" class="panel alert">Billing is unavailable. Refresh to check the latest balance and invoices.</p>
		{:else if data.state === 'incomplete'}
			<Unreadable what="Billing amounts" required={data.required} failures={data.failures} />
		{:else if data.balance}
			<dl class="facts">
				<dt>Monthly credit left</dt>
				<dd><Money amount={data.balance.monthly} /></dd>
				<dt>Wallet</dt>
				<dd><Money amount={data.balance.wallet} /></dd>
			</dl>
		{:else}
			<p>No billing activity yet.</p>
		{/if}
		{#if data.state === 'complete'}<p>Subscription changes need a private billing connection.</p>{/if}
	</div>
{/if}

<style>
	.updated, form {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: 0.75rem;
		margin: 1rem 0;
	}
	.updated { color: var(--muted); align-items: center; }
	.summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr)); gap: 1rem; }
	.panel h2 { margin-top: 0; }
	.panel { min-width: 0; }
	.quote { border-left: 5px solid var(--accent); background: var(--tint); }
	.facts { font-variant-numeric: tabular-nums; }
	dd, code { overflow-wrap: anywhere; }
	label { display: grid; gap: 0.3rem; min-width: 0; }
	select, input { max-width: 100%; min-width: 0; box-sizing: border-box; }
	input { width: 10rem; }
	summary { color: var(--bad); padding: 0.75rem 0; cursor: pointer; }
</style>
