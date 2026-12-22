<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import Money from './Money.svelte';
	import { chatCommand, SAMPLE_QUESTION } from './command.ts';
	import type { ModelPrice } from './contract.ts';
	import { receiptHref } from './receipts.ts';

	let { model, origin, requestId }: { model: ModelPrice; origin: string; requestId: string } = $props();

	// The account refreshes on focus. Keep the command and its receipt link paired when returning from the terminal.
	let request = $state(untrack(() => requestId));
	let question = $state(SAMPLE_QUESTION);
	const command = $derived(question.trim() && chatCommand(origin, request, question));
	let ready = $state(false);
	let canCopy = $state(false);
	let feedback = $state('');

	onMount(() => {
		ready = true;
		canCopy = !!navigator.clipboard;
	});

	// One request ID names one question. A changed question under a used ID would be refused.
	function changed() {
		request = crypto.randomUUID();
		feedback = '';
	}

	async function copy() {
		const copied = request;
		let result = 'Command copied.';
		try {
			await navigator.clipboard.writeText(command);
		} catch {
			result = 'Select the command and copy it manually.';
		}
		if (copied === request) feedback = result;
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
		<label for="question">Your question</label>
		<textarea id="question" rows="3" maxlength="4000" aria-describedby="question-note" disabled={!ready}
			bind:value={question} oninput={changed}></textarea>
		<small id="question-note">
			This private version sends your question to a simulated supplier. The answer doesn't come from a model.
			The question becomes part of the command, so your shell history may keep it.
		</small>
	</p>
	<p>
		In Bash, turn off tracing with <code>set +x</code>. Run <code>read -rs GANNET_KEY</code>,
		paste your model API key and press Enter. Then run the command below.
	</p>
	{#if command}
		<pre><code data-testid="command">{command}</code></pre>
	{:else}
		<p role="status">Type a question to get its command.</p>
	{/if}
	{#if canCopy && command}
		<button type="button" onclick={copy}>Copy command</button>
		<span role="status">{feedback}</span>
	{/if}
	<p>
		Watch for the answer in chunks, then a receipt. If the stream stops, check the receipt before starting new work.
		Run <code>unset GANNET_KEY</code> when done.
	</p>
	<p>
		<a data-testid="open-receipt" data-sveltekit-preload-data="off" href={receiptHref(request)}>Open receipt for
			<code data-testid="request-id">{request}</code></a>
	</p>
</section>

<style>
	textarea {
		display: block;
		width: 100%;
		box-sizing: border-box;
		font: inherit;
	}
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
