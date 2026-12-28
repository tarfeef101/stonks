import { type Mock, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	ApiError,
	api,
	pagingQuery,
	setTokenProvider,
	setUnauthorizedHandler
} from '#lib/api/client';

function response(body: unknown, status: number) {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
		text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
	} as unknown as Response;
}

describe('pagingQuery', () => {
	it('builds the ?limit=&offset= suffix (URLSearchParams order)', () => {
		expect(pagingQuery()).toBe('');
		expect(pagingQuery(50)).toBe('?limit=50');
		expect(pagingQuery(undefined, 20)).toBe('?offset=20');
		expect(pagingQuery(50, 20)).toBe('?limit=50&offset=20');
	});
});

describe('api', () => {
	let fetchMock: ReturnType<typeof vi.fn>;
	let unauthorized: Mock<() => void>;

	beforeEach(() => {
		fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		unauthorized = vi.fn<() => void>();
		setTokenProvider(() => null);
		setUnauthorizedHandler(unauthorized);
	});

	it('attaches the bearer token from the provider when present', async () => {
		setTokenProvider(() => 'tok123');
		fetchMock.mockResolvedValue(response({ ok: true }, 200));
		await api('/v1/budgets');
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/v1/budgets');
		const headers = new Headers(init.headers);
		expect(headers.get('authorization')).toBe('Bearer tok123');
		expect(headers.get('accept')).toBe('application/json');
	});

	it('sends unauthenticated when the provider has no token', async () => {
		fetchMock.mockResolvedValue(response({ ok: true }, 200));
		await api('/v1/budgets');
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		const headers = new Headers(init.headers);
		expect(headers.has('authorization')).toBe(false);
	});

	it('JSON-serialises object bodies and sets the content type', async () => {
		fetchMock.mockResolvedValue(response({ id: 'x' }, 201));
		await api('/v1/accounts', { method: 'POST', body: { name: 'A', type: 'cash' } });
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		const headers = new Headers(init.headers);
		expect(headers.get('content-type')).toBe('application/json');
		expect(init.body).toBe(JSON.stringify({ name: 'A', type: 'cash' }));
	});

	it('passes string bodies through as-is (no JSON double-encoding)', async () => {
		fetchMock.mockResolvedValue(response({ ok: true }, 200));
		await api('/v1/imports', { method: 'POST', body: 'raw,csv,here' });
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(init.body).toBe('raw,csv,here');
		const headers = new Headers(init.headers);
		expect(headers.has('content-type')).toBe(false);
	});

	it('passes FormData through (multipart upload path)', async () => {
		fetchMock.mockResolvedValue(response({ ok: true }, 200));
		const fd = new FormData();
		fd.append('file', 'x');
		await api('/v1/imports', { method: 'POST', body: fd });
		const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(init.body).toBe(fd);
	});

	it('returns parsed JSON on 2xx and undefined on 204', async () => {
		fetchMock.mockResolvedValueOnce(response({ a: 1 }, 200));
		fetchMock.mockResolvedValueOnce(response(null, 204));
		await expect(api<{ a: number }>('/v1/x')).resolves.toEqual({ a: 1 });
		await expect(api<unknown>('/v1/x', { method: 'DELETE' })).resolves.toBeUndefined();
	});

	it('throws ApiError with the status and body on non-2xx', async () => {
		fetchMock.mockResolvedValue(response({ error: { code: 'conflict', message: 'exists' } }, 409));
		const p = api('/v1/accounts', { method: 'POST', body: {} });
		await expect(p).rejects.toBeInstanceOf(ApiError);
		await expect(api('/v1/accounts', { method: 'POST', body: {} })).rejects.toThrow(/API 409: /);
	});

	it('reports 401s to the installed handler (and only 401s)', async () => {
		fetchMock.mockResolvedValue(response('denied', 401));
		await expect(api('/v1/budgets')).rejects.toBeInstanceOf(ApiError);
		expect(unauthorized).toHaveBeenCalledTimes(1);

		fetchMock.mockResolvedValue(response('forbidden', 403));
		await expect(api('/v1/budgets')).rejects.toBeInstanceOf(ApiError);
		expect(unauthorized).toHaveBeenCalledTimes(1);
	});

	it('does not throw when no handler is installed and the request 401s', async () => {
		setUnauthorizedHandler(null);
		fetchMock.mockResolvedValue(response('denied', 401));
		await expect(api('/v1/budgets')).rejects.toMatchObject({ status: 401 });
	});
});
