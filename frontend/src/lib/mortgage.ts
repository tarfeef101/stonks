// Pure mortgage math for the mortgage page — extracted from
// src/routes/mortgage/+page.svelte (P2 testability pass) so the rules can
// be unit-tested without rendering. Behaviour is IDENTICAL to the page
// code it replaced: the page keeps the display-side formatter caches
// (they memoise Intl objects — a display concern, not math).

import type { AmortizationPayment, Mortgage, WhatIfRequest } from '#lib/api/mortgages';

/** Matches a canonical 2-decimal amount string ("123.45", "-0.01", "7"). */
export const CENTS_RE = /^(-?)(\d+)(?:\.(\d{1,2}))?$/;

/** A canonical 2-decimal amount string as integer cents. Used for
 * geometry (chart coordinates, year-row totals, slider seeds) and
 * as the exact parse behind money()'s display formatting. */
export function toCents(s: string): number {
	const m = CENTS_RE.exec(s);
	if (!m) return 0;
	const cents = (m[3] ?? '').padEnd(2, '0');
	const v = parseInt(m[2], 10) * 100 + parseInt(cents, 10);
	return m[1] === '-' ? -v : v;
}

/** Clamps a stored annual rate into the what-if slider's range
 * [0.5, 15]; a non-numeric value falls back to the low end. */
export function clampRate(s: string): number {
	const v = parseFloat(s);
	if (!Number.isFinite(v)) return 0.5;
	return Math.min(15, Math.max(0.5, v));
}

/** Client mirror of the backend NextRenewalDate: the last re_amortize
 * event date (else the start) plus the term; null when the mortgage
 * has no term. INPUT PREFILL ONLY — the schedule's next_renewal is
 * the source of truth on display. */
export function nextRenewalOf(m: Mortgage): string | null {
	if (m.term_years <= 0) return null;
	let base = m.start_date;
	for (const ev of m.rate_events) if (ev.action === 're_amortize') base = ev.effective_date;
	const d = new Date(`${base}T00:00:00Z`);
	if (Number.isNaN(d.getTime())) return null;
	// Rebuild rather than mutate: the rule forbids setUTCFullYear()
	// on a `new Date()`; Date.UTC() overflows an end-of-month day
	// (e.g. Feb 29) the same way, so the result is identical.
	const next = new Date(
		Date.UTC(d.getUTCFullYear() + m.term_years, d.getUTCMonth(), d.getUTCDate())
	);
	return next.toISOString().slice(0, 10);
}

/** The what-if control values plus the stored spec's payment frequency
 * (needed for the diff check below). */
export interface WhatIfScenario {
	annual_rate: number;
	extra_payment_amount: number;
	extra_payment_frequency: string;
	one_time_prepayment_amount: number;
	one_time_prepayment_date: string;
	payment_frequency: string;
	stored_payment_frequency: string;
	renewal_date: string;
	renewal_annual_rate: string;
	renewal_rate_type: string;
}

/** Builds the what-if request body by the pinned rule: the rate always
 * (the slider value, 2 decimals); the extra pair only when extra > 0;
 * the one-time prepayment only when the amount > 0 AND the date is set;
 * the payment frequency only when it differs from the stored one; the
 * renewal only when a date is set (the rate type is explicit). */
export function buildWhatIfRequest(scn: WhatIfScenario): WhatIfRequest {
	const body: WhatIfRequest = { annual_rate: scn.annual_rate.toFixed(2) };
	if (scn.extra_payment_amount > 0) {
		body.extra_payment_amount = scn.extra_payment_amount.toFixed(2);
		body.extra_payment_frequency = scn.extra_payment_frequency;
	}
	if (scn.one_time_prepayment_amount > 0 && scn.one_time_prepayment_date !== '') {
		body.one_time_prepayment = {
			amount: scn.one_time_prepayment_amount.toFixed(2),
			date: scn.one_time_prepayment_date
		};
	}
	if (scn.payment_frequency !== scn.stored_payment_frequency) {
		body.payment_frequency = scn.payment_frequency;
	}
	if (scn.renewal_date !== '') {
		body.renewal = {
			date: scn.renewal_date,
			annual_rate: scn.renewal_annual_rate,
			rate_type: scn.renewal_rate_type
		};
	}
	return body;
}

/** One year of the amortization schedule (the page's yearly table). */
export interface YearRow {
	year: string;
	interest: number;
	principal: number;
	endBalance: string;
	months: AmortizationPayment[];
}

/** The payments grouped into year rows (calendar order); the yearly
 * interest/principal totals are summed in integer cents, the end
 * balance is the last payment's balance string of the year. */
export function groupYearRows(payments: AmortizationPayment[]): YearRow[] {
	const rows: YearRow[] = [];
	const byYear = new Map<string, YearRow>();
	for (const p of payments) {
		const year = p.date.slice(0, 4);
		let row = byYear.get(year);
		if (row === undefined) {
			row = { year, interest: 0, principal: 0, endBalance: '', months: [] };
			byYear.set(year, row);
			rows.push(row);
		}
		row.interest += toCents(p.interest);
		row.principal += toCents(p.principal);
		row.endBalance = p.balance;
		row.months.push(p);
	}
	return rows;
}
