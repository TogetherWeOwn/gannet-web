<script lang="ts">
	import Money from '#lib/Money.svelte';
	import Unreadable from '#lib/Unreadable.svelte';
	import { STATUS } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head><title>Account · Gannet</title></svelte:head>

<h1>Overview</h1>

{#if data.state === 'incomplete'}
	<Unreadable what="Your balance" required={data.required} failures={data.failures} />
{/if}

<h2>Balance</h2>
{#if data.state === 'incomplete'}
	<p data-testid="balance-unavailable">Unavailable until every receipt history reads.</p>
{:else if data.balance}
	<dl class="facts" data-testid="balance">
		<dt>Spendable</dt>
		<dd><Money amount={data.balance.spendable} /></dd>
		<dt>Held for requests in flight</dt>
		<dd><Money amount={data.balance.held} /></dd>
	</dl>
{:else}
	<p data-testid="no-balance">No balance yet. This account has no usage.</p>
{/if}

<h2>{data.state === 'incomplete' ? 'Receipts that could be read (incomplete)' : 'Receipts'}</h2>
{#if data.receipts.length}
	<ul data-testid={data.state === 'incomplete' ? 'partial-receipts' : 'receipts'}>
		{#each data.receipts as r (r.event)}
			<li><code>{r.request}</code> {STATUS[r.status]}: {r.label} <Money amount={r.amount} /></li>
		{/each}
	</ul>
{:else if data.state === 'incomplete'}
	<p data-testid="no-readable-receipts">None of this account's receipts could be read.</p>
{:else}
	<p data-testid="no-receipts">No receipts yet.</p>
{/if}
