import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/svelte';
import { afterEach } from 'vitest';
// Side-effect import: registers the 'en' locale and starts svelte-i18n's
// init() for the whole run. Tests that assert on translated text must
// `await waitLocale()` first (the locale load is async).
import '#lib/i18n';

afterEach(() => {
	cleanup();
});
