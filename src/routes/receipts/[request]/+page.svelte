<script lang="ts">
	import Receipt from '#lib/Receipt.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<Receipt {data} integrated={data.integrated} />
