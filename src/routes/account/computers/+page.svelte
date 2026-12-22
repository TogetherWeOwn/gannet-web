<script lang="ts">
	import Money from '#lib/Money.svelte';
	import { sameAmount } from '#lib/computer-fee.ts';
	import { MACHINE_SIZE, STATUS } from '#lib/format.ts';
	import { usd, type Amount } from '#lib/contract.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const view = $derived(data.view?.limited ? null : data.view);
	const limited = $derived(data.view?.limited ? data.view : null);
	// Core sent only a page of the jobs that can still be stopped.
	const page = $derived(limited?.limited === 'jobs' ? limited : null);
	const jobs = $derived(page?.runs ?? limited?.runs.map(run => ({ ...run, state: 'running' as const })) ?? []);
	const available = $derived(view && !view.blocked && view.active < view.limit);
	const next = $derived(available ? view?.next_fee : null);
	const date = (seconds: number) => new Date(seconds * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
	const job = { running: 'Running', pending: 'Awaiting confirmation', kept: 'Stopped and kept', refused: 'Refused', removed: 'Removed' };
	const zero = '0.000000000000';
</script>

<svelte:head><title>Managed computers · Gannet</title></svelte:head>

<h1>Managed computers</h1>
{#if form?.message}<p role="alert" class="panel alert">{form.message}</p>{/if}
{#if limited}
	<p>Last checked {date(limited.as_of)}. <a href="/account/computers" data-sveltekit-reload>Refresh status</a></p>
	<p class="panel alert" role="status">
		{#if page}
			This account's history is too long to show here, so balances, fees, snapshots and finished jobs are hidden.
			You can still stop a job that Core reports as running.
		{:else}
			Some records in this account's history could not be verified, so balances, fees,
			snapshots and other jobs are hidden. You can still stop a job that Core reports as running.
		{/if}
	</p>
	<h2>{page ? 'Open jobs' : 'Running jobs'}</h2>
	{#each jobs as run}
		<section class="panel" aria-label={'Job ' + run.id}>
			<h3>{MACHINE_SIZE[run.size]} · {job[run.state]}</h3>
			<p>Request <code>{run.id}</code></p>
			{#if run.start !== null}<p>Allocated {date(run.start)}.</p>{/if}
			{#if run.state === 'running'}
				<p>Stop requested at expiry, {date(run.expires)}.</p>
				{@render action('stop', 'Stop', run.id)}
			{/if}
		</section>
	{:else}
		<p>Core reports no {page ? 'more open' : 'running'} jobs.</p>
	{/each}
	{#if page?.next}<a href={'/account/computers?after=' + page.next} data-sveltekit-reload>More jobs</a>{/if}
{:else if !view}
	<p class="panel" role="status">
		{#if data.state === 'unavailable'}
			No isolated computer service is connected for this account.
		{:else}
			We could not verify the computer status for this account. Check your access or contact support before starting another job.
		{/if}
	</p>
	<a href="/account/computers" data-sveltekit-reload>Check again</a>
{:else}
	{#if data.fixture}<p class="state warn">Browser test fixture · saved replies only</p>{/if}
	<p>Last checked {date(view.as_of)}. <a href="/account/computers" data-sveltekit-reload>Refresh status</a></p>
	{#if view.blocked}
		<div class="panel alert" role="alert">
			<strong>New starts are paused.</strong> Core needs to verify supplier records or account isolation.
			Pending jobs keep their slots and reserved funds. Refresh for updates or give support the request ID.
		</div>
	{/if}
	<h2>Shared AI and computer credit</h2>
	<dl class="facts" data-testid="computer-balance">
		<dt>Spendable</dt><dd><Money amount={view.balance.spendable} /></dd>
		{#if view.balance.disputed}
			<dt>Under review</dt><dd><Money amount={view.balance.disputed} /> <a href="/account/billing">See Billing</a></dd>
		{/if}
		<dt>Held</dt><dd><Money amount={view.balance.held} /></dd>
		{#if view.balance.monthly && view.balance.wallet}
			<dt>Monthly credit</dt><dd><Money amount={view.balance.monthly} /></dd>
			<dt>Wallet</dt><dd><Money amount={view.balance.wallet} /></dd>
		{/if}
	</dl>
	<h2>Start a computer</h2>
	<p><strong>{view.active} of {view.limit} slots in use.</strong> Included starts per rolling minute, hour and day
		are {view.starts.per_minute}, {view.starts.per_hour} and {view.starts.per_day}.</p>
	<p>Runtime is billed per second from allocation until confirmed stop. At the time limit we request a stop.
		Extra starts require a paid burst allowance and come from your wallet.</p>
	{#if next}
		<form method="POST" class="panel">
			<label>Size and hourly rate
				<select name="size">
					{#each view.sizes as price}
						<option value={price.size} selected={price.size === 'default'}>{MACHINE_SIZE[price.size]} · {usd(price.hourly)} / hour</option>
					{/each}
				</select>
			</label>
			{@render start('create', 'Start', next)}
		</form>
	{:else if !view.blocked}
		<p role="status">
			{view.active >= view.limit ? 'Stop a running job to free a slot.' : 'No new allocation is available.'}
			{#if view.retry_at !== null}Check again at {date(view.retry_at)}.{/if}
		</p>
	{/if}

	<h2>Jobs and receipts</h2>
	{#each view.runs as run}
		<section class="panel" aria-label={'Job ' + run.id}>
			<h3>{MACHINE_SIZE[run.size]} · {job[run.state]}</h3>
			<p>Request <code>{run.id}</code></p>
			{#if run.start !== null}<p>Allocated {date(run.start)}.</p>{/if}
			{#if run.stop !== null && run.start !== null}
				<p>Confirmed stop {date(run.stop)} · {run.stop - run.start} seconds.</p>
			{:else if run.state === 'running'}
				<p>Stop requested at expiry, {date(run.expires)}.</p>
			{/if}
			<p>
				{#each view.sizes.filter(price => price.size === run.size) as price}
					<Money amount={price.hourly} /> per hour ·
				{/each}
				Start fee <Money amount={run.fee} />. {#if run.state === 'pending'}Final cost is pending.{/if}
			</p>
			{@render history(run.receipts)}
			{#if run.state === 'running'}
				{@render action('stop', 'Stop', run.id)}
				{#if next && view.sizes.some(price => price.size === run.size)}
					<form method="POST">{@render start('fork', 'Fork', next, run.id)}</form>
				{/if}
			{:else if run.state === 'kept'}
				<p>Kept for up to one day after stopping. Recovery of this same machine uses no new start.</p>
				{#if available && view.sizes.some(price => price.size === run.size)}
					<form method="POST">{@render start('resume', 'Resume kept machine', zero, run.id)}</form>
				{/if}
				{@render action('remove', 'Remove computer', run.id)}
			{/if}
			{#if !view.blocked && (run.state === 'running' || run.state === 'kept') && view.saved_slots > 0}
				<form method="POST">
					{@render fields('snapshot', run.id, view.snapshot_fee)}
					<label>Snapshot name
						<input required name="name" maxlength="64" pattern="[a-zA-Z0-9_\-]+" placeholder="build_1" />
					</label>
					<span>Letters, digits, hyphens and underscores only. Paid storage continues while stopped. You can export metadata or delete the snapshot below.</span>
					<button>{sameAmount(view.snapshot_fee, zero) ? 'Save included snapshot' : 'Save one day for ' + usd(view.snapshot_fee) + ' from wallet'}</button>
				</form>
			{/if}
		</section>
	{:else}
		<p>No computer requests yet.</p>
	{/each}

	<h2>Named snapshots</h2>
	{#if view.saved_slots > 0}
		<p>{view.saved_slots} included. An extra day costs <Money amount={view.extra_day} /> from your wallet, even while stopped.
			Choose each extra day explicitly. You can delete snapshots or export their metadata. The simulation has no guest files.</p>
	{:else}
		<p>This plan has no named snapshots.</p>
	{/if}
	{#each view.snapshots as snapshot}
		<section class="panel" aria-label={'Snapshot ' + snapshot.name}>
			<h3>{snapshot.name} · {MACHINE_SIZE[snapshot.size]}</h3>
			<p><code>{snapshot.id}</code> · {snapshot.paid ? 'Paid until ' + date(snapshot.expires) : 'Included'}</p>
			{#each view.sizes.filter(price => price.size === snapshot.size) as price}
				<p>New machine <Money amount={price.hourly} /> per hour.</p>
			{/each}
			<a href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(snapshot))} download={snapshot.name + '.json'}>Export metadata</a>
			{@render action('delete_snapshot', 'Delete snapshot', snapshot.id)}
			{#if snapshot.paid && !view.blocked && view.saved_slots > 0 && snapshot.expires <= view.as_of + 86400}
				{@render action('renew', 'Add one day for ' + usd(view.extra_day) + ' from wallet', snapshot.id, view.extra_day)}
			{/if}
			{#if next && view.sizes.some(price => price.size === snapshot.size)}
				<form method="POST">{@render start('resume', 'Start from snapshot', next, snapshot.id)}</form>
			{/if}
		</section>
	{/each}
	{#each view.storage as line}
		<p>Storage for <code>{line.snapshot}</code> · <Money amount={line.fee} /> · request <code>{line.id}</code></p>
		{@render history(line.receipts)}
	{/each}
{/if}

{#snippet fields(op: string, source?: string, fee?: Amount)}
	<input type="hidden" name="request" value={data.request} />
	<input type="hidden" name="intent" value={data.intent} />
	<input type="hidden" name="op" value={op} />
	{#if source}<input type="hidden" name="source" value={source} />{/if}
	{#if fee}<input type="hidden" name="max_fee" value={fee} />{/if}
{/snippet}

{#snippet action(op: string, label: string, source: string, fee?: Amount)}
	<form method="POST">{@render fields(op, source, fee)}<button>{label}</button></form>
{/snippet}

{#snippet start(op: string, label: string, fee: Amount, source?: string)}
	{@render fields(op, source, fee)}
	<label>Maximum seconds <input name="seconds" type="number" min="1" max="604800" step="1" value="3600" required /></label>
	<button>{label} · start fee {usd(fee)}</button>
{/snippet}

{#snippet history(receipts: NonNullable<typeof view>['runs'][number]['receipts'])}
	<ul>
		{#each receipts as receipt}
			<li>{STATUS[receipt.status]} · {receipt.label} <Money amount={receipt.amount} /> ·
				<code>{receipt.event}</code> (#{receipt.sequence})</li>
		{/each}
	</ul>
{/snippet}

<style>
	h3 { margin-top: 0; }
	code, dd { overflow-wrap: anywhere; }
	form { display: flex; flex-wrap: wrap; align-items: end; gap: .75rem; margin-block: .75rem; }
	label { display: grid; gap: .25rem; min-width: 0; }
	input, select, button { box-sizing: border-box; max-width: 100%; min-width: 0; }
	ul { padding-left: 1.25rem; }
	@media (max-width: 30rem) {
		dl.facts { grid-template-columns: minmax(0, 1fr); gap: 0; }
		dd { margin-bottom: .5rem; }
	}
</style>
