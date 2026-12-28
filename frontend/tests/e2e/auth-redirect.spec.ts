// Unauthenticated round trip: /budgets → Keycloak → back to /budgets.
//
// Covers the round-10 return-to stash end to end: the current URL is stashed
// in localStorage (ftrk-return-to) before the IdP redirect, the /auth/callback
// exchange reads it, and the user lands where they started — not on '/'.
//
// Deliberately starts with an EMPTY context, overriding the config's default
// signed-in storageState (the capture from auth.setup.ts).
import { test, expect } from '@playwright/test';
import { keycloakLogin } from './login';
import { BUDGET_NAME } from './seed';

test.use({ storageState: { cookies: [], origins: [] } });

test('unauthenticated /budgets bounces through Keycloak and returns to /budgets', async ({
	page
}) => {
	await page.goto('/budgets');
	// Signed out: fail-open prompt + Sign in button.
	await expect(page.getByText('Sign in to manage your budgets.')).toBeVisible();
	// The signed-out header carries its own "Sign in" button too — scope to
	// the page's prompt (the one in <main>).
	await page.getByRole('main').getByRole('button', { name: 'Sign in', exact: true }).click();

	// The real OIDC redirect: the browser now sits on the IdP's login page.
	await page.waitForURL(/localhost:18081\/realms\/finance/);
	await keycloakLogin(page);

	// The stashed return-to must land the user back on /budgets.
	await page.waitForURL('**/budgets');
	await expect(page.getByRole('heading', { name: 'Budgets' })).toBeVisible();
	// And the seeded budget is there (signed in, API session alive).
	await expect(page.getByRole('heading', { name: BUDGET_NAME, level: 2 })).toBeVisible();
});
