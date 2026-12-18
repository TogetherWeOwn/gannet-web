import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
	testDir: 'tests/e2e',
	testMatch: '**/*.e2e.ts',
	forbidOnly: !!process.env.CI,
	retries: 0,
	reporter: [['list'], ['json', { outputFile: 'playwright-report/results.json' }]],
	use: { baseURL: 'http://localhost:4173', trace: 'retain-on-failure' },
	webServer: { command: 'npm run preview', port: 4173, reuseExistingServer: !process.env.CI },
	projects: [
		{ name: 'desktop', use: { ...devices['Desktop Chrome'] } },
		{ name: 'mobile', use: { ...devices['Pixel 7'] } }
	]
});
