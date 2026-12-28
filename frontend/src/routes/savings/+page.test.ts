import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/svelte';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { waitLocale } from '#lib/i18n';
import { ApiError } from '#lib/api/client';
import type { RoomCard, RoomView, LimitOverride, RoomAdjustment } from '#lib/api/savings';
import type { Account } from '#lib/api/accounts';
import Page from './+page.svelte';

// The auth client is mocked before the page imports it: a hand-rolled
// writable (the real module drags oidc-client into jsdom) plus a login
// spy. The savings list shows a prompt only when signed out — it has
// no sign-in button, so login is never called from this page. The page
// never reads $app/state, so it is not mocked.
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
	getRoom: vi.fn(),
	setBirthYear: vi.fn(),
	listLimits: vi.fn(),
	putLimit: vi.fn(),
	deleteLimit: vi.fn(),
	listAdjustments: vi.fn(),
	createAdjustment: vi.fn(),
	deleteAdjustment: vi.fn(),
	listAccounts: vi.fn()
}));

vi.mock('#lib/auth/client', () => ({
	user: auth.user,
	login: auth.login
}));
vi.mock('#lib/api/savings', () => ({
	// The page imports PLAN_TYPES as a value (plan-account filter).
	PLAN_TYPES: ['rrsp', 'tfsa', 'fhsa', 'rrif', 'resp', 'rdsp'] as const,
	getRoom: api.getRoom,
	setBirthYear: api.setBirthYear,
	listLimits: api.listLimits,
	putLimit: api.putLimit,
	deleteLimit: api.deleteLimit,
	listAdjustments: api.listAdjustments,
	createAdjustment: api.createAdjustment,
	deleteAdjustment: api.deleteAdjustment
}));
vi.mock('#lib/api/accounts', () => ({
	listAccounts: api.listAccounts
}));

const signedIn = {
	access_token: 'test-token',
	id_token: 'test-id-token',
	profile: { sub: 'sub-1' }
};

const curYear = new Date().getFullYear();

const ROOM_CARDS: RoomCard[] = [
	{
		plan_type: 'rrsp',
		beneficiary: '',
		annual_limit: '33810.00',
		limit_source: 'statutory',
		used: '10000.00',
		room: '23810.00',
		re_created_next_year: '500.00',
		lifetime_limit: null,
		lifetime_used: null,
		lifetime_room: null,
		rrif_minimum: null,
		rrif_factor_bps: null,
		rrif_age: null,
		warnings: [],
		notes: ['rrsp_actual_limit']
	},
	{
		plan_type: 'tfsa',
		beneficiary: '',
		annual_limit: null,
		limit_source: 'none',
		used: '5000.00',
		room: null,
		re_created_next_year: '0.00',
		lifetime_limit: null,
		lifetime_used: null,
		lifetime_room: null,
		rrif_minimum: null,
		rrif_factor_bps: null,
		rrif_age: null,
		warnings: [],
		notes: []
	},
	{
		plan_type: 'rdsp',
		beneficiary: 'Jane Doe',
		annual_limit: '6500.00',
		limit_source: 'statutory',
		used: '6600.00',
		room: '-100.00',
		re_created_next_year: '0.00',
		lifetime_limit: '175200.00',
		lifetime_used: '30000.00',
		lifetime_room: '145200.00',
		rrif_minimum: null,
		rrif_factor_bps: null,
		rrif_age: null,
		warnings: ['rdsp_age_59'],
		notes: ['rdsp_not_deductible']
	},
	{
		plan_type: 'rrif',
		beneficiary: '',
		annual_limit: null,
		limit_source: 'none',
		used: '0.00',
		room: null,
		re_created_next_year: '0.00',
		lifetime_limit: null,
		lifetime_used: null,
		lifetime_room: null,
		rrif_minimum: '1234.56',
		rrif_factor_bps: 300,
		rrif_age: 55,
		warnings: [],
		notes: []
	}
];

const roomView = (overrides: Partial<RoomView> = {}): RoomView => ({
	year: curYear,
	birth_year: 1990,
	cards: ROOM_CARDS,
	registered_total: '12345.67',
	investment_total: '8901.23',
	...overrides
});

const account = (id: string, name: string, type: string, currency = 'CAD'): Account => ({
	id,
	name,
	type,
	subtype: null,
	currency,
	default_schema_id: null,
	beneficiary_name: null,
	beneficiary_birth_year: null,
	opening_balance: '0.00',
	opened_at: null
});

const ACCOUNTS: Account[] = [
	account('acc-1', 'Main RRSP', 'rrsp'),
	account('acc-2', 'Main TFSA', 'tfsa'),
	account('acc-3', 'Chequing', 'checking')
];

const limitRow = (plan_type: string, annual_limit: string): LimitOverride => ({
	id: 'lim-' + plan_type,
	plan_type,
	year: curYear,
	annual_limit,
	created_at: '2026-01-01T00:00:00Z',
	updated_at: '2026-01-01T00:00:00Z'
});

const adjustment = (id: string, plan_type: string, amount: string, note = ''): RoomAdjustment => ({
	id,
	plan_type,
	year: curYear,
	amount,
	note,
	created_at: '2026-01-01T00:00:00Z'
});

const BIRTH_BANNER =
	'Add your birth year to enable the age-based rules (TFSA minimum age, RRSP age 71, RRIF minimum withdrawal).';

let user: UserEvent;

beforeEach(() => {
	vi.clearAllMocks();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	auth.user.set(null);
	user = userEvent.setup();
	api.getRoom.mockResolvedValue(roomView());
	api.setBirthYear.mockResolvedValue({ birth_year: 1990 });
	api.listLimits.mockResolvedValue([]);
	api.putLimit.mockResolvedValue(limitRow('rrsp', '0.00'));
	api.deleteLimit.mockResolvedValue(undefined);
	api.listAdjustments.mockResolvedValue([]);
	api.createAdjustment.mockResolvedValue(adjustment('adj-1', 'rrsp', '0.00'));
	api.deleteAdjustment.mockResolvedValue(undefined);
	api.listAccounts.mockResolvedValue(ACCOUNTS);
});

// Data renders only after the mount-time load() resolves, so every test
// that syncs into the room first awaits a seeded heading (timing gate).
async function renderSignedIn() {
	auth.user.set(signedIn);
	render(Page);
	await waitLocale();
}

// Scope a query to one plan card: the card div is the h2's parent.
function planCard(heading: string) {
	const h = screen.getByRole('heading', { name: heading });
	return within(h.closest('div') as HTMLElement);
}

// Some cells split their text across nested spans; match on the
// normalized textContent of the whole element instead.
function byFullText(scope: ReturnType<typeof within>, expected: string) {
	return scope.getByText(
		(_: string, el: Element | null) =>
			(el?.textContent ?? '').replace(/\s+/g, ' ').trim() === expected
	);
}

describe('savings room page', () => {
	it('shows the sign-in prompt without a button when unauthenticated', async () => {
		render(Page);
		await waitLocale();
		expect(screen.getByText('Sign in to see your savings room.')).toBeInTheDocument();
		expect(screen.getByRole('heading', { level: 1, name: 'Savings' })).toBeInTheDocument();
		expect(screen.queryByRole('button')).not.toBeInTheDocument();
		expect(screen.queryByRole('heading', { name: 'RRSP' })).not.toBeInTheDocument();
	});

	it('renders the room view verbatim when signed in', async () => {
		await renderSignedIn();
		await screen.findByRole('heading', { name: 'RRSP' });

		expect(screen.getByText('Registered total')).toBeInTheDocument();
		expect(screen.getByText('12345.67')).toBeInTheDocument();
		expect(screen.getByText('Investment total')).toBeInTheDocument();
		expect(screen.getByText('8901.23')).toBeInTheDocument();

		const rrsp = planCard('RRSP');
		expect(rrsp.getByText(`Contributed in ${curYear}`)).toBeInTheDocument();
		expect(rrsp.getByText('10000.00')).toBeInTheDocument();
		expect(rrsp.getByText('Annual limit')).toBeInTheDocument();
		expect(rrsp.getByText('33810.00')).toBeInTheDocument();
		expect(rrsp.getByText('Room')).toBeInTheDocument();
		expect(rrsp.getByText('23810.00')).toBeInTheDocument();
		expect(rrsp.getByText('Re-creates room next year')).toBeInTheDocument();
		expect(rrsp.getByText('500.00')).toBeInTheDocument();
		expect(rrsp.getByText('Notes')).toBeInTheDocument();
		expect(
			rrsp.getByText(
				'The statutory figure is the cap, not your personal limit — set an override with your actual limit.'
			)
		).toBeInTheDocument();
		expect(rrsp.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
		// The rrsp limit input is pre-populated from the card's limit.
		expect(rrsp.getByDisplayValue('33810.00')).toBeInTheDocument();

		const tfsa = planCard('TFSA');
		expect(tfsa.getByText('5000.00')).toBeInTheDocument();
		expect(tfsa.getByText('No annual limit')).toBeInTheDocument();
		expect(tfsa.queryByText('Room')).not.toBeInTheDocument();
		expect(tfsa.queryByText('Re-creates room next year')).not.toBeInTheDocument();
		// The tfsa card carries no limit, so its input stays empty.
		expect(tfsa.getByPlaceholderText('e.g. 33810.00')).toHaveValue('');

		const rdsp = planCard('RDSP');
		expect(rdsp.getByText('Beneficiary: Jane Doe')).toBeInTheDocument();
		expect(rdsp.getByText('Room')).toBeInTheDocument();
		expect(rdsp.getByText('-100.00')).toHaveClass('text-red-600');
		expect(rdsp.getByText('Lifetime limit')).toBeInTheDocument();
		expect(rdsp.getByText('175200.00')).toBeInTheDocument();
		expect(rdsp.getByText('Lifetime used')).toBeInTheDocument();
		expect(rdsp.getByText('30000.00')).toBeInTheDocument();
		expect(rdsp.getByText('Lifetime room')).toBeInTheDocument();
		expect(rdsp.getByText('145200.00')).toBeInTheDocument();
		expect(rdsp.getByText('Warnings')).toBeInTheDocument();
		expect(
			rdsp.getByText('The beneficiary turns 59 in this year — RDSP contributions must stop.')
		).toBeInTheDocument();
		expect(rdsp.getByText('RDSP contributions are not tax-deductible.')).toBeInTheDocument();

		const rrif = planCard('RRIF');
		expect(rrif.getByText('Minimum withdrawal this year')).toBeInTheDocument();
		expect(rrif.getByText('1234.56')).toBeInTheDocument();
		expect(
			rrif.getByText('Calculated from the January 1 balance snapshot and your age.')
		).toBeInTheDocument();

		// Every card starts with an empty adjustments list.
		expect(screen.getAllByText('No adjustments for this year.')).toHaveLength(4);

		// The plan accounts card links only the plan accounts.
		const planAccounts = within(
			screen.getByRole('heading', { name: 'Plan accounts' }).closest('div') as HTMLElement
		);
		expect(planAccounts.getByRole('link', { name: 'Main RRSP' })).toHaveAttribute(
			'href',
			'/savings/acc-1'
		);
		expect(planAccounts.getByRole('link', { name: 'Main TFSA' })).toHaveAttribute(
			'href',
			'/savings/acc-2'
		);
		expect(planAccounts.queryByText('Chequing')).not.toBeInTheDocument();

		// A null settings store leaves every currency non-default.
		expect(
			screen.getByText(
				"Some plan accounts are denominated in CAD. Amounts stay in each account's own currency and are not converted."
			)
		).toBeInTheDocument();
	});

	it('shows the empty state when the user has no plan accounts', async () => {
		api.listAccounts.mockResolvedValue([account('acc-3', 'Chequing', 'checking')]);
		api.getRoom.mockResolvedValue(
			roomView({ cards: [], registered_total: '0.00', investment_total: '0.00' })
		);
		await renderSignedIn();
		expect(
			await screen.findByText('No registered-plan accounts yet — add one in Settings → Accounts.')
		).toBeInTheDocument();
		expect(screen.queryByRole('heading', { name: 'RRSP' })).not.toBeInTheDocument();
		expect(screen.getAllByText('0.00')).toHaveLength(2);
		expect(screen.queryByText(/denominated/)).not.toBeInTheDocument();
	});

	it('shows the envelope message when the room load fails', async () => {
		api.getRoom.mockRejectedValue(
			new ApiError(500, JSON.stringify({ error: { message: 'room unavailable' } }))
		);
		await renderSignedIn();
		expect(await screen.findByText('room unavailable')).toBeInTheDocument();
	});

	it('saves the birth year and refetches the room', async () => {
		api.getRoom.mockResolvedValueOnce(roomView({ birth_year: null })).mockResolvedValue(roomView());
		await renderSignedIn();
		await screen.findByRole('heading', { name: 'RRSP' });
		const banner = screen.getByText(BIRTH_BANNER);
		const bannerCard = banner.closest('div') as HTMLElement;

		await user.type(screen.getByPlaceholderText('YYYY'), '1990');
		await user.click(within(bannerCard).getByRole('button', { name: 'Save' }));

		expect(api.setBirthYear).toHaveBeenCalledWith('1990');
		expect(await screen.findByText('Birth year saved.')).toBeInTheDocument();
		expect(api.getRoom).toHaveBeenLastCalledWith(curYear);
		expect(screen.queryByText(BIRTH_BANNER)).not.toBeInTheDocument();
	});

	it('ignores an invalid birth year without calling the API', async () => {
		api.getRoom.mockResolvedValueOnce(roomView({ birth_year: null }));
		await renderSignedIn();
		await screen.findByRole('heading', { name: 'RRSP' });
		const banner = screen.getByText(BIRTH_BANNER);
		const bannerCard = banner.closest('div') as HTMLElement;

		await user.type(screen.getByPlaceholderText('YYYY'), '12ab');
		await user.click(within(bannerCard).getByRole('button', { name: 'Save' }));

		expect(api.setBirthYear).not.toHaveBeenCalled();
		expect(screen.getByPlaceholderText('YYYY')).toHaveValue('12ab');
		expect(screen.getByText(BIRTH_BANNER)).toBeInTheDocument();
		expect(screen.queryByText('Birth year saved.')).not.toBeInTheDocument();
	});

	it('saves a custom limit override and refetches', async () => {
		const after = roomView({
			cards: ROOM_CARDS.map((c) =>
				c.plan_type === 'rrsp' ? { ...c, limit_source: 'override' } : c
			)
		});
		api.getRoom.mockResolvedValueOnce(roomView()).mockResolvedValue(after);
		api.listLimits.mockResolvedValueOnce([]).mockResolvedValue([limitRow('rrsp', '40000.00')]);
		await renderSignedIn();
		await screen.findByRole('heading', { name: 'RRSP' });
		const rrsp = planCard('RRSP');

		const input = rrsp.getByDisplayValue('33810.00');
		await user.clear(input);
		await user.type(input, '40000.00');
		await user.click(rrsp.getByRole('button', { name: 'Save' }));

		expect(api.putLimit).toHaveBeenCalledWith({
			plan_type: 'rrsp',
			year: curYear,
			annual_limit: '40000.00'
		});
		// The refetch briefly unmounts the cards (loading = true), so the
		// pre-click scope is stale — query the live tree and let it retry.
		expect(await screen.findByRole('button', { name: 'Remove' })).toBeInTheDocument();
		expect(screen.getByText('Custom limit saved.')).toBeInTheDocument();
	});
	it('shows a format error for an invalid limit value', async () => {
		await renderSignedIn();
		await screen.findByRole('heading', { name: 'RRSP' });
		const rrsp = planCard('RRSP');

		const input = rrsp.getByDisplayValue('33810.00');
		await user.clear(input);
		await user.type(input, '12.345');
		await user.click(rrsp.getByRole('button', { name: 'Save' }));

		expect(api.putLimit).not.toHaveBeenCalled();
		expect(
			rrsp.getByText('Enter a non-negative number with up to 2 decimals.')
		).toBeInTheDocument();
	});

	it('removes a custom limit override', async () => {
		const before = roomView({
			cards: ROOM_CARDS.map((c) =>
				c.plan_type === 'rrsp' ? { ...c, limit_source: 'override' } : c
			)
		});
		api.getRoom.mockResolvedValueOnce(before).mockResolvedValue(roomView());
		api.listLimits.mockResolvedValueOnce([limitRow('rrsp', '33810.00')]).mockResolvedValue([]);
		await renderSignedIn();
		await screen.findByRole('heading', { name: 'RRSP' });
		const rrsp = planCard('RRSP');

		await user.click(await rrsp.findByRole('button', { name: 'Remove' }));

		expect(api.deleteLimit).toHaveBeenCalledWith('lim-rrsp');
		// The flash only renders after the refetch settles, so the live
		// tree is stable when the removed room (statutory again) is checked.
		expect(await screen.findByText('Custom limit removed.')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
	});

	it('adds a room adjustment and refetches', async () => {
		api.listAdjustments
			.mockResolvedValueOnce([])
			.mockResolvedValue([adjustment('adj-1', 'rrsp', '-250.00', 'extra contribution')]);
		await renderSignedIn();
		await screen.findByRole('heading', { name: 'RRSP' });
		const rrsp = planCard('RRSP');

		await user.type(rrsp.getByPlaceholderText('Amount (use - to reduce room)'), '-250.00');
		await user.type(rrsp.getByPlaceholderText('Note (optional)'), 'extra contribution');
		await user.click(rrsp.getByRole('button', { name: 'Add' }));

		expect(api.createAdjustment).toHaveBeenCalledWith({
			plan_type: 'rrsp',
			year: curYear,
			amount: '-250.00',
			note: 'extra contribution'
		});
		// The flash renders after the refetch settles, so re-scope the live card.
		expect(screen.getByText('Adjustment added.')).toBeInTheDocument();
		expect(byFullText(planCard('RRSP'), '-250.00 — extra contribution')).toBeInTheDocument();
	});

	it('shows a format error for an invalid adjustment amount', async () => {
		await renderSignedIn();
		await screen.findByRole('heading', { name: 'RRSP' });
		const rrsp = planCard('RRSP');

		await user.type(rrsp.getByPlaceholderText('Amount (use - to reduce room)'), 'abc');
		await user.click(rrsp.getByRole('button', { name: 'Add' }));

		expect(api.createAdjustment).not.toHaveBeenCalled();
		expect(rrsp.getByText('Enter a number with up to 2 decimals.')).toBeInTheDocument();
	});

	it('deletes a room adjustment without a flash', async () => {
		api.listAdjustments
			.mockResolvedValueOnce([adjustment('adj-1', 'rrsp', '250.00')])
			.mockResolvedValue([]);
		await renderSignedIn();
		await screen.findByRole('heading', { name: 'RRSP' });
		const rrsp = planCard('RRSP');

		await user.click(rrsp.getByRole('button', { name: 'Delete' }));

		expect(api.deleteAdjustment).toHaveBeenCalledWith('adj-1');
		// All four cards are back to the empty adjustments state.
		expect(await screen.findAllByText('No adjustments for this year.')).toHaveLength(4);
		expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
		expect(screen.queryByText('Adjustment added.')).not.toBeInTheDocument();
		expect(screen.queryByText('Custom limit saved.')).not.toBeInTheDocument();
	});

	it('refetches the room for the new year when the year changes', async () => {
		await renderSignedIn();
		await screen.findByRole('heading', { name: 'RRSP' });
		const yearInput = screen.getByLabelText('Year');

		// bind:value listens for "input"; onchange drives the refetch, so
		// dispatch both with the full value (typing digit-by-digit would
		// trip the 4-digit validation on every intermediate value).
		fireEvent.input(yearInput, { target: { value: String(curYear - 1) } });
		fireEvent.change(yearInput);

		// Every card re-renders its contributed row for the new year.
		expect(await screen.findAllByText(`Contributed in ${curYear - 1}`)).toHaveLength(4);
		expect(screen.queryByText(`Contributed in ${curYear}`)).not.toBeInTheDocument();
		expect(api.getRoom).toHaveBeenLastCalledWith(curYear - 1);
		expect(api.listLimits).toHaveBeenLastCalledWith(undefined, curYear - 1);
		expect(api.listAdjustments).toHaveBeenLastCalledWith(undefined, curYear - 1);
	});

	it('shows the currency note for foreign-denominated plan accounts', async () => {
		api.listAccounts.mockResolvedValue([
			account('acc-1', 'Main RRSP', 'rrsp'),
			account('acc-2', 'Main TFSA', 'tfsa', 'USD')
		]);
		await renderSignedIn();
		await screen.findByRole('heading', { name: 'RRSP' });

		expect(
			screen.getByText(
				"Some plan accounts are denominated in CAD, USD. Amounts stay in each account's own currency and are not converted."
			)
		).toBeInTheDocument();
	});
});
