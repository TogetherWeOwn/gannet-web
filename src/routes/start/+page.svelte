<script lang="ts">
	import Money from '#lib/Money.svelte';
	import Scroll from '#lib/Scroll.svelte';
	import Incompatible from '#lib/Incompatible.svelte';
	import { usd } from '#lib/contract.ts';
	import { receiptHref } from '#lib/receipts.ts';
	import { count, factor, MODEL_STATUS, NOT_PUBLISHED, NOT_QUALIFIED, STATUS } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const { catalog, plan, quote, model, scenario, capacity } = $derived(data);
	const plans = $derived(catalog.plans ?? []);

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
	const scenarioHref = (id: string) => `?plan=${plan.id}&seats=${encodeURIComponent(data.seatsText)}&model=${model.id}${id === 'default' ? '' : `&sim=${id}`}`;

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
<p>
	Choose a plan, seats and a model to see gannet-core's quote, your limits and current capacity before you spend
	anything.
</p>

<form method="GET" class="panel choose">
	<div>
		<label for="plan">Plan</label>
		<select id="plan" name="plan" value={plan.id}>
			{#each plans as p (p.id)}
				<option value={p.id}>{usd(p.seat_price)} seat ({usd(p.monthly_credit)} credit)</option>
			{/each}
		</select>
	</div>
	<div>
		<label for="seats">Seats</label>
		<input
			id="seats"
			name="seats"
			value={data.seatsText}
			inputmode="numeric"
			autocomplete="off"
			aria-describedby={quote === null ? 'seats-error' : undefined}
			aria-invalid={quote === null ? 'true' : undefined}
		/>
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
	<h2 id="limits-heading">Quote for the {usd(plan.seat_price)} seat</h2>
	<p><span class="state warn">{NOT_QUALIFIED}</span> Supply for this plan is not qualified, so it is not on sale.</p>
	{#if quote === null}
		<p role="alert" class="panel alert" id="seats-error" data-testid="seats-error">
			Enter a whole number of seats from 1 to 9,007,199,254,740,991. Nothing was quoted.
		</p>
	{:else if quote.state !== 'ok'}
		<Incompatible what="quote" loaded={quote} />
	{:else}
		{@const q = quote.value}
		<dl class="facts" data-testid="limits">
			<dt>Seats</dt>
			<dd>{count(q.seats)}</dd>
			<dt>Price per month</dt>
			<dd><Money amount={q.price} /></dd>
			<dt>Monthly credit</dt>
			<dd><Money amount={q.monthly_credit} /></dd>
			<dt>Calls per minute</dt>
			<dd>{count(q.limits.calls_per_minute)} base</dd>
			<dt>Tokens per minute</dt>
			<dd>{count(q.limits.tokens_per_minute)} base</dd>
			<dt>Live streams</dt>
			<dd>{count(q.limits.streams)}</dd>
			<dt>Running machines</dt>
			<dd>{count(q.limits.computers)}</dd>
			<dt>Saved slots</dt>
			<dd>{count(q.limits.saved_slots)}</dd>
			<dt>Machine starts</dt>
			<dd>
				{count(q.limits.starts.per_minute)} per minute, {count(q.limits.starts.per_hour)} per hour,
				{count(q.limits.starts.per_day)} per day
			</dd>
		</dl>
		<p><small>Quoted by gannet-core for price version <code>{q.price_version}</code>. This page computes none of it.</small></p>
	{/if}
	<h3 id="ceilings-heading">Ceilings for one seat with paid bursts</h3>
	<dl class="facts" data-testid="ceilings">
		<dt>Calls per minute</dt>
		<dd>{count(plan.ceilings.calls_per_minute)}</dd>
		<dt>Tokens per minute</dt>
		<dd>{count(plan.ceilings.tokens_per_minute)}</dd>
		<dt>Machine starts</dt>
		<dd>
			{count(plan.ceilings.starts.per_minute)} per minute, {count(plan.ceilings.starts.per_hour)} per hour,
			{count(plan.ceilings.starts.per_day)} per day
		</dd>
	</dl>
</section>

{#if catalog.burst}
	<section aria-labelledby="burst-heading">
		<h2 id="burst-heading">Paid bursts</h2>
		<p data-testid="burst">
			Paid bursts are <strong>{catalog.burst.enabled_by_default ? 'on' : 'off'}</strong> by default. With them off, a
			request above your base rate waits. With them on, it costs the model price times
			{catalog.burst.bands.map((b) => factor(b.price_multiplier)).join(', ')} as your share of the base limit rises to
			{catalog.burst.bands.map((b) => factor(b.ratio_up_to)).join(', ')}. <a href="/#bursts">See the bands</a>.
		</p>
	</section>
{/if}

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

			{#if data.integrated}
				{#if capacity.supply === 'available' && model.id === 'deepseek-v4.1-flash-1214'}
					<p><a href="/account">Create a key and run this request</a> through the private gateway.</p>
				{:else if capacity.supply === 'none'}
					<p>Wait for supply to recover and <a href={scenarioHref('default')}>check capacity again</a>.</p>
				{:else}
					<p>
						The private command uses
						<a href="/start?model=deepseek-v4.1-flash-1214">DeepSeek V4.1 Flash 1214</a>.
						Check its price and capacity before continuing.
					</p>
				{/if}
			{:else}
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
		{/if}
	</div>
</section>

{#if !data.integrated}
	<section aria-labelledby="examples-heading">
		<h2 id="examples-heading">Every receipt state</h2>
		<p>Each command replays one of gannet-core's receipt examples. The reply carries the request, amount and balance.</p>
		{#each data.examples as e (e.request)}
			<h3 id="example-{e.request}">{STATUS[e.status]}: <a href={receiptHref(e.request)}><code>{e.request}</code></a></h3>
			<Scroll labelledby="example-{e.request}"
				><pre class="command"><code data-testid="example-{e.request}">{e.command}</code></pre></Scroll
			>
		{/each}
	</section>
{/if}

<section aria-labelledby="sim-heading">
	<h2 id="sim-heading">Simulation states</h2>
	<p>These links switch the simulated capacity or quote behind this page.</p>
	<ul>
		{#each scenarios as s (s.id)}
			<li>
				<a href={scenarioHref(s.id)} aria-current={scenario === s.id ? 'true' : undefined}>{s.label}</a>
			</li>
		{/each}
		<li><a href={scenarioHref('substitute-quote')}>Quote for another plan</a></li>
	</ul>
	{#if !data.integrated}
		<p>
			The simulated API also accepts <code>Gannet-Simulate: no-capacity</code> or <code>failure</code> on any chat
			request.
		</p>
	{/if}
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
