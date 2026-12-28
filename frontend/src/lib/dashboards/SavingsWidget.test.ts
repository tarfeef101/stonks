import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/svelte';
import { waitLocale } from '#lib/i18n';
import { ApiError } from '#lib/api/client';
import SavingsWidget from './SavingsWidget.svelte';

// The auth client is mocked before the widget imports it: a hand-rolled
// writable (the real module drags oidc-client into jsdom). The widget
// loads nothing while signed out.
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
	return { user: writable(null) };
});

// The chart mock records every options object it is handed (Svelte 5
// calls a plain function component as Chart(anchor, { getters })), so
// the tests can assert on the series the widget configured without a
// canvas.
const chartOptions = vi.hoisted<
	Array<{
		xAxis?: { data?: string[] };
		series?: Array<{ data?: number[] }>;
		tooltip?: { formatter?: (params: unknown) => string };
	}>
>(() => []);

vi.mock('svelte-echarts', () => ({
	// Svelte 5 calls a plain function component as Chart($$anchor, props).
	Chart: (_anchor: unknown, props: { options?: unknown }) => {
		if (props.options) chartOptions.push(props.options as (typeof chartOptions)[number]);
		return '';
	}
}));

const api = vi.hoisted(() => ({
	listAccounts: vi.fn(),
	getRoom: vi.fn(),
	getEquity: vi.fn()
}));

vi.mock('#lib/auth/client', () => ({
	user: auth.user
}));
vi.mock('#lib/api/accounts', () => ({
	...vi.importActual('#lib/api/accounts'),
	listAccounts: api.listAccounts
}));
vi.mock('#lib/api/savings', async (importOriginal) => ({
	...(await importOriginal()),
	getRoom: api.getRoom,
	getEquity: api.getEquity
}));

const signedIn = {
	access_token: 'test-token',
	id_token: 'test-id-token',
	profile: { sub: 'sub-1' }
};

const account = (id: string, name: string) => ({
	id,
	name,
	type: 'investment',
	subtype: null,
	currency: 'CAD',
	default_schema_id: null,
	beneficiary_name: null,
	beneficiary_birth_year: null,
	opening_balance: '0.00',
	opened_at: null
});

const card = (plan_type: string, used: string, room: string | null, beneficiary = '') => ({
	plan_type,
	beneficiary,
	annual_limit: room === null ? null : '20000.00',
	limit_source: 'statutory',
	used,
	room,
	re_created_next_year: '0.00',
	lifetime_limit: null,
	lifetime_used: null,
	lifetime_room: null,
	rrif_minimum: null,
	rrif_factor_bps: null,
	rrif_age: null,
	warnings: [],
	notes: []
});

beforeEach(() => {
	vi.clearAllMocks();
	chartOptions.length = 0;
	auth.user.set(null);
	// The chart mock never draws, but the real CanvasRenderer registers
	// a 2d context probe at import time — keep it off the jsdom canvas.
	HTMLCanvasElement.prototype.getContext = (() => ({
		measureText: (t: string) => ({ width: t.length * 7 })
	})) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});

describe('SavingsWidget', () => {
	it('gates the signed-out viewer and makes no API calls', async () => {
		render(SavingsWidget, { props: { content: '' } });
		await waitLocale();
		expect(await screen.findByText('Sign in to view this account.')).toBeInTheDocument();
		expect(api.getRoom).not.toHaveBeenCalled();
		expect(api.listAccounts).not.toHaveBeenCalled();
		expect(api.getEquity).not.toHaveBeenCalled();
	});

	it('stays on the loading line while the room view is in flight', async () => {
		auth.user.set(signedIn);
		api.getRoom.mockReturnValue(new Promise(() => {}));
		render(SavingsWidget, { props: { content: '' } });
		await waitLocale();
		expect(await screen.findByText('Loading savings…')).toBeInTheDocument();
	});

	it('renders the room table verbatim, with a dash for open-ended room', async () => {
		auth.user.set(signedIn);
		api.getRoom.mockResolvedValue({
			year: 2026,
			birth_year: 1990,
			cards: [card('rrsp', '15000.00', '5000.00'), card('resp', '0.00', null, 'Kid')],
			registered_total: '42000.00',
			investment_total: '7.50'
		});
		render(SavingsWidget, { props: { content: '' } });
		await waitLocale();
		expect(await screen.findByText('RRSP')).toBeInTheDocument();
		const rows = screen.getAllByRole('row');
		const rrsp = rows.find((r) => r.textContent?.includes('RRSP'))!;
		const resp = rows.find((r) => r.textContent?.includes('RESP'))!;
		// Headers and plan labels come from i18n, amounts verbatim.
		expect(within(rrsp).getByText('15000.00')).toBeInTheDocument();
		expect(within(rrsp).getByText('5000.00')).toBeInTheDocument();
		// A beneficiary renders as "— <name>" after the plan label.
		expect(within(resp).getByText('— Kid')).toBeInTheDocument();
		// null room renders as a dash, not "null".
		expect(within(resp).getByText('—')).toBeInTheDocument();
		expect(screen.getByText('Contributed in 2026')).toBeInTheDocument();
		expect(screen.getByText('Registered total')).toBeInTheDocument();
		expect(screen.getByText('42000.00')).toBeInTheDocument();
		expect(screen.getByText('Investment total')).toBeInTheDocument();
		expect(screen.getByText('7.50')).toBeInTheDocument();
	});

	it('feeds the appreciation chart the as_of axis and numeric balances', async () => {
		auth.user.set(signedIn);
		api.listAccounts.mockResolvedValue([account('a-1', 'Investment')]);
		api.getEquity.mockResolvedValue({
			points: [
				{ as_of: '2026-01-01', balance: '1000.00', net_contributions: '1000.00' },
				{ as_of: '2026-06-01', balance: '1250.50', net_contributions: '1000.00' }
			]
		});
		render(SavingsWidget, {
			props: { content: JSON.stringify({ view: 'appreciation', account_id: 'a-1' }) }
		});
		await waitLocale();
		expect(await screen.findByText('Investment')).toBeInTheDocument();
		expect(api.getEquity).toHaveBeenCalledWith('a-1');
		const opts = chartOptions[chartOptions.length - 1];
		expect(opts.xAxis?.data).toEqual(['2026-01-01', '2026-06-01']);
		// Balances are Numbers on the axis; the tooltip keeps the strings.
		expect(opts.series?.[0]?.data).toEqual([1000, 1250.5]);
		expect(opts.tooltip?.formatter?.({ dataIndex: 1 })).toBe('2026-06-01 — 1250.50');
	});

	it('reports the account when it is missing from the account list', async () => {
		auth.user.set(signedIn);
		api.listAccounts.mockResolvedValue([]);
		api.getEquity.mockResolvedValue({ points: [] });
		render(SavingsWidget, {
			props: { content: JSON.stringify({ view: 'appreciation', account_id: 'a-404' }) }
		});
		await waitLocale();
		expect(
			await screen.findByText('Account not found — it may have been deleted.')
		).toBeInTheDocument();
	});

	it('offers the empty-series message when there are no snapshots', async () => {
		auth.user.set(signedIn);
		api.listAccounts.mockResolvedValue([account('a-1', 'Investment')]);
		api.getEquity.mockResolvedValue({ points: [] });
		render(SavingsWidget, {
			props: { content: JSON.stringify({ view: 'appreciation', account_id: 'a-1' }) }
		});
		await waitLocale();
		expect(
			await screen.findByText('No balance snapshots yet — add one below to start the series.')
		).toBeInTheDocument();
	});

	it('surfaces the envelope message when the room view fails to load', async () => {
		auth.user.set(signedIn);
		api.getRoom.mockRejectedValue(
			new ApiError(400, JSON.stringify({ error: { code: 'boom', message: 'no room' } }))
		);
		render(SavingsWidget, { props: { content: '' } });
		await waitLocale();
		expect(await screen.findByText('no room')).toBeInTheDocument();
	});

	it('falls back to the room view when the stored content is unparseable', async () => {
		auth.user.set(signedIn);
		api.getRoom.mockResolvedValue({
			year: 2026,
			birth_year: null,
			cards: [card('tfsa', '100.00', '6900.00')],
			registered_total: '0.00',
			investment_total: '0.00'
		});
		render(SavingsWidget, { props: { content: '{not json' } });
		await waitLocale();
		expect(await screen.findByText('TFSA')).toBeInTheDocument();
		expect(api.getEquity).not.toHaveBeenCalled();
	});
});
