import { defineConfig, devices } from '@playwright/test';

// E2E config: the browser talks to the ALREADY-RUNNING dev stack — the
// Makefile's frontend-test-e2e target starts the compose subset
// (postgres, migrate, backend, keycloak, frontend) on the dev ports,
// waits for readiness, and tears it down afterwards. No webServer block:
// the services are docker containers, not app processes playwright
// would have to (re)start, and the stack is shared with normal dev.
export default defineConfig({
	testDir: 'tests/e2e',
	outputDir: 'test-results',
	// Seeds the test user's fixture data (delete-then-create, idempotent)
	// before any spec runs — see tests/e2e/seed.ts. Runs in the runner
	// process (no browser); the runner's cwd is frontend/.
	globalSetup: './tests/e2e/global-setup.ts',
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 2 : 1,
	workers: 1, // one browser: Keycloak + the seeded backend state are shared
	timeout: 30_000,
	expect: { timeout: 10_000 },
	use: {
		baseURL: 'http://localhost:18082',
		// The signed-in specs reuse auth.setup.ts's captured session
		// (storageState). The unauthenticated specs deliberately start
		// with an empty context and override storageState: undefined.
		storageState: '.auth/state.json',
		trace: 'retain-on-failure'
	},
	projects: [
		{
			name: 'setup',
			testMatch: /auth\.setup\.ts/
		},
		{
			name: 'chromium',
			use: { ...devices['Desktop Chrome'] },
			dependencies: ['setup']
		}
	]
});
