// Test build only: a second synthetic account whose request keys a URL path erases or easily mangles, including
// "." and "..", which gannet-core's example account also holds, and the literal names "dot" and "dot-dot", which
// are not those keys. Each history copies Rust's req-settled example, amounts included, under its own request,
// events and sequences. Not gannet-core data.
export const KEY_ACCOUNT = 'acct_keys';
export const KEY_SIM_KEY = 'gnt_sim_test_keys';
export const KEYS = ['.', '..', 'dot', 'dot-dot', '%2e', '%2E%2E', 'a/b', 'a+b', 'a&b'] as const;

export function keyHistories(settled: string): Record<string, string> {
	return Object.fromEntries(
		KEYS.map((request, i) => {
			const history = JSON.parse(settled).map((r: Record<string, unknown>, j: number) => ({
				...r,
				account: KEY_ACCOUNT,
				request,
				event: j === 0 ? request : `evt-keys-${i}-${j}`,
				sequence: 100 + 2 * i + j
			}));
			return [request, JSON.stringify(history, null, 2)];
		})
	);
}
