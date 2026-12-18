<script lang="ts">
	import Money from '#lib/Money.svelte';
	import Scroll from '#lib/Scroll.svelte';
	import Incompatible from '#lib/Incompatible.svelte';
	import {
		count,
		factor,
		FEATURE,
		MACHINE_SIZE,
		MODEL_STATUS,
		NOT_PUBLISHED,
		NOT_QUALIFIED,
		PENDING_FROM_CORE,
		tierKey
	} from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const pending = $derived([
		...(data.catalog.state === 'ok' && data.catalog.value.plans ? [] : ['Plans with ceilings, machine starts and features', 'Seat quotes']),
		...(data.catalog.state === 'ok' && data.catalog.value.burst ? [] : ['Paid burst price bands']),
		'Extra snapshot fee',
		'Standard workload estimate'
	]);
</script>

<svelte:head><title>Pricing · Gannet</title></svelte:head>

<h1>Models, prices and limits</h1>
<p>
	One monthly allowance pays for model tokens and managed machines. Your plan sets how fast you can go. The model
	sets the price per token. Capacity is checked separately before any work starts.
</p>
<p><a href="/start">Plan your first request</a></p>

{#if data.catalog.state !== 'ok'}
	<Incompatible what="price catalog" loaded={data.catalog} />
{:else}
	{@const { tiers, plans, burst, models, machines, price_version } = data.catalog.value}
	<p>Price version <code data-testid="price-version">{price_version}</code>.</p>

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
					<th scope="col">Machine starts / min, hour, day</th>
					<th scope="col">Supply</th>
				</tr>
			</thead>
			<tbody>
				{#if plans}
					{#each plans as plan (plan.id)}
						<tr data-plan={plan.id}>
							<th scope="row"><Money amount={plan.seat_price} /></th>
							<td><Money amount={plan.monthly_credit} /></td>
							<td>{count(plan.limits.calls_per_minute)}</td>
							<td>{count(plan.limits.tokens_per_minute)}</td>
							<td>{count(plan.limits.streams)}</td>
							<td>{count(plan.limits.computers)}</td>
							<td>{count(plan.limits.saved_slots)}</td>
							<td>{count(plan.limits.starts.per_minute)}, {count(plan.limits.starts.per_hour)}, {count(plan.limits.starts.per_day)}</td>
							<td><span class="state warn">{NOT_QUALIFIED}</span></td>
						</tr>
					{/each}
				{:else}
					{#each tiers as tier (tier.seat_price)}
						<tr data-plan={tierKey(tier)}>
							<th scope="row"><Money amount={tier.seat_price} /></th>
							<td><Money amount={tier.monthly_credit} /></td>
							<td>{count(tier.calls_per_minute)}</td>
							<td>{count(tier.tokens_per_minute)}</td>
							<td>{count(tier.streams)}</td>
							<td>{count(tier.computers)}</td>
							<td>{count(tier.saved_slots)}</td>
							<td>{PENDING_FROM_CORE}</td>
							<td><span class="state warn">{NOT_QUALIFIED}</span></td>
						</tr>
					{/each}
				{/if}
			</tbody>
		</table>
	</Scroll>

	{#if plans}
		<Scroll labelledby="ceilings-caption">
			<table>
				<caption id="ceilings-caption">Ceilings per seat with a funded wallet and paid bursts on, and what each plan includes</caption>
				<thead>
					<tr>
						<th scope="col">Seat price</th>
						<th scope="col">Calls / min</th>
						<th scope="col">Tokens / min</th>
						<th scope="col">Machine starts / min, hour, day</th>
						<th scope="col">Machine sizes</th>
						<th scope="col">Features</th>
					</tr>
				</thead>
				<tbody>
					{#each plans as plan (plan.id)}
						<tr data-ceilings={plan.id}>
							<th scope="row"><Money amount={plan.seat_price} /></th>
							<td>{count(plan.ceilings.calls_per_minute)}</td>
							<td>{count(plan.ceilings.tokens_per_minute)}</td>
							<td>{count(plan.ceilings.starts.per_minute)}, {count(plan.ceilings.starts.per_hour)}, {count(plan.ceilings.starts.per_day)}</td>
							<td>{plan.machine_sizes.map((s) => MACHINE_SIZE[s]).join(', ')}</td>
							<td>{plan.features.length ? plan.features.map((f) => FEATURE[f]).join(', ') : 'None beyond the base'}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</Scroll>
	{/if}

	{#if burst}
		<h2 id="bursts">Paid bursts</h2>
		<p data-testid="burst-default">
			Paid bursts are <strong>{burst.enabled_by_default ? 'on' : 'off'}</strong> by default. Above your plan's rate, a
			request is charged the model price times the multiplier for its band. Above the last band it waits.
		</p>
		<Scroll labelledby="bands-caption">
			<table data-testid="burst-bands">
				<caption id="bands-caption">Price bands by highest share of your base limit in the last 60 seconds</caption>
				<thead>
					<tr><th scope="col">Share of base limit up to</th><th scope="col">Price multiplier</th></tr>
				</thead>
				<tbody>
					{#each burst.bands as band (band.ratio_up_to)}
						<tr><th scope="row">{factor(band.ratio_up_to)}</th><td>{factor(band.price_multiplier)}</td></tr>
					{/each}
				</tbody>
			</table>
		</Scroll>
	{/if}

	<div class="panel" data-testid="pending-from-core">
		<p><strong>{PENDING_FROM_CORE}.</strong> These are approved but not in this catalog, so this page does not show numbers for them:</p>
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
{/if}
