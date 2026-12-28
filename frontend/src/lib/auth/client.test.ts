// auth/client — the OIDC session wrapper. oidc-client-ts is mocked out:
// these tests exercise the wrapper's own rules (double-click guard, the
// return-to stash, the 401 → sessionExpired wiring), not the SDK. The
// wrapper's module-level state (memoized manager, in-flight flags, the
// post-callback grace window) would leak between tests, so every test gets
// a fresh module via vi.resetModules() + dynamic import.
import { get } from 'svelte/store';
import { User } from 'oidc-client-ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ManagerMock = {
	getUser: ReturnType<typeof vi.fn>;
	events: {
		addUserLoaded: (fn: (u: unknown) => void) => void;
		addUserUnloaded: (fn: () => void) => void;
		addUserSignedOut: (fn: () => void) => void;
	};
	signinRedirect: ReturnType<typeof vi.fn>;
	signinCallback: ReturnType<typeof vi.fn>;
	removeUser: ReturnType<typeof vi.fn>;
	signoutRedirect: ReturnType<typeof vi.fn>;
};

// Shared mock state. vi.mock factories are hoisted above imports, so the
// state they read must come from vi.hoisted (ordinary top-level bindings
// would hit a TDZ).
const mocks = vi.hoisted(() => ({
	config: {
		oidc: { issuer: 'https://idp.example/realms/finance', client_id: 'finance-spa' }
	} as { oidc: { issuer: string; client_id: string; audience?: string } },
	// What UserManager.getUser() resolves to (the "persisted" session).
	user: null as unknown,
	// What signinCallback(url) settles with / rejects with.
	callbackResult: null as unknown,
	callbackError: null as unknown,
	events: {
		userLoaded: [] as Array<(u: unknown) => void>,
		userUnloaded: [] as Array<() => void>,
		userSignedOut: [] as Array<() => void>
	},
	managers: [] as ManagerMock[],
	options: [] as Array<Record<string, unknown>>
}));

vi.mock('oidc-client-ts', () => {
	function makeManager(): ManagerMock {
		return {
			getUser: vi.fn(async () => mocks.user),
			events: {
				addUserLoaded: (fn) => mocks.events.userLoaded.push(fn),
				addUserUnloaded: (fn) => mocks.events.userUnloaded.push(fn),
				addUserSignedOut: (fn) => mocks.events.userSignedOut.push(fn)
			},
			signinRedirect: vi.fn(async () => undefined),
			signinCallback: vi.fn(async () => {
				if (mocks.callbackError !== null) throw mocks.callbackError;
				return mocks.callbackResult;
			}),
			removeUser: vi.fn(async () => undefined),
			signoutRedirect: vi.fn(async () => undefined)
		};
	}
	// The user fixtures below are built through the constructor; the mock
	// only needs to hand back an object carrying the given fields.
	class User {
		constructor(args: Record<string, unknown>) {
			Object.assign(this, args);
		}
	}
	return {
		User,
		UserManager: vi.fn(function (this: unknown, options: Record<string, unknown>) {
			const m = makeManager();
			mocks.managers.push(m);
			mocks.options.push(options);
			return m;
		}),
		WebStorageStateStore: vi.fn(function (this: unknown) {
			return {};
		})
	};
});

vi.mock('#lib/public-config', () => ({
	getPublicConfig: vi.fn(async () => mocks.config)
}));

// The SDK's User carries getter-only members (expired, scopes) and methods
// (toStorageString) a plain object literal cannot satisfy, so the fixtures
// go through the (mocked) constructor instead.
const userArgs = {
	access_token: 'tok-1',
	id_token: 'idt-1',
	session_state: null,
	scope: 'openid profile email',
	token_type: 'Bearer',
	expires_at: 4_102_444_800_000,
	profile: {
		sub: 's1',
		iss: 'https://idp.example/realms/finance',
		aud: 'finance-spa',
		exp: 4_102_444_800,
		iat: 1_798_444_800,
		name: 'Test User',
		email: 't@example.com'
	}
};

const USER = new User(userArgs);
const USER2 = new User({ ...userArgs, access_token: 'tok-2', id_token: 'idt-2' });

function userWith(profile: Record<string, unknown>): User {
	return new User({ ...userArgs, profile: profile as User['profile'] });
}

function jsonResponse(body: unknown, status: number): Response {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
		text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
	} as unknown as Response;
}

function manager(): ManagerMock {
	return mocks.managers.at(-1) as ManagerMock;
}

async function load() {
	return import('#lib/auth/client');
}

async function loadApi() {
	return import('#lib/api/client');
}

/** Settle the microtask chains of the mocked async client()/signinRedirect
 * without advancing the fake clock (the 5 s backstop must NOT fire). */
async function flushPromises(): Promise<void> {
	await vi.advanceTimersByTimeAsync(0);
	await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
	vi.resetModules();
	vi.useFakeTimers();
	localStorage.clear();
	mocks.config = {
		oidc: { issuer: 'https://idp.example/realms/finance', client_id: 'finance-spa' }
	};
	mocks.user = null;
	mocks.callbackResult = null;
	mocks.callbackError = null;
	mocks.managers.length = 0;
	mocks.options.length = 0;
	mocks.events.userLoaded.length = 0;
	mocks.events.userUnloaded.length = 0;
	mocks.events.userSignedOut.length = 0;
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('initSession', () => {
	it('restores the persisted user and subscribes to the user lifecycle events', async () => {
		mocks.user = USER;
		const mod = await load();
		await mod.initSession();
		expect(get(mod.user)).toEqual(USER);

		mocks.events.userLoaded[0](USER2);
		expect(get(mod.user)?.access_token).toBe('tok-2');

		mocks.events.userUnloaded[0]();
		expect(get(mod.user)).toBeNull();
	});

	it('builds the UserManager from the public-config OIDC settings', async () => {
		mocks.config = { oidc: { issuer: 'iss', client_id: 'cid', audience: 'aud' } };
		const mod = await load();
		await mod.initSession();
		expect(mocks.options[0]).toMatchObject({
			authority: 'iss',
			client_id: 'cid',
			redirect_uri: `${window.location.origin}/auth/callback`,
			post_logout_redirect_uri: `${window.location.origin}/`,
			response_type: 'code',
			scope: 'openid profile email',
			loadUserInfo: false,
			automaticSilentRenew: true,
			extraQueryParams: { audience: 'aud' }
		});
	});

	it('omits extraQueryParams entirely when the deployment has no audience', async () => {
		const mod = await load();
		await mod.initSession();
		expect(mocks.options[0]).not.toHaveProperty('extraQueryParams');
	});
});

describe('login', () => {
	it('ignores double clicks while a redirect is in flight (5 s backstop releases it)', async () => {
		const mod = await load();
		mod.login('/budgets');
		mod.login('/budgets'); // second click inside the in-flight window
		await flushPromises();
		expect(manager().signinRedirect).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(5000); // backstop timer clears the guard
		mod.login('/budgets');
		await flushPromises();
		expect(manager().signinRedirect).toHaveBeenCalledTimes(2);
	});

	it('passes the audience to the authorize request only when set', async () => {
		mocks.config = { oidc: { issuer: 'iss', client_id: 'cid', audience: 'aud' } };
		const mod = await load();
		mod.login();
		await flushPromises();
		expect(manager().signinRedirect).toHaveBeenCalledWith({
			extraQueryParams: { audience: 'aud' }
		});
	});

	it('stashes only the pathname (query/hash are dropped)', async () => {
		const mod = await load();
		mod.login('/budgets?month=2026-01#top');
		expect(localStorage.getItem('ftrk-return-to')).toBe('/budgets');
		expect(mod.readReturnTo()).toBe('/budgets');
	});

	it('a login without a target clears a stale stash', async () => {
		localStorage.setItem('ftrk-return-to', '/old');
		const mod = await load();
		mod.login();
		expect(localStorage.getItem('ftrk-return-to')).toBeNull();
	});
});

describe('readReturnTo', () => {
	it('enforces the same-origin relative-path rule', async () => {
		const mod = await load();
		for (const raw of ['https://evil.com', '//evil.com', 'relative', '']) {
			localStorage.setItem('ftrk-return-to', raw);
			expect(mod.readReturnTo(), raw).toBeNull();
		}
		localStorage.removeItem('ftrk-return-to');
		expect(mod.readReturnTo()).toBeNull();
		localStorage.setItem('ftrk-return-to', '/ok/path');
		expect(mod.readReturnTo()).toBe('/ok/path');
	});

	it('clearReturnTo drops the stash', async () => {
		const mod = await load();
		localStorage.setItem('ftrk-return-to', '/ok');
		mod.clearReturnTo();
		expect(mod.readReturnTo()).toBeNull();
	});
});

describe('401 handling (sessionExpired flag)', () => {
	it('a 401 with a local session raises sessionExpired and the token rides on the request', async () => {
		mocks.user = USER;
		const mod = await load();
		await mod.initSession();
		const { api } = await loadApi();

		// The procedure type goes on vi.fn so mock.calls is a 2-tuple the
		// assertions below can read; the implementation ignores its args.
		const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
			jsonResponse('denied', 401)
		);
		vi.stubGlobal('fetch', fetchMock);
		await expect(api('/v1/settings')).rejects.toMatchObject({ status: 401 });
		expect(get(mod.sessionExpired)).toBe(true);

		const headers = new Headers((fetchMock.mock.calls[0] as [string, RequestInit])[1].headers);
		expect(headers.get('authorization')).toBe('Bearer tok-1');
	});

	it('a 401 with NO local session never raises it (the pages fail open instead)', async () => {
		const mod = await load();
		await mod.initSession(); // getUser → null
		const { api } = await loadApi();

		// The procedure type goes on vi.fn so mock.calls is a 2-tuple the
		// assertions below can read; the implementation ignores its args.
		const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
			jsonResponse('denied', 401)
		);
		vi.stubGlobal('fetch', fetchMock);
		await expect(api('/v1/settings')).rejects.toMatchObject({ status: 401 });
		expect(get(mod.sessionExpired)).toBe(false);

		const headers = new Headers((fetchMock.mock.calls[0] as [string, RequestInit])[1].headers);
		expect(headers.has('authorization')).toBe(false);
	});

	it('the token provider tracks the reactive user (no header once signed out)', async () => {
		mocks.user = USER;
		const mod = await load();
		await mod.initSession();
		const { api } = await loadApi();

		const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
			jsonResponse({ ok: true }, 200)
		);
		vi.stubGlobal('fetch', fetchMock);
		await api('/v1/settings');
		await api('/v1/settings');
		mocks.events.userUnloaded[0]();
		await api('/v1/settings');

		const auth = (i: number) =>
			new Headers((fetchMock.mock.calls[i] as [string, RequestInit])[1].headers).get(
				'authorization'
			);
		expect(auth(0)).toBe('Bearer tok-1');
		expect(auth(1)).toBe('Bearer tok-1');
		expect(auth(2)).toBeNull();
	});
});

describe('signInCallback', () => {
	it('stores the exchanged user, clears the flag, and suppresses 401s in the grace window', async () => {
		mocks.user = USER;
		const mod = await load();
		await mod.initSession();
		// Simulate the race: the pre-login token 401s while the layout
		// settles, before the exchange completes.
		mod.sessionExpired.set(true);

		mocks.callbackResult = USER2;
		await mod.signInCallback();
		expect(manager().signinCallback).toHaveBeenCalledWith(window.location.href);
		expect(get(mod.user)).toEqual(USER2);
		expect(get(mod.sessionExpired)).toBe(false);

		const { api } = await loadApi();
		// The procedure type goes on vi.fn so mock.calls is a 2-tuple the
		// assertions below can read; the implementation ignores its args.
		const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
			jsonResponse('denied', 401)
		);
		vi.stubGlobal('fetch', fetchMock);

		// Inside the 5 s grace window the late 401 is expected, not an expiry.
		await expect(api('/v1/settings')).rejects.toMatchObject({ status: 401 });
		expect(get(mod.sessionExpired)).toBe(false);

		// After the window, 401s raise it again (the session is now "stale").
		vi.advanceTimersByTime(5000);
		await expect(api('/v1/settings')).rejects.toMatchObject({ status: 401 });
		expect(get(mod.sessionExpired)).toBe(true);
	});

	it('on a failed exchange: clears the stale user, calls removeUser, and rethrows', async () => {
		mocks.user = USER;
		const mod = await load();
		await mod.initSession();
		mocks.callbackError = new Error('state mismatch');

		await expect(mod.signInCallback()).rejects.toThrow('state mismatch');
		expect(manager().removeUser).toHaveBeenCalledTimes(1);
		expect(get(mod.user)).toBeNull();
	});
});

describe('logout', () => {
	it('clears the local user BEFORE the IdP redirect, passing the id token hint', async () => {
		mocks.user = USER;
		const mod = await load();
		await mod.initSession();

		await mod.logout();
		expect(get(mod.user)).toBeNull();
		expect(manager().signoutRedirect).toHaveBeenCalledWith({
			id_token_hint: 'idt-1',
			post_logout_redirect_uri: `${window.location.origin}/`
		});
	});
});

describe('displayName', () => {
	it('prefers the name claim, falls back to email, else empty', async () => {
		const mod = await load();
		expect(mod.displayName(null)).toBe('');
		expect(mod.displayName(userWith({ name: 'Test User' }))).toBe('Test User');
		expect(mod.displayName(userWith({ name: '', email: 't@example.com' }))).toBe('t@example.com');
		expect(mod.displayName(userWith({ sub: 's1' }))).toBe('');
	});
});
