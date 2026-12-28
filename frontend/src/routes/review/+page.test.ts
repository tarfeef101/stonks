import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/svelte';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { waitLocale } from '#lib/i18n';
import { ApiError } from '#lib/api/client';
import Page from './+page.svelte';

// The auth client is mocked before the page imports it: a hand-rolled
// writable (the real module drags oidc-client into jsdom) plus a login
// spy. The page's onMount fetches regardless of auth (the layout
// restores the session reactively; a signed-out load just 401s).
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

const api = vi.hoisted(() => ({
	listReviewQueue: vi.fn(),
	acceptReview: vi.fn(),
	acceptAllReview: vi.fn(),
	repromptReview: vi.fn(),
	rejectReview: vi.fn(),
	listAccounts: vi.fn(),
	createAccount: vi.fn(),
	patchAccount: vi.fn(),
	deleteAccount: vi.fn(),
	listCategories: vi.fn(),
	createCategory: vi.fn(),
	patchCategory: vi.fn(),
	deleteCategory: vi.fn(),
	seedCategories: vi.fn(),
	scanOffsets: vi.fn(),
	listOffsetSuggestions: vi.fn(),
	acceptOffsetSuggestion: vi.fn(),
	dismissOffsetSuggestion: vi.fn(),
	createOffsetGroup: vi.fn(),
	listOffsetGroups: vi.fn(),
	clearOffsetGroup: vi.fn()
}));

vi.mock('#lib/auth/client', () => ({
	user: auth.user,
	login: auth.login
}));
vi.mock('#lib/api/review', () => ({
	listReviewQueue: api.listReviewQueue,
	acceptReview: api.acceptReview,
	acceptAllReview: api.acceptAllReview,
	repromptReview: api.repromptReview,
	rejectReview: api.rejectReview
}));
vi.mock('#lib/api/accounts', () => ({
	listAccounts: api.listAccounts,
	createAccount: api.createAccount,
	patchAccount: api.patchAccount,
	deleteAccount: api.deleteAccount
}));
vi.mock('#lib/api/categories', () => ({
	listCategories: api.listCategories,
	createCategory: api.createCategory,
	patchCategory: api.patchCategory,
	deleteCategory: api.deleteCategory,
	seedCategories: api.seedCategories
}));
vi.mock('#lib/api/offsets', () => ({
	scanOffsets: api.scanOffsets,
	listOffsetSuggestions: api.listOffsetSuggestions,
	acceptOffsetSuggestion: api.acceptOffsetSuggestion,
	dismissOffsetSuggestion: api.dismissOffsetSuggestion,
	createOffsetGroup: api.createOffsetGroup,
	listOffsetGroups: api.listOffsetGroups,
	clearOffsetGroup: api.clearOffsetGroup
}));

const signedIn = {
	access_token: 'test-token',
	id_token: 'test-id-token',
	profile: { sub: 'sub-1' }
};

const account = (id: string, name: string) => ({
	id,
	name,
	type: 'checking',
	subtype: null,
	currency: 'CAD',
	default_schema_id: null,
	beneficiary_name: null,
	beneficiary_birth_year: null,
	opening_balance: '0.00',
	opened_at: null
});

const category = (id: string, name: string, active = true) => ({
	id,
	name,
	parent_id: null,
	active,
	sort_order: 0
});

const row = (id: string, amount: string, description: string) => ({
	id,
	account_id: 'a-1',
	date_posted: '2026-12-01',
	amount,
	description
});

const leg = (id: string, amount: string, description: string) => ({
	id,
	account_id: 'a-1',
	date_executed: null,
	date_posted: '2026-12-01',
	amount,
	currency: 'CAD',
	amount_converted: '',
	converted_currency: '',
	category_id: null,
	description,
	notes: null,
	raw: null,
	review_pending: false,
	transfer_group_id: null,
	external_origin: null
});

const suggestion = () => ({
	id: 's-1',
	a: leg('t-1', '-40.00', 'CARD PAYMENT A'),
	b: leg('t-2', '40.00', 'CARD PAYMENT B'),
	created_at: '2026-12-20T00:00:00Z'
});

let user: UserEvent;

beforeEach(() => {
	vi.clearAllMocks();
	auth.user.set(null);
	user = userEvent.setup();
	api.listReviewQueue.mockResolvedValue([]);
	api.listCategories.mockResolvedValue([
		category('c-1', 'Groceries'),
		category('c-2', 'Utilities', false)
	]);
	api.listAccounts.mockResolvedValue([account('a-1', 'Chequing')]);
	api.listOffsetSuggestions.mockResolvedValue([]);
	api.listOffsetGroups.mockResolvedValue([]);
});

describe('review page', () => {
	it('gates the signed-out visitor behind the sign-in prompt', async () => {
		render(Page, { props: {} });
		await waitLocale();
		expect(await screen.findByText('Sign in to review your transactions.')).toBeInTheDocument();
		// The queue still loads behind the gate (the layout restores the
		// session reactively; a 401 just keeps the cards hidden).
		expect(api.listReviewQueue).toHaveBeenCalledWith(100, 0);
		await user.click(screen.getByRole('button', { name: 'Sign in' }));
		expect(auth.login).toHaveBeenCalledWith('');
	});

	it('shows the empty state and the offset cards for an empty queue', async () => {
		auth.user.set(signedIn);
		render(Page, { props: {} });
		await waitLocale();
		expect(await screen.findByText('Nothing to review — the queue is empty.')).toBeInTheDocument();
		// No apply-all card over an empty queue...
		expect(screen.queryByText('Category for all rows')).not.toBeInTheDocument();
		// ...but the offset section is always rendered.
		expect(screen.getByRole('heading', { name: 'Offsets' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Scan for offsets' })).toBeInTheDocument();
		expect(screen.getByText('No pending proposals.')).toBeInTheDocument();
		expect(screen.getByText('No grouped offsets yet.')).toBeInTheDocument();
	});

	it('renders the row verbatim with the account name and active categories only', async () => {
		auth.user.set(signedIn);
		api.listReviewQueue.mockResolvedValueOnce([row('r-1', '123.45', 'TEST MERCHANT')]);
		render(Page, { props: {} });
		await waitLocale();
		const tr = (await screen.findByText('TEST MERCHANT')).closest('tr')!;
		expect(within(tr).getByText('2026-12-01')).toBeInTheDocument();
		expect(within(tr).getByText('123.45')).toBeInTheDocument();
		expect(within(tr).getByText('Chequing')).toBeInTheDocument();
		const select = tr.querySelector('select')!;
		expect(Array.from(select.options).map((o) => o.value)).toEqual(['', 'c-1']);
	});

	it('applies the row to the picked category and refreshes the queue', async () => {
		auth.user.set(signedIn);
		api.listReviewQueue
			.mockResolvedValueOnce([row('r-1', '123.45', 'TEST MERCHANT')])
			.mockResolvedValue([]);
		render(Page, { props: {} });
		await waitLocale();
		const tr = (await screen.findByText('TEST MERCHANT')).closest('tr')!;
		await user.selectOptions(tr.querySelector('select')!, 'c-1');
		await user.click(within(tr).getByRole('button', { name: 'Apply' }));
		expect(api.acceptReview).toHaveBeenCalledWith('r-1', 'c-1');
		expect(await screen.findByText('Nothing to review — the queue is empty.')).toBeInTheDocument();
		expect(api.listReviewQueue).toHaveBeenLastCalledWith(100, 0);
	});

	it('shows a below-threshold reprompt answer without resolving the row', async () => {
		auth.user.set(signedIn);
		api.listReviewQueue.mockResolvedValueOnce([row('r-1', '123.45', 'TEST MERCHANT')]);
		api.repromptReview.mockResolvedValue({
			category: 'Utilities',
			confidence: 0.4,
			rationale: 'Fee-like wording',
			applied: false
		});
		render(Page, { props: {} });
		await waitLocale();
		const tr = (await screen.findByText('TEST MERCHANT')).closest('tr')!;
		await user.click(within(tr).getByRole('button', { name: 'Ask again' }));
		const line = screen.getByText('Utilities').closest('p')!;
		expect(line.textContent!.replace(/\s+/g, '')).toBe('Suggestion:Utilities(40%)');
		expect(within(tr).getByText('Fee-like wording')).toBeInTheDocument();
		expect(
			within(tr).getByText('Below the confidence threshold — the row stays in the queue.')
		).toBeInTheDocument();
		// Not applied — the row stays in the queue.
		expect(api.acceptReview).not.toHaveBeenCalled();
		expect(within(tr).getByText('TEST MERCHANT')).toBeInTheDocument();
	});

	it('resolves the row when the reprompt clears the threshold', async () => {
		auth.user.set(signedIn);
		api.listReviewQueue
			.mockResolvedValueOnce([row('r-1', '123.45', 'TEST MERCHANT')])
			.mockResolvedValue([]);
		api.repromptReview.mockResolvedValue({
			category: 'Utilities',
			confidence: 0.95,
			rationale: '',
			applied: true
		});
		render(Page, { props: {} });
		await waitLocale();
		const tr = (await screen.findByText('TEST MERCHANT')).closest('tr')!;
		await user.click(within(tr).getByRole('button', { name: 'Ask again' }));
		expect(api.repromptReview).toHaveBeenCalledWith('r-1');
		expect(await screen.findByText('Nothing to review — the queue is empty.')).toBeInTheDocument();
	});

	it('applies one category to every row and keeps the result visible', async () => {
		auth.user.set(signedIn);
		api.listReviewQueue
			.mockResolvedValueOnce([row('r-1', '123.45', 'A MERCHANT'), row('r-2', '9.99', 'B MERCHANT')])
			.mockResolvedValue([]);
		api.acceptAllReview.mockResolvedValue({ applied: 2 });
		render(Page, { props: {} });
		await waitLocale();
		await screen.findByText('A MERCHANT');
		const allSelect = screen
			.getByText('Category for all rows')
			.closest('label')!
			.querySelector('select')!;
		await user.selectOptions(allSelect, 'c-1');
		await user.click(screen.getByRole('button', { name: 'Apply to all' }));
		expect(api.acceptAllReview).toHaveBeenCalledWith('c-1');
		expect(await screen.findByText('Applied to 2 transactions.')).toBeInTheDocument();
		expect(await screen.findByText('Nothing to review — the queue is empty.')).toBeInTheDocument();
		// The card stays up over the now-empty queue so the result is
		// still visible.
		expect(screen.getByText('Category for all rows')).toBeInTheDocument();
	});

	it('surfaces the envelope message when the queue fails to load', async () => {
		auth.user.set(signedIn);
		api.listReviewQueue.mockRejectedValue(
			new ApiError(400, JSON.stringify({ error: { code: 'boom', message: 'queue unavailable' } }))
		);
		render(Page, { props: {} });
		await waitLocale();
		expect(await screen.findByText('queue unavailable')).toBeInTheDocument();
	});

	it('runs the offset scan and renders the new proposals', async () => {
		auth.user.set(signedIn);
		api.scanOffsets.mockResolvedValue({ suggested: 1 });
		api.listOffsetSuggestions.mockResolvedValueOnce([]).mockResolvedValue([suggestion()]);
		render(Page, { props: {} });
		await waitLocale();
		// Wait for the initial load to settle before the click.
		expect(await screen.findByText('No pending proposals.')).toBeInTheDocument();
		await user.click(screen.getByRole('button', { name: 'Scan for offsets' }));
		expect(await screen.findByText('1 new pair(s) proposed.')).toBeInTheDocument();
		// The result line renders before the refreshed list lands.
		expect(await screen.findByText('-40.00')).toBeInTheDocument();
		expect(await screen.findByText('40.00')).toBeInTheDocument();
		expect(api.scanOffsets).toHaveBeenCalledOnce();
	});

	it('accepts a proposal and drops it from the pending list', async () => {
		auth.user.set(signedIn);
		api.listOffsetSuggestions.mockResolvedValueOnce([suggestion()]).mockResolvedValue([]);
		api.acceptOffsetSuggestion.mockResolvedValue({ group_id: 'g-1' });
		render(Page, { props: {} });
		await waitLocale();
		// The description sits inline in one text run (date · desc ·
		// account), so match it as a substring, not an exact node.
		await screen.findByText(/CARD PAYMENT A/);
		await user.click(screen.getByRole('button', { name: 'Accept' }));
		expect(api.acceptOffsetSuggestion).toHaveBeenCalledWith('s-1');
		expect(await screen.findByText('No pending proposals.')).toBeInTheDocument();
	});

	it('dismisses a proposal', async () => {
		auth.user.set(signedIn);
		api.listOffsetSuggestions.mockResolvedValueOnce([suggestion()]).mockResolvedValue([]);
		render(Page, { props: {} });
		await waitLocale();
		await screen.findByText(/CARD PAYMENT A/);
		await user.click(screen.getByRole('button', { name: 'Dismiss' }));
		expect(api.dismissOffsetSuggestion).toHaveBeenCalledWith('s-1');
		expect(await screen.findByText('No pending proposals.')).toBeInTheDocument();
	});

	it('ungroups an active offset group', async () => {
		auth.user.set(signedIn);
		api.listOffsetGroups
			.mockResolvedValueOnce([
				{
					id: 'g-1',
					members: [leg('t-1', '-40.00', 'CARD PAYMENT A'), leg('t-2', '40.00', 'CARD PAYMENT B')]
				}
			])
			.mockResolvedValue([]);
		render(Page, { props: {} });
		await waitLocale();
		await screen.findByText('No pending proposals.');
		await user.click(screen.getByRole('button', { name: 'Ungroup' }));
		expect(api.clearOffsetGroup).toHaveBeenCalledWith('g-1');
		expect(await screen.findByText('No grouped offsets yet.')).toBeInTheDocument();
	});
});
