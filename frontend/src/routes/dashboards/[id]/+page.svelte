<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { _ } from 'svelte-i18n';
	import { user } from '#lib/auth/client';
	import { ApiError } from '#lib/api/client';
	import {
		listDashboards,
		listWidgets,
		createWidget,
		updateWidget,
		deleteWidget,
		setWidgetOrder,
		type Dashboard,
		type DashboardWidget,
		type WidgetKind
	} from '#lib/api/dashboards';
	import { listSavedViews, type SavedView } from '#lib/api/savedviews';
	import { listAccounts, type Account } from '#lib/api/accounts';
	import { PLAN_TYPES } from '#lib/api/savings';
	import { loadCatalogs } from '#lib/explore/catalogs';
	import {
		EXPLORE_STATE_KEY,
		parseState,
		serializeStateForLink,
		withoutRange,
		type Names
	} from '#lib/explore/state';
	import { renderMarkdown } from '#lib/markdown';
	import ExploreView from '#lib/explore/ExploreView.svelte';
	import SavingsWidget from '#lib/dashboards/SavingsWidget.svelte';

	// Dashboard editor (rounds 6–7): one dashboard's 12-col × N-row
	// widget grid (fixed 120px row pitch at md+ — the card bodies
	// scroll inside). A widget is either a card whose body is the
	// shared ExploreView over the widget's stored (canonical) explore
	// state, or a markdown text card (renderMarkdown — marked → DOMPurify
	// allowlist → @html; user text is untrusted). Resize is
	// desktop-window-style drag:
	// the right edge (width), the bottom edge (height), the corner
	// (both) — pointer-captured, live-previewed, one PATCH on
	// release — with the ⋯ menu's width/height selects as the a11y
	// fallback. Reorder (round 8) is a header drag: the card reflows
	// live to the pointer's drop position, ONE PUT /order on release
	// — the ⋯ menu's move left/right stay as the a11y fallback. While
	// a drag is live the grid's bounds are drawn (a ring on the grid
	// + 12 column slot frames, each at a card's exact footprint
	// width) so the width limit is visible — otherwise the empty
	// space past a wide card looks like room to drop next to it.
	// Other ops: edit (rename for explore widgets; rename + content
	// for markdown), confirm-gated delete. "Open in Explore"
	// re-serializes the stored state with the sign ALWAYS explicit —
	// a bare /explore opens the remembered last view, not the
	// widget's.
	//
	// Round 20: the time range is DECOUPLED from the cards' saved
	// state. The page owns it (top-right date range picker, signed-in
	// only; blank ends = all time) and injects it into every explore
	// card's query via ExploreView's rangeFrom/rangeTo — overriding
	// whatever dates a legacy saved state carries. NEW tiles are
	// saved WITHOUT a range (withoutRange over the remembered last
	// view / the picked saved view's state); the handoff to
	// /explore?save_to= is unchanged (the Explore page strips there).
	// "Open in Explore" is also unchanged — it hands off the widget's
	// stored state VERBATIM (a legacy tile's dates travel with it).
	//
	// Round 21: the picker also offers period PRESETS — this/last
	// month, this/last quarter, this/last year, all time — beside the
	// free-form date inputs. The select is DERIVED from the two dates
	// (the matching preset, or 'custom' when none matches); picking a
	// preset just writes its dates into rangeFrom/rangeTo, so every
	// downstream effect (the cards' re-fetch, the strip-on-save) is
	// unchanged — presets are input sugar over the same two fields.
	//
	// There is no GET /v1/dashboards/{id} route — the dashboard row is
	// resolved by id from the list; an unknown id means "not found".

	const dashboardId = $derived(page.params.id ?? '');

	let dashboard = $state<Dashboard | null>(null);
	let widgets = $state<DashboardWidget[]>([]);
	let names = $state<Names>({ accounts: {}, categories: {} });
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let notFound = $state(false);

	// The page-owned date range (round 20): '' = that end is
	// unbounded (all time). Explore cards' queries use THESE dates
	// instead of whatever the widget's saved state carries — new
	// tiles are saved without a range at all (withoutRange); a
	// pre-round-20 tile's dates are overridden at render time. The
	// picker lives in the header (top right, signed-in only): a
	// period preset select (round 21) beside the free-form date
	// inputs.
	let rangeFrom = $state('');
	let rangeTo = $state('');

	// --- Range presets (round 21; browser Date — page-only, the
	// same house pattern as the Explore page's presets) -------------

	function pad2(n: number): string {
		return String(n).padStart(2, '0');
	}

	/** The preset's from/to in local time, or null for 'custom'. */
	function presetRange(key: string): { from: string; to: string } | null {
		const now = new Date();
		const y = now.getFullYear();
		const m = now.getMonth();
		if (key === 'this_month') {
			const last = new Date(y, m + 1, 0).getDate();
			return { from: `${y}-${pad2(m + 1)}-01`, to: `${y}-${pad2(m + 1)}-${pad2(last)}` };
		}
		if (key === 'last_month') {
			const first = new Date(y, m - 1, 1);
			const last = new Date(y, m, 0);
			return {
				from: `${first.getFullYear()}-${pad2(first.getMonth() + 1)}-01`,
				to: `${last.getFullYear()}-${pad2(last.getMonth() + 1)}-${pad2(last.getDate())}`
			};
		}
		if (key === 'this_quarter') {
			const q = Math.floor(m / 3) * 3;
			const last = new Date(y, q + 3, 0);
			return {
				from: `${y}-${pad2(q + 1)}-01`,
				to: `${last.getFullYear()}-${pad2(last.getMonth() + 1)}-${pad2(last.getDate())}`
			};
		}
		if (key === 'last_quarter') {
			// q can be negative (Jan → last year's Q4); the Date
			// constructor normalizes negative months.
			const q = Math.floor(m / 3) * 3 - 3;
			const first = new Date(y, q, 1);
			const last = new Date(y, q + 3, 0);
			return {
				from: `${first.getFullYear()}-${pad2(first.getMonth() + 1)}-01`,
				to: `${last.getFullYear()}-${pad2(last.getMonth() + 1)}-${pad2(last.getDate())}`
			};
		}
		if (key === 'this_year') {
			return { from: `${y}-01-01`, to: `${y}-12-31` };
		}
		if (key === 'last_year') {
			return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
		}
		if (key === 'all_time') {
			return { from: '', to: '' };
		}
		return null;
	}

	const PRESET_KEYS = [
		'this_month',
		'last_month',
		'this_quarter',
		'last_quarter',
		'this_year',
		'last_year',
		'all_time'
	] as const;

	/** The preset whose range matches the current rangeFrom/rangeTo —
	 * 'custom' when none (the date inputs hold a hand-picked range). */
	function currentPreset(): string {
		for (const key of PRESET_KEYS) {
			const r = presetRange(key);
			if (r !== null && r.from === rangeFrom && r.to === rangeTo) return key;
		}
		return 'custom';
	}

	function presetLabel(key: string): string {
		switch (key) {
			case 'this_month':
				return $_('dashboards.preset_this_month');
			case 'last_month':
				return $_('dashboards.preset_last_month');
			case 'this_quarter':
				return $_('dashboards.preset_this_quarter');
			case 'last_quarter':
				return $_('dashboards.preset_last_quarter');
			case 'this_year':
				return $_('dashboards.preset_this_year');
			case 'last_year':
				return $_('dashboards.preset_last_year');
			case 'all_time':
				return $_('dashboards.preset_all_time');
			default:
				return $_('dashboards.preset_custom');
		}
	}

	/** The preset select changed. 'custom' is display-only — a
	 * hand-picked range is owned by the date inputs. */
	function applyPreset(key: string): void {
		if (key === 'custom') return;
		const r = presetRange(key);
		if (r !== null) {
			rangeFrom = r.from;
			rangeTo = r.to;
		}
	}

	// Shared note for widget-op failures: NOT auto-cleared — the next
	// successful op or a new op start clears it.
	let opError = $state<string | null>(null);

	let seq = 0;
	let editingId = $state<string | null>(null);
	let draftName = $state('');
	let draftContent = $state('');

	// "Add a tile" (round 17): the titled box below the grid. At rest
	// it is the title + one button; opened it is the title + ONE row —
	// the tile picker, Add, Cancel. The picker's value: '' = nothing
	// picked yet (Add is disabled), a saved view's id (the tile takes
	// the view's name and a COPY of its stored state — a copy, not a
	// reference: deleting the view later never breaks the tile),
	// 'current' = quick-add the Explore page's remembered last view
	// untitled (no saved view is created), 'newview' = hand off to
	// /explore?save_to= (the caller builds the query, names and saves
	// the view there; saving also creates the tile and returns),
	// 'markdown' = a note — the ONLY choice that reveals fields below
	// the row (a name + the content textarea). One saved-views list
	// load per open; stale loads are dropped (a failed load leaves
	// just the fixed choices — adding still works).
	let adding = $state(false);
	let addChoice = $state('');
	let addName = $state('');
	let addContent = $state('');
	let addError = $state<string | null>(null);
	let addSavedViews = $state<SavedView[]>([]);
	let addSavingsView = $state<'room' | 'appreciation'>('room');
	let addSavingsAccount = $state('');
	let accounts = $state<Account[]>([]);
	// The caller's plan accounts (PLAN_TYPES only) — the appreciation
	// widget's account picker lists exactly these.
	const planAccounts = $derived(
		accounts.filter((a) => (PLAN_TYPES as readonly string[]).includes(a.type))
	);
	let addViewsSeq = 0;

	// --- Load --------------------------------------------------------------

	/** The page's single load for THIS dashboard id: the dashboards
	 * list first (no single-dashboard GET route), and only when the
	 * id resolves, its widgets + the catalog name maps (one round).
	 * A seq guard drops stale loads. */
	async function load(id: string): Promise<void> {
		const s = ++seq;
		loading = true;
		loadError = null;
		notFound = false;
		try {
			const ds = await listDashboards();
			if (s !== seq) return; // stale
			dashboard = ds.find((d) => d.id === id) ?? null;
			if (dashboard === null) {
				widgets = [];
				loading = false;
				notFound = true;
				return;
			}
			const [ws, n, accts] = await Promise.all([listWidgets(id), loadCatalogs(), listAccounts()]);
			if (s !== seq) return; // stale
			widgets = ws;
			names = n;
			accounts = accts;
			loading = false;
		} catch (e) {
			if (s !== seq) return; // stale
			loading = false;
			loadError = envelopeMessage(e);
		}
	}

	// One load per identity + dashboard change (a signed-out caller
	// sees the sign-in gate).
	$effect(() => {
		const sub = $user?.profile.sub ?? null;
		const id = page.params.id ?? '';
		if (sub === null || id === '') {
			seq++; // invalidate any in-flight load
			dashboard = null;
			widgets = [];
			loading = false;
			loadError = null;
			notFound = id !== '';
			return;
		}
		void load(id);
	});

	/** The backend answers 4xx with the 3.1 envelope {error: {code,
	 * message}}; ApiError folds the raw body into its message ("API
	 * 400: {...}") — carve the JSON out for the friendly line, fall
	 * back to the raw message when the body is not an envelope. A 400
	 * message IS the "; "-joined problem list, shown verbatim. */
	function envelopeMessage(e: unknown): string {
		if (e instanceof ApiError) {
			const start = e.message.indexOf('{');
			if (start !== -1) {
				try {
					const env = JSON.parse(e.message.slice(start)) as {
						error?: { message?: string };
					};
					if (env.error?.message) return env.error.message;
				} catch {
					// not JSON — fall through
				}
			}
		}
		return e instanceof Error ? e.message : String(e);
	}

	// --- Grid (round 7: 2D — fixed row pitch + drag-resize) ----------------

	// The md+ grid geometry the drag-resize math uses: 12 columns,
	// gap-4 (16px), and a fixed 120px row pitch (the grid div's
	// md:auto-rows-[120px] — keep the class and the constant in
	// sync). TAILWIND JIT needs the span class literals spelled out
	// (a runtime-built 'col-span-' + n would be purged); any stored
	// span/row_span (the API allows 1..12 / 1..8) still gets its
	// class.
	const GRID_COLS = 12;
	const GRID_GAP = 16;
	const GRID_ROW_PITCH = 120;
	const SPAN_CLASSES: Record<number, string> = {
		1: 'md:col-span-1',
		2: 'md:col-span-2',
		3: 'md:col-span-3',
		4: 'md:col-span-4',
		5: 'md:col-span-5',
		6: 'md:col-span-6',
		7: 'md:col-span-7',
		8: 'md:col-span-8',
		9: 'md:col-span-9',
		10: 'md:col-span-10',
		11: 'md:col-span-11',
		12: 'md:col-span-12'
	};
	const ROW_SPAN_CLASSES: Record<number, string> = {
		1: 'md:row-span-1',
		2: 'md:row-span-2',
		3: 'md:row-span-3',
		4: 'md:row-span-4',
		5: 'md:row-span-5',
		6: 'md:row-span-6',
		7: 'md:row-span-7',
		8: 'md:row-span-8'
	};
	// The ⋯ menu's width/height selects — the a11y fallback for the
	// drag handles — cover the FULL ranges: a drag can land on any
	// value, so the selects must be able to show the truth.
	const WIDTH_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
	const HEIGHT_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8];

	function clampSpan(n: number): number {
		return Math.min(GRID_COLS, Math.max(1, n));
	}
	function clampRows(n: number): number {
		return Math.min(HEIGHT_OPTIONS.length, Math.max(1, n));
	}

	// The live drag-resize preview: while a handle drag is in flight,
	// the dragged card previews its candidate span/row_span here (the
	// stored widgets stay put until the pointerup PATCH); null = no
	// drag. gridEl binds the grid div (the unit math's reference).
	let dragging = $state<{ id: string; span: number; rowSpan: number } | null>(null);
	let gridEl = $state<HTMLDivElement | null>(null);

	// The live drag-move (reorder) preview: while a header drag is in
	// flight, a light "ghost" clone follows the pointer (the ghost in
	// the template) and the card itself renders as a dashed hole in
	// the grid at the live drop position (its head/body/handles are
	// hidden while moving). The stored widgets stay put until the
	// pointerup PUT /order. from = the card's index in the STORED
	// list at pointerdown; drop = a 0..n splice index into the
	// non-dragged list. x/y = the pointer position; dx/dy = the grab
	// offset from the card's top-left corner; width/height = the
	// card's rect at pointerdown (the grid pitch is fixed, so the
	// card's size can't change mid-move); gridW = the grid's content
	// width (re-read on every move — a mid-drag window resize moves
	// the column slot frames with it).
	let dragMove = $state<{
		id: string;
		from: number;
		drop: number;
		x: number;
		y: number;
		dx: number;
		dy: number;
		width: number;
		height: number;
		gridW: number;
	} | null>(null);

	// The display order: the stored widgets, with the dragged card
	// spliced into its drop position while a drag-move is live — its
	// root stays in the grid flow (rendered as the dashed hole, see
	// the template) while the ghost follows the pointer.
	const displayWidgets = $derived.by((): DashboardWidget[] => {
		const m = dragMove;
		if (m === null) return widgets;
		const dragged = widgets.find((x) => x.id === m.id);
		if (dragged === undefined) return widgets;
		const rest = widgets.filter((x) => x.id !== m.id);
		const arr = [...rest];
		arr.splice(Math.min(Math.max(m.drop, 0), rest.length), 0, dragged);
		return arr;
	});

	// The widget a drag-move is live for (the ghost's content) —
	// null while no drag-move is in flight.
	const draggedWidget = $derived.by((): DashboardWidget | null => {
		const m = dragMove;
		if (m === null) return null;
		return widgets.find((x) => x.id === m.id) ?? null;
	});

	// The column slot frames for the drag-move bounds overlay: slot i
	// spans [i·colUnit, i·colUnit + track), colUnit = (gridW + gap)/12
	// (track + gap — the exact pitch the resize snap uses) and track
	// = (gridW - 11·gap)/12 — so each frame is a card's exact
	// footprint width: a card flush-fills its slot and the gutters
	// sit BETWEEN the frames, never inside them. The last slot's
	// right edge lands on gridW exactly. Empty while no drag-move is
	// live. md+ only in the template (below md the grid is one
	// stacked column and has no slots to draw).
	const gridSlots = $derived.by((): { left: number; width: number }[] => {
		const m = dragMove;
		if (m === null || m.gridW <= 0) return [];
		const colUnit = (m.gridW + GRID_GAP) / GRID_COLS;
		const track = (m.gridW - (GRID_COLS - 1) * GRID_GAP) / GRID_COLS;
		const slots: { left: number; width: number }[] = [];
		for (let i = 0; i < GRID_COLS; i++) slots.push({ left: i * colUnit, width: track });
		return slots;
	});

	// The ⋯ overflow menu: at most one open at a time, keyed by the
	// widget's id; closed by the fixed inset-0 click-catcher, by an
	// item click, or by Escape (window keydown while open).
	let menuId = $state<string | null>(null);

	$effect(() => {
		if (menuId === null) return;
		const onKey = (e: KeyboardEvent): void => {
			if (e.key === 'Escape') menuId = null;
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	/** The widget's current grid footprint: the stored span/row_span,
	 * overridden while its drag-resize is live-previewing. */
	function footprint(w: DashboardWidget): { span: number; rowSpan: number } {
		if (dragging !== null && dragging.id === w.id)
			return { span: dragging.span, rowSpan: dragging.rowSpan };
		return { span: w.span, rowSpan: w.row_span };
	}

	function spanClass(span: number): string {
		return SPAN_CLASSES[span] ?? 'md:col-span-6';
	}
	function rowSpanClass(rows: number): string {
		return ROW_SPAN_CLASSES[rows] ?? 'md:row-span-4';
	}

	/** Begins a drag-resize from a card edge/corner handle: pointer
	 * capture on the handle element, deltas converted to grid units,
	 * the live preview in `dragging`, and ONE {span, row_span} PATCH
	 * on release. The stored widgets are never mutated mid-drag, so a
	 * failed PATCH simply drops the preview + sets opError (the
	 * "revert"). mode: 'x' = right edge (width), 'y' = bottom edge
	 * (height), 'xy' = the corner (both). */
	function startDrag(e: PointerEvent, w: DashboardWidget, mode: 'x' | 'y' | 'xy'): void {
		const grid = gridEl;
		const handle = e.currentTarget as HTMLElement;
		if (grid === null) return;
		e.preventDefault();
		const rect = grid.getBoundingClientRect();
		const colUnit = (rect.width + GRID_GAP) / GRID_COLS;
		const rowUnit = GRID_ROW_PITCH + GRID_GAP;
		const startX = e.clientX;
		const startY = e.clientY;
		const startSpan = w.span;
		const startRows = w.row_span;
		handle.setPointerCapture(e.pointerId);
		const onMove = (ev: PointerEvent): void => {
			let span = startSpan;
			let rows = startRows;
			if (mode === 'x' || mode === 'xy')
				span = clampSpan(startSpan + Math.round((ev.clientX - startX) / colUnit));
			if (mode === 'y' || mode === 'xy')
				rows = clampRows(startRows + Math.round((ev.clientY - startY) / rowUnit));
			dragging = { id: w.id, span, rowSpan: rows };
		};
		const finish = (commit: boolean): void => {
			handle.removeEventListener('pointermove', onMove);
			handle.removeEventListener('pointerup', onUp);
			handle.removeEventListener('pointercancel', onCancel);
			if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
			const d = dragging;
			dragging = null;
			if (commit && d !== null && (d.span !== startSpan || d.rowSpan !== startRows))
				void persistResize(w, d.span, d.rowSpan);
		};
		const onUp = (): void => finish(true);
		const onCancel = (): void => finish(false);
		handle.addEventListener('pointermove', onMove);
		handle.addEventListener('pointerup', onUp);
		handle.addEventListener('pointercancel', onCancel);
	}

	/** Persists a drag-resize: one PATCH of both dimensions; the
	 * returned row replaces the widget in place. */
	async function persistResize(w: DashboardWidget, span: number, rows: number): Promise<void> {
		opError = null;
		try {
			const updated = await updateWidget(dashboardId, w.id, { span, row_span: rows });
			widgets = widgets.map((x) => (x.id === w.id ? updated : x));
		} catch (e) {
			opError = envelopeMessage(e);
		}
	}

	/** Maps a pointer position to a drop index (a 0..n splice index
	 * into the NON-dragged list): the first card whose box contains
	 * the pointer wins, and the pointer falling in its top-left
	 * triangle drops before it. null = over no card (the current
	 * drop is kept — empty grid space must not yank the card to the
	 * end). DOM order == display order while the drag is live, so
	 * the query is stable under the reflow. */
	function computeDropIndex(x: number, y: number, dragId: string): number | null {
		const grid = gridEl;
		if (grid === null) return null;
		let pos = 0;
		for (const el of Array.from(grid.querySelectorAll<HTMLElement>('[data-widget-id]'))) {
			if (el.dataset.widgetId === dragId) continue;
			const r = el.getBoundingClientRect();
			if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
			const before = (x - r.left) / r.width + (y - r.top) / r.height < 1;
			return before ? pos : pos + 1;
		}
		return null;
	}

	/** Begins a drag-move from the card's header row: window-level
	 * pointermove/pointerup/pointercancel — NO element capture,
	 * because the card's node re-parents in the DOM mid-drag (the
	 * reflow) and that would release a capture. While live, a ghost
	 * follows the pointer and the card renders as a dashed hole at
	 * the drop position (displayWidgets); on release ONE PUT
	 * /order, and the stored widgets are only rewritten on success
	 * (a failure is opError + the preview dropping = the revert).
	 * Skipped while that widget is in edit mode, a menu is open,
	 * another drag is in flight, or the press starts on an
	 * interactive element (the ⋯ button, the name input, …). */
	function startMove(e: PointerEvent, w: DashboardWidget): void {
		if (editingId === w.id || menuId !== null || dragging !== null || dragMove !== null) return;
		if (e.target instanceof Element && e.target.closest('button, a, input, select, textarea'))
			return;
		const from = widgets.findIndex((x) => x.id === w.id);
		if (from === -1) return;
		e.preventDefault();
		// Measure the card (the header row's parent) for the ghost:
		// the grab offset keeps it pinned under the pointer, and the
		// size is fixed for the whole move (the grid pitch is).
		const cardEl = (e.currentTarget as HTMLElement).parentElement;
		const rect = cardEl instanceof HTMLElement ? cardEl.getBoundingClientRect() : null;
		dragMove = {
			id: w.id,
			from,
			drop: from,
			x: e.clientX,
			y: e.clientY,
			dx: e.clientX - (rect?.left ?? e.clientX),
			dy: e.clientY - (rect?.top ?? e.clientY),
			width: rect?.width ?? 0,
			height: rect?.height ?? 0,
			gridW: gridEl?.clientWidth ?? 0
		};
		const onMove = (ev: PointerEvent): void => {
			ev.preventDefault();
			const m = dragMove;
			if (m === null) return;
			// The ghost follows the pointer on every move; the drop
			// slot only changes when the pointer is over a card
			// (empty grid space keeps the current slot).
			const idx = computeDropIndex(ev.clientX, ev.clientY, m.id);
			dragMove = {
				...m,
				x: ev.clientX,
				y: ev.clientY,
				drop: idx === null ? m.drop : idx,
				gridW: gridEl?.clientWidth ?? m.gridW
			};
		};
		const finish = (commit: boolean): void => {
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
			window.removeEventListener('pointercancel', onCancel);
			const m = dragMove;
			dragMove = null;
			// drop === from = the card landed where it started: the
			// order is unchanged, so there is nothing to persist.
			if (commit && m !== null && m.drop !== m.from) void persistReorder(m);
		};
		const onUp = (): void => finish(true);
		const onCancel = (): void => finish(false);
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onCancel);
	}

	/** Persists a drag-move: PUT /order with the display order; on
	 * success the local sort_order is rewritten, on failure the
	 * stored widgets were never mutated (the dropped preview IS the
	 * revert). */
	async function persistReorder(m: { id: string; from: number; drop: number }): Promise<void> {
		const moved = widgets[m.from];
		if (moved === undefined) return;
		const rest = widgets.filter((x) => x.id !== m.id);
		const next = [...rest];
		next.splice(Math.min(Math.max(m.drop, 0), rest.length), 0, moved);
		opError = null;
		try {
			await setWidgetOrder(
				dashboardId,
				next.map((x) => x.id)
			);
			widgets = next.map((x, k) => ({ ...x, sort_order: k + 1 }));
		} catch (e) {
			opError = envelopeMessage(e);
		}
	}

	/** The ghost's body preview for a markdown card: the first
	 * non-empty line of the raw source (the ghost is a light clone —
	 * the body is NOT re-rendered into it). */
	function ghostLine(w: DashboardWidget): string {
		for (const line of w.content.split('\n')) {
			const t = line.trim();
			if (t !== '') return t;
		}
		return '';
	}

	// --- Widget ops ---------------------------------------------------------

	/** Resizes the widget's width (the ⋯ menu's width select — the
	 * a11y fallback for the drag handle); the returned row replaces
	 * it in place. */
	async function resize(w: DashboardWidget, span: number): Promise<void> {
		if (span === w.span) return;
		opError = null;
		try {
			const updated = await updateWidget(dashboardId, w.id, { span });
			widgets = widgets.map((x) => (x.id === w.id ? updated : x));
		} catch (e) {
			opError = envelopeMessage(e);
		}
	}

	/** Resizes the widget's height (the ⋯ menu's height select). */
	async function resizeHeight(w: DashboardWidget, rows: number): Promise<void> {
		if (rows === w.row_span) return;
		opError = null;
		try {
			const updated = await updateWidget(dashboardId, w.id, { row_span: rows });
			widgets = widgets.map((x) => (x.id === w.id ? updated : x));
		} catch (e) {
			opError = envelopeMessage(e);
		}
	}

	/** Swaps the widget with its neighbour (no-op at the edges) and
	 * persists the new order — the swap + PUT /order pattern of the
	 * round-5 cards page. */
	async function move(w: DashboardWidget, dir: -1 | 1): Promise<void> {
		const i = widgets.findIndex((x) => x.id === w.id);
		const j = i + dir;
		if (i === -1 || j < 0 || j >= widgets.length) return; // no neighbour
		const next = [...widgets];
		[next[i], next[j]] = [next[j], next[i]];
		opError = null;
		try {
			await setWidgetOrder(
				dashboardId,
				next.map((x) => x.id)
			);
			widgets = next.map((x, k) => ({ ...x, sort_order: k + 1 }));
		} catch (e) {
			opError = envelopeMessage(e);
		}
	}

	function startEdit(w: DashboardWidget): void {
		editingId = w.id;
		draftName = w.name;
		draftContent = w.content;
	}

	function cancelEdit(): void {
		editingId = null;
	}

	/** Commits (or cancels) the widget edit: explore widgets rename
	 * ONLY (editing the saved query in place is a contract non-goal —
	 * a changed view is saved as a NEW widget from the Explore page);
	 * markdown widgets rename + re-edit the content. An empty or
	 * unchanged draft just cancels; otherwise the returned row
	 * replaces the local widget. */
	async function saveEdit(w: DashboardWidget): Promise<void> {
		if (editingId !== w.id) return;
		editingId = null;
		const patch: { name?: string; content?: string } = {};
		// Names are optional and stored trimmed: a cleared name
		// patches to "" (the markdown body can carry the "title"),
		// and whitespace-only edits are trimmed no-ops.
		if (draftName.trim() !== w.name) patch.name = draftName.trim();
		if (w.kind === 'markdown' && draftContent !== w.content) patch.content = draftContent;
		if (Object.keys(patch).length === 0) return; // cancel / no-op
		opError = null;
		try {
			const updated = await updateWidget(dashboardId, w.id, patch);
			widgets = widgets.map((x) => (x.id === w.id ? updated : x));
		} catch (e) {
			opError = envelopeMessage(e);
		}
	}

	/** Deletes the widget (confirm-gated). */
	async function removeWidget(w: DashboardWidget): Promise<void> {
		const label = w.name === '' ? $_('dashboards.widget_untitled') : w.name;
		if (!window.confirm($_('dashboards.widget_delete_confirm', { values: { name: label } })))
			return;
		opError = null;
		try {
			await deleteWidget(dashboardId, w.id);
			widgets = widgets.filter((x) => x.id !== w.id);
			if (dashboard !== null)
				dashboard = { ...dashboard, widget_count: dashboard.widget_count - 1 };
		} catch (e) {
			opError = envelopeMessage(e);
		}
	}

	// --- Add widget ----------------------------------------------------------

	/** Opens the "Add a tile" card: the single row with the picker
	 * (its saved-views list loads async), Add and Cancel. */
	function startAdd(): void {
		adding = true;
		addChoice = '';
		addName = '';
		addContent = '';
		addError = null;
		addSavingsView = 'room';
		addSavingsAccount = '';
		void loadAddSavedViews();
	}

	/** Closes the card (the at-rest box returns). */
	function cancelAdd(): void {
		adding = false;
	}

	/** Loads the caller's saved views for the picker (one load per
	 * open; stale loads are dropped). A failed load leaves just the
	 * fixed choices — adding still works. */
	async function loadAddSavedViews(): Promise<void> {
		const s = ++addViewsSeq;
		try {
			const vs = await listSavedViews();
			if (s !== addViewsSeq) return; // stale
			addSavedViews = vs;
		} catch {
			if (s !== addViewsSeq) return; // stale
			addSavedViews = [];
		}
	}

	/** The picker's select changed. 'markdown' needs the name /
	 * content fields, 'savings' its name + view/account fields —
	 * leaving a choice clears its fields so a stale value can't
	 * leak into a later tile of that kind. */
	function onAddChoiceChange(e: Event): void {
		const sel = e.currentTarget as HTMLSelectElement;
		if (addChoice === 'savings' && sel.value !== 'savings') {
			addSavingsView = 'room';
			addSavingsAccount = '';
		}
		addChoice = sel.value;
		if (addChoice !== 'markdown') {
			addName = '';
			addContent = '';
		}
	}

	/** The Explore page's remembered last settings — its sessionStorage
	 * last-settings (the same key the page writes on every change);
	 * '' when none (the default view). A read failure is the same as
	 * none. */
	function rememberedExploreState(): string {
		try {
			return window.sessionStorage.getItem(EXPLORE_STATE_KEY) ?? '';
		} catch {
			// storage unavailable (private mode) — the default view
			return '';
		}
	}

	/** Adds the tile from the picker row (new tiles span 4 columns;
	 * row_span is left to the server's per-kind default — explore 4,
	 * markdown 2); the returned row is appended to the grid. 'newview'
	 * is not an add at all — it hands off to /explore?save_to= and
	 * returns (the caller saves the view + the tile there). */
	async function submitAdd(): Promise<void> {
		if (addChoice === '') return;
		if (addChoice === 'savings' && addSavingsView === 'appreciation' && addSavingsAccount === '') {
			addError = $_('dashboards.widget_savings_account_required');
			return;
		}
		addError = null;
		try {
			if (addChoice === 'newview') {
				// The Explore page's save panel opens pre-aimed at
				// this dashboard; saving there creates the named
				// saved view AND this tile, then returns the caller.
				await goto(resolve(`/explore?save_to=${encodeURIComponent(dashboardId)}`));
				return;
			}
			let name = '';
			let kind: WidgetKind;
			let content = '';
			if (addChoice === 'markdown') {
				// The typed name (optional — blank renders the
				// card's "Untitled") + the typed note.
				name = addName;
				kind = 'markdown';
				content = addContent;
			} else if (addChoice === 'current') {
				// The Explore page's remembered last view (the
				// default view when none): an untitled quick-add —
				// no saved view is created. The tile stores the view
				// WITHOUT its time range (round 20): this page owns
				// the cards' range.
				kind = 'explore';
				content = withoutRange(rememberedExploreState());
			} else if (addChoice === 'savings') {
				// '' content = the room view; the appreciation view
				// stores {view, account_id} as JSON (the widget
				// re-parses it to decide which view to render).
				name = addName;
				kind = 'savings';
				content =
					addSavingsView === 'appreciation'
						? JSON.stringify({ view: 'appreciation', account_id: addSavingsAccount })
						: '';
			} else {
				// A saved view: the tile takes the view's name and
				// its OWN copy of the view's state — a copy, not a
				// reference — with the time range stripped (round
				// 20): this page owns the cards' range.
				kind = 'explore';
				const sv = addSavedViews.find((x) => x.id === addChoice);
				if (sv !== undefined) {
					name = sv.name;
					content = withoutRange(sv.state);
				}
			}
			const w = await createWidget(dashboardId, { name, kind, content, span: 4 });
			widgets = [...widgets, w];
			if (dashboard !== null)
				dashboard = { ...dashboard, widget_count: dashboard.widget_count + 1 };
			addSavingsView = 'room';
			addSavingsAccount = '';
			cancelAdd();
		} catch (e) {
			addError = envelopeMessage(e);
		}
	}

	/** Auto-focuses the inline edit / add-name inputs and the tile
	 * picker when they appear. */
	function autofocus(el: HTMLInputElement | HTMLSelectElement): void {
		el.focus();
	}
</script>

<section class="space-y-4">
	<!-- Header: back to the list + the dashboard's name (the name is
	     resolved from the list — there is no single-dashboard GET) +
	     the page-owned date range picker (round 20, signed-in only,
	     top right; blank ends = all time) — a period preset select
	     (round 21) beside the free-form date inputs. -->
	<div class="flex flex-wrap items-center gap-3">
		<a
			href={resolve('/dashboards')}
			class="text-sm font-medium text-zinc-500 underline hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
		>
			{$_('dashboards.heading')}
		</a>
		{#if dashboard}
			<h1 class="text-2xl font-semibold">{dashboard.name}</h1>
		{/if}
		{#if $user}
			<div class="ml-auto flex flex-wrap items-center gap-3 text-sm">
				<label class="flex items-center gap-1.5">
					<span class="font-medium">{$_('dashboards.preset_label')}</span>
					<select
						class="w-40 rounded-md border border-zinc-300 px-3 py-1.5 dark:border-zinc-700"
						value={currentPreset()}
						onchange={(e) => applyPreset(e.currentTarget.value)}
					>
						{#each PRESET_KEYS as key (key)}
							<option value={key}>{presetLabel(key)}</option>
						{/each}
						<option value="custom">{$_('dashboards.preset_custom')}</option>
					</select>
				</label>
				<label class="flex items-center gap-1.5">
					<span class="font-medium">{$_('dashboards.range_from')}</span>
					<input
						type="date"
						class="rounded-md border border-zinc-300 px-3 py-1.5 dark:border-zinc-700"
						bind:value={rangeFrom}
					/>
				</label>
				<label class="flex items-center gap-1.5">
					<span class="font-medium">{$_('dashboards.range_to')}</span>
					<input
						type="date"
						class="rounded-md border border-zinc-300 px-3 py-1.5 dark:border-zinc-700"
						bind:value={rangeTo}
					/>
				</label>
			</div>
		{/if}
	</div>

	{#if !$user}
		<p class="text-sm text-zinc-600 dark:text-zinc-400">{$_('dashboards.sign_in')}</p>
	{:else if loading}
		<p class="text-sm text-zinc-600 dark:text-zinc-400">{$_('dashboards.loading')}</p>
	{:else if notFound}
		<p class="text-sm text-zinc-600 dark:text-zinc-400">{$_('dashboards.not_found')}</p>
	{:else if loadError}
		<p class="text-sm text-red-600 dark:text-red-400">{loadError}</p>
	{:else}
		{#if opError}
			<p class="text-sm text-red-600 dark:text-red-400">{opError}</p>
		{/if}

		<!-- The widget grid (round 7): 12 columns at md+, stacked on
		     small screens, with a fixed 120px row pitch at md+ (the
		     card bodies scroll inside). Each card's head carries the
		     name (kind badge) + the ⋯ menu (open in Explore, width /
		     height selects, move, edit, delete); the right edge,
		     bottom edge and corner are drag-resize handles (width /
		     height / both); the body is the live Explore view
		     (queried with the page's date range, round 20), the
		     sanitized markdown, or the markdown edit textarea.
		     Nameless cards render headless at rest (round 13) —
		     their head is sr-only until the card is hovered or
		     focused, so the body — a markdown card's own `# Title`
		     heading foremost — fills the whole card. -->
		<div
			class="relative grid grid-cols-1 gap-4 md:auto-rows-[120px] md:grid-cols-12 {dragMove !== null
				? 'rounded-lg ring-2 ring-sky-500/40'
				: ''}"
			bind:this={gridEl}
		>
			{#each displayWidgets as w (w.id)}
				{@const fp = footprint(w)}
				{@const moving = dragMove?.id === w.id}
				<!-- The card root; while its drag-move is live it
				     renders as the dashed hole at the live drop slot
				     (head/body/handles hidden) and the ghost follows
				     the pointer. It keeps its data-widget-id so
				     computeDropIndex's skip-by-id still excludes it
				     from the positional count. -->
				<div
					data-widget-id={w.id}
					class="group relative flex flex-col rounded-lg {spanClass(fp.span)} {rowSpanClass(
						fp.rowSpan
					)} {moving
						? 'border-2 border-dashed border-sky-500/60 bg-sky-500/5'
						: dragging?.id === w.id
							? 'border border-zinc-200 bg-white ring-1 ring-sky-500/70 dark:border-zinc-800 dark:bg-zinc-900'
							: 'border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900'}"
				>
					<!-- Compact head (rounds 7 + 13): name (truncated) + kind
					     badge, then the ⋯ overflow menu — the controls no
					     longer bleed out of a narrow card. In edit mode the
					     name input + Save / Cancel take the right side and
					     the ⋯ button hides. The row is ALSO the round-8
					     drag-move surface (cursor-grab; startMove ignores
					     presses on its interactive children). A NAMELESS card
					     keeps the head out of the flow at rest (sr-only —
					     the ⋯ stays keyboard-reachable) so its body — a
					     markdown card's own `# Title` heading foremost —
					     fills the whole card; the head slides back in when
					     the card is hovered or has focus (group-hover /
					     group-focus-within on the root), or whenever its
					     menu is open / it is being edited. The row's
					     padding lives on its children, not the row:
					     the not-sr-only reveal sets padding:0 on the
					     row itself, which would beat the row's own
					     px/py. -->
					<div
						class="flex cursor-grab touch-none items-center gap-2 border-b border-zinc-200 active:cursor-grabbing dark:border-zinc-800 {moving
							? 'hidden'
							: w.name === ''
								? menuId === w.id || editingId === w.id
									? ''
									: 'sr-only group-focus-within:not-sr-only group-hover:not-sr-only'
								: ''}"
						role="group"
						aria-label={$_('dashboards.widget_drag_move')}
						title={$_('dashboards.widget_drag_move')}
						onpointerdown={(e) => startMove(e, w)}
					>
						<div class="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5">
							{#if editingId === w.id}
								<input
									class="min-w-0 flex-1 rounded-md border border-zinc-300 px-2 py-1 text-sm dark:border-zinc-700"
									bind:value={draftName}
									use:autofocus
									aria-label={$_('dashboards.widget_name')}
									onkeydown={(e) => {
										if (e.key === 'Enter') void saveEdit(w);
										if (e.key === 'Escape') cancelEdit();
									}}
								/>
							{:else if w.name === ''}
								<!-- Nameless widget: the markdown body can
								     carry the "title" — a muted placeholder
								     stands in here. -->
								<h2 class="truncate text-sm font-semibold text-zinc-400 italic dark:text-zinc-500">
									{$_('dashboards.widget_untitled')}
								</h2>
							{:else}
								<h2 class="truncate text-sm font-semibold">{w.name}</h2>
								<span
									class="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
								>
									{w.kind === 'explore'
										? $_('dashboards.kind_explore')
										: w.kind === 'savings'
											? $_('dashboards.kind_savings')
											: $_('dashboards.kind_markdown')}
								</span>
							{/if}
						</div>
						<div class="flex shrink-0 items-center gap-2 py-1.5 pr-3">
							{#if editingId === w.id}
								<button
									class="shrink-0 font-medium text-emerald-600 underline dark:text-emerald-400"
									type="button"
									onclick={() => void saveEdit(w)}
								>
									{$_('dashboards.widget_save')}
								</button>
								<button
									class="shrink-0 font-medium text-zinc-600 underline dark:text-zinc-400"
									type="button"
									onclick={cancelEdit}
								>
									{$_('dashboards.widget_cancel')}
								</button>
							{:else}
								<div class="relative shrink-0">
									<button
										class="rounded-md px-1.5 py-0.5 text-base leading-none text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
										type="button"
										aria-label={$_('dashboards.widget_menu')}
										aria-expanded={menuId === w.id}
										onclick={() => (menuId = menuId === w.id ? null : w.id)}
									>
										⋯
									</button>
									{#if menuId === w.id}
										<!-- Click-catcher: any click outside the panel
										     closes the menu (z-20, below the z-30 panel). -->
										<div
											class="fixed inset-0 z-20"
											aria-hidden="true"
											onclick={() => (menuId = null)}
										></div>
										<div
											class="absolute top-full right-0 z-30 mt-1 w-48 rounded-md border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-800 dark:bg-zinc-900"
											role="menu"
										>
											{#if w.kind === 'explore'}
												<a
													href={resolve(`/explore?${serializeStateForLink(parseState(w.content))}`)}
													class="block px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
													role="menuitem"
													onclick={() => (menuId = null)}
												>
													{$_('dashboards.widget_open_explore')}
												</a>
												<div class="my-1 border-t border-zinc-200 dark:border-zinc-800"></div>
											{/if}
											<label
												class="flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-sm text-zinc-700 dark:text-zinc-300"
											>
												{$_('dashboards.widget_width')}
												<select
													class="rounded-md border border-zinc-300 bg-white px-1.5 py-0.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
													value={fp.span}
													aria-label={$_('dashboards.widget_width')}
													onchange={(e) => {
														menuId = null;
														void resize(w, Number(e.currentTarget.value));
													}}
												>
													{#each WIDTH_OPTIONS as n (n)}
														<option value={n}>{$_('dashboards.size_n', { values: { n } })}</option>
													{/each}
												</select>
											</label>
											<label
												class="flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-sm text-zinc-700 dark:text-zinc-300"
											>
												{$_('dashboards.widget_height')}
												<select
													class="rounded-md border border-zinc-300 bg-white px-1.5 py-0.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
													value={fp.rowSpan}
													aria-label={$_('dashboards.widget_height')}
													onchange={(e) => {
														menuId = null;
														void resizeHeight(w, Number(e.currentTarget.value));
													}}
												>
													{#each HEIGHT_OPTIONS as n (n)}
														<option value={n}>{$_('dashboards.height_n', { values: { n } })}</option
														>
													{/each}
												</select>
											</label>
											<div class="my-1 border-t border-zinc-200 dark:border-zinc-800"></div>
											<button
												class="block w-full px-3 py-1.5 text-left text-sm text-zinc-700 hover:bg-zinc-100 disabled:text-zinc-400 disabled:hover:bg-transparent dark:text-zinc-300 dark:hover:bg-zinc-800 dark:disabled:text-zinc-600"
												type="button"
												role="menuitem"
												aria-label={$_('dashboards.widget_move_left')}
												disabled={widgets[0]?.id === w.id}
												onclick={() => {
													menuId = null;
													void move(w, -1);
												}}
											>
												{$_('dashboards.widget_move_left')}
											</button>
											<button
												class="block w-full px-3 py-1.5 text-left text-sm text-zinc-700 hover:bg-zinc-100 disabled:text-zinc-400 disabled:hover:bg-transparent dark:text-zinc-300 dark:hover:bg-zinc-800 dark:disabled:text-zinc-600"
												type="button"
												role="menuitem"
												aria-label={$_('dashboards.widget_move_right')}
												disabled={widgets.at(-1)?.id === w.id}
												onclick={() => {
													menuId = null;
													void move(w, 1);
												}}
											>
												{$_('dashboards.widget_move_right')}
											</button>
											<div class="my-1 border-t border-zinc-200 dark:border-zinc-800"></div>
											<button
												class="block w-full px-3 py-1.5 text-left text-sm text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
												type="button"
												role="menuitem"
												aria-label={$_('dashboards.widget_edit')}
												onclick={() => {
													menuId = null;
													startEdit(w);
												}}
											>
												{$_('dashboards.widget_edit')}
											</button>
											<button
												class="block w-full px-3 py-1.5 text-left text-sm text-red-600 hover:bg-zinc-100 dark:text-red-400 dark:hover:bg-zinc-800"
												type="button"
												role="menuitem"
												aria-label={$_('dashboards.widget_delete')}
												onclick={() => {
													menuId = null;
													void removeWidget(w);
												}}
											>
												{$_('dashboards.widget_delete')}
											</button>
										</div>
									{/if}
								</div>
							{/if}
						</div>
					</div>
					<div class="min-h-0 flex-1 overflow-y-auto p-3 {moving ? 'hidden' : ''}">
						{#if editingId === w.id && w.kind === 'markdown'}
							<textarea
								class="min-h-32 w-full rounded-md border border-zinc-300 px-2 py-1.5 font-mono text-xs dark:border-zinc-700"
								bind:value={draftContent}
								onkeydown={(e) => {
									if (e.key === 'Escape') cancelEdit();
									if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void saveEdit(w);
								}}></textarea>
						{:else if w.kind === 'explore'}
							<!-- The page range overrides the state's
							     dates (round 20): new tiles carry no
							     range at all; a legacy tile's stored
							     dates are ignored while the picker
							     speaks. -->
							<ExploreView state={parseState(w.content)} {names} {rangeFrom} {rangeTo} />
						{:else if w.kind === 'savings'}
							<SavingsWidget content={w.content} />
						{:else if w.kind === 'markdown'}
							<article class="prose prose-sm dark:prose-invert">
								<!-- eslint-disable-next-line svelte/no-at-html-tags — safe: renderMarkdown() sanitizes via a strict DOMPurify allowlist (ALLOWED_TAGS, href-only attrs, scheme-locked URIs, no data-attrs); replacing it with static markup would degrade the markdown — see src/lib/markdown.ts -->
								{@html renderMarkdown(w.content)}
							</article>
						{/if}
					</div>
					<!-- Drag-resize handles (round 7): right edge = width,
					     bottom edge = height, the corner = both. The 6px
					     overshoots stay inside the 16px grid gap; pointer
					     capture + the grid-unit math live in startDrag. -->
					<div
						class="absolute inset-y-0 -right-[6px] w-3 cursor-ew-resize touch-none {moving
							? 'hidden'
							: ''}"
						role="separator"
						aria-orientation="vertical"
						aria-label={$_('dashboards.handle_width')}
						onpointerdown={(e) => startDrag(e, w, 'x')}
					></div>
					<div
						class="absolute inset-x-0 -bottom-[6px] h-3 cursor-ns-resize touch-none {moving
							? 'hidden'
							: ''}"
						role="separator"
						aria-orientation="horizontal"
						aria-label={$_('dashboards.handle_height')}
						onpointerdown={(e) => startDrag(e, w, 'y')}
					></div>
					<div
						class="absolute -right-[6px] -bottom-[6px] h-3 w-3 cursor-nwse-resize touch-none {moving
							? 'hidden'
							: ''}"
						role="separator"
						aria-label={$_('dashboards.handle_corner')}
						onpointerdown={(e) => startDrag(e, w, 'xy')}
					></div>
				</div>
			{:else}
				<p class="text-sm text-zinc-500 md:col-span-12 dark:text-zinc-400">
					{$_('dashboards.no_widgets')}
				</p>
			{/each}
			<!-- The grid's bounds while a drag-move is live
			     (rounds 11-12): the ring on the grid above is the
			     outer edge, and this overlay draws the 12 column
			     slot frames — each at a card's exact footprint
			     width, so a card flush-fills its slot and the
			     gutters sit between slots; without them the empty
			     space past a wide card looks like room to drop
			     next to it, but the card only snaps inside the 12
			     columns. Absolutely positioned with no grid area
			     (its containing block is the grid's padding box)
			     + pointer-events-none, so it never affects the
			     grid's layout or steals a card / handle pointer
			     target. md+ only — below md the grid is one
			     stacked column. -->
			{#if dragMove !== null}
				<div class="pointer-events-none absolute inset-0 hidden md:block" aria-hidden="true">
					{#each gridSlots as slot (slot.left)}
						<div
							class="absolute inset-y-0 rounded-lg border border-sky-500/40 bg-sky-500/5"
							style="left: {slot.left}px; width: {slot.width}px;"
						></div>
					{/each}
				</div>
			{/if}
		</div>
		<!-- Drag ghost (round 9): a light clone of the dragged card
		     that follows the pointer — the card itself sits in the
		     grid as the dashed hole at the live drop slot. fixed
		     (viewport-relative) positioning keeps it glued to the
		     pointer; pointer-events: none so it never intercepts
		     the grid's pointer targets; aria-hidden — it is a
		     visual echo of a card the user already holds. -->
		{#if dragMove !== null && draggedWidget !== null && dragMove.width > 0}
			{@const preview = draggedWidget.kind === 'markdown' ? ghostLine(draggedWidget) : ''}
			<div
				class="pointer-events-none fixed z-40 flex flex-col overflow-hidden rounded-lg border border-zinc-300 bg-white opacity-90 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
				style="left: {dragMove.x - dragMove.dx}px; top: {dragMove.y -
					dragMove.dy}px; width: {dragMove.width}px; height: {dragMove.height}px;"
				aria-hidden="true"
			>
				<div
					class="flex min-w-0 items-center gap-2 border-b border-zinc-200 px-3 py-1.5 dark:border-zinc-800"
				>
					{#if draggedWidget.name === ''}
						<h2 class="truncate text-sm font-semibold text-zinc-400 italic dark:text-zinc-500">
							{$_('dashboards.widget_untitled')}
						</h2>
					{:else}
						<h2 class="truncate text-sm font-semibold">{draggedWidget.name}</h2>
						<span
							class="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
						>
							{draggedWidget.kind === 'explore'
								? $_('dashboards.kind_explore')
								: draggedWidget.kind === 'savings'
									? $_('dashboards.kind_savings')
									: $_('dashboards.kind_markdown')}
						</span>
					{/if}
				</div>
				{#if preview !== ''}
					<p class="truncate px-3 py-1.5 text-sm text-zinc-500 dark:text-zinc-400">{preview}</p>
				{/if}
			</div>
		{/if}
		<!-- "Add a tile" (round 17): the titled box below the grid.
		     At rest it is the title + one button; opened it is the
		     title + ONE row — the tile picker (the caller's saved
		     views, "Add current view", "Create new view", "Markdown
		     note"), Add, Cancel. Picking a saved view names the tile
		     after the view and copies its state; "Add current view"
		     quick-adds the Explore page's remembered view untitled;
		     "Create new view" hands off to /explore?save_to=; only
		     "Markdown note" reveals fields (name + textarea) below
		     the row. New tiles span 4 columns. -->
		{#if adding}
			<div
				class="space-y-3 rounded-lg border border-dashed border-zinc-300 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-900"
			>
				<h2 class="text-sm font-semibold text-zinc-700 dark:text-zinc-300">
					{$_('dashboards.widget_add_title')}
				</h2>
				{#if addError}
					<p class="text-sm text-red-600 dark:text-red-400">{addError}</p>
				{/if}
				<div class="flex flex-wrap items-center gap-3">
					<select
						class="w-64 rounded-md border border-zinc-300 px-3 py-1.5 text-sm dark:border-zinc-700"
						value={addChoice}
						onchange={onAddChoiceChange}
						use:autofocus
					>
						<option value="" disabled>{$_('dashboards.widget_add_choice')}</option>
						{#each addSavedViews as sv (sv.id)}
							<option value={sv.id}>{sv.name}</option>
						{/each}
						<option value="current">{$_('dashboards.widget_add_current')}</option>
						<option value="newview">{$_('dashboards.widget_add_new_view')}</option>
						<option value="markdown">{$_('dashboards.widget_add_markdown')}</option>
						<option value="savings">{$_('dashboards.widget_add_savings')}</option>
					</select>
					<button
						class="rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
						type="button"
						disabled={addChoice === ''}
						onclick={() => void submitAdd()}
					>
						{$_('dashboards.widget_add_button')}
					</button>
					<button
						class="text-sm font-medium text-zinc-600 underline dark:text-zinc-400"
						type="button"
						onclick={cancelAdd}
					>
						{$_('dashboards.widget_cancel')}
					</button>
				</div>
				{#if addChoice === 'markdown'}
					<!-- The only choice with fields below the row: a
					     name (optional — blank renders "Untitled") + the
					     markdown note. -->
					<div class="space-y-3">
						<input
							class="w-64 rounded-md border border-zinc-300 px-3 py-1.5 text-sm dark:border-zinc-700"
							bind:value={addName}
							placeholder={$_('dashboards.widget_name_placeholder')}
							use:autofocus
							onkeydown={(e) => {
								if (e.key === 'Enter') void submitAdd();
							}}
						/>
						<textarea
							class="min-h-32 w-full rounded-md border border-zinc-300 px-2 py-1.5 font-mono text-xs dark:border-zinc-700"
							bind:value={addContent}
							placeholder={$_('dashboards.widget_content_placeholder')}></textarea>
					</div>
				{/if}
				{#if addChoice === 'savings'}
					<!-- The room view stores '' content; the
					     appreciation view stores {view, account_id} as
					     JSON (the widget re-parses it to pick its view). -->
					<div class="space-y-3">
						<input
							class="w-64 rounded-md border border-zinc-300 px-3 py-1.5 text-sm dark:border-zinc-700"
							bind:value={addName}
							placeholder={$_('dashboards.widget_name_placeholder')}
							use:autofocus
							onkeydown={(e) => {
								if (e.key === 'Enter') void submitAdd();
							}}
						/>
						<div class="flex flex-wrap items-center gap-3">
							<label class="flex items-center gap-1.5">
								<span class="font-medium">{$_('dashboards.widget_savings_view_label')}</span>
								<select
									class="rounded-md border border-zinc-300 px-3 py-1.5 dark:border-zinc-700"
									bind:value={addSavingsView}
								>
									<option value="room">{$_('dashboards.widget_savings_view_room')}</option>
									<option value="appreciation"
										>{$_('dashboards.widget_savings_view_appreciation')}</option
									>
								</select>
							</label>
							{#if addSavingsView === 'appreciation'}
								<label class="flex items-center gap-1.5">
									<span class="font-medium">{$_('dashboards.widget_savings_account_label')}</span>
									<select
										class="rounded-md border border-zinc-300 px-3 py-1.5 dark:border-zinc-700"
										bind:value={addSavingsAccount}
									>
										<option value="" disabled
											>{$_('dashboards.widget_savings_account_placeholder')}</option
										>
										{#each planAccounts as a (a.id)}
											<option value={a.id}>{a.name} ({a.currency})</option>
										{/each}
									</select>
								</label>
							{/if}
						</div>
					</div>
				{/if}
			</div>
		{:else}
			<div
				class="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-zinc-300 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-900"
			>
				<h2 class="text-sm font-semibold text-zinc-700 dark:text-zinc-300">
					{$_('dashboards.widget_add_title')}
				</h2>
				<button
					class="rounded-md border border-zinc-300 px-3 py-1.5 text-sm dark:border-zinc-700"
					type="button"
					onclick={startAdd}
				>
					{$_('dashboards.widget_add_button')}
				</button>
			</div>
		{/if}
	{/if}
</section>
