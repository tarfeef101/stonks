// Shared Keycloak login-page interaction. The e2e stack runs the REAL OIDC
// redirect flow (signinRedirect → /auth/callback), so the specs fill the
// actual login form on the IdP instead of minting tokens behind the app's
// back. The dev test user's password is re-synced by dev-init.sh on every
// Keycloak boot, so the env-var default is always valid once the stack is
// up.
import type { Page } from '@playwright/test';
import { TEST_PASSWORD, TEST_USER } from './seed';

export async function keycloakLogin(page: Page): Promise<void> {
	await page.locator('#username').fill(TEST_USER);
	await page.locator('#password').fill(TEST_PASSWORD);
	await page.locator('#kc-login').click();
}
