import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { t } from 'svelte-i18n';
import { waitLocale } from '#lib/i18n';
import Smoke from './__smoke.svelte';

describe('i18n', () => {
	it('renders a registered key through the reactive template binding', async () => {
		render(Smoke, { props: {} });
		await waitLocale();
		expect(await screen.findByText('Budgets')).toBeInTheDocument();
	});

	it('resolves the same keys programmatically', async () => {
		await waitLocale();
		// v4 exposes the formatter behind a store; get() it once the
		// locale has loaded.
		const translate = get(t);
		expect(translate('budgets.heading')).toBe('Budgets');
		expect(translate('savings.contributed_label', { values: { year: '2026' } })).toBe(
			'Contributed in 2026'
		);
		// Unknown keys degrade to a string instead of throwing.
		expect(() => translate('no.such.key')).not.toThrow();
	});
});
