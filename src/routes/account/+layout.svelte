<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const KIND = { personal: 'personal', team: 'team' } as const;
	const ROLE = { owner: 'owner', member: 'member' } as const;

	// A tab left open re-asks the server when the person comes back to it, so ended access doesn't linger on screen.
	const recheck = () => invalidateAll();
	const onvisibility = () => document.visibilityState === 'visible' && recheck();
</script>

<svelte:window onfocus={recheck} onpageshow={(e) => e.persisted && recheck()} />
<svelte:document onvisibilitychange={onvisibility} />

<section class="panel context" aria-label="Account" data-testid="account-context">
	<p>
		Signed in as <strong data-testid="user">{data.user.name}</strong> in
		<strong data-testid="account">{data.account.name}</strong>
		({KIND[data.account.kind]}, {ROLE[data.role]}) <code>{data.account.id}</code>
	</p>
	<nav aria-label="Account">
		<a href="/account" aria-current={page.url.pathname === '/account' ? 'page' : undefined}>Overview</a>
		<a href="/account/computers" aria-current={page.url.pathname === '/account/computers' ? 'page' : undefined}>Computers</a>
		{#if data.role === 'owner'}
			<a href="/account/billing" aria-current={page.url.pathname === '/account/billing' ? 'page' : undefined}>Billing</a>
		{/if}
	</nav>
	<form method="POST" action="/account?/switch" class="switch">
		<label for="switch-account">Switch account</label>
		<select id="switch-account" name="account">
			{#each data.accounts as a (a.account.id)}
				<option value={a.account.id} selected={a.account.id === data.account.id}>
					{#if data.integrated}
						{a.account.id} · {a.account.name} ({ROLE[a.role]})
					{:else}
						{a.account.name} ({KIND[a.account.kind]}, {ROLE[a.role]}) · {a.account.id}
					{/if}
				</option>
			{/each}
		</select>
		<button type="submit">Switch</button>
	</form>
	<form method="POST" action="/account?/signout">
		<button type="submit" class="quiet">Sign out</button>
	</form>
</section>

{@render children()}

<style>
	.context {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem 1.5rem;
		align-items: center;
	}
	.context p {
		flex-basis: 100%;
		margin: 0;
	}
	.context nav {
		flex-wrap: wrap;
		display: flex;
		gap: 1rem;
	}
	.context nav a {
		display: inline-block;
		padding: 0.5rem 0.25rem;
	}
	.context nav a[aria-current='page'] {
		font-weight: 700;
	}
	.switch {
		min-width: 0;
		max-width: 100%;
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		align-items: center;
	}
	.switch select {
		min-width: 0;
		max-width: 100%;
	}
	.quiet {
		background: var(--paper);
		color: var(--accent);
	}
</style>
