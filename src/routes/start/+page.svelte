<script lang="ts">
	import Money from '#lib/Money.svelte';
	import Scroll from '#lib/Scroll.svelte';
	import { usd } from '#lib/contract.ts';
	import { count, MODEL_STATUS, NOT_PUBLISHED, NOT_QUALIFIED, PENDING_FROM_CORE, planId, STATUS } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const { catalog, plan, model, scenario, capacity } = $derived(data);
	const plans = $derived(catalog.tiers);

	const SUPPLY = {
		available: { label: 'Simulated: capacity available', tone: 'ok' },
		none: { label: 'Simulated: no capacity', tone: 'bad' },
		unverified: { label: `Simulated: ${NOT_QUALIFIED.toLowerCase()}`, tone: 'warn' }
	} as const;

	const scenarios = [
		{ id: 'default', label: 'Normal' },
		{ id: 'slow', label: 'Slow capacity check' },
		{ id: 'no-capacity', label: 'No capacity anywhere' },
		{ id: 'failure', label: 'Capacity service failure' }
	] as const;
	const scenarioHref = (id: string) => `?plan=${planId(plan)}&model=${model.id}${id === 'default' ? '' : `&sim=${id}`}`;

	let copied = $state('');
	async function copy() {
		try {
			await navigator.clipboard.writeText(data.command);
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
		<select id="plan" name="plan" value={planId(plan)}>
			{#each plans as p (p.seat_price)}
				<option value={planId(p)}>{usd(p.seat_price)} seat ({usd(p.monthly_credit)} credit)</option>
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
		<dd><Money amount={model.input} /> per million tokens</dd>
		<dt>Output</dt>
		<dd><Money amount={model.output} /> per million tokens</dd>
		<dt>Cache read</dt>
		<dd><Money amount={model.cached} /> per million tokens</dd>
		<dt>Status</dt>
		<dd>{MODEL_STATUS[model.status]}</dd>
		<dt>Context and capability</dt>
		<dd>{NOT_PUBLISHED}</dd>
	</dl>
</section>

<section aria-labelledby="limits-heading">
	<h2 id="limits-heading">Your limits on the {usd(plan.seat_price)} seat</h2>
	<p><span class="state warn">{NOT_QUALIFIED}</span> Supply for this plan is not qualified, so it is not on sale.</p>
	<dl class="facts" data-testid="limits">
		<dt>Monthly credit</dt>
		<dd><Money amount={plan.monthly_credit} /></dd>
		<dt>Calls per minute</dt>
		<dd>{count(plan.calls_per_minute)} base</dd>
		<dt>Tokens per minute</dt>
		<dd>{count(plan.tokens_per_minute)} base</dd>
		<dt>Live streams</dt>
		<dd>{count(plan.streams)}</dd>
		<dt>Running machines</dt>
		<dd>{count(plan.computers)}</dd>
		<dt>Saved slots</dt>
		<dd>{count(plan.saved_slots)}</dd>
		<dt>Ceilings with paid bursts</dt>
		<dd>{PENDING_FROM_CORE}</dd>
		<dt>Machine starts</dt>
		<dd>{PENDING_FROM_CORE}</dd>
	</dl>
</section>

<section aria-labelledby="capacity-heading">
	<h2 id="capacity-heading">Capacity right now</h2>
	<div data-testid="capacity">
		{#if capacity.state === 'failure'}
			<div role="alert" class="panel alert">
				<p>
					<strong>The capacity check failed.</strong> The service didn't answer, so we can't say whether this model has
					room. Nothing was charged.
				</p>
				<p><a href={scenarioHref(scenario)}>Try again</a></p>
			</div>
		{:else}
			{@const supply = SUPPLY[capacity.supply]}
			<p role="status" class="panel">
				<span class="state {supply.tone}">{supply.label}</span>
				{#if capacity.supply === 'available'}
					The simulation has room for {model.name}.
				{:else if capacity.supply === 'none'}
					No supply has room for {model.name}. We never switch you to another model.
				{:else}
					{model.name} has no qualified supply, so requests are refused before any hold.
				{/if}
			</p>

			<h2 id="command-heading">Run a request</h2>
			<p>This command calls the <strong>simulation</strong>, not a model. The key is a public placeholder, not a secret.</p>
			<Scroll labelledby="command-heading"><pre class="command"><code data-testid="command">{data.command}</code></pre></Scroll>
			<button type="button" onclick={copy}>Copy command</button>
			<span role="status">{copied}</span>
			<p data-testid="expect">
				{#if capacity.supply === 'available'}
					Expect a request ID, the amount and your balance, and <code>gannet.receipt.url</code>. Open that URL or look
					the request up on <a href="/receipts">Receipts</a>.
				{:else if capacity.supply === 'none'}
					Expect a supply error. No hold is taken and nothing is charged.
				{:else}
					Expect a not-qualified error. No hold is taken and nothing is charged.
				{/if}
			</p>
		{/if}
	</div>
</section>

<section aria-labelledby="examples-heading">
	<h2 id="examples-heading">Every receipt state</h2>
	<p>Each command replays one of gannet-core's receipt examples. The reply carries the request, amount and balance.</p>
	{#each data.examples as e (e.request)}
		<h3 id="example-{e.request}">{STATUS[e.status]}: <a href="/receipts/{e.request}"><code>{e.request}</code></a></h3>
		<Scroll labelledby="example-{e.request}"
			><pre class="command"><code data-testid="example-{e.request}">{e.command}</code></pre></Scroll
		>
	{/each}
</section>

<section aria-labelledby="sim-heading">
	<h2 id="sim-heading">Simulation states</h2>
	<p>These links switch the simulated capacity behind this page.</p>
	<ul>
		{#each scenarios as s (s.id)}
			<li>
				<a href={scenarioHref(s.id)} aria-current={scenario === s.id ? 'true' : undefined}>{s.label}</a>
			</li>
		{/each}
	</ul>
	<p>
		The simulated API also accepts <code>Gannet-Simulate: no-capacity</code> or <code>failure</code> on any chat
		request.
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
	h3 {
		font-size: 1rem;
		margin: 1.25rem 0 0.5rem;
	}
</style>
