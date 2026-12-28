// Seeded dashboard: the signed-in spec (storageState from auth.setup.ts).
//
// Rendered-numbers contract: the dashboard binds the RAW API strings into
// the DOM (canonical 2-decimal), so the assertions below use the seed's
// literal values. The account filter is set to the seeded account, which
// makes the totals deterministic even if the test user carries other data
// from manual dev use — the seed only owns the E2E rows.
import { test, expect } from '@playwright/test';
import { ACCOUNT_NAME, BUDGET_TARGET, CATEGORY_NAME, EXPECTED } from './seed';

test('shows the seeded month summary for the E2E account', async ({ page }) => {
	await page.goto('/');
	// The KPI label renders only when signed in with a loaded summary.
	await expect(page.getByText('Spend', { exact: true })).toBeVisible();

	// Filter to the seeded account (the option appears once the account
	// picker's identity-keyed fetch resolves — it re-runs when the
	// persisted session restores, see the $effect in +page.svelte).
	await page.getByLabel('Account').selectOption({ label: ACCOUNT_NAME });

	// KPI card values: the raw totals, verbatim.
	const kpi = (label: string) =>
		page.getByText(label, { exact: true }).locator('xpath=following-sibling::p[1]');
	await expect(kpi('Spend')).toHaveText(EXPECTED.spend);
	await expect(kpi('Income')).toHaveText(EXPECTED.income);
	await expect(kpi('Net')).toHaveText(EXPECTED.net);

	// The budgeted category row renders "spend / target" across nested
	// spans, and Svelte drops the whitespace before the nested span, so
	// the row's normalized text is "E2E Category 50.00/ 80.00" — no
	// element holds a clean "spend / target" string. Match the row's
	// normalized text with a whitespace-tolerant regex instead.
	const esc = (s: string) => s.replace(/\./g, '\\.');
	const row = page.locator('li', { hasText: CATEGORY_NAME });
	await expect(row).toHaveText(
		new RegExp(`${esc(CATEGORY_NAME)}.*${esc(EXPECTED.spend)}.*${BUDGET_TARGET}\\.00`)
	);

	// The trailing 6-period net sparkline always renders (the backend
	// returns one trend point per window, zero-filled).
	await expect(
		page.getByRole('img', {
			name: 'Line chart of the net amount over the last six periods, oldest to newest.'
		})
	).toBeVisible();
});
