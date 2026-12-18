<script lang="ts">
	import Money from '#lib/Money.svelte';
	import Unreadable from '#lib/Unreadable.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head><title>Billing · Gannet</title></svelte:head>

<h1>Billing</h1>
<p>Only owners of this account can see this page.</p>

<div data-testid="billing">
	{#if data.state === 'incomplete'}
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
	<p>The owner spend report arrives with the published account contract.</p>
</div>
