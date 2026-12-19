<script lang="ts">
	import Receipt from '#lib/Receipt.svelte';
	import { receiptHref } from '#lib/receipts.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	{#if !data.receipt}<title>Receipts · Gannet</title>{/if}
</svelte:head>

{#if data.receipt}
	<Receipt data={data.receipt} integrated={data.integrated} />
{:else}

<h1>Receipts</h1>
<p>
	Every request gets a receipt under its request ID: held while it runs, settled when it is charged, pending while usage
	is reconciled, released or denied with nothing charged, and corrected when a charge is refunded.
</p>

<form method="GET" class="panel lookup">
	<label for="request">Request ID</label>
	<input id="request" name="request" required autocomplete="off" spellcheck="false" placeholder="req-…" />
	<button type="submit">Find receipt</button>
</form>

<h2>{data.integrated ? 'Recent requests' : 'Simulated receipts'}</h2>
<ul>
	{#each data.requests as request (request)}
		<li><a href={receiptHref(request)}><code>{request}</code></a></li>
	{/each}
</ul>
{#if data.integrated}
	<p><a href="/account">Return to account</a> to check your balance or run a request.</p>
{/if}
{/if}

<style>
	.lookup {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem 1rem;
		align-items: center;
	}
	.lookup input {
		flex: 1 1 14rem;
		min-width: 0;
	}
</style>
