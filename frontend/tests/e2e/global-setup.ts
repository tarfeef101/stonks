// Playwright global setup: seed the test user's fixture data before any
// spec runs (idempotent delete-then-create — see seed.ts), then warm up the
// vite dev server's dep optimizer with a real browser load before the specs
// start. Runs in the runner process; the runner's cwd = frontend/.
import { chromium } from '@playwright/test';
import { seed } from './seed';

// The Makefile's readiness probes only prove the servers are UP. They cannot
// prove the VITE DEP OPTIMIZER has finished: the frontend container runs
// `npm ci` on every boot, which wipes the node_modules/.vite cache, and
// until the optimizer's first scan completes the dev server 504s the
// VERSIONED module URLs the browser actually requests
// (/node_modules/.vite/deps/svelte.js?v=…) — the bare file path 200s long
// before that, so a curl probe is a false signal. The page shell loads but
// never hydrates, and the first spec would time out on an empty DOM.
//
// Loading the page in a real browser and waiting for the signed-out prompt
// to render is the faithful readiness check. When the optimizer finishes,
// vite's HMR client triggers a full reload on its own; we additionally
// reload every 30s as insurance so a stuck/late scan still converges.
const BASE_URL = 'http://localhost:18082';
// en.json: summary.sign_in_prompt — the first thing a signed-out browser
// can render once the module graph loads.
const HYDRATION_SENTINEL = 'Sign in to see your summary.';
const HYDRATION_BUDGET_MS = 120_000;

async function waitForFrontendHydration(): Promise<void> {
	const browser = await chromium.launch();
	const page = await browser.newPage();
	try {
		await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
		const deadline = Date.now() + HYDRATION_BUDGET_MS;
		let i = 0;
		while (Date.now() < deadline) {
			if ((await page.getByText(HYDRATION_SENTINEL).count()) > 0) return;
			// Force a reload every 30s: if vite never signals a reload
			// itself, a fresh navigation re-requests the (by then) optimized
			// module URLs with the current version hashes.
			if (i > 0 && i % 60 === 0)
				await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
			i++;
			await page.waitForTimeout(500);
		}
	} finally {
		await browser.close();
	}
	throw new Error(
		`frontend did not hydrate within ${HYDRATION_BUDGET_MS / 1000}s (signed-out prompt ` +
			`never rendered at ${BASE_URL}) — the vite dep optimizer may be stuck; ` +
			`check the frontend container logs`
	);
}

export default async function globalSetup(): Promise<void> {
	await seed();
	await waitForFrontendHydration();
}
