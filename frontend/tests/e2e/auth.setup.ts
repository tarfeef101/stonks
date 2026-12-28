// Signed-in state capture (the 'setup' project). Runs the app's REAL OIDC
// redirect flow once — click Sign in → Keycloak login page → /auth/callback
// exchange — and persists the resulting localStorage session as
// `.auth/state.json` (gitignored), which the signed-in specs load via the
// config's storageState. The unauthenticated specs deliberately override it
// with an empty state.
//
// The dev test user's password is re-synced by deploy/keycloak/dev-init.sh
// on every Keycloak boot, so the env-var default is always valid once the
// stack is up (the Makefile's readiness wait already verified the password
// grant succeeds before any spec runs).
import { test as setup, expect } from '@playwright/test';
import { keycloakLogin } from './login';

// A fresh browser regardless of any previously captured state — the
// capture is this project's OUTPUT, and reusing a stale session here would
// skip the whole point (exercises the redirect flow end to end).
setup.use({ storageState: { cookies: [], origins: [] } });

setup('authenticate the test user', async ({ page, context }) => {
	await page.goto('/');
	// Signed out: the dashboard shows its fail-open prompt + Sign in button.
	await expect(page.getByText('Sign in to see your summary.')).toBeVisible();
	// The signed-out header carries its own "Sign in" button too — scope to
	// the page's prompt (the one in <main>), which hands login the current
	// URL and is the one this flow wants to exercise.
	await page.getByRole('main').getByRole('button', { name: 'Sign in', exact: true }).click();

	// The real redirect: the browser now sits on the IdP's login page.
	await page.waitForURL(/localhost:18081\/realms\/finance/);
	await keycloakLogin(page);

	// The callback exchanges the code and lands back on the app root.
	await page.waitForURL('**/');
	await expect(page.getByText('Sign in to see your summary.')).toBeHidden();

	// The session must actually work against the seeded API data: the KPI
	// cards render only when the summary fetch succeeds with the new
	// access token. (Also fails fast on the token/audience contract.)
	await expect(page.getByText('Spend', { exact: true })).toBeVisible();

	await context.storageState({ path: '.auth/state.json' });
});
