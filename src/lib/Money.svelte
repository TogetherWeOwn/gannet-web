<script lang="ts">
	import { usd, type Amount } from './contract.ts';

	let { amount }: { amount: Amount } = $props();
</script>

<!-- `value` keeps Rust's exact 12-decimal string; the text only trims zeros and groups thousands. -->
<data value={amount}>{usd(amount)}</data>
