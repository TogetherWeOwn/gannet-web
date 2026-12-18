<script lang="ts">
	import Scroll from '#lib/Scroll.svelte';
	import { count, MODEL_STATUS } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const { plans, models, burst, machines } = $derived(data.catalog);
	const planName = (id: string) => plans.find((p) => p.id === id)?.name ?? id;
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
				<th scope="col">Plan</th>
				<th scope="col">Monthly credit</th>
				<th scope="col">Calls / min</th>
				<th scope="col">Tokens / min</th>
				<th scope="col">Live streams</th>
				<th scope="col">Running machines</th>
				<th scope="col">Saved slots</th>
				<th scope="col">Availability</th>
			</tr>
		</thead>
		<tbody>
			{#each plans as plan (plan.id)}
				<tr data-plan={plan.id}>
					<th scope="row">{plan.name}</th>
					<td>{plan.monthly_credit.display} <small>({plan.bonus} bonus)</small></td>
					<td>{count(plan.limits.calls_per_minute)}</td>
					<td>{count(plan.limits.tokens_per_minute)}</td>
					<td>{count(plan.limits.streams)}</td>
					<td>{count(plan.limits.running_machines)}</td>
					<td>{count(plan.limits.saved_slots)}</td>
					<td>
						<span class="state {plan.supply.state === 'qualified' ? 'ok' : 'warn'}"
							>{plan.supply.state === 'qualified' ? 'On sale' : 'Not on sale'}</span
						>
						<br /><small>{plan.supply.note}</small>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
</Scroll>

<h2 id="unlocks">What each plan adds</h2>
<ul>
	{#each plans as plan (plan.id)}
		<li><strong>{plan.name}:</strong> {plan.unlocks.join('. ')}.</li>
	{/each}
</ul>
<p>Every plan includes documentation, receipts, billing help and incident reports.</p>

<h2 id="models">Models</h2>
<p>
	The same price applies to monthly credit and wallet credit. A 1,000-request standard workload is 4,000 new input
	tokens and 1,000 output tokens per request.
</p>
<Scroll labelledby="models-caption">
	<table>
		<caption id="models-caption">Price per million tokens</caption>
		<thead>
			<tr>
				<th scope="col">Model</th>
				<th scope="col">New input</th>
				<th scope="col">Output</th>
				<th scope="col">Cache read</th>
				<th scope="col">1,000 standard requests</th>
				<th scope="col">Status</th>
			</tr>
		</thead>
		<tbody>
			{#each models as model (model.id)}
				<tr data-model={model.id}>
					<th scope="row">{model.name}<br /><code>{model.id}</code></th>
					<td>{model.per_million_tokens.input.display}</td>
					<td>{model.per_million_tokens.output.display}</td>
					<td>{model.per_million_tokens.cache_read.display}</td>
					<td>{model.standard_workload.display}</td>
					<td>{MODEL_STATUS[model.status]}<br /><small>{model.status_note}</small></td>
				</tr>
			{/each}
		</tbody>
	</table>
</Scroll>

<h2 id="bursts">Paid bursts</h2>
<p>
	Paid bursts are <strong>{burst.default}</strong> by default. To go above your base rate you need {burst.requires
		.join(' and ')
		.toLowerCase()}. {burst.note}
</p>
<Scroll labelledby="bands-caption">
	<table>
		<caption id="bands-caption">Price bands above the base rate</caption>
		<thead>
			<tr>
				<th scope="col">Highest ratio to your base limit</th>
				<th scope="col">AI price</th>
				<th scope="col">Fee per extra machine start</th>
				<th scope="col">Meaning</th>
			</tr>
		</thead>
		<tbody>
			{#each burst.bands as band (band.ratio)}
				<tr>
					<th scope="row">{band.ratio}</th>
					<td>{band.ai_price ?? 'Blocked'}</td>
					<td>{band.extra_start_fee?.display ?? 'Blocked'}</td>
					<td>{band.note}</td>
				</tr>
			{/each}
		</tbody>
	</table>
</Scroll>

<Scroll labelledby="ceilings-caption">
	<table>
		<caption id="ceilings-caption">Absolute ceilings with a funded wallet and paid bursts on</caption>
		<thead>
			<tr>
				<th scope="col">Plan</th>
				<th scope="col">Calls / min</th>
				<th scope="col">Tokens / min</th>
				<th scope="col">Machine starts / min</th>
				<th scope="col">Per hour</th>
				<th scope="col">Per day</th>
			</tr>
		</thead>
		<tbody>
			{#each plans as plan (plan.id)}
				<tr>
					<th scope="row">{plan.name}</th>
					<td>{count(plan.ceilings.calls_per_minute)}</td>
					<td>{count(plan.ceilings.tokens_per_minute)}</td>
					<td>{count(plan.ceilings.starts.minute)}</td>
					<td>{count(plan.ceilings.starts.hour)}</td>
					<td>{count(plan.ceilings.starts.day)}</td>
				</tr>
			{/each}
		</tbody>
	</table>
</Scroll>

<h2 id="machines">Managed machines</h2>
<p>
	Machines draw from the same allowance, billed by the second from allocation to confirmed stop. Each extra named
	snapshot costs {data.catalog.extra_snapshot_per_day.display} per day from the wallet, even while stopped.
</p>
<Scroll labelledby="machines-caption">
	<table>
		<caption id="machines-caption">Machine sizes</caption>
		<thead>
			<tr>
				<th scope="col">Size</th>
				<th scope="col">CPU / RAM</th>
				<th scope="col">Per hour</th>
				<th scope="col">From plan</th>
			</tr>
		</thead>
		<tbody>
			{#each machines as machine (machine.size)}
				<tr>
					<th scope="row">{machine.name}</th>
					<td>{machine.cpu_ram}</td>
					<td>{machine.per_hour.display}</td>
					<td>{planName(machine.from_plan)}</td>
				</tr>
			{/each}
		</tbody>
	</table>
</Scroll>
