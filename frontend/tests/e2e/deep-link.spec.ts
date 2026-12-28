// Cold deep link: a brand-new, unauthenticated browser hits a sub-route
// directly. The static adapter's index.html fallback must serve the SPA
// (not the static server's 404), the app must hydrate on that route, and
// the signed-out state must render its fail-open prompt — proving the
// /savings/<id> route is reachable without a prior navigation through '/'.
import { test, expect } from '@playwright/test';
import { readSeed } from './seed';

test.use({ storageState: { cookies: [], origins: [] } });

test('cold deep link to /savings/<id> renders the app via the index.html fallback', async ({
	page
}) => {
	const { accountId } = readSeed();

	// The fallback response, not a 404 page.
	const res = await page.goto(`/savings/${accountId}`);
	expect(res?.status()).toBe(200);

	// The route hydrates signed out: its heading + fail-open prompt.
	await expect(page.getByRole('heading', { name: 'Appreciation', level: 1 })).toBeVisible();
	await expect(page.getByText('Sign in to view this account.')).toBeVisible();
});
