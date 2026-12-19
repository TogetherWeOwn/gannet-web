<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import Money from './Money.svelte';
	import type { ModelPrice } from './contract.ts';
	import { receiptHref } from './receipts.ts';

	let { model, command, requestId }: { model: ModelPrice; command: string; requestId: string } = $props();

	// The account refreshes on focus. Keep the command and its receipt link paired when returning from the terminal.
	const sample = untrack(() => ({ command, requestId }));
	let canCopy = $state(false);
	let feedback = $state('');

	onMount(() => {
		canCopy = !!navigator.clipboard;
	});

	async function copy() {
		try {
			await navigator.clipboard.writeText(sample.command);
			feedback = 'Command copied.';
		} catch {
			feedback = 'Select the command and copy it manually.';
		}
	}
</script>

<section aria-labelledby="run">
	<h2 id="run">Run a streaming request</h2>
	<p>
		<strong>{model.name}</strong> costs <Money amount={model.input} /> per million new input tokens
		and <Money amount={model.output} /> per million output tokens.
		<a href="/start?model={model.id}">Check capacity and burst prices</a>.
	</p>
	<p>
		In Bash, turn off tracing with <code>set +x</code>. Run <code>read -rs GANNET_KEY</code>,
		paste your model API key and press Enter. Then run the command below.
	</p>
	<pre><code data-testid="command">{sample.command}</code></pre>
	{#if canCopy}
		<button type="button" onclick={copy}>Copy command</button>
		<span role="status">{feedback}</span>
	{/if}
	<p>
		Watch for chunks and a receipt. If the stream stops, check the receipt before starting new work.
		Run <code>unset GANNET_KEY</code> when done.
	</p>
	<p>
		<a data-testid="open-receipt" data-sveltekit-preload-data="off" href={receiptHref(sample.requestId)}>Open receipt for
			<code data-testid="request-id">{sample.requestId}</code></a>
	</p>
</section>

<style>
	pre {
		background: #13253a;
		color: #f1f7ff;
		padding: 1rem;
		border-radius: 6px;
		white-space: pre-wrap;
		tab-size: 2;
	}
	span {
		margin-inline-start: 0.5rem;
	}
</style>
