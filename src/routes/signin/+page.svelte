<script lang="ts">
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head><title>Sign in · Gannet</title></svelte:head>

<h1>Sign in</h1>

{#if data.ended}
	<div role="alert" class="panel alert" data-testid="ended">
		<p><strong>Your session has ended.</strong> Sign in again to continue.</p>
	</div>
{/if}

{#if data.integrated}
	<p>Use the private access ticket for your test account. You can create a model API key after signing in.</p>
	<form method="POST" action="/signin" class="panel signin">
		<label for="ticket">Access ticket</label>
		<input
			id="ticket"
			name="ticket"
			type="password"
			required
			autocomplete="off"
			aria-invalid={form?.unknown ? 'true' : undefined}
			aria-describedby={form?.unknown ? 'ticket-error' : undefined}
		/>
		<button type="submit">Sign in</button>
		{#if form?.unknown}<p id="ticket-error" role="alert">Access denied. Check your ticket or get a new one.</p>{/if}
	</form>
{:else if data.available}
	<p>
		<span class="state warn">Test build</span> Sign-in uses fictional users with no password. Real sign-in and recovery
		come from Gannet's identity service.
	</p>

	<form method="POST" action="/signin" class="panel signin">
		<label for="user">Fictional user ID</label>
		<input
			id="user"
			name="user"
			required
			autocomplete="off"
			spellcheck="false"
			value={form?.user ?? ''}
			aria-invalid={form?.unknown ? 'true' : undefined}
			aria-describedby={form?.unknown ? 'user-error' : undefined}
		/>
		<button type="submit">Sign in</button>
		{#if form?.unknown}<p id="user-error" role="alert">No user with that ID.</p>{/if}
	</form>

	<h2>Fictional users</h2>
	<ul>
		{#each data.listed as id (id)}
			<li><code>{id}</code></li>
		{/each}
	</ul>
{:else}
	<p data-testid="signin-unavailable">Sign-in arrives with Gannet's identity service. This preview has no accounts.</p>
{/if}

<style>
	.signin {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem 1rem;
		align-items: center;
	}
	.signin input {
		flex: 1 1 14rem;
		min-width: 0;
	}
	.signin p {
		flex-basis: 100%;
		margin: 0;
		color: var(--bad);
	}
</style>
