<script lang="ts">
	import { navigating, page } from '$app/state';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const nav = [
		{ href: '/', label: 'Pricing' },
		{ href: '/start', label: 'First request' },
		{ href: '/receipts', label: 'Receipts' },
		{ href: '/account', label: 'Account' }
	];
</script>

<a class="skip" href="#main">Skip to content</a>
<header>
	<nav aria-label="Main">
		<span class="brand">Gannet</span>
		<ul>
			{#each nav as item (item.href)}
				<li>
					<a href={item.href} aria-current={page.url.pathname === item.href ? 'page' : undefined}>{item.label}</a>
				</li>
			{/each}
		</ul>
	</nav>
	<p class="synthetic" data-testid="synthetic-banner">
		{#if data.integrated}
			<strong>Private gateway.</strong> The Rust ledger records each request against test credit.
			Suppliers and capacity are simulated. No live charges or sales.
		{:else}
			<strong>Simulation.</strong> Prices, limits, quotes and receipts are gannet-core's examples from
			<code>@gannet/contract {data.contract.version}</code> built at <code>{data.contract.commit.slice(0, 7)}</code>{#if !data.contract.reviewed}, an
				<strong>unreviewed candidate</strong>{#if data.contract.pullRequests.length}{' '}(gannet-core PRs {data.contract.pullRequests.map((n) => `#${n}`).join(' and ')}){/if}{/if}.
			Capacity and API replies are simulated. Nothing is on sale and no model is called.
		{/if}
	</p>
</header>
<main id="main" tabindex="-1" class:integrated={data.integrated}>
	{#if navigating.to}
		<p role="status" class="panel loading" data-testid="loading">Loading {navigating.to.url.pathname}…</p>
	{/if}
	{@render children()}
</main>

<style>
	:global {
		:root {
			--ink: #1a1d21;
			--muted: #4b5563;
			--line: #d4d8de;
			--accent: #0b5cad;
			--ok: #116329;
			--warn: #8a4b00;
			--bad: #a4161a;
			--paper: #ffffff;
			--tint: #f3f5f8;
			font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
			line-height: 1.5;
			color: var(--ink);
			background: var(--paper);
		}
		body {
			margin: 0;
		}
		main.integrated {
			overflow-wrap: anywhere;
		}
		a {
			color: var(--accent);
		}
		:focus-visible {
			outline: 3px solid var(--accent);
			outline-offset: 2px;
		}
		h1 {
			font-size: 1.75rem;
			line-height: 1.2;
		}
		h2 {
			margin-top: 2rem;
			font-size: 1.25rem;
		}
		code,
		pre {
			font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace;
			font-size: 0.9em;
		}
		.table-scroll {
			overflow-x: auto;
			border: 1px solid var(--line);
			border-radius: 6px;
		}
		table {
			border-collapse: collapse;
			width: 100%;
			font-variant-numeric: tabular-nums;
		}
		caption {
			text-align: left;
			padding: 0.5rem 0.75rem;
			font-weight: 600;
		}
		th,
		td {
			text-align: left;
			padding: 0.5rem 0.75rem;
			border-top: 1px solid var(--line);
			vertical-align: top;
		}
		thead th {
			background: var(--tint);
			white-space: nowrap;
		}
		.state {
			display: inline-block;
			padding: 0.1rem 0.5rem;
			border-radius: 999px;
			font-size: 0.85rem;
			font-weight: 600;
			border: 1px solid currentColor;
		}
		.state.ok {
			color: var(--ok);
		}
		.state.warn {
			color: var(--warn);
		}
		.state.bad {
			color: var(--bad);
		}
		.panel {
			border: 1px solid var(--line);
			border-radius: 6px;
			padding: 0.75rem 1rem;
			margin: 1rem 0;
		}
		.panel.alert {
			border-color: var(--bad);
			border-left-width: 6px;
		}
		dl.facts {
			display: grid;
			grid-template-columns: max-content 1fr;
			gap: 0.25rem 1rem;
			margin: 0;
		}
		dl.facts dt {
			font-weight: 600;
		}
		dl.facts dd {
			margin: 0;
		}
		@media (max-width: 32rem) {
			.integrated dl.facts {
				grid-template-columns: minmax(0, 1fr);
			}
			.integrated dl.facts dd {
				margin-bottom: 0.5rem;
			}
		}
		button,
		select,
		input {
			font: inherit;
			min-height: 44px;
			padding: 0.4rem 0.75rem;
			border-radius: 6px;
			border: 1px solid var(--muted);
		}
		button {
			background: var(--accent);
			color: #fff;
			border-color: var(--accent);
			cursor: pointer;
		}
	}
	.skip {
		position: absolute;
		left: -9999px;
	}
	.skip:focus {
		left: 1rem;
		top: 1rem;
		background: var(--paper);
		padding: 0.5rem;
		z-index: 1;
	}
	header {
		border-bottom: 1px solid var(--line);
		padding: 0 1rem;
	}
	nav {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1.5rem;
		max-width: 64rem;
		margin: 0 auto;
		padding: 0.75rem 0;
	}
	.brand {
		font-weight: 700;
	}
	nav ul {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 1rem;
		list-style: none;
		margin: 0;
		padding: 0;
	}
	nav a {
		display: inline-block;
		padding: 0.5rem 0.25rem;
	}
	nav a[aria-current='page'] {
		font-weight: 700;
		text-decoration-thickness: 3px;
	}
	.synthetic {
		max-width: 64rem;
		margin: 0 auto 0.75rem;
		padding: 0.5rem 0.75rem;
		background: #fff4d6;
		border: 1px solid #b07d00;
		border-radius: 6px;
	}
	main {
		max-width: 64rem;
		margin: 0 auto;
		padding: 0 1rem 3rem;
	}
	.loading {
		background: var(--tint);
	}
	main:focus {
		outline: none;
	}
</style>
