import { sveltekit } from '@sveltejs/kit/vite';
import { svelteTesting } from '@testing-library/svelte/vite';
import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-static';

// Unit + component tests (vitest 5.1.x, jsdom). The sveltekit() plugin
// embeds the Svelte compiler plugin (same runes-forced compilerOptions as
// vite.config.ts) and resolves $app/*, so components under test compile
// exactly as they do in the app. svelteTesting() wires
// @testing-library/svelte's component registry.
export default defineConfig({
	plugins: [
		sveltekit({
			adapter: adapter({
				fallback: 'index.html'
			}),
			compilerOptions: {
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			}
		}),
		svelteTesting()
	],
	test: {
		environment: 'jsdom',
		include: ['src/**/*.test.{ts,svelte}'],
		setupFiles: ['./vitest.setup.ts']
	}
});
