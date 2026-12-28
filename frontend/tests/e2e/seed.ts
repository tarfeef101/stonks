// Idempotent E2E seed (delete-then-create). Runs in the Playwright image's
// Node (global-setup.ts) with `--network host`, so the dev-stack ports are
// reachable on localhost. Authenticates to the backend the same way the
// SPA does at the IdP boundary: a Keycloak resource-owner (password) grant
// for the dev test user — finance-spa has direct access grants enabled in
// the dev realm (deploy/keycloak/finance-realm.json), and dev-init.sh
// re-syncs that user's password on every boot, so the password below is
// guaranteed to match after Keycloak is up.
//
// The fixture is deliberately small and string-stable: the specs assert on
// these exact names and the canonical 2-decimal amounts below.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const KC_URL = process.env.FTRK_KC_URL ?? 'http://localhost:18081';
export const API_URL = process.env.FTRK_API_URL ?? 'http://localhost:18080/api';
export const OIDC_REALM = process.env.FTRK_OIDC_REALM ?? 'finance';
export const OIDC_CLIENT = process.env.FTRK_OIDC_CLIENT ?? 'finance-spa';
export const TEST_USER = process.env.FTRK_TEST_USER ?? 'test';
export const TEST_PASSWORD = process.env.FTRK_TEST_USER_PASSWORD ?? 'test1234';

export const CATEGORY_NAME = 'E2E Category';
export const ACCOUNT_NAME = 'E2E Checking';
export const BUDGET_NAME = 'E2E Budget';

// The two seeded transactions (both dated today, i.e. inside the current
// 'month' summary window — the DB default_period). EXPECTED is what the
// dashboard shows when filtered to the E2E account: deterministic
// regardless of any other data the test user carries.
export const EXPECTED = { spend: '50.00', income: '120.00', net: '70.00' } as const;
export const BUDGET_TARGET = 80;

export interface SeedIds {
	categoryId: string;
	accountId: string;
	budgetId: string;
}

/** The ids written by the last seed() run (`.auth/seed.json`). */
export function readSeed(): SeedIds {
	return JSON.parse(readFileSync(join(here, '..', '..', '.auth', 'seed.json'), 'utf8')) as SeedIds;
}

/** The password grant, retried: dev-init.sh re-syncs the test user's
 * password shortly AFTER Keycloak reports ready, so a grant racing that
 * sync fails with invalid_user. (The Makefile's readiness wait already
 * probes this endpoint, so normally the first attempt succeeds.) */
async function getToken(): Promise<string> {
	let last = '';
	for (let attempt = 1; attempt <= 10; attempt++) {
		const res = await fetch(`${KC_URL}/realms/${OIDC_REALM}/protocol/openid-connect/token`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				grant_type: 'password',
				client_id: OIDC_CLIENT,
				username: TEST_USER,
				password: TEST_PASSWORD
			})
		});
		if (res.ok) return ((await res.json()) as { access_token: string }).access_token;
		last = `${res.status} ${await res.text()}`;
		await new Promise((r) => setTimeout(r, 2000));
	}
	throw new Error(`Keycloak password grant failed after 10 attempts: ${last}`);
}

async function api(token: string, path: string, init?: RequestInit): Promise<unknown> {
	const res = await fetch(`${API_URL}${path}`, {
		...init,
		headers: {
			authorization: `Bearer ${token}`,
			'content-type': 'application/json',
			...(init?.headers ?? {})
		},
		body: init?.body !== undefined ? JSON.stringify(init.body) : undefined
	});
	if (!res.ok) {
		throw new Error(`API ${init?.method ?? 'GET'} ${path} → ${res.status} ${await res.text()}`);
	}
	if (res.status === 204) return undefined;
	return res.json();
}

interface Named {
	id: string;
	name: string;
}

/** Deletes any prior run's fixture rows, recreates them, and writes the
 * ids to `.auth/seed.json` (gitignored). */
export async function seed(): Promise<SeedIds> {
	const token = await getToken();

	// Complete the first-login gate the way the onboarding form would
	// (PATCH settings with the one-way onboarded flag; COALESCE keeps it
	// idempotent on re-runs). Without this, /auth/callback routes a fresh
	// login to /onboarding and every spec's post-login URL assertion
	// fails. The form's category seeding is skipped: the fixture below
	// owns its own category, and no spec depends on the defaults.
	await api(token, '/v1/settings', { method: 'PATCH', body: { onboarded: true } });

	// Delete-then-create, in FK order: the account delete cascades its
	// transactions, so by the time the category is dropped no row
	// references it (the FK is SET NULL, but this keeps the re-created
	// month totals exact).
	for (const a of (await api(token, '/v1/accounts')) as Named[]) {
		if (a.name === ACCOUNT_NAME) await api(token, `/v1/accounts/${a.id}`, { method: 'DELETE' });
	}
	for (const b of (await api(token, '/v1/budgets')) as Named[]) {
		if (b.name === BUDGET_NAME) await api(token, `/v1/budgets/${b.id}`, { method: 'DELETE' });
	}
	for (const c of (await api(token, '/v1/categories')) as Named[]) {
		if (c.name === CATEGORY_NAME) await api(token, `/v1/categories/${c.id}`, { method: 'DELETE' });
	}

	const category = (await api(token, '/v1/categories', {
		method: 'POST',
		body: { name: CATEGORY_NAME }
	})) as { id: string };
	const account = (await api(token, '/v1/accounts', {
		method: 'POST',
		body: { name: ACCOUNT_NAME, type: 'bank', currency: 'EUR' }
	})) as { id: string };
	const budget = (await api(token, '/v1/budgets', {
		method: 'POST',
		body: {
			name: BUDGET_NAME,
			period: 'month',
			active: true,
			targets: { [category.id]: BUDGET_TARGET }
		}
	})) as { id: string };

	// UTC today — mid-month this is unambiguously inside the current month
	// window the server computes (dev-stack clocks are UTC).
	const today = new Date().toISOString().slice(0, 10);
	await api(token, '/v1/transactions', {
		method: 'POST',
		body: {
			account_id: account.id,
			amount: `-${EXPECTED.spend}`,
			category_id: category.id,
			description: 'E2E spend',
			date_posted: today
		}
	});
	await api(token, '/v1/transactions', {
		method: 'POST',
		body: {
			account_id: account.id,
			amount: EXPECTED.income,
			description: 'E2E income',
			date_posted: today
		}
	});

	const ids: SeedIds = { categoryId: category.id, accountId: account.id, budgetId: budget.id };
	const dir = join(here, '..', '..', '.auth');
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'seed.json'), JSON.stringify(ids, null, 2) + '\n');
	return ids;
}
