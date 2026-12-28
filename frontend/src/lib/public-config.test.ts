import { beforeEach, describe, expect, it, vi } from 'vitest';

function jsonResponse(body: unknown, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body
	} as unknown as Response;
}

const CONFIG = {
	oidc: { issuer: 'http://localhost:18081/realms/finance', client_id: 'finance-spa' }
};

describe('getPublicConfig', () => {
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		// The module memoizes into module scope — a fresh module per test.
		vi.resetModules();
		fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
	});

	it('resolves a valid config', async () => {
		fetchMock.mockResolvedValue(jsonResponse(CONFIG));
		const mod = await import('#lib/public-config');
		await expect(mod.getPublicConfig()).resolves.toEqual(CONFIG);
	});

	it('keeps an audience field when the deployment has one', async () => {
		fetchMock.mockResolvedValue(
			jsonResponse({ oidc: { issuer: 'i', client_id: 'c', audience: 'aud' } })
		);
		const mod = await import('#lib/public-config');
		const cfg = await mod.getPublicConfig();
		expect(cfg.oidc.audience).toBe('aud');
	});

	it('fetches the same-origin endpoint unauthenticated, with an Accept header', async () => {
		fetchMock.mockResolvedValue(jsonResponse(CONFIG));
		const mod = await import('#lib/public-config');
		await mod.getPublicConfig();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/v1/public-config');
		const headers = new Headers(init.headers);
		expect(headers.get('accept')).toBe('application/json');
		expect(headers.has('authorization')).toBe(false);
	});

	it('memoizes: a second call does not re-fetch', async () => {
		fetchMock.mockResolvedValue(jsonResponse(CONFIG));
		const mod = await import('#lib/public-config');
		await mod.getPublicConfig();
		await mod.getPublicConfig();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('rejects HTTP failures and does not cache the failure (a retry re-fetches)', async () => {
		fetchMock.mockResolvedValueOnce(jsonResponse('oops', 500));
		fetchMock.mockResolvedValueOnce(jsonResponse(CONFIG));
		const mod = await import('#lib/public-config');
		await expect(mod.getPublicConfig()).rejects.toThrow('app configuration unavailable (HTTP 500)');
		await expect(mod.getPublicConfig()).resolves.toEqual(CONFIG);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('rejects when the required OIDC fields are missing (and allows a retry)', async () => {
		fetchMock.mockResolvedValueOnce(jsonResponse({ oidc: { issuer: '', client_id: 'c' } }));
		fetchMock.mockResolvedValueOnce(jsonResponse({}));
		const mod = await import('#lib/public-config');
		await expect(mod.getPublicConfig()).rejects.toThrow(
			'app configuration is missing required OIDC settings'
		);
		await expect(mod.getPublicConfig()).rejects.toThrow(
			'app configuration is missing required OIDC settings'
		);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});
