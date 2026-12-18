<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head><title>Receipts · Gannet</title></svelte:head>

<h1>Receipts</h1>
<p>Every request gets a receipt under its request ID: final, pending while usage is reconciled, or denied with nothing charged.</p>

<form method="GET" class="panel lookup">
	<label for="id">Request ID</label>
	<input id="id" name="id" required autocomplete="off" spellcheck="false" placeholder="req_…" />
	<button type="submit">Find receipt</button>
</form>

<h2>Synthetic receipts</h2>
<ul>
	{#each data.receiptIds as id (id)}
		<li><a href="/receipts/{id}"><code>{id}</code></a></li>
	{/each}
</ul>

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
