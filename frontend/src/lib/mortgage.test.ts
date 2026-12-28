import { describe, expect, it } from 'vitest';
import type { AmortizationPayment, Mortgage } from '#lib/api/mortgages';
import {
	buildWhatIfRequest,
	clampRate,
	groupYearRows,
	nextRenewalOf,
	toCents
} from '#lib/mortgage';

describe('toCents', () => {
	it('parses canonical 2-decimal strings to integer cents', () => {
		expect(toCents('123.45')).toBe(12345);
		expect(toCents('0.01')).toBe(1);
		expect(toCents('0.00')).toBe(0);
	});

	it('parses whole amounts as if they had two decimals', () => {
		expect(toCents('7')).toBe(700);
		expect(toCents('1000000.00')).toBe(100_000_000);
	});

	it('parses one-decimal and negative amounts', () => {
		expect(toCents('12.3')).toBe(1230);
		expect(toCents('-12.3')).toBe(-1230);
		expect(toCents('-0.01')).toBe(-1);
	});

	it('returns 0 for unparseable values', () => {
		expect(toCents('abc')).toBe(0);
		expect(toCents('')).toBe(0);
		expect(toCents('1.234')).toBe(0); // more than 2 decimals is not canonical
		expect(toCents('1,234.56')).toBe(0);
		expect(toCents('.50')).toBe(0);
	});
});

describe('clampRate', () => {
	it('passes in-range rates through unchanged', () => {
		expect(clampRate('4.99')).toBe(4.99);
		expect(clampRate('0.5')).toBe(0.5);
		expect(clampRate('15')).toBe(15);
	});

	it('clamps to the [0.5, 15] slider range', () => {
		expect(clampRate('0.1')).toBe(0.5);
		expect(clampRate('19.99')).toBe(15);
	});

	it('falls back to the low end for non-numeric values', () => {
		expect(clampRate('abc')).toBe(0.5);
		expect(clampRate('')).toBe(0.5);
	});
});

function mortgage(over: Partial<Mortgage>): Mortgage {
	return {
		id: 'm1',
		account_id: 'a1',
		principal: '400000.00',
		annual_rate: '5.49',
		amortization_years: 25,
		start_date: '2020-01-15',
		payment_frequency: 'monthly',
		extra_payment_amount: '0.00',
		extra_payment_frequency: 'monthly',
		extra_prepayment_type: 'next_payment',
		term_years: 0,
		rate_type: 'fixed',
		rate_events: [],
		...over
	};
}

describe('nextRenewalOf', () => {
	it('is null when the mortgage has no term', () => {
		expect(nextRenewalOf(mortgage({}))).toBeNull();
		expect(nextRenewalOf(mortgage({ term_years: -1 }))).toBeNull();
	});

	it('adds the term to the start date (UTC, YYYY-MM-DD)', () => {
		const m = mortgage({ term_years: 5 });
		expect(nextRenewalOf(m)).toBe('2025-01-15');
	});

	it('uses the LAST re_amortize event date as the base', () => {
		const m = mortgage({
			term_years: 5,
			rate_events: [
				{
					effective_date: '2022-06-01',
					annual_rate: '5.49',
					rate_type: 'fixed',
					action: 're_amortize'
				},
				{
					effective_date: '2023-01-01',
					annual_rate: '5.99',
					rate_type: 'variable',
					action: 'change_rate'
				},
				{
					effective_date: '2023-06-01',
					annual_rate: '5.99',
					rate_type: 'variable',
					action: 're_amortize'
				}
			]
		});
		expect(nextRenewalOf(m)).toBe('2028-06-01');
	});

	it('ignores non-re_amortize events', () => {
		const m = mortgage({
			term_years: 3,
			rate_events: [
				{
					effective_date: '2023-01-01',
					annual_rate: '5.99',
					rate_type: 'fixed',
					action: 'change_rate'
				}
			]
		});
		expect(nextRenewalOf(m)).toBe('2023-01-15');
	});

	it('is null for an unparseable base date', () => {
		expect(nextRenewalOf(mortgage({ term_years: 5, start_date: 'not-a-date' }))).toBeNull();
	});

	it('clamps a Feb-29 base onto the following year the way Date does', () => {
		expect(nextRenewalOf(mortgage({ term_years: 1, start_date: '2020-02-29' }))).toBe('2021-03-01');
	});
});

describe('buildWhatIfRequest', () => {
	const base = {
		annual_rate: 4.5,
		extra_payment_amount: 0,
		extra_payment_frequency: 'monthly',
		one_time_prepayment_amount: 0,
		one_time_prepayment_date: '',
		payment_frequency: 'monthly',
		stored_payment_frequency: 'monthly',
		renewal_date: '',
		renewal_annual_rate: '5.49',
		renewal_rate_type: 'fixed'
	};

	it('always sends the rate, 2 decimals', () => {
		expect(buildWhatIfRequest(base)).toEqual({ annual_rate: '4.50' });
		expect(buildWhatIfRequest({ ...base, annual_rate: 4 })).toEqual({ annual_rate: '4.00' });
	});

	it('sends the extra pair only when the amount is > 0', () => {
		expect(
			buildWhatIfRequest({
				...base,
				extra_payment_amount: 250,
				extra_payment_frequency: 'biweekly'
			})
		).toEqual({
			annual_rate: '4.50',
			extra_payment_amount: '250.00',
			extra_payment_frequency: 'biweekly'
		});
		expect('extra_payment_amount' in buildWhatIfRequest(base)).toBe(false);
	});

	it('sends the one-time prepayment only when amount > 0 AND a date is set', () => {
		expect(
			buildWhatIfRequest({
				...base,
				one_time_prepayment_amount: 5000,
				one_time_prepayment_date: '2026-03-01'
			})
		).toEqual({
			annual_rate: '4.50',
			one_time_prepayment: { amount: '5000.00', date: '2026-03-01' }
		});
		expect(
			'one_time_prepayment' in buildWhatIfRequest({ ...base, one_time_prepayment_amount: 5000 })
		).toBe(false);
		expect(
			'one_time_prepayment' in
				buildWhatIfRequest({
					...base,
					one_time_prepayment_amount: 0,
					one_time_prepayment_date: '2026-03-01'
				})
		).toBe(false);
	});

	it('sends the payment frequency only when it differs from the stored one', () => {
		expect(buildWhatIfRequest({ ...base, payment_frequency: 'semi_monthly' })).toEqual({
			annual_rate: '4.50',
			payment_frequency: 'semi_monthly'
		});
		expect('payment_frequency' in buildWhatIfRequest(base)).toBe(false);
	});

	it('sends the renewal only when a date is set, with an explicit rate type', () => {
		expect(
			buildWhatIfRequest({
				...base,
				renewal_date: '2026-01-15',
				renewal_annual_rate: '5.99',
				renewal_rate_type: 'variable'
			})
		).toEqual({
			annual_rate: '4.50',
			renewal: { date: '2026-01-15', annual_rate: '5.99', rate_type: 'variable' }
		});
		expect('renewal' in buildWhatIfRequest(base)).toBe(false);
	});
});

function payment(
	date: string,
	interest: string,
	principal: string,
	balance: string
): AmortizationPayment {
	return { date, payment: '0.00', interest, principal, extra: '0.00', balance };
}

describe('groupYearRows', () => {
	it('returns [] for an empty schedule', () => {
		expect(groupYearRows([])).toEqual([]);
	});

	it('builds one row per year with the last payment as the end balance', () => {
		const rows = groupYearRows([
			payment('2024-01-05', '100.00', '200.00', '99800.00'),
			payment('2024-02-05', '98.00', '220.00', '99580.00'),
			payment('2025-01-05', '97.00', '230.00', '99350.00')
		]);
		expect(rows).toEqual([
			{
				year: '2024',
				interest: 19800,
				principal: 42000,
				endBalance: '99580.00',
				months: [
					{
						date: '2024-01-05',
						payment: '0.00',
						interest: '100.00',
						principal: '200.00',
						extra: '0.00',
						balance: '99800.00'
					},
					{
						date: '2024-02-05',
						payment: '0.00',
						interest: '98.00',
						principal: '220.00',
						extra: '0.00',
						balance: '99580.00'
					}
				]
			},
			{
				year: '2025',
				interest: 9700,
				principal: 23000,
				endBalance: '99350.00',
				months: [
					{
						date: '2025-01-05',
						payment: '0.00',
						interest: '97.00',
						principal: '230.00',
						extra: '0.00',
						balance: '99350.00'
					}
				]
			}
		]);
	});

	it('sums in integer cents (no float drift)', () => {
		const rows = groupYearRows([
			payment('2024-01-05', '0.01', '1.00', '10.00'),
			payment('2024-02-05', '0.01', '1.00', '9.00'),
			payment('2024-03-05', '0.01', '1.00', '8.00')
		]);
		expect(rows[0].interest).toBe(3);
		expect(rows[0].principal).toBe(300);
	});

	it('keeps calendar order of first appearance', () => {
		const rows = groupYearRows([
			payment('2025-01-05', '1.00', '1.00', '1.00'),
			payment('2024-01-05', '1.00', '1.00', '2.00'),
			payment('2025-02-05', '1.00', '1.00', '0.00')
		]);
		expect(rows.map((r) => r.year)).toEqual(['2025', '2024']);
	});
});
