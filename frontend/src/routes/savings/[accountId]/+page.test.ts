import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/svelte';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { waitLocale } from '#lib/i18n';
import { ApiError } from '#lib/api/client';
import type { EquityPoint, Snapshot } from '#lib/api/savings';
import type { Account } from '#lib/api/accounts';
import type { Transaction } from '#lib/api/transactions';
import Page from './+page.svelte';

// The auth client is mocked before the page imports it: a hand-rolled
// writable (the real module drags oidc-client into jsdom). $app/state is
// mocked to this account's URL so page.params.accountId resolves.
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
	return { login: vi.fn(), user: writable(null) };
});

const pageState = vi.hoisted(() => ({
	page: {
		url: new URL('http://localhost/savings/acc-1'),
		params: { accountId: 'acc-1' }
	}
}));

// svelte-echarts is mocked: the real <Chart> calls echarts.init against
// a canvas, which jsdom cannot provide. Svelte 5 invokes function
// components as fn(anchorNode, props), so the mock records each non-null
// `options` prop it is handed (chartOption is null until points exist).
const chart = vi.hoisted(() => ({ options: [] as unknown[] }));

const api = vi.hoisted(() => ({
	listAccounts: vi.fn(),
	getEquity: vi.fn(),
	listSnapshots: vi.fn(),
	createSnapshot: vi.fn(),
	patchSnapshot: vi.fn(),
	deleteSnapshot: vi.fn(),
	listTransactions: vi.fn()
}));

vi.mock('#lib/auth/client', () => ({ user: auth.user, login: auth.login }));
vi.mock('$app/state', () => pageState);
vi.mock('svelte-echarts', () => ({
	Chart: (_node: unknown, props: { options?: unknown }) => {
		if (props.options != null) chart.options.push(props.options);
	}
}));
vi.mock('#lib/api/savings', () => ({
	PLAN_TYPES: ['rrsp', 'tfsa', 'fhsa', 'rrif', 'resp', 'rdsp'] as const,
	getEquity: api.getEquity,
	listSnapshots: api.listSnapshots,
	createSnapshot: api.createSnapshot,
	patchSnapshot: api.patchSnapshot,
	deleteSnapshot: api.deleteSnapshot
}));
vi.mock('#lib/api/accounts', () => ({ listAccounts: api.listAccounts }));
vi.mock('#lib/api/transactions', () => ({ listTransactions: api.listTransactions }));

const signedIn = {
	access_token: 'test-token',
	id_token: 'test-id-token',
	profile: { sub: 'sub-1' }
};

const ACCOUNT: Account = {
	id: 'acc-1',
	name: 'Main RRSP',
	type: 'rrsp',
	subtype: '',
	currency: 'CAD',
	default_schema_id: null,
	beneficiary_name: null,
	beneficiary_birth_year: null,
	opening_balance: '0.00',
	opened_at: '2024-01-01'
};

const EQUITY: EquityPoint[] = [
	{ as_of: '2026-01-15', balance: '1000.00', net_contributions: '1000.00' },
	{ as_of: '2026-02-15', balance: '1125.50', net_contributions: '1000.00' }
];

const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
	id: 'sn-1',
	account_id: 'acc-1',
	as_of: '2026-01-15',
	balance: '1000.00',
	note: '',
	created_at: '2026-01-15T12:00:00Z',
	updated_at: '2026-01-15T12:00:00Z',
	...over
});

// Newest first, as the backend returns them.
const SNAPS: Snapshot[] = [
	snapshot({ id: 'sn-2', as_of: '2026-02-15', balance: '1125.50', note: 'after top-up' }),
	snapshot({ id: 'sn-1' })
];

const TX: Transaction = {
	id: 't-1',
	account_id: 'acc-1',
	date_executed: null,
	date_posted: '2026-02-10',
	amount: '125.50',
	currency: 'CAD',
	amount_converted: '',
	converted_currency: '',
	category_id: null,
	description: 'TOP UP',
	notes: null,
	raw: null,
	review_pending: false,
	transfer_group_id: null,
	external_origin: null
};

let user: UserEvent;

beforeEach(() => {
	vi.clearAllMocks();
	vi.unstubAllGlobals();
	chart.options.length = 0;
	auth.user.set(null);
	user = userEvent.setup();
	api.listAccounts.mockResolvedValue([ACCOUNT]);
	api.getEquity.mockResolvedValue({ points: EQUITY });
	api.listSnapshots.mockResolvedValue(SNAPS);
	api.listTransactions.mockResolvedValue([TX]);
	api.createSnapshot.mockResolvedValue(snapshot({ id: 'sn-3' }));
	api.patchSnapshot.mockResolvedValue(undefined);
	api.deleteSnapshot.mockResolvedValue(undefined);
});

// Data renders only after the mount-time load() resolves, so every test
// that syncs into the detail first awaits the appreciation card heading
// (timing gate).
async function renderSignedIn() {
	auth.user.set(signedIn);
	render(Page);
	await waitLocale();
}

// The snapshots card div is the h2's parent; scope queries to it.
function snapshotsCardEl(): HTMLElement {
	const h = screen.getByRole('heading', { level: 2, name: 'Balance snapshots' });
	return h.closest('div') as HTMLElement;
}

// No explicit return type: within()'s typed overload must be inferred, or
// the queries collapse to the loose Query union (element, ...args: any[]).
function snapshotCard() {
	return within(snapshotsCardEl());
}

// The add-form date input has no label, placeholder or implicit role in
// jsdom (input[type=date] maps to no ARIA role), so address it by type,
// scoped to the card: it is the card's only date input.
function snapDateInput(): HTMLInputElement {
	const el = snapshotsCardEl().querySelector('input[type="date"]');
	if (!(el instanceof HTMLInputElement)) throw new Error('date input not found');
	return el;
}

describe('savings detail page', () => {
	it('shows the sign-in prompt when unauthenticated', async () => {
		render(Page);
		await waitLocale();
		expect(screen.getByText('Sign in to view this account.')).toBeInTheDocument();
		expect(screen.getByRole('heading', { level: 1, name: 'Appreciation' })).toBeInTheDocument();
		expect(screen.getByRole('link', { name: '← Back to savings' })).toBeInTheDocument();
		expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
		expect(screen.queryByRole('button')).not.toBeInTheDocument();
		expect(api.listAccounts).not.toHaveBeenCalled();
	});

	it('renders the account detail verbatim and derives the chart option', async () => {
		await renderSignedIn();
		await screen.findByRole('heading', { level: 2, name: 'Appreciation' });

		// Header: the account name replaces the generic heading, and the
		// plan label line follows it.
		expect(screen.getByRole('heading', { level: 1, name: 'Main RRSP' })).toBeInTheDocument();
		expect(screen.getByText('RRSP')).toBeInTheDocument();
		expect(
			screen.getByText(
				'Snapshot balances with the running balance between them (last snapshot plus counted transactions).'
			)
		).toBeInTheDocument();

		// Snapshot rows render the verbatim canonical strings.
		expect(screen.getByText('2026-01-15')).toBeInTheDocument();
		expect(screen.getByText('1000.00')).toBeInTheDocument();
		expect(screen.getByText('2026-02-15')).toBeInTheDocument();
		expect(screen.getByText('1125.50')).toBeInTheDocument();
		expect(screen.getByText('after top-up')).toBeInTheDocument();
		expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(2);
		expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(2);

		// The recent-transaction row shows; the converted span is omitted
		// because the backend left amount_converted empty.
		expect(screen.getByText('TOP UP')).toBeInTheDocument();
		expect(screen.getByText('125.50')).toBeInTheDocument();
		expect(screen.queryByText(/→/)).not.toBeInTheDocument();

		// The only Number() on the page is the chart's axis/series data.
		expect(chart.options).toHaveLength(1);
		expect(chart.options.at(-1)).toMatchObject({
			tooltip: { trigger: 'axis' },
			xAxis: { type: 'category', data: ['2026-01-15', '2026-02-15'] },
			yAxis: { type: 'value' },
			series: [{ type: 'line', data: [1000, 1125.5] }]
		});
	});

	it('shows the loading state while the account loads', async () => {
		const never = new Promise<never>(() => {});
		api.listAccounts.mockReturnValue(never);
		api.getEquity.mockReturnValue(never);
		api.listSnapshots.mockReturnValue(never);
		api.listTransactions.mockReturnValue(never);

		auth.user.set(signedIn);
		render(Page);
		await waitLocale();
		expect(await screen.findByText('Loading the account…')).toBeInTheDocument();
		expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
	});

	it('shows the envelope message when the load fails', async () => {
		api.getEquity.mockRejectedValue(
			new ApiError(500, JSON.stringify({ error: { code: 'internal', message: 'Server blew up' } }))
		);
		await renderSignedIn();
		expect(await screen.findByText('Server blew up')).toBeInTheDocument();
		expect(screen.getByRole('heading', { level: 1, name: 'Appreciation' })).toBeInTheDocument();
		expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
	});

	it('shows the not-found note when the account is gone', async () => {
		api.listAccounts.mockResolvedValue([]);
		await renderSignedIn();
		expect(
			await screen.findByText('Account not found — it may have been deleted.')
		).toBeInTheDocument();
		expect(screen.getByRole('heading', { level: 1, name: 'Appreciation' })).toBeInTheDocument();
		expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
	});

	it('shows the empty chart and transactions notes', async () => {
		api.getEquity.mockResolvedValue({ points: [] });
		api.listSnapshots.mockResolvedValue([]);
		api.listTransactions.mockResolvedValue([]);
		await renderSignedIn();
		await screen.findByRole('heading', { level: 2, name: 'Appreciation' });

		expect(
			screen.getByText('No balance snapshots yet — add one below to start the series.')
		).toBeInTheDocument();
		expect(screen.getByText('No transactions on this account yet.')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
		// With no points the chart never mounts.
		expect(chart.options).toHaveLength(0);
	});

	it('adds a snapshot, clears the form and refetches', async () => {
		const added = snapshot({
			id: 'sn-3',
			as_of: '2026-03-01',
			balance: '1250.00',
			note: 'march check'
		});
		api.listSnapshots.mockResolvedValueOnce(SNAPS).mockResolvedValue([added, ...SNAPS]);
		await renderSignedIn();
		await screen.findByRole('heading', { level: 2, name: 'Appreciation' });

		const card = snapshotCard();
		fireEvent.input(snapDateInput(), { target: { value: '2026-03-01' } });
		await user.type(card.getByPlaceholderText('1234.56'), '1250.00');
		await user.type(card.getAllByRole('textbox')[1], 'march check');
		await user.click(card.getByRole('button', { name: 'Add' }));

		expect(api.createSnapshot).toHaveBeenCalledWith({
			account_id: 'acc-1',
			as_of: '2026-03-01',
			balance: '1250.00',
			note: 'march check'
		});
		// The flash renders after the refetch settles, so re-scope the live card.
		expect(await screen.findByText('Snapshot added.')).toBeInTheDocument();
		expect(screen.getByText('2026-03-01')).toBeInTheDocument();
		expect(screen.getByText('1250.00')).toBeInTheDocument();
		expect(screen.getByText('march check')).toBeInTheDocument();
		expect(snapshotCard().getByPlaceholderText('1234.56')).toHaveValue('');
	});

	it('rejects a future date and an invalid balance', async () => {
		await renderSignedIn();
		await screen.findByRole('heading', { level: 2, name: 'Appreciation' });
		const card = snapshotCard();
		const dateInput = snapDateInput();
		const balanceInput = card.getByPlaceholderText('1234.56');

		// Future date computed at run time (local calendar, the same format
		// the page validates against): a hardcoded date stops being future
		// the day the clock passes it.
		const tomorrow = new Date();
		tomorrow.setDate(tomorrow.getDate() + 1);
		const futureDate =
			tomorrow.getFullYear() +
			'-' +
			String(tomorrow.getMonth() + 1).padStart(2, '0') +
			'-' +
			String(tomorrow.getDate()).padStart(2, '0');
		fireEvent.input(dateInput, { target: { value: futureDate } });
		await user.type(balanceInput, '100.00');
		await user.click(card.getByRole('button', { name: 'Add' }));
		expect(api.createSnapshot).not.toHaveBeenCalled();
		expect(screen.getByText('The date must be today or earlier.')).toBeInTheDocument();

		fireEvent.input(dateInput, { target: { value: '2026-03-01' } });
		await user.clear(balanceInput);
		await user.type(balanceInput, '12.345');
		await user.click(card.getByRole('button', { name: 'Add' }));
		expect(api.createSnapshot).not.toHaveBeenCalled();
		expect(screen.getByText('Enter a balance of 0.00 or more.')).toBeInTheDocument();
	});

	it('edits a snapshot balance and note', async () => {
		const edited = SNAPS.map((s) =>
			s.id === 'sn-1' ? { ...s, balance: '999.99', note: 'edited' } : s
		);
		api.listSnapshots.mockResolvedValueOnce(SNAPS).mockResolvedValue(edited);
		await renderSignedIn();
		await screen.findByRole('heading', { level: 2, name: 'Appreciation' });

		const row = screen.getByText('2026-01-15').closest('tr') as HTMLElement;
		const rowQ = within(row);
		await user.click(rowQ.getByRole('button', { name: 'Edit' }));

		const balanceInput = screen.getByDisplayValue('1000.00');
		await user.clear(balanceInput);
		await user.type(balanceInput, 'abc');
		await user.click(rowQ.getByRole('button', { name: 'Save' }));
		expect(api.patchSnapshot).not.toHaveBeenCalled();
		expect(screen.getByText('Enter a balance of 0.00 or more.')).toBeInTheDocument();

		await user.clear(balanceInput);
		await user.type(balanceInput, '999.99');
		await user.type(within(row).getAllByRole('textbox')[1], 'edited');
		await user.click(rowQ.getByRole('button', { name: 'Save' }));
		expect(api.patchSnapshot).toHaveBeenCalledWith('sn-1', {
			balance: '999.99',
			note: 'edited'
		});
		expect(await screen.findByText('Snapshot updated.')).toBeInTheDocument();
		expect(screen.getByText('999.99')).toBeInTheDocument();
		expect(screen.getByText('edited')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
	});

	it('deletes a snapshot and refetches', async () => {
		api.listSnapshots.mockResolvedValueOnce(SNAPS).mockResolvedValue([SNAPS[0]]);
		await renderSignedIn();
		await screen.findByRole('heading', { level: 2, name: 'Appreciation' });

		const row = screen.getByText('2026-01-15').closest('tr') as HTMLElement;
		await user.click(within(row).getByRole('button', { name: 'Delete' }));

		expect(api.deleteSnapshot).toHaveBeenCalledWith('sn-1');
		expect(await screen.findByText('Snapshot deleted.')).toBeInTheDocument();
		expect(screen.getByText('1125.50')).toBeInTheDocument();
		expect(screen.queryByText('1000.00')).not.toBeInTheDocument();
		expect(screen.queryByText('2026-01-15')).not.toBeInTheDocument();
	});
});
