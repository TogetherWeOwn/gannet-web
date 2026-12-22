<script lang="ts">
	import Money from '#lib/Money.svelte';
	import RequestCommand from '#lib/RequestCommand.svelte';
	import Unreadable from '#lib/Unreadable.svelte';
	import { STATUS, time } from '#lib/format.ts';
	import { receiptHref } from '#lib/receipts.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head><title>Account · Gannet</title></svelte:head>

<h1>Overview</h1>

{#if data.integrated}
	<nav aria-label="On this page">
		<a href="#keys">Model API keys</a>
		{#if data.model && data.state === 'complete'}<a href="#run">Run a request</a>{/if}
		<a href="#receipts">Recent requests</a>
	</nav>
{/if}

{#if data.state === 'incomplete'}
	<Unreadable what="Your balance" required={data.required} failures={data.failures} />
{/if}

<h2>Balance</h2>
{#if data.state === 'incomplete'}
	<p data-testid="balance-unavailable">Unavailable until every receipt history reads.</p>
{:else if data.balance}
	<dl class="facts" class:summary={data.integrated} data-testid="balance">
		<dt>Spendable</dt>
		<dd><Money amount={data.balance.spendable} /></dd>
		{#if data.balance.disputed}
			<dt>Under review</dt>
			<dd><Money amount={data.balance.disputed} /> <a href="/account/billing">See Billing</a></dd>
		{/if}
		<dt>Held for requests in flight</dt>
		<dd><Money amount={data.balance.held} /></dd>
	</dl>
	{#if data.integrated && data.checkedAt}
		<p>
			<small>Checked <time datetime={new Date(data.checkedAt).toISOString()}>{time(data.checkedAt)}</time>.
			<a href="/account" data-sveltekit-reload>Refresh balance and receipts</a></small>
		</p>
	{/if}
{:else}
	<p data-testid="no-balance">No balance yet. This account has no usage.</p>
{/if}

{#if data.integrated}
	<section aria-labelledby="keys">
		<h2 id="keys">Model API keys</h2>
		<p>
			These keys can run models and read receipts for this account. They cannot start machines.
			Rotating or revoking a key prevents new requests. Work already in progress may still finish.
		</p>
		{#if form?.keyError}
			<p role="alert" class="panel alert">
				We couldn't confirm the key change. <a href="/account" data-sveltekit-reload>Check your keys</a> before trying again.
			</p>
		{:else if form?.issued && data.keys?.includes(form.issued.id)}
			<div class="panel secret">
				<strong>Save this key now.</strong> You can only see it once. Keep it out of logs and screenshots.
				<code data-testid="issued-token">{form.issued.token}</code>
				<a href="/account" data-sveltekit-reload>Hide key</a>
			</div>
		{/if}
		{#if data.keys}
			<ul data-testid="keys">
				{#each data.keys as key (key)}
					<li data-key={key}>
						<code>{key}</code>
						<div class="actions">
							{#each ['rotate', 'revoke'] as action}
								<form method="POST" action="/account?/{action}">
									<input type="hidden" name="account" value={data.account.id} />
									<input type="hidden" name="key" value={key} />
									<button type="submit" class:revoke={action === 'revoke'}>{action === 'rotate' ? 'Rotate' : 'Revoke'}</button>
								</form>
							{/each}
						</div>
					</li>
				{/each}
			</ul>
			<form method="POST" action="/account?/issue">
				<input type="hidden" name="account" value={data.account.id} />
				<button type="submit">Create models key</button>
			</form>
		{/if}
	</section>

	{#if data.model && data.command && data.requestId && data.state === 'complete'}
		{#key data.account.id}
			<RequestCommand model={data.model} command={data.command} requestId={data.requestId} />
		{/key}
	{:else}
		<p role="alert" class="panel alert">The command is unavailable. Check your account again before starting work.</p>
	{/if}
{/if}

<h2 id="receipts">{data.state === 'incomplete' ? 'Receipts that could be read (incomplete)' : 'Receipts'}</h2>
{#if data.receipts.length}
	<ul class:history={data.integrated} data-testid={data.state === 'incomplete' ? 'partial-receipts' : 'receipts'}>
		{#each data.receipts as r (r.event)}
			{#if data.integrated}
				<li>
					<a href={receiptHref(r.request)} data-sveltekit-preload-data="off"><code>{r.request}</code></a>
					<span>{STATUS[r.status]}</span>
					<span>{r.label} <Money amount={r.amount} /></span>
				</li>
			{:else}
				<li><code>{r.request}</code> {STATUS[r.status]}: {r.label} <Money amount={r.amount} /></li>
			{/if}
		{/each}
	</ul>
{:else if data.state === 'incomplete'}
	<p data-testid="no-readable-receipts">None of this account's receipts could be read.</p>
{:else}
	<p data-testid="no-receipts">No receipts yet.</p>
{/if}
{#if data.integrated}<p><a href="/receipts">Find a receipt by request ID</a></p>{/if}

<style>
	nav, section li, .history li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1rem;
	}
	.summary {
		background: var(--tint);
		font-variant-numeric: tabular-nums;
		border-radius: 6px;
		padding: 1rem;
	}
	.secret {
		border-color: var(--ok);
	}
	.secret code {
		display: block;
		padding: 0.75rem;
		margin: 0.75rem 0;
		background: var(--tint);
		user-select: all;
	}
	section ul, .history {
		list-style: none;
		padding: 0;
	}
	section li, .history li {
		justify-content: space-between;
		border-bottom: 1px solid var(--line);
		padding: 0.75rem 0;
	}
	.actions {
		display: flex;
		gap: 0.5rem;
	}
	.actions button {
		background: var(--paper);
		color: var(--accent);
	}
	.actions button.revoke {
		color: var(--bad);
		border-color: currentColor;
	}
</style>
