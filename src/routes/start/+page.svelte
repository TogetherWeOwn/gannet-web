<script lang="ts">
	import Scroll from '#lib/Scroll.svelte';
	import { CAPACITY, count, MODEL_STATUS, time } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const { catalog, plan, model, scenario } = $derived(data);

	const simulateHeader = $derived(scenario === 'no-capacity' ? `\n  -H 'Gannet-Simulate: no-capacity' \\` : '');
	const command = $derived(
		`curl -sS ${data.origin}/sim/v1/chat/completions \\
  -H 'Authorization: Bearer ${data.simKey}' \\
  -H 'Content-Type: application/json' \\${simulateHeader}
  -d '{"model":"${model.id}","messages":[{"role":"user","content":"Say hello"}]}'`
	);

	const scenarios = [
		{ id: 'default', label: 'Normal' },
		{ id: 'slow', label: 'Slow capacity check' },
		{ id: 'no-capacity', label: 'No capacity anywhere' },
		{ id: 'failure', label: 'Capacity service failure' }
	] as const;
	const scenarioHref = (id: string) => `?plan=${plan.id}&model=${model.id}${id === 'default' ? '' : `&sim=${id}`}`;

	let copied = $state('');
	async function copy() {
		try {
			await navigator.clipboard.writeText(command);
			copied = 'Command copied.';
		} catch {
			copied = 'Copy failed. Select the command and copy it manually.';
		}
	}
</script>

<svelte:head><title>First request · Gannet</title></svelte:head>

<h1>Plan your first request</h1>
<p>Choose a plan and a model to see the exact price, your limits and current capacity before you spend anything.</p>

<form method="GET" class="panel choose">
	<div>
		<label for="plan">Plan</label>
		<select id="plan" name="plan" value={plan.id}>
			{#each catalog.plans as p (p.id)}
				<option value={p.id}>{p.name} ({p.monthly_credit.display} credit)</option>
			{/each}
		</select>
	</div>
	<div>
		<label for="model">Model</label>
		<select id="model" name="model" value={model.id}>
			{#each catalog.models as m (m.id)}
				<option value={m.id}>{m.name}</option>
			{/each}
		</select>
	</div>
	{#if scenario !== 'default'}<input type="hidden" name="sim" value={scenario} />{/if}
	<button type="submit">Show price and limits</button>
</form>

<section aria-labelledby="price-heading">
	<h2 id="price-heading">Price for {model.name}</h2>
	<dl class="facts" data-testid="price">
		<dt>Model ID</dt>
		<dd><code>{model.id}</code></dd>
		<dt>New input</dt>
		<dd>{model.per_million_tokens.input.display} per million tokens</dd>
		<dt>Output</dt>
		<dd>{model.per_million_tokens.output.display} per million tokens</dd>
		<dt>Cache read</dt>
		<dd>{model.per_million_tokens.cache_read.display} per million tokens</dd>
		<dt>1,000 standard requests</dt>
		<dd>{model.standard_workload.display} (4,000 input and 1,000 output tokens each)</dd>
		<dt>Status</dt>
		<dd>{MODEL_STATUS[model.status]}. {model.status_note}</dd>
	</dl>
</section>

<section aria-labelledby="limits-heading">
	<h2 id="limits-heading">Your limits on the {plan.name}</h2>
	<p>
		<span class="state {plan.supply.state === 'qualified' ? 'ok' : 'warn'}"
			>{plan.supply.state === 'qualified' ? 'On sale' : 'Not on sale'}</span
		>
		{plan.supply.note}
	</p>
	<dl class="facts" data-testid="limits">
		<dt>Monthly credit</dt>
		<dd>{plan.monthly_credit.display}</dd>
		<dt>Calls per minute</dt>
		<dd>{count(plan.limits.calls_per_minute)} base, up to {count(plan.ceilings.calls_per_minute)} with paid bursts</dd>
		<dt>Tokens per minute</dt>
		<dd>
			{count(plan.limits.tokens_per_minute)} base, up to {count(plan.ceilings.tokens_per_minute)} with paid bursts
		</dd>
		<dt>Live streams</dt>
		<dd>{count(plan.limits.streams)} (hard limit)</dd>
		<dt>Running machines</dt>
		<dd>{count(plan.limits.running_machines)} (hard limit)</dd>
		<dt>Machine starts</dt>
		<dd>
			{count(plan.limits.starts.minute)} per minute, {count(plan.limits.starts.hour)} per hour,
			{count(plan.limits.starts.day)} per day included
		</dd>
	</dl>
</section>

<section aria-labelledby="burst-heading">
	<h2 id="burst-heading">Paid bursts</h2>
	<p data-testid="burst">
		Paid bursts are <strong>{catalog.burst.default}</strong>. Above {count(plan.limits.calls_per_minute)} calls or
		{count(plan.limits.tokens_per_minute)} tokens per minute, a request is refused with a retry time unless you turn
		bursts on with {catalog.burst.requires.join(' and ').toLowerCase()}. <a href="/#bursts">See the burst price bands</a>.
	</p>
</section>

<section aria-labelledby="capacity-heading">
	<h2 id="capacity-heading">Capacity right now</h2>
	<div data-testid="capacity">
		{#await data.capacity}
			<p role="status" aria-busy="true" class="panel">Checking capacity for {model.name}…</p>
		{:then result}
			{#if result.state === 'incompatible'}
				<div role="alert" class="panel alert">
					<p><strong>This page can't read the capacity response.</strong> It doesn't match the contract this site was built for, so we won't guess.</p>
					<p><small>{result.detail}</small></p>
				</div>
			{:else}
				{@const cap = result.value.models.find((c) => c.model_id === model.id)}
				{#if cap}
					<div role="status" class="panel">
						<p>
							<span class="state {cap.base === 'available' ? 'ok' : cap.base === 'none' ? 'bad' : 'warn'}"
								>{CAPACITY[cap.base]}</span
							>
							{cap.note}
							{#if cap.retry_at}Retry after {time(cap.retry_at)}.{/if}
						</p>
						<p>
							Spare capacity for paid bursts: <strong>{cap.burst_spare ? 'yes' : 'no'}</strong>. Checked {time(
								result.value.observed_at
							)}.
						</p>
					</div>

					<h2 id="command-heading">Run a request</h2>
					<p>
						This command calls the <strong>simulation</strong>, not a model. The key is a public placeholder, not a
						secret.
					</p>
					<Scroll labelledby="command-heading"><pre class="command"><code data-testid="command">{command}</code></pre></Scroll>
					<button type="button" onclick={copy}>Copy command</button>
					<span role="status">{copied}</span>
					<p data-testid="expect">
						{#if cap.base === 'available'}
							Expect a reply with a request ID and <code>gannet.receipt.url</code>. Open that URL or look the ID up on
							<a href="/receipts">Receipts</a>.
						{:else if cap.base === 'none'}
							Expect a supply error with a retry time. Nothing is charged and we never switch you to another model.
						{:else}
							Expect a not-qualified error. No hold is taken and nothing is charged.
						{/if}
					</p>
				{:else}
					<p role="status" class="panel">No capacity record for this model. Treat it as unavailable.</p>
				{/if}
			{/if}
		{:catch}
			<div role="alert" class="panel alert">
				<p><strong>The capacity check failed.</strong> The service didn't answer, so we can't say whether this model has room. Nothing was charged.</p>
				<p><a href={scenarioHref(scenario)}>Try again</a></p>
			</div>
		{/await}
	</div>
</section>

<section aria-labelledby="sim-heading">
	<h2 id="sim-heading">Simulation states</h2>
	<p>These links switch the synthetic fixtures behind this page.</p>
	<ul>
		{#each scenarios as s (s.id)}
			<li>
				<a href={scenarioHref(s.id)} aria-current={scenario === s.id ? 'true' : undefined}>{s.label}</a>
			</li>
		{/each}
	</ul>
	<p>
		The simulated API also accepts a <code>Gannet-Simulate</code> header with <code>pending</code>,
		<code>denied</code>, <code>no-capacity</code> or <code>failure</code> for {catalog.models[0].name}.
	</p>
</section>

<style>
	.choose {
		display: flex;
		flex-wrap: wrap;
		gap: 1rem;
		align-items: end;
	}
	.choose div {
		display: flex;
		flex-direction: column;
		min-width: 0;
		max-width: 100%;
	}
	.choose select {
		max-width: 100%;
	}
	.command {
		background: var(--tint);
		margin: 0;
		padding: 0.75rem;
	}
</style>
