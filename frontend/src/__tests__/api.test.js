import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fetchApi, setAuthToken, clearAuthToken, registerGlobalNotify } from '../utils/api';
import { runLeadBatches } from '../utils/leadBulkWork';

/**
 * frontend/src/utils/api.js — fetchApi wrapper contract
 *
 * What's tested
 *   - JSON Content-Type is always set
 *   - Authorization: Bearer <token> is added when an in-memory token is present
 *     (post-#343 hardening — token MUST come from setAuthToken / sessionStorage,
 *     never localStorage)
 *   - DELETE / 204 short-circuit return true
 *   - 401 clears the token via clearAuthToken() + redirects to /login (foreground)
 *   - 401 with {silent:true} clears the token but does NOT redirect (#841 — keeps
 *     background polls from booting the user mid-flow on transient 401s)
 *   - 5xx with a parseable error body surfaces server-supplied message
 *   - 5xx with an unparseable body falls back to the approved generic retry copy
 *
 * Why
 *   Every page in the SPA goes through fetchApi — a regression here breaks
 *   auth, error toasts, and the silent-401 redirect that keeps stale-session
 *   tabs from rendering blank pages.
 *
 * Contract pinned
 *   - getAuthToken() reads sessionStorage["token"] but NEVER localStorage["token"]
 *   - 401 path: clearAuthToken() + window.location.href = '/login'
 *   - Generic 5xx copy must not direct users to a nonexistent support channel
 */

// jsdom doesn't allow writing to window.location.href cleanly — stub navigation
let capturedLocation = null;
const originalLocation = window.location;

function stubLocation() {
  capturedLocation = null;
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      ...originalLocation,
      href: originalLocation.href,
      get () { return originalLocation.href; },
      set (v) { capturedLocation = v; },
    },
  });
  // The above get/set won't work for direct assignment; use a proxy instead.
  const state = { href: originalLocation.href };
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: new Proxy(state, {
      get: (t, k) => {
        if (k === 'href') return capturedLocation ?? t.href;
        if (k === 'assign') return (value) => { capturedLocation = value; };
        return originalLocation[k];
      },
      set: (t, k, v) => {
        if (k === 'href') { capturedLocation = v; t.href = v; return true; }
        t[k] = v; return true;
      },
    }),
  });
}

function restoreLocation() {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
}

function mockFetch({ status = 200, body = {}, method = 'GET' } = {}) {
  return vi.spyOn(global, 'fetch').mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });
}

describe('accessible page list requests', () => {
  const readPages = () => fetchApi('/api/pages/me', { silent: true });
  afterEach(() => {
    clearAuthToken();
    localStorage.removeItem('activeTenantId');
    vi.restoreAllMocks();
  });

  it('shares concurrent and later reads, and refreshes after permission or identity changes', async () => {
    setAuthToken('first-user');
    const network = mockFetch({ body: { pages: [], hiddenPaths: ['/restricted'] } });
    await Promise.all(Array.from({ length: 5 }, readPages));
    expect(await readPages()).toEqual({ pages: [], hiddenPaths: ['/restricted'] });
    expect(network).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('sidebar:pages-changed'));
    await Promise.all([readPages(), readPages()]);
    expect(network).toHaveBeenCalledTimes(2);
    localStorage.setItem('activeTenantId', '42');
    await readPages();
    setAuthToken('second-user');
    await readPages();
    expect(network).toHaveBeenCalledTimes(4);
  });

  it('allows a retry after a failed request', async () => {
    setAuthToken('first-user');
    const network = mockFetch({ body: { pages: [] } }).mockRejectedValueOnce(new Error('offline'));
    await expect(readPages()).rejects.toThrow();
    await expect(readPages()).resolves.toEqual({ pages: [] });
    expect(network).toHaveBeenCalledTimes(2);
  });
});

describe('utils/api — fetchApi', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    // Reset module-level _inMemoryToken between tests (no direct setter — clear).
    clearAuthToken();
    stubLocation();
  });

  afterEach(() => {
    registerGlobalNotify(null);
    vi.restoreAllMocks();
    restoreLocation();
    clearAuthToken();
  });

  it('adds Content-Type: application/json header', async () => {
    const spy = mockFetch({ body: { ok: true } });
    await fetchApi('/api/test');
    const [, opts] = spy.mock.calls[0];
    expect(opts.headers['Content-Type']).toBe('application/json');
  });

  it('adds Authorization: Bearer <token> when token is in memory (post-#343 hardening)', async () => {
    // Pre-#343 the token came from localStorage. Post-fix it lives in a module-
    // level holder mirrored to sessionStorage; setAuthToken() is the only way in.
    setAuthToken('abc123');
    const spy = mockFetch({ body: { ok: true } });
    await fetchApi('/api/deals');
    const [, opts] = spy.mock.calls[0];
    expect(opts.headers.Authorization).toBe('Bearer abc123');
  });

  it('rehydrates Bearer from sessionStorage on cold start', async () => {
    // Simulates a hard-refresh where the JS module re-evaluates with no
    // in-memory token. getAuthToken() falls through to sessionStorage.
    sessionStorage.setItem('token', 'rehydrated');
    const spy = mockFetch({ body: { ok: true } });
    await fetchApi('/api/deals');
    const [, opts] = spy.mock.calls[0];
    expect(opts.headers.Authorization).toBe('Bearer rehydrated');
  });

  it('falls back to localStorage["token"] when sessionStorage is empty (v3.7.17 cross-tab remember-me)', async () => {
    // v3.7.17 (Login "Keep me signed in"): localStorage holds the token
    // ONLY when the user opted in at sign-in, and getAuthToken treats it as
    // the cross-tab fallback after sessionStorage misses. The cold-tab
    // path that drives shared-deep-link behavior must surface the
    // localStorage value as the Bearer. sessionStorage is intentionally
    // unset here to simulate a brand-new tab.
    localStorage.setItem('token', 'persisted-remember-token');
    const spy = mockFetch({ body: { ok: true } });
    await fetchApi('/api/deals');
    const [, opts] = spy.mock.calls[0];
    expect(opts.headers.Authorization).toBe('Bearer persisted-remember-token');
  });

  it('sessionStorage wins over localStorage when both are populated (#343 layering)', async () => {
    // Defence in depth: if sessionStorage has a token (normal in-session
    // browsing), it must be used in preference to any leftover
    // localStorage entry. The fallback-to-localStorage path is ONLY for
    // tabs whose sessionStorage is empty.
    sessionStorage.setItem('token', 'session-wins');
    localStorage.setItem('token', 'should-not-win');
    const spy = mockFetch({ body: { ok: true } });
    await fetchApi('/api/deals');
    const [, opts] = spy.mock.calls[0];
    expect(opts.headers.Authorization).toBe('Bearer session-wins');
  });

  it('omits Authorization header when no token', async () => {
    const spy = mockFetch({ body: {} });
    await fetchApi('/api/public');
    const [, opts] = spy.mock.calls[0];
    expect(opts.headers.Authorization).toBeUndefined();
  });

  it('merges caller-supplied headers', async () => {
    const spy = mockFetch({ body: {} });
    await fetchApi('/api/x', { headers: { 'X-Trace': 'abc' } });
    const [, opts] = spy.mock.calls[0];
    expect(opts.headers['X-Trace']).toBe('abc');
    expect(opts.headers['Content-Type']).toBe('application/json');
  });

  it('returns parsed JSON on success', async () => {
    mockFetch({ body: { hello: 'world' } });
    const out = await fetchApi('/api/anything');
    expect(out).toEqual({ hello: 'world' });
  });

  it('preserves intentional request aborts without showing a network-error toast', async () => {
    const notifyError = vi.fn();
    registerGlobalNotify({ error: notifyError });
    const controller = new AbortController();
    const abortError = new DOMException('The operation was aborted.', 'AbortError');
    vi.spyOn(global, 'fetch').mockImplementation(() => {
      controller.abort();
      return Promise.reject(abortError);
    });

    await expect(fetchApi('/api/notifications?page=1', { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('returns true for DELETE method', async () => {
    mockFetch({ status: 200, body: {}, method: 'DELETE' });
    const out = await fetchApi('/api/x/1', { method: 'DELETE' });
    expect(out).toBe(true);
  });

  it('adds the confirmed bulk DELETE counts across batches', async () => {
    const spy = mockFetch({ body: { deleted: 2 } });
    spy.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ deleted: 98 }) });
    const ids = Array.from({ length: 103 }, (_, index) => index + 1);
    const result = await runLeadBatches('/api/contacts/bulk-delete', 'DELETE', ids);
    expect(result.deleted).toBe(100);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('returns true for 204 No Content response', async () => {
    mockFetch({ status: 204, body: {} });
    const out = await fetchApi('/api/noop');
    expect(out).toBe(true);
  });

  it('throws safe message on 5xx but preserves server message on err.serverMessage', async () => {
    mockFetch({ status: 500, body: { message: 'boom' } });
    await expect(fetchApi('/api/crash')).rejects.toMatchObject({
      message: "Something went wrong on our end. Please try again. If it still doesn't work, wait a few minutes and retry.",
      serverMessage: 'boom',
      status: 500,
    });
  });

  it('throws safe fallback message when JSON parse fails (5xx path)', async () => {
    // Post-#1207: 5xx errors never surface raw backend text (it may leak
    // Prisma/driver internals). The user-facing message is a safe fallback
    // and the error code rides on err.code for support correlation.
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.reject(new Error('parse fail')),
    });
    await expect(fetchApi('/api/crash')).rejects.toMatchObject({
      message: "Something went wrong on our end. Please try again. If it still doesn't work, wait a few minutes and retry.",
      code: null,
      status: 500,
    });
  });

  it('shows the specific app-authored message when the backend returns a modeled { error, code } 5xx body', async () => {
    // A route handler that ran its logic and returned a structured failure
    // (e.g. refundService's REFUND_FAILED / GATEWAY_NOT_CONFIGURED) has
    // already produced safe, specific, user-facing copy server-side — the
    // client should show it verbatim instead of overwriting it with the
    // generic fallback.
    mockFetch({ status: 502, body: { error: 'Razorpay is temporarily unavailable. Please try again in a moment.', code: 'GATEWAY_UNAVAILABLE' } });
    await expect(fetchApi('/api/payments/1/refund')).rejects.toMatchObject({
      message: 'Razorpay is temporarily unavailable. Please try again in a moment.',
      code: 'GATEWAY_UNAVAILABLE',
      status: 502,
    });
  });

  it('deep-links the actionable Razorpay setup toast to the Generic configuration modal', async () => {
    const notifyInfo = vi.fn();
    registerGlobalNotify({ info: notifyInfo, error: vi.fn() });
    const message = 'Razorpay is not configured for this account. Please add your keys in Settings → Payment.';
    mockFetch({ status: 400, body: { error: message, code: 'NO_GATEWAY' } });

    await expect(fetchApi('/api/billing/1/payment-link', { method: 'POST' }))
      .rejects.toMatchObject({ message, code: 'NO_GATEWAY' });

    expect(notifyInfo).toHaveBeenCalledWith(message, expect.objectContaining({ onClick: expect.any(Function) }));
    notifyInfo.mock.calls[0][1].onClick();
    expect(capturedLocation).toBe('/payments?configure=razorpay');
  });

  it('shows the actionable WhatsApp token-expired message instead of the server-unreachable fallback', async () => {
    const message = 'WhatsApp template sync failed because the Meta access token has expired. Generate a new permanent System User token, open Configure WhatsApp, replace the access token, then click Re-validate & Save.';
    mockFetch({
      status: 422,
      body: { error: message, code: 'WHATSAPP_TOKEN_EXPIRED' },
    });

    await expect(fetchApi('/api/whatsapp/templates/sync')).rejects.toMatchObject({
      message,
      code: 'WHATSAPP_TOKEN_EXPIRED',
      status: 422,
    });
  });

  it('shows the Generic Leads Callified authentication error once per login session', async () => {
    const notifyError = vi.fn();
    registerGlobalNotify({ error: notifyError });
    setAuthToken('first-login');
    mockFetch({
      status: 503,
      body: {
        error: 'Unable to authenticate with Callified. Check API key or email/password in Settings.',
        code: 'CALLIFIED_AUTH_FAILED',
      },
    });

    const request = () => fetchApi('/api/callified/campaigns/with-lead-counts');
    await expect(request()).rejects.toMatchObject({ code: 'CALLIFIED_AUTH_FAILED' });
    await expect(request()).rejects.toMatchObject({ code: 'CALLIFIED_AUTH_FAILED' });
    expect(notifyError).toHaveBeenCalledTimes(1);

    clearAuthToken();
    setAuthToken('second-login');
    await expect(request()).rejects.toMatchObject({ code: 'CALLIFIED_AUTH_FAILED' });
    expect(notifyError).toHaveBeenCalledTimes(2);
  });

  it('shows a retry-shortly message (not the generic fallback) for a bodiless 502/503/504 — an infra-level failure, not a modeled app error', async () => {
    // No errData.code means response.json() returned {} — the request most
    // likely never reached our route handler at all (Nginx/PM2 briefly
    // unreachable mid-deploy or mid-restart). That's a different situation
    // from a route that ran and modeled a failure, so it gets its own copy.
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 502,
      json: () => Promise.resolve({}),
    });
    await expect(fetchApi('/api/payments/1/refund')).rejects.toMatchObject({
      message: 'The server was temporarily unreachable (probably mid-deploy or restarting). Please wait a few seconds and try again.',
      code: null,
      status: 502,
    });
  });

  it('retries an opted-in GET after a transient gateway failure without showing a toast', async () => {
    const notifyError = vi.fn();
    registerGlobalNotify({ error: notifyError });
    const fetchMock = vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce({ ok: false, status: 502 })
      .mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve([{ id: 1 }]) });

    await expect(fetchApi('/api/billing', { retryTransient: true })).resolves.toEqual([{ id: 1 }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('still uses the generic fallback for a bodiless plain 500 (not 502/503/504)', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.resolve({}),
    });
    await expect(fetchApi('/api/crash')).rejects.toMatchObject({
      message: "Something went wrong on our end. Please try again. If it still doesn't work, wait a few minutes and retry.",
      status: 500,
    });
  });

  it('on 401: clears in-memory + sessionStorage token and redirects to /login', async () => {
    setAuthToken('expired');
    expect(sessionStorage.getItem('token')).toBe('expired');
    mockFetch({ status: 401, body: { message: 'nope' } });
    await expect(fetchApi('/api/private')).rejects.toThrow();
    // clearAuthToken nukes both the in-memory holder and sessionStorage.
    expect(sessionStorage.getItem('token')).toBeNull();
    expect(capturedLocation).toBe('/login');
  });

  it('#841: silent:true 401 does NOT redirect (background polls fail quietly)', async () => {
    // Pre-#841: ANY 401 — even from a background poll — force-redirected the
    // user to /login. Symptom: user clicks a link mid-flow, but a sibling
    // Sidebar/Dashboard poll 401s in the same tick → user ends up on /login
    // instead of the link target. Fix: silent:true 401s clear the token but
    // don't navigate. The next foreground (user-initiated) request will hit
    // the regular 401 path and redirect properly.
    setAuthToken('expired');
    mockFetch({ status: 401, body: { message: 'nope' } });
    await expect(
      fetchApi('/api/contacts?status=Lead', { silent: true })
    ).rejects.toMatchObject({ status: 401, silent: true });
    // Token is still cleared (it's expired/invalid).
    expect(sessionStorage.getItem('token')).toBeNull();
    // BUT no navigation happened — the user stays on their current page.
    expect(capturedLocation).toBeNull();
  });
});
