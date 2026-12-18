<script lang="ts">
	type Failed =
		| { readonly state: 'incompatible'; readonly detail: string }
		| { readonly state: 'refused'; readonly status: number; readonly code: string; readonly detail: string };

	let { what, loaded }: { what: string; loaded: Failed } = $props();
</script>

<div role="alert" class="panel alert" data-testid="incompatible">
	{#if loaded.state === 'incompatible'}
		<p>
			<strong>This {what} can't be shown.</strong> It doesn't match the gannet-core contract, so we won't show a partial
			or guessed value.
		</p>
	{:else}
		<p><strong>gannet-core refused this {what}</strong> (<code>{loaded.code}</code>, HTTP {loaded.status}).</p>
	{/if}
	<p><small>{loaded.detail}</small></p>
</div>
