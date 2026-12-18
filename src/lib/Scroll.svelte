<script lang="ts">
	import type { Snippet } from 'svelte';

	let { labelledby, children }: { labelledby: string; children: Snippet } = $props();
</script>

<!-- A scrollable region must be focusable so keyboard users can scroll it (axe scrollable-region-focusable). -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="table-scroll" role="region" aria-labelledby={labelledby} tabindex="0">
	{@render children()}
</div>
