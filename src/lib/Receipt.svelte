<script lang="ts">
	import Money from '#lib/Money.svelte';
	import Incompatible from '#lib/Incompatible.svelte';
	import Scroll from '#lib/Scroll.svelte';
	import { computerFee } from '#lib/computer-fee.ts';
	import { headline, usd, type Receipt, type Split } from '#lib/contract.ts';
	import { count, item, METER, STATUS, time } from '#lib/format.ts';
	import type { receipt } from './server/receipt.ts';

	let { data, integrated = false }: { data: Awaited<ReturnType<typeof receipt>>; integrated?: boolean } = $props();
	const history = $derived(data.history.state === 'ok' ? data.history.value : null);
	const r = $derived(history ? history[history.length - 1] : null);
	const settlement = $derived(history?.find((event) => event.status === 'settled'));
	const fee = $derived(settlement && computerFee(settlement));
	const modelId = $derived(r && r.item.kind === 'model' ? r.item.model : undefined);
	const modelName = $derived(data.models.find((m) => m.id === modelId)?.name);

	type Story = { tone: 'ok' | 'warn' | 'bad'; note: string; split?: { caption: string; value: Split } };

	// Exhaustive over the contract's statuses: a new status fails the type check until it has a story.
	function story(r: Receipt): Story {
		switch (r.status) {
			case 'held':
				return { tone: 'warn', note: 'Held while the request runs. Nothing is charged yet.', split: { caption: 'Held from', value: r.held } };
			case 'pending':
				return {
					tone: 'warn',
					note: 'Held, not charged. Usage is not known yet, so the hold stays until it is reconciled.',
					split: { caption: 'Held from', value: r.disputed }
				};
			case 'settled':
				return { tone: 'ok', note: `Charged. ${usd(r.released.total)} of the hold was released.`, split: { caption: 'Paid from', value: r.charged } };
			case 'released':
				return {
					tone: 'ok',
					note: `Nothing was charged. ${r.reason === 'not_dispatched' ? 'The work was never started.' : 'Reconciliation found nothing to charge.'} The hold was released.`,
					split: { caption: 'Released to', value: r.released }
				};
			case 'denied':
				return {
					tone: 'bad',
					note: `Nothing was charged. This request needed ${usd(r.required)} and ${usd(r.spendable)} was spendable. ` +
						(integrated ? 'Check your test credit before starting a new request.' : 'Add wallet credit or wait for the monthly reset.')
				};
			case 'corrected':
				return {
					tone: 'ok',
					note: `Refunded for a billing error in event ${r.corrects.event} (sequence ${r.corrects.sequence}).`,
					split: { caption: 'Refunded to', value: r.refunded }
				};
		}
	}

	const s = $derived(r ? story(r) : null);
	const head = $derived(r ? headline(r) : null);
	const PER = { million_tokens: 'per million tokens', hour: 'per hour' } as const;
</script>

<svelte:head><title>Receipt {data.request} · Gannet</title></svelte:head>

{#snippet field(label: string)}
	{#if integrated}<span class="field" aria-hidden="true">{label}</span>{/if}
{/snippet}

<h1>Receipt <code>{data.request}</code></h1>

{#if data.history.state !== 'ok'}
	<Incompatible what="receipt history" loaded={data.history} />
{:else if r && s && head}
	<p>
		<span class="state {s.tone}" data-testid="status">{STATUS[r.status]}</span>
		<span class="state warn">{integrated ? 'Simulated supplier' : 'Simulated'}</span>
	</p>
	<div class="panel {s.tone === 'bad' ? 'alert' : ''}" data-testid="headline">
		<p class="headline">{head.label}: <strong><Money amount={head.amount} /></strong></p>
		<p>{s.note}</p>
		{#if integrated && (r.status === 'held' || r.status === 'pending')}
			<p>
				Keep this request ID. <a href={data.href} data-sveltekit-reload>Check for an update</a> without
				running the command again. If the hold persists, give support the ID and keep your key private.
			</p>
		{/if}
	</div>

	{#if s.split}
		<Scroll labelledby="split-caption">
			<table data-testid="split">
				<caption id="split-caption">{s.split.caption}</caption>
				<tbody>
					<tr><th scope="row">Monthly credit</th><td><Money amount={s.split.value.monthly} /></td></tr>
					<tr><th scope="row">Wallet</th><td><Money amount={s.split.value.wallet} /></td></tr>
				</tbody>
				<tfoot>
					<tr><th scope="row">Total</th><td><Money amount={s.split.value.total} /></td></tr>
				</tfoot>
			</table>
		</Scroll>
	{/if}

	{#if settlement && (r.status === 'settled' || fee)}
		<h2 id="lines-heading">{r.status === 'corrected' ? 'Original charges' : 'Charges'}</h2>
		<Scroll labelledby="lines-heading">
			<table class:compact={integrated} data-testid="lines">
				<thead>
					<tr>
						<th scope="col">Meter</th>
						<th scope="col">Quantity</th>
						<th scope="col">Unit price</th>
						<th scope="col">Amount</th>
					</tr>
				</thead>
				<tbody>
					{#each settlement.lines as line (line.meter)}
						<tr>
							<th scope="row">{METER[line.meter]}</th>
							<td>{@render field('Quantity')}{count(line.quantity)}</td>
							<td>{@render field('Unit price')}<Money amount={line.unit_price} /> {PER[line.per]}</td>
							<td>{@render field('Amount')}<Money amount={line.amount} /></td>
						</tr>
					{/each}
					{#if fee}
						<tr data-testid="computer-fee">
							<th scope="row">{fee.kind === 'start' ? 'Computer start' : 'Snapshot day'}</th>
							<td colspan="2">Included in the charged total</td>
							<td>{@render field('Amount')}<Money amount={fee.amount} /></td>
						</tr>
					{/if}
				</tbody>
			</table>
		</Scroll>
		{#if settlement.lines.length}
			<p><small>Each metered line is floored to whole picodollars by gannet-core. This page shows its amounts as sent.</small></p>
		{/if}
	{/if}

	<h2>Balance after this event</h2>
	<dl class="facts" data-testid="balance">
		<dt>Monthly credit</dt>
		<dd><Money amount={r.balance.monthly} /></dd>
		<dt>Wallet</dt>
		<dd><Money amount={r.balance.wallet} /></dd>
		<dt>Held</dt>
		<dd><Money amount={r.balance.held} /></dd>
		<dt>Spendable</dt>
		<dd><Money amount={r.balance.spendable} /></dd>
	</dl>

	{#if history && history.length > 1}
		<h2 id="history-heading">History</h2>
		<Scroll labelledby="history-heading">
			<table class:compact={integrated} data-testid="history">
				<thead>
					<tr><th scope="col">Sequence</th><th scope="col">Event</th><th scope="col">Status</th><th scope="col">Amount</th></tr>
				</thead>
				<tbody>
					{#each history as h (h.sequence)}
						<tr>
							<th scope="row">{@render field('Sequence')}{h.sequence}</th>
							<td>{@render field('Event')}<code>{h.event}</code></td>
							<td>{@render field('Status')}{STATUS[h.status]}</td>
							<td>{@render field('Amount')}{headline(h).label}: <Money amount={headline(h).amount} /></td>
						</tr>
					{/each}
				</tbody>
			</table>
		</Scroll>
	{/if}

	<h2>Details</h2>
	<dl class="facts" data-testid="details">
		<dt>Item</dt>
		<dd>{#if modelName}{modelName}<br />{/if}<code>{item(r.item)}</code></dd>
		<dt>Price version</dt>
		<dd><code>{r.price_version}</code></dd>
		<dt>Recorded</dt>
		<dd>{time(r.recorded_at_ms)}</dd>
		<dt>Event</dt>
		<dd><code>{r.event}</code> (sequence {r.sequence})</dd>
		<dt>Account</dt>
		<dd><code>{r.account}</code></dd>
	</dl>
{/if}

<h2 id="read-heading">Read this history</h2>
<p>
	This page is <code data-testid="receipt-href">{data.href}</code>.
	{#if integrated}
		Use a current model API key for this account in <code>GANNET_KEY</code> to read the same history from the API.
	{:else}
		The simulated API serves the same history:
	{/if}
</p>
<Scroll labelledby="read-heading"><pre class="command" class:wrap={integrated}><code data-testid="read-command">{data.command}</code></pre></Scroll>

<p><a href="/receipts">Find another receipt</a></p>
{#if integrated}<p><a href="/account">Return to account</a></p>{/if}

<style>
	.headline {
		font-size: 1.25rem;
		margin-top: 0;
	}
	.command {
		background: var(--tint);
		margin: 0;
		padding: 0.75rem;
	}
	.wrap {
		white-space: pre-wrap;
	}
	.field {
		display: none;
	}
	.compact :global(data) {
		white-space: nowrap;
	}
	@media (max-width: 42rem) {
		.compact, .compact tbody, .compact tr, .compact td, .compact th {
			display: block;
		}
		.compact thead {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
		.compact tbody th {
			background: var(--tint);
		}
		.compact td {
			border-top: none;
			padding-block: 0.3rem;
		}
		.compact td:last-child {
			padding-bottom: 0.75rem;
		}
		.compact .field {
			display: inline;
			font-weight: 600;
			margin-right: 0.5rem;
		}
	}
</style>
