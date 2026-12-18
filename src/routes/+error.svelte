<script lang="ts">
	import { page } from '$app/state';
</script>

<svelte:head><title>{page.status} · Gannet</title></svelte:head>

<h1>{page.status === 404 ? 'Not found' : 'Something went wrong'}</h1>
<div role="alert" class="panel alert">
	<p>{page.error?.message}</p>
</div>
{#if page.status === 400 && page.url.pathname === '/start'}
	<p><a href="/start">Choose a plan and model</a></p>
{:else}
	<p><a href="/receipts">Look up a receipt</a> or go to <a href="/">pricing</a>.</p>
{/if}
