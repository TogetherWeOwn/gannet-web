<script lang="ts">
	import Money from '#lib/Money.svelte';
	import Scroll from '#lib/Scroll.svelte';
	import { count, MACHINE_SIZE, MODEL_STATUS, NOT_PUBLISHED, NOT_QUALIFIED, PENDING_FROM_CORE, planId } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const { tiers, models, machines } = $derived(data.catalog);

	const pending = [
		'Absolute ceilings with paid bursts on',
		'Machine starts per minute, hour and day',
		'Paid burst price bands',
		'Extra snapshot fee',
		'Pooling across seats',
		'Standard workload estimate'
	];
</script>

<svelte:head><title>Pricing · Gannet</title></svelte:head>

<h1>Models, prices and limits</h1>
<p>
	One monthly allowance pays for model tokens and managed machines. Your plan sets how fast you can go. The model
	sets the price per token. Capacity is checked separately before any work starts.
</p>
<p><a href="/start">Plan your first request</a></p>

<h2 id="plans">Plans</h2>
<p>Prices are per seat per month. No plan is on sale until supply for it is qualified.</p>
<Scroll labelledby="plans-caption">
	<table>
		<caption id="plans-caption">Base limits per seat</caption>
		<thead>
			<tr>
				<th scope="col">Seat price</th>
				<th scope="col">Monthly credit</th>
				<th scope="col">Calls / min</th>
				<th scope="col">Tokens / min</th>
				<th scope="col">Live streams</th>
				<th scope="col">Running machines</th>
				<th scope="col">Saved slots</th>
				<th scope="col">Supply</th>
			</tr>
		</thead>
		<tbody>
			{#each tiers as tier (tier.seat_price)}
				<tr data-plan={planId(tier)}>
					<th scope="row"><Money amount={tier.seat_price} /></th>
					<td><Money amount={tier.monthly_credit} /></td>
					<td>{count(tier.calls_per_minute)}</td>
					<td>{count(tier.tokens_per_minute)}</td>
					<td>{count(tier.streams)}</td>
					<td>{count(tier.computers)}</td>
					<td>{count(tier.saved_slots)}</td>
					<td><span class="state warn">{NOT_QUALIFIED}</span></td>
				</tr>
			{/each}
		</tbody>
	</table>
</Scroll>

<div class="panel" data-testid="pending-from-core">
	<p><strong>{PENDING_FROM_CORE}.</strong> These are approved but not yet in the Rust catalog, so this page does not show numbers for them:</p>
	<ul>
		{#each pending as p (p)}<li>{p}</li>{/each}
	</ul>
</div>

<h2 id="models">Models</h2>
<p>The same price applies to monthly credit and wallet credit.</p>
<Scroll labelledby="models-caption">
	<table>
		<caption id="models-caption">Price per million tokens</caption>
		<thead>
			<tr>
				<th scope="col">Model</th>
				<th scope="col">New input</th>
				<th scope="col">Output</th>
				<th scope="col">Cache read</th>
				<th scope="col">Status</th>
				<th scope="col">Context and capability</th>
				<th scope="col">Supply</th>
			</tr>
		</thead>
		<tbody>
			{#each models as model (model.id)}
				<tr data-model={model.id}>
					<th scope="row">{model.name}<br /><code>{model.id}</code></th>
					<td><Money amount={model.input} /></td>
					<td><Money amount={model.output} /></td>
					<td><Money amount={model.cached} /></td>
					<td>{MODEL_STATUS[model.status]}</td>
					<td>{NOT_PUBLISHED}</td>
					<td><span class="state warn">{NOT_QUALIFIED}</span></td>
				</tr>
			{/each}
		</tbody>
	</table>
</Scroll>

<h2 id="machines">Managed machines</h2>
<p>Machines draw from the same allowance, billed by the second from allocation to confirmed stop.</p>
<Scroll labelledby="machines-caption">
	<table>
		<caption id="machines-caption">Machine sizes</caption>
		<thead>
			<tr>
				<th scope="col">Size</th>
				<th scope="col">Per hour</th>
				<th scope="col">CPU / RAM</th>
			</tr>
		</thead>
		<tbody>
			{#each machines as machine (machine.size)}
				<tr data-machine={machine.size}>
					<th scope="row">{MACHINE_SIZE[machine.size]}</th>
					<td><Money amount={machine.hourly} /></td>
					<td>{NOT_PUBLISHED}</td>
				</tr>
			{/each}
		</tbody>
	</table>
</Scroll>
