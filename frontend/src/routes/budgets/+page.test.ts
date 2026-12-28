import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/svelte';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { waitLocale } from '#lib/i18n';
import { ApiError } from '#lib/api/client';
import Page from './+page.svelte';

// The auth client is mocked before the page imports it: a hand-rolled
// writable (the real module drags oidc-client into jsdom) plus a login
// spy. $app/state is mocked to the budgets URL so the sign-in button
// hands login('/budgets').
const auth = vi.hoisted(() => {
	function writable(initial: unknown) {
		let value = initial;
		const subs = new Set<(v: unknown) => void>();
		return {
			subscribe(fn: (v: unknown) => void) {
				subs.add(fn);
				fn(value);
				return () => {
					subs.delete(fn);
				};
			},
			set(v: unknown) {
				value = v;
				subs.forEach((fn) => fn(v));
			}
		};
	}
	return {
		login: vi.fn(),
		user: writable(null)
	};
});

const pageState = vi.hoisted(() => ({
	page: {
		url: new URL('http://localhost/budgets'),
		params: {}
	}
}));

const api = vi.hoisted(() => ({
	listBudgets: vi.fn(),
	createBudget: vi.fn(),
	updateBudget: vi.fn(),
	deleteBudget: vi.fn(),
	listCategories: vi.fn(),
	getSummary: vi.fn()
}));

vi.mock('#lib/auth/client', () => ({
	user: auth.user,
	login: auth.login
}));
vi.mock('$app/state', () => pageState);
vi.mock('#lib/api/budgets', () => ({
	listBudgets: api.listBudgets,
	createBudget: api.createBudget,
	updateBudget: api.updateBudget,
	deleteBudget: api.deleteBudget
}));
vi.mock('#lib/api/categories', () => ({
	listCategories: api.listCategories
}));
vi.mock('#lib/api/summary', () => ({
	getSummary: api.getSummary
}));

const signedIn = {
	access_token: 'test-token',
	id_token: 'test-id-token',
	profile: { sub: 'sub-1' }
};

const category = (id: string, name: string, active = true) => ({
	id,
	name,
	parent_id: null,
	active,
	sort_order: 0
});

const budget = (
	id: string,
	name: string,
	period: 'month' | 'quarter' | 'year',
	active: boolean,
	targets: Record<string, number>
) => ({ id, name, period, active, targets });

const group = (categoryId: string, categoryName: string, spend: string, target: string | null) => ({
	category_id: categoryId,
	category_name: categoryName,
	spend,
	income: '0.00',
	net: spend,
	target
});

const trendGroup = (categoryId: string, categoryName: string, spend: string) => ({
	category_id: categoryId,
	category_name: categoryName,
	spend,
	income: '0.00',
	net: spend
});

const window = (from: string, to: string, spend: string, groups: unknown[]) => ({
	from,
	to,
	spend,
	income: '0.00',
	net: spend,
	groups
});

// Three budgets across two periods (the summary is deduped per period)
// and one inactive category that must not take a target input.
const CATEGORIES = [
	category('cat-g', 'Groceries'),
	category('cat-d', 'Dining'),
	category('cat-t', 'Travel'),
	category('cat-x', 'Gone', false)
];

const BUDGETS = [
	budget('b-1', 'Food', 'month', true, { 'cat-g': 500, 'cat-d': 300 }),
	budget('b-2', 'Travel', 'quarter', true, { 'cat-t': 2000 }),
	budget('b-3', 'Misc', 'month', false, { 'cat-t': 5000 })
];

const monthSummary = () => ({
	period: 'month',
	from: '2026-11-01',
	to: '2026-11-30',
	groups: [group('cat-g', 'Groceries', '432.10', '500'), group('cat-d', 'Dining', '350.75', '300')],
	totals: { spend: '782.85', income: '0.00', net: '782.85' },
	trend: [
		window('2026-09-01', '2026-09-30', '410.00', [trendGroup('cat-g', 'Groceries', '410.00')]),
		window('2026-10-01', '2026-10-31', '455.25', [trendGroup('cat-g', 'Groceries', '455.25')])
	]
});

const quarterSummary = () => ({
	period: 'quarter',
	from: '2026-10-01',
	to: '2026-12-31',
	groups: [group('cat-t', 'Travel', '1200.00', '2000')],
	totals: { spend: '1200.00', income: '0.00', net: '1200.00' },
	trend: [window('2026-01-01', '2026-03-31', '1500.00', [trendGroup('cat-t', 'Travel', '1500.00')])]
});

const yearSummary = () => ({
	period: 'year',
	from: '2026-01-01',
	to: '2026-12-31',
	groups: [group('cat-g', 'Groceries', '700.00', '1200')],
	totals: { spend: '700.00', income: '0.00', net: '700.00' },
	trend: [
		window('2025-01-01', '2025-12-31', '900.00', [trendGroup('cat-g', 'Groceries', '900.00')])
	]
});

let user: UserEvent;

beforeEach(() => {
	vi.clearAllMocks();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	auth.user.set(null);
	user = userEvent.setup();
	api.listBudgets.mockResolvedValue(BUDGETS);
	api.listCategories.mockResolvedValue(CATEGORIES);
	api.createBudget.mockImplementation((input: { name: string }) =>
		Promise.resolve(budget('b-new', input.name, 'year', true, { 'cat-g': 1200 }))
	);
	api.updateBudget.mockImplementation((id: string, patch: Record<string, unknown>) => {
		const b = BUDGETS.find((x) => x.id === id)!;
		return Promise.resolve({ ...b, ...patch });
	});
	api.deleteBudget.mockResolvedValue(undefined);
	api.getSummary.mockImplementation((period: string) =>
		Promise.resolve(
			period === 'quarter' ? quarterSummary() : period === 'year' ? yearSummary() : monthSummary()
		)
	);
});

/** The div.rounded-lg card whose heading has the given name. */
const card = (name: string) =>
	within(screen.getByRole('heading', { name: name }).closest('.rounded-lg') as HTMLElement);

/** The adherence/history value splits across a text node and nested spans
 * ("432.10" + "(14%)" + " / 500"), so match the normalized full text. */
const byFullText = (scope: ReturnType<typeof within>, expected: string) =>
	scope.getByText(
		(_: string, el: Element | null) =>
			(el?.textContent ?? '').replace(/\s+/g, ' ').trim() === expected
	);

describe('budgets page', () => {
	it('gates the signed-out visitor behind the sign-in prompt', async () => {
		render(Page);
		await waitLocale();
		const prompt = await screen.findByText(/Sign in to manage your budgets\./);
		expect(prompt.textContent).toContain('Sign in to manage your budgets.');
		expect(api.listBudgets).not.toHaveBeenCalled();
		await user.click(screen.getByRole('button', { name: 'Sign in' }));
		expect(auth.login).toHaveBeenCalledWith('/budgets');
	});

	it('renders the seeded budgets verbatim with adherence and history', async () => {
		auth.user.set(signedIn);
		render(Page);
		await waitLocale();
		expect(screen.getByRole('heading', { level: 1, name: 'Budgets' })).toBeInTheDocument();
		expect(
			screen.getByText(
				'Set per-category targets and track your spending against them for the current period and the last six windows.'
			)
		).toBeInTheDocument();

		// The heading only renders once budgets + categories + summaries
		// have all resolved; the sync queries below gate on it.
		await screen.findByRole('heading', { name: 'Food' });

		// New-budget form: one target input per ACTIVE category only.
		expect(screen.getByText('New budget')).toBeInTheDocument();
		expect(screen.getByPlaceholderText('e.g. Groceries in November')).toBeInTheDocument();
		expect(screen.getAllByPlaceholderText('no target')).toHaveLength(3);
		const select = screen.getByRole('combobox') as HTMLSelectElement;
		expect(Array.from(select.options).map((o) => o.value)).toEqual(['month', 'quarter', 'year']);
		expect(screen.getByRole('button', { name: 'Create budget' })).toBeInTheDocument();

		// Food (month, active): targets, current window, adherence.
		const food = card('Food');
		expect(food.getByText('Month', { selector: 'span' })).toBeInTheDocument();
		expect(food.getByText('Groceries: 500, Dining: 300')).toBeInTheDocument();
		expect(food.getByText('For November 2026')).toBeInTheDocument();
		expect(byFullText(food, '432.10 (14%) / 500')).toBeInTheDocument();
		expect(byFullText(food, '350.75 (17%) / 300')).toBeInTheDocument();
		expect(food.getByText('Under target')).toBeInTheDocument();
		expect(food.getByText('Over target')).toBeInTheDocument();
		// History table: oldest first; the Dining column has no spend.
		expect(food.getByRole('columnheader', { name: 'Groceries' })).toBeInTheDocument();
		expect(food.getByRole('columnheader', { name: 'Dining' })).toBeInTheDocument();
		const rows = food.getAllByRole('row').slice(1);
		expect(rows).toHaveLength(2);
		expect(within(rows[0]).getByText('September 2026')).toBeInTheDocument();
		expect(byFullText(within(rows[0]), '410.00 (18%)')).toBeInTheDocument();
		expect(within(rows[0]).getByText('No transactions')).toBeInTheDocument();
		expect(within(rows[1]).getByText('October 2026')).toBeInTheDocument();
		expect(byFullText(within(rows[1]), '455.25 (9%)')).toBeInTheDocument();

		// Travel (quarter, active).
		const travel = card('Travel');
		expect(travel.getByText('Quarter', { selector: 'span' })).toBeInTheDocument();
		expect(travel.getByText('Travel: 2000')).toBeInTheDocument();
		expect(travel.getByText('For Q4 2026')).toBeInTheDocument();
		expect(byFullText(travel, '1200.00 (40%) / 2000')).toBeInTheDocument();
		expect(travel.getByText('Under target')).toBeInTheDocument();
		const travelRows = travel.getAllByRole('row').slice(1);
		expect(travelRows).toHaveLength(1);
		expect(within(travelRows[0]).getByText('Q1 2026')).toBeInTheDocument();
		expect(byFullText(within(travelRows[0]), '1500.00 (25%)')).toBeInTheDocument();

		// Misc (month, inactive): no spend in its target category.
		const misc = card('Misc');
		expect(misc.getByText('Travel: 5000')).toBeInTheDocument();
		expect(misc.getByText('For November 2026')).toBeInTheDocument();
		expect(byFullText(misc, 'No transactions / 5000')).toBeInTheDocument();
		const miscRows = misc.getAllByRole('row').slice(1);
		expect(miscRows).toHaveLength(2);
		expect(misc.getAllByText('No transactions').length).toBeGreaterThanOrEqual(2);

		// One summary per DISTINCT period, with the 6-window trend.
		expect(api.listBudgets).toHaveBeenCalledTimes(1);
		expect(api.getSummary).toHaveBeenCalledTimes(2);
		expect(api.getSummary).toHaveBeenCalledWith('month', undefined, 6);
		expect(api.getSummary).toHaveBeenCalledWith('quarter', undefined, 6);
	});

	it('creates a budget and shows it in the refetched list', async () => {
		auth.user.set(signedIn);
		api.listBudgets
			.mockResolvedValueOnce(BUDGETS)
			.mockResolvedValueOnce([
				...BUDGETS,
				budget('b-new', 'Utilities', 'year', true, { 'cat-g': 1200 })
			]);
		render(Page);
		await waitLocale();
		await screen.findByRole('heading', { name: 'Food' });
		await user.type(screen.getByPlaceholderText('e.g. Groceries in November'), 'Utilities');
		await user.selectOptions(screen.getByRole('combobox'), 'year');
		await user.type(screen.getAllByPlaceholderText('no target')[0], '1200.00');
		await user.click(screen.getByRole('button', { name: 'Create budget' }));
		expect(api.createBudget).toHaveBeenCalledWith({
			name: 'Utilities',
			period: 'year',
			active: true,
			targets: { 'cat-g': 1200 }
		});
		const fresh = card('Utilities');
		expect(fresh.getByText('Groceries: 1200')).toBeInTheDocument();
		expect(fresh.getByText('For 2026')).toBeInTheDocument();
		expect(api.getSummary).toHaveBeenCalledWith('year', undefined, 6);
		expect(api.listBudgets).toHaveBeenCalledTimes(2);
	});

	it('keeps the form open with the envelope message when create fails', async () => {
		auth.user.set(signedIn);
		api.createBudget.mockRejectedValue(
			new ApiError(
				409,
				JSON.stringify({ error: { code: 'conflict', message: 'Name already in use' } })
			)
		);
		render(Page);
		await waitLocale();
		await screen.findByRole('heading', { name: 'Food' });
		await user.type(screen.getByPlaceholderText('e.g. Groceries in November'), 'Food');
		await user.click(screen.getByRole('button', { name: 'Create budget' }));
		expect(await screen.findByText('Name already in use')).toBeInTheDocument();
		expect(screen.getByPlaceholderText('e.g. Groceries in November')).toBeInTheDocument();
		expect(api.listBudgets).toHaveBeenCalledTimes(1);
	});

	it('saves an inline edit via updateBudget without refetching', async () => {
		auth.user.set(signedIn);
		render(Page);
		await waitLocale();
		await screen.findByRole('heading', { name: 'Food' });
		const food = card('Food');
		await user.click(food.getByRole('button', { name: 'Edit' }));
		expect(
			food.getByText('The period is fixed at creation and cannot be changed.')
		).toBeInTheDocument();
		expect(food.getByDisplayValue('500')).toBeInTheDocument();
		expect(food.getByDisplayValue('300')).toBeInTheDocument();
		// Capture the inputs up front: a cleared input loses its value,
		// so re-querying by display value after user.clear would fail.
		const nameInput = food.getByDisplayValue('Food');
		const groceriesInput = food.getByDisplayValue('500');
		await user.clear(nameInput);
		await user.type(nameInput, 'Food & Drink');
		await user.clear(groceriesInput);
		await user.type(groceriesInput, '600');
		await user.click(food.getByRole('button', { name: 'Save' }));
		expect(api.updateBudget).toHaveBeenCalledWith('b-1', {
			name: 'Food & Drink',
			targets: { 'cat-g': 600, 'cat-d': 300 }
		});
		expect(screen.getByRole('heading', { name: 'Food & Drink' })).toBeInTheDocument();
		expect(api.listBudgets).toHaveBeenCalledTimes(1);
	});

	it('cancels the inline edit without calling updateBudget', async () => {
		auth.user.set(signedIn);
		render(Page);
		await waitLocale();
		await screen.findByRole('heading', { name: 'Food' });
		const food = card('Food');
		await user.click(food.getByRole('button', { name: 'Edit' }));
		expect(food.getByDisplayValue('Food')).toBeInTheDocument();
		await user.click(food.getByRole('button', { name: 'Cancel' }));
		expect(food.queryByDisplayValue('Food')).not.toBeInTheDocument();
		expect(food.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
		expect(api.updateBudget).not.toHaveBeenCalled();
	});

	it('flips the active toggle and keeps the server row', async () => {
		auth.user.set(signedIn);
		render(Page);
		await waitLocale();
		await screen.findByRole('heading', { name: 'Food' });
		const food = card('Food');
		const box = food.getByRole('checkbox', { name: 'Active' });
		expect(box).toBeChecked();
		await user.click(box);
		expect(api.updateBudget).toHaveBeenCalledWith('b-1', { active: false });
		expect(box).not.toBeChecked();
	});

	it('rolls the toggle back with a card error when the patch fails', async () => {
		auth.user.set(signedIn);
		api.updateBudget.mockRejectedValue(
			new ApiError(500, JSON.stringify({ error: { message: 'boom' } }))
		);
		render(Page);
		await waitLocale();
		await screen.findByRole('heading', { name: 'Misc' });
		const misc = card('Misc');
		const box = misc.getByRole('checkbox', { name: 'Active' });
		expect(box).not.toBeChecked();
		await user.click(box);
		expect(api.updateBudget).toHaveBeenCalledWith('b-3', { active: true });
		expect(box).not.toBeChecked();
		expect(misc.getByText('boom')).toBeInTheDocument();
	});

	it('deletes the budget after confirm and removes the card', async () => {
		auth.user.set(signedIn);
		const confirmSpy = vi.fn().mockReturnValue(true);
		vi.stubGlobal('confirm', confirmSpy);
		render(Page);
		await waitLocale();
		await screen.findByRole('heading', { name: 'Travel' });
		const travel = card('Travel');
		await user.click(travel.getByRole('button', { name: 'Delete' }));
		expect(confirmSpy).toHaveBeenCalledWith('Delete budget "Travel"?');
		expect(api.deleteBudget).toHaveBeenCalledWith('b-2');
		expect(screen.queryByRole('heading', { name: 'Travel' })).not.toBeInTheDocument();
		expect(screen.getByRole('heading', { name: 'Food' })).toBeInTheDocument();
	});

	it('skips the delete when confirm is dismissed', async () => {
		auth.user.set(signedIn);
		const confirmSpy = vi.fn().mockReturnValue(false);
		vi.stubGlobal('confirm', confirmSpy);
		render(Page);
		await waitLocale();
		await screen.findByRole('heading', { name: 'Travel' });
		const travel = card('Travel');
		await user.click(travel.getByRole('button', { name: 'Delete' }));
		expect(confirmSpy).toHaveBeenCalledWith('Delete budget "Travel"?');
		expect(api.deleteBudget).not.toHaveBeenCalled();
		expect(screen.getByRole('heading', { name: 'Travel' })).toBeInTheDocument();
	});

	it('shows the empty state when the caller has no budgets', async () => {
		auth.user.set(signedIn);
		api.listBudgets.mockResolvedValue([]);
		render(Page);
		await waitLocale();
		expect(
			await screen.findByText('No budgets yet — create one below to start tracking.')
		).toBeInTheDocument();
		expect(api.getSummary).not.toHaveBeenCalled();
	});

	it('shows the loading line while the first load is in flight', async () => {
		auth.user.set(signedIn);
		api.listBudgets.mockReturnValue(new Promise(() => {}));
		render(Page);
		await waitLocale();
		expect(await screen.findByText('Loading your budgets…')).toBeInTheDocument();
	});

	it('shows the load error when the initial fetch fails', async () => {
		auth.user.set(signedIn);
		api.listBudgets.mockRejectedValue(
			new ApiError(500, JSON.stringify({ error: { message: 'Database down' } }))
		);
		render(Page);
		await waitLocale();
		expect(await screen.findByText('Database down')).toBeInTheDocument();
		expect(
			screen.queryByText('No budgets yet — create one below to start tracking.')
		).not.toBeInTheDocument();
	});
});
