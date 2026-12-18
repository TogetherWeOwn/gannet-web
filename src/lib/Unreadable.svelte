<script lang="ts">
	import type { Failure } from './server/ledger.ts';

	let { what, required, failures }: { what: string; required: number; failures: readonly Failure[] } = $props();
	const PROBLEM = {
		incompatible: "doesn't match the receipt contract",
		refused: 'was refused by gannet-core',
		mismatch: "isn't this account's whole history"
	} as const;
</script>

<div role="alert" class="panel alert" data-testid="incomplete">
	<p>
		<strong>{what} can't be shown.</strong>
		{failures.length} of {required} receipt histories for this account couldn't be read, so the newest amounts may be
		missing. Nothing here is shown as current until every history reads.
	</p>
	<ul>
		{#each failures as f (f.request)}
			<li><code>{f.request}</code> {PROBLEM[f.problem]} <small>({f.detail})</small></li>
		{/each}
	</ul>
</div>
