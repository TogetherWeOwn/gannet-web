<script lang="ts">
	import Scroll from '#lib/Scroll.svelte';
	import { count, time } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const r = $derived(data.receipt);
	const STATUS = { final: 'Final', pending: 'Pending', denied: 'Denied' } as const;
	const SOURCE = { monthly: 'Monthly credit', wallet: 'Wallet' } as const;
</script>

<svelte:head><title>Receipt {data.id} · Gannet</title></svelte:head>

<h1>Receipt <code>{data.id}</code></h1>

{#if data.incompatible}
	<div role="alert" class="panel alert" data-testid="incompatible">
		<p>
			<strong>This receipt can't be shown.</strong> The response doesn't match the receipt contract this site was built
			for, so we won't show a partial or guessed amount.
		</p>
		<p><small>{data.incompatible}</small></p>
	</div>
{:else if r}
	<p>
		<span class="state {r.status === 'final' ? 'ok' : r.status === 'pending' ? 'warn' : 'bad'}" data-testid="status"
			>{STATUS[r.status]}</span
		>
		{#if r.synthetic}<span class="state warn">Synthetic</span>{/if}
	</p>

	{#if r.status === 'final'}
		<p class="total" data-testid="total">Total charged: <strong>{r.total.display}</strong></p>
	{:else if r.status === 'pending'}
		<div class="panel" data-testid="pending">
			<p><strong>{r.pending_amount.display} is held, not charged.</strong> {r.reason}</p>
			<p>{r.remedy}</p>
		</div>
	{:else}
		<div class="panel alert" data-testid="denied">
			<p><strong>Nothing was charged ({r.charged.display}).</strong> {r.reason}</p>
			<p>Retry after {time(r.retry_at)}. {r.remedy}</p>
		</div>
	{/if}

	<h2>Details</h2>
	<dl class="facts">
		<dt>Model</dt>
		<dd>{data.modelName} <code>{r.model_id}</code></dd>
		<dt>Plan</dt>
		<dd>{data.planName}</dd>
		<dt>Price version</dt>
		<dd><code>{r.price_version}</code></dd>
		<dt>Time</dt>
		<dd>{time(r.created_at)}</dd>
		<dt>Account</dt>
		<dd><code>{r.account_id}</code></dd>
	</dl>

	{#if r.status === 'final'}
		<h2>Usage</h2>
		<dl class="facts">
			<dt>New input tokens</dt>
			<dd>{count(r.usage.input_tokens)}</dd>
			<dt>Cached input tokens</dt>
			<dd>{count(r.usage.cached_input_tokens)}</dd>
			<dt>Output tokens</dt>
			<dd>{count(r.usage.output_tokens)}</dd>
			<dt>Burst band</dt>
			<dd>{r.burst_band}</dd>
		</dl>
		<Scroll labelledby="lines-caption">
			<table>
				<caption id="lines-caption">Charges</caption>
				<thead>
					<tr><th scope="col">Item</th><th scope="col">Amount</th></tr>
				</thead>
				<tbody>
					{#each r.lines as line (line.label)}
						<tr><td>{line.label}</td><td>{line.amount.display}</td></tr>
					{/each}
				</tbody>
				<tfoot>
					<tr><th scope="row">Total</th><td>{r.total.display}</td></tr>
					{#each r.funded_by as f (f.source)}
						<tr><td>Paid from {SOURCE[f.source].toLowerCase()}</td><td>{f.amount.display}</td></tr>
					{/each}
				</tfoot>
			</table>
		</Scroll>
	{/if}

	<h2>Balance after this request</h2>
	<dl class="facts" data-testid="balance">
		<dt>{SOURCE.monthly}</dt>
		<dd>{r.balance_after.monthly.display}</dd>
		<dt>{SOURCE.wallet}</dt>
		<dd>{r.balance_after.wallet.display}</dd>
	</dl>
{/if}

<p><a href="/receipts">Find another receipt</a></p>

<style>
	.total {
		font-size: 1.25rem;
	}
</style>
