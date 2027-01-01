<script lang="ts">
	import { page } from '$app/state';
	import Money from '#lib/Money.svelte';
	import Scroll from '#lib/Scroll.svelte';
	import Unreadable from '#lib/Unreadable.svelte';
	import { forPlan, invoiceKind, invoiceState, type Attempt, type Order, type Purchase } from '#lib/billing.ts';
	import { sameAmount } from '#lib/computer-fee.ts';
	import { usd, type TierId } from '#lib/contract.ts';
	import { time } from '#lib/format.ts';
	import type { PageProps } from './$types';

	const zero = '0.000000000000';
	let { data, form }: PageProps = $props();
	const plans = $derived(data.state === 'owner' ? data.plans : []);
	const price = (tier: TierId) => usd(plans.find((p) => p.id === tier)!.seat_price);
	const result = $derived(form && 'account' in form && form.account === data.account.id && form.by === data.user.id ? form : null);
	// Both times come from billing. From the end of the paid term, it stops new spending and takes no plan change until a renewal is paid or the plan ends.
	const ended = $derived(data.state === 'owner' && data.billing.renew_at_ms !== null && data.billing.as_of_ms >= data.billing.renew_at_ms);
	const renews = $derived(data.state === 'owner' && data.billing.tier !== null && !data.billing.cancel_at_end && !ended);
	const planOrders = $derived(data.state === 'owner' ? data.billing.invoices.filter((i) => i.state === 'pending' && forPlan(i)) : []);
	// Billing refuses to cancel while a plan invoice waits or credit is held.
	const stops = $derived([
		data.state === 'owner' && data.billing.reload.enabled && 'turn off auto-reload',
		data.state === 'owner' && renews && !planOrders.length && sameAmount(data.billing.held, zero) && 'cancel at renewal'
	].filter(Boolean).join(' or '));
	const settled = $derived((data.state === 'owner' || data.state === 'unavailable') && data.settled || null);
	// The checkout that this page answers for. No other notice repeats it.
	const recorded = $derived(data.state === 'owner' && !data.retry && !data.billing.review && result && 'accepted' in result && result.accepted === 'checkout' ? result.key : null);
	const unpaid = $derived(data.state === 'owner' && !(result && 'quote' in result) ? data.unpaid.filter(({ key }) => key !== recorded) : []);
	// What the account says about a checkout that this page did not pass on.
	const asked = $derived.by(() => {
		if (!result || !('asked' in result) || !('reference' in result) || typeof result.asked !== 'number' || data.state !== 'owner') return null;
		if (data.billing.revision <= result.asked) return 'open';
		const { reference } = result;
		return data.billing.invoices.some((i) => i.key === reference) ? 'recorded' : 'refused';
	});
</script>

<svelte:head><title>Billing · Gannet</title></svelte:head>

<h1>Billing</h1>
<p>Only owners of this account can see this page.</p>

{#snippet context(op: string, key?: string, revision?: number)}
	<input type="hidden" name="op" value={op} />
	<input type="hidden" name="account" value={data.account.id} />
	<input type="hidden" name="by" value={data.user.id} />
	{#if settled}<input type="hidden" name="settled" value={settled.key} />{/if}
	{#if key}
		<input type="hidden" name="key" value={key} />
		<input type="hidden" name="revision" value={revision} />
	{/if}
{/snippet}

{#snippet orders(list: Order[], p: Purchase)}
	<div data-testid="beside">
		<h3>Check {list.length === 1 ? 'this order' : `these ${list.length} orders`} first</h3>
		<p>
			If you are trying again because you saw no result, your purchase may be {list.length === 1 ? 'this order' : 'one of these orders'}.
			Confirming adds another one. It does not replace {list.length === 1 ? 'it' : 'them'}.
		</p>
		{#if p.kind === 'topup' && list.length > 1}
			{@const same = list.filter((order) => order.kind === 'topup' && sameAmount(order.due, p.amount)).length}
			<p>{same || 'None'} of them {same === 1 ? 'is' : 'are'} for {usd(p.amount)}, like this top-up.</p>
		{:else if p.kind === 'add_seats' || p.kind === 'remove_seats'}
			<p>An order here does not say how many seats it changed.{#if data.state === 'owner'}&nbsp;The account has {data.billing.seats} paid {data.billing.seats === 1 ? 'seat' : 'seats'} now.{/if}</p>
		{/if}
		{#if list.some((order) => order.state === 'failed')}
			<p>Billing still accepts a late payment for a top-up whose payment failed. If one arrives, you have paid for that top-up too.</p>
		{/if}
		<ul>
			{#each list as order (order.key)}
				<li>{invoiceKind[order.kind]}, {usd(order.due)}, {invoiceState[order.state].toLowerCase()}. Reference <code>{order.key}</code></li>
			{/each}
		</ul>
	</div>
{/snippet}

{#snippet checkout(p: Purchase, due: string, offset: string, grant: string, reclaim: string, key: string, revision: number | undefined, button: string, beside: Order[], seal: string | null | undefined)}
	{#if beside.length}{@render orders(beside, p)}{/if}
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
		<input type="hidden" name="shown" value={beside.map((order) => order.key).join()} />
		<input type="hidden" name="seal" value={seal} />
		{#if beside.length}
			<label class="another"><input type="checkbox" name="another" value="yes" required autocomplete="off" /> I want another purchase besides {beside.length === 1 ? 'this order' : 'these orders'}</label>
		{/if}
		<button type="submit">{button}</button>
	</form>
{/snippet}

{#snippet accepted(p: Purchase, grant: string)}
	{#if p.kind === 'topup'}
		The wallet gets {usd(grant)} only if billing accepts its payment. While an order is under review, a payment can give nothing.
	{:else}
		Your plan, seats and credit change only if billing accepts its payment.
		One that comes too late, or after the account changed, can give nothing and stop all spending for a review.
	{/if}
{/snippet}

{#snippet refresh(label: string)}
	<a href={page.url.pathname + page.url.search} data-sveltekit-reload>{label}</a>
{/snippet}

{#snippet unresolved({ action, revision }: Attempt, sendable = true)}
	{@const p = action.purchase}
	{@const seats = 'seats' in p ? p.seats + (p.seats === 1 ? ' seat' : ' seats') : ''}
	<section class="panel" aria-labelledby="unresolved-{action.key}" data-testid="unresolved">
		<h2 id="unresolved-{action.key}">Checkout without a clear result</h2>
		<p>{invoiceKind[p.kind]}{seats && ', ' + seats}, {usd(action.expected_due)} due. Reference <code>{action.key}</code></p>
		<p>
			Billing may have recorded it or not. {@render refresh('Check its status')} as often as you like. Checking changes nothing.
			{sendable ? 'You do not have to retry. ' : ''}Until the result is clear, this page sends no other billing change{stops && ', except to ' + stops}.
		</p>
		{#if stops}
			<p>
				That does not withdraw this checkout. If billing recorded it, its invoice stays.
				If not, billing refuses a retry after such a change.
			</p>
		{:else if data.state === 'unavailable'}
			<p>To turn off auto-reload or cancel at renewal, refresh until billing can be read.</p>
		{/if}
		{#if !sendable}
			<p>
				This build cannot verify that the checkout was sent before, so it does not send it while purchases are paused.
				This browser keeps it, and you can retry it when purchases are back.
			</p>
		{:else}
			<h3>If you retry</h3>
			<p>
				{#if p.kind === 'remove_seats'}
					This removes {seats} and {usd(action.expected_reclaim)} of monthly credit at once, without a payment.
					{usd(action.expected_offset)} is credited toward future invoices.
				{:else}
					This creates an unpaid invoice for {usd(action.expected_due)}. {@render accepted(p, action.expected_grant)}
					{#if p.kind !== 'topup'}
						You cannot change or cancel the plan until the payment processor confirms that this invoice is paid or can no longer be paid. Waiting alone does not end that.
					{/if}
				{/if}
				If billing already recorded this checkout, a retry changes nothing.
			</p>
			{#if 'unchecked' in data}
				<p>To retry, refresh until billing can be read. This page must first compare this checkout with the orders of the account.</p>
			{:else}
				{@render checkout(p, action.expected_due, action.expected_offset, action.expected_grant, action.expected_reclaim, action.key, revision, 'Retry this checkout', data.state === 'owner' ? data.beside : [], 'seals' in data ? data.seals?.[action.key] : null)}
			{/if}
		{/if}
	</section>
{/snippet}

{#snippet waiting(attempts: Attempt[], unverified: Attempt[] = [])}
	{#if attempts.length + unverified.length > 1}<p>Billing can record only one of these {attempts.length + unverified.length} checkouts.</p>{/if}
	{#each attempts as attempt (attempt.action.key)}{@render unresolved(attempt)}{/each}
	{#each unverified as attempt (attempt.action.key)}{@render unresolved(attempt, false)}{/each}
{/snippet}

{#snippet unreadable()}
	<p class="panel" data-testid="unreadable">
		This browser has a checkout that this page cannot read, so it cannot say what became of it or send it again.
		If billing recorded it, its invoice is on this page. Check the invoices before you buy it again.
	</p>
{/snippet}

{#snippet outcome()}
	{#if settled && settled.key !== recorded && !unpaid.some(({ key }) => key === settled.key)}
		<p class="panel" data-testid="settled">
			{#if settled.recorded}
				Billing recorded checkout <code>{settled.key}</code>.
				{data.state === 'owner' ? 'Its invoice below shows the payment status.' : 'This page cannot show its payment status now. Do not buy it again.'}
			{:else}
				Billing did not record checkout <code>{settled.key}</code> before the account changed, and can no longer take it.
				It changed nothing.
			{/if}
		</p>
	{/if}
{/snippet}

{#snippet updated(revision?: number)}
	{#if result && 'accepted' in result && result.revision !== undefined}
		<p class="panel" role="status">
			Billing settings updated.
			{#if revision !== undefined && revision < result.revision}The account below is from an earlier reading. {@render refresh('Read it again')}{/if}
		</p>
	{/if}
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
		{#if asked === 'recorded'}
			Billing recorded this checkout. Its invoice below shows the payment status.
		{:else if asked === 'refused'}
			Billing did not record this checkout before the account changed, and can no longer take it.
		{:else if asked}
			Billing has not recorded this checkout so far. Refresh billing before you buy it again.
		{/if}
	</p>
{/if}

{#if data.state === 'owner'}
	{@const b = data.billing}
	{@const current = plans.findIndex((p) => p.id === b.tier)}
	<p class="updated">
		<span class="state warn">Test billing</span>
		Updated {time(b.as_of_ms)} · Prices {b.price_version}
		{@render refresh('Refresh billing')}
	</p>
	{@render updated(b.revision)}
	{#if data.retry || data.unverified}
		{@render waiting([data.retry, ...data.others].filter((attempt) => attempt !== null), data.unverified)}
	{/if}
	{#if data.unreadable}{@render unreadable()}{/if}
	{@render outcome()}
	{#if ended && !b.review}
		{@const renewal = b.invoices.find((i) => i.kind === 'renew' && i.state === 'pending')}
		<section class="panel alert" aria-labelledby="ended" data-testid="ended">
			<h2 id="ended">Spending is stopped</h2>
			<p>
				The paid term of this plan ended on {time(b.renew_at_ms!)}.
				{#if renewal}Renewal invoice <code>{renewal.key}</code> awaits payment.{:else}Billing has not recorded yet what follows it.{/if}
			</p>
			<p>
				New spending starts again when billing accepts a payment for the next term, or records the end of the plan.
				A top-up adds credit to the wallet but does not start spending again.
			</p>
		</section>
	{/if}
	{#if unpaid.length}
		<section class="panel" aria-labelledby="unpaid" data-testid="unpaid">
			<h2 id="unpaid">{unpaid.length === 1 ? 'An order waits' : 'Orders wait'} for payment</h2>
			<p>If you tried to buy this and saw no result, do not buy it again.</p>
			<ul>
				{#each unpaid as order (order.key)}
					<li>{invoiceKind[order.kind]}, {usd(order.due)}. Reference <code>{order.key}</code></li>
				{/each}
			</ul>
		</section>
	{/if}
	{#if b.review}
		{@const disputed = b.invoices.filter((i) => i.disputed !== null)}
		{@const gaveNothing = (i: typeof disputed[number]) => i.state === 'review' && sameAmount(i.grant, zero)}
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
			{#each disputed as invoice (invoice.key)}
				<p>
					{#if gaveNothing(invoice)}
						Billing recorded the payment of invoice <code>{invoice.key}</code>, but gave no plan, seats or credit for it.
						{#if !sameAmount(invoice.refund, zero)}{usd(invoice.refund)} of it went back.{/if}
						It may have come {forPlan(invoice) ? 'too late, or after the account changed' : 'during another review'}. This page cannot tell why. Do not pay it again.
					{:else if invoice.state === 'review'}
						Invoice <code>{invoice.key}</code> gave what it was for, and is under review now. This page cannot tell what ends that.
					{:else}
						The payment processor's records do not explain invoice <code>{invoice.key}</code> yet.
					{/if}
				</p>
			{:else}
				<p>The payment processor's records do not explain a payment yet.</p>
			{/each}
			{#if disputed.some((i) => gaveNothing(i) && !sameAmount(i.due, zero))}
				<p>A full refund ends the review of an invoice that gave nothing. A partial refund does not. This page cannot start or promise one.</p>
			{/if}
			{#if b.invoices.some((i) => i.state === 'pending')}
				<p>
					Do not pay an open invoice while billing is under review, also not one for a top-up.
					Billing can take that payment under review too and give nothing for it.
				</p>
			{/if}
			<p>
				Spending stays stopped until every review ends. Waiting or another check of the records may not end one.
				Send billing support the invoice reference.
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
			<p>
				{#if p.kind === 'remove_seats'}
					Credit and seats change only after confirmation.
				{:else}
					Confirming creates an unpaid invoice for {usd(q.due)}. {@render accepted(p, q.grant)}
				{/if}
				No real money moves.
			</p>
			{#if p.kind === 'subscribe'}<p>You pay for the greater of active members and reserved seats.</p>{/if}
			{@render checkout(p, q.due, q.offset, q.grant, q.reclaim, result.key, result.revision, 'Confirm test checkout', result.beside, result.seal)}
			{@render refresh('Back to billing')}
		</section>
	{:else if recorded}
		<p class="panel" role="status">Checkout recorded. Check invoice <code>{recorded}</code> for payment status.</p>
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
					<dt>{ended ? 'Term ended' : b.cancel_at_end ? 'Ends' : 'Renews'}</dt><dd>{time(b.renew_at_ms)}</dd>
				{/if}
			</dl>
			{#if b.downgrade}<p>Next plan {price(b.downgrade)} per seat.</p>{/if}
			{#if !b.review && !ended && (b.cancel_at_end || !b.tier)}<p>Wallet credit stays available at single Starter limits.</p>{/if}
		</section>
	</div>

	<h2 id="invoices">Invoices</h2>
	{#if planOrders.length && !b.review}
		<p data-testid="late">
			This page cannot tell whether billing still accepts the payment of an open invoice for a plan or seats. It can come too late.
			A payment in time can be lost too, if the account changed after the order, for example because the team used or holds credit.
			Billing then gives no plan, seats or credit for it, and all spending stops for a review.
			So pay a new order at once. Do not pay one that has waited unless you know that billing still accepts it, and never pay an order twice.
			An invoice shows a failed payment once the payment processor confirms that it can no longer be paid.
		</p>
	{/if}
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

	{@const buying = !b.review && !data.retry && !data.paused}
	{#if data.paused}
		<p class="panel" data-testid="paused">
			New purchases and plan changes are paused.{stops && ` You can still ${stops}.`}
		</p>
	{/if}
	{#if (buying && !ended) || renews}<h2>Plan and seats</h2>{/if}
	{#if buying && !ended}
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
		{/if}
	{/if}
	{#if renews}
		<details>
			<summary>Cancel subscription</summary>
			<p>Monthly credit expires at renewal. Keep using the wallet at single Starter limits.</p>
			<p>
				This withdraws no invoice.
				Billing refuses to cancel while credit is held or a plan invoice awaits payment.
			</p>
			<form method="POST">
				{@render context('cancel', data.key, b.revision)}
				<button type="submit">Cancel at renewal</button>
			</form>
		</details>
	{/if}
	{#if buying}
		<h2>Wallet top-up</h2>
		<p>Check the bonus for this purchase before you confirm. Wallet funds carry over each month.{#if ended}&nbsp;They do not start spending again.{/if}</p>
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
		<p role="status">Reload pending. Wait for payment confirmation before changing the amounts.</p>
	{:else if buying && renews}
		<form method="POST">
			{@render context('configure', data.key, b.revision)}
			<label>Reload amount in USD <input name="amount" inputmode="decimal" required /></label>
			<label>Monthly cap in USD <input name="cap" inputmode="decimal" required /></label>
			<button type="submit">Enable auto-reload</button>
		</form>
	{/if}
	{#if b.reload.enabled}
		{#if b.reload.pending}<p>Disabling auto-reload stops later reloads. A pending reload can still be charged.</p>{/if}
		<form method="POST">
			{@render context('disable', data.key, b.revision)}
			<button type="submit">Disable auto-reload</button>
		</form>
	{/if}
{:else}
	<div data-testid="billing">
		{#if data.state === 'unavailable'}
			{@render updated()}
			<p role="alert" class="panel alert">Billing is unavailable. Refresh to check the latest balance and invoices.</p>
			{@render outcome()}
			{#if data.retry || data.unverified}{@render waiting([data.retry, ...(data.others ?? [])].filter((attempt) => attempt !== undefined), data.unverified)}{/if}
			{#if data.unreadable}{@render unreadable()}{/if}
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
	.another { display: flex; align-items: center; flex-basis: 100%; }
	.another input { width: auto; }
	summary { color: var(--bad); padding: 0.75rem 0; cursor: pointer; }
</style>
