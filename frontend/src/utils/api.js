// Lazy reference to the notify API. Set by NotifyProvider on mount via
// registerGlobalNotify() so this module — which loads BEFORE React renders —
// can still surface errors in a toast without an import cycle.
let _globalNotify = null;
export function registerGlobalNotify(notify) {
  _globalNotify = notify;
}

// Product-approved fallback for unexpected server errors. Keep this copy free
// of support/contact instructions: this deployment has no support channel.
// The exact wording is pinned in api.test.js to prevent unrelated refactors
// from silently restoring an older message.
const GENERIC_SERVER_ERROR_MESSAGE = "Something went wrong on our end. Please try again. If it still doesn't work, wait a few minutes and retry.";

// ---------------------------------------------------------------------------
// #343 [SECURITY] In-memory JWT holder.
//
// Pre-fix: the bearer token lived in localStorage, so any XSS on any page
// could exfiltrate it (`localStorage.getItem('token')`) and use it for ~30
// days against the API. Tenant.ownerEmail and the user object also lived
// in localStorage; those are still PII but not credentials.
//
// This round (smallest meaningful hardening that ships):
//   - Token is held in a module-level variable (`_inMemoryToken`).
//   - On login, AuthContext mirrors it to sessionStorage so a hard refresh
//     of the SPA can rehydrate the token without forcing a re-login.
//   - sessionStorage clears when the browser tab/window closes — so the
//     token no longer persists across browser restarts the way localStorage
//     did. That removes the "30-day stolen token from a coffee-shop laptop"
//     class of attack.
//   - Logout clears both the in-memory holder and sessionStorage.
//
// HONEST CAVEAT: XSS still wins here — the token is in JS scope and
// readable by any script that runs in this origin. The real fix is an
// httpOnly cookie set by the server on /auth/login plus a CSRF token,
// fetch credentials: 'include' on every call, and a server-side logout
// that clears the cookie. That's a multi-day cross-stack change tracked
// in TODOS.md as a long-term wishlist item. This round is the half-step
// that ships today.
// ---------------------------------------------------------------------------
let _inMemoryToken = null;

// Some automatic page probes can fail more than once during a single login
// (React's development remount and later background refreshes are the common
// cases). Keep narrowly-scoped notices from nagging the user until the next
// authentication session. clearAuthToken() resets this set on logout/expiry.
const sessionToastKeys = new Set();

// "Keep me signed in" — opt-in cross-tab token persistence.
//
// Default (remember=false): token lives in memory + sessionStorage only.
// sessionStorage is tab-scoped, which means deep links opened in NEW tabs
// land on /login instead of the requested page — the tab can't see the
// originating tab's session. Acceptable for short, focused work sessions
// on a shared/public device.
//
// Opt-in (remember=true): token ALSO mirrored to localStorage. New tabs
// rehydrate from localStorage on cold start, so shared deep links land on
// the requested page without a re-login. Cost: XSS can still exfiltrate
// the token from localStorage; we accept that risk for users who chose
// the "Keep me signed in" UX.
//
// The flag is passed by Login.jsx (checkbox state) on successful auth.
// Callsites that don't pass it (SSO callback, programmatic token install)
// leave the localStorage entry alone — they don't change a user's prior
// remember choice in either direction.
export function setAuthToken(token, opts = {}) {
  _inMemoryToken = token || null;
  try {
    if (token) {
      sessionStorage.setItem('token', token);
    } else {
      sessionStorage.removeItem('token');
    }
  } catch {
    /* sessionStorage may be disabled in private mode; in-memory still works */
  }
  // `remember` is a tri-state: true → enable persistence; false → explicitly
  // turn it off (clears any prior "remember" entry); undefined → preserve
  // the caller's prior choice. The Login form always passes a boolean; SSO
  // and silent-refresh paths pass undefined.
  if (typeof opts.remember === 'boolean') {
    try {
      if (opts.remember && token) {
        localStorage.setItem('token', token);
      } else {
        localStorage.removeItem('token');
      }
    } catch {
      /* ignore */
    }
  }
}

export function getAuthToken() {
  if (_inMemoryToken) return _inMemoryToken;
  // Cold start: try sessionStorage first (same-tab hard-refresh case),
  // then fall back to localStorage for users who chose "Keep me signed in".
  // When we find one in localStorage, promote it to sessionStorage so this
  // tab's subsequent reads stay fast and stay aligned with the in-memory
  // copy.
  try {
    const fromSession = sessionStorage.getItem('token');
    if (fromSession) {
      _inMemoryToken = fromSession;
      return fromSession;
    }
  } catch {
    /* ignore */
  }
  try {
    const fromLocal = localStorage.getItem('token');
    if (fromLocal) {
      _inMemoryToken = fromLocal;
      try { sessionStorage.setItem('token', fromLocal); } catch { /* ignore */ }
      return fromLocal;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function clearAuthToken() {
  clearPageListCache();
  _inMemoryToken = null;
  sessionToastKeys.clear();
  try {
    sessionStorage.removeItem('token');
  } catch {
    /* ignore */
  }
  // Always clear localStorage too — logout fully ends the "Keep me signed
  // in" persistence (and scrubs any legacy pre-#343 token).
  try {
    localStorage.removeItem('token');
  } catch {
    /* ignore */
  }
  // Lead assistant conversations are persisted for page navigation, but they
  // must never survive an authentication boundary. Remove both the current
  // user-scoped keys and any legacy unscoped key before the next account can
  // mount the Leads page.
  try {
    const assistantKeys = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith('generic-leads-assistant-session')) assistantKeys.push(key);
    }
    assistantKeys.forEach((key) => localStorage.removeItem(key));
  } catch {
    /* ignore storage failures; the in-memory logout still completes */
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new Event('crm:auth-logout'));
    } catch {
      /* ignore event dispatch failures */
    }
  }
}

// ---------------------------------------------------------------------------
// #347 [API] Auth-ready gate.
//
// On a fresh page load, AuthContext mounts and synchronously rehydrates the
// token from sessionStorage. But several components fire fetches in their
// own mount effects, racing the AuthContext mount — those calls would go out
// without an Authorization header and 403. AuthProvider now blocks rendering
// children behind a `loading` flag, but as a defence-in-depth fix we also
// expose a `tokenReady` Promise here so any code path that bypasses the gate
// (e.g. a util fetched at import time) can still wait.
// ---------------------------------------------------------------------------
let _resolveTokenReady;
let _tokenReady = new Promise((resolve) => { _resolveTokenReady = resolve; });

export function markAuthReady() {
  if (_resolveTokenReady) {
    _resolveTokenReady();
    _resolveTokenReady = null;
  }
}

export function whenAuthReady() {
  return _tokenReady;
}

// #555 (HI-06): the explicit tenant switcher writes the chosen tenantId
// into localStorage.activeTenantId. Every API call mirrors it into the
// X-Active-Tenant header so the backend can disambiguate cross-tenant
// requests once a UserTenant join table lands. Today (single-tenant per
// user) the backend ignores values that don't match the JWT's tenantId,
// so a stale value won't break anything.
export function getActiveTenantId() {
  try {
    const raw = localStorage.getItem('activeTenantId');
    if (!raw) return null;
    const parsed = parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function setActiveTenantId(id) {
  try {
    if (id == null) localStorage.removeItem('activeTenantId');
    else localStorage.setItem('activeTenantId', String(id));
  } catch {
    /* ignore */
  }
}

// Pages can opt OUT of the auto-toast by passing { silent: true }. Useful for
// background polls and probe requests where a transient failure shouldn't
// bother the user.
let lastAiSetupNoticeAt = 0;

// The sidebar, route guards and omnibar read the same permission-filtered list.
// Share the pending request as well as its successful result for this page load.
let pageListCache = null;
function clearPageListCache() {
  pageListCache = null;
}
if (typeof window !== 'undefined') {
  window.addEventListener('sidebar:pages-changed', clearPageListCache, true);
}

export function fetchApi(url, options = {}) {
  if (url !== '/api/pages/me' || options.silent !== true || Object.keys(options).length !== 1) {
    return requestApi(url, options);
  }
  const token = getAuthToken();
  if (!token) return requestApi(url, options);
  const tenant = getActiveTenantId();
  if (pageListCache?.token === token && pageListCache.tenant === tenant) {
    return pageListCache.request;
  }
  const request = requestApi(url, options).catch(error => {
    if (pageListCache?.request === request) clearPageListCache();
    throw error;
  });
  pageListCache = { token, tenant, request };
  return request;
}

const requestApi = async (url, options) => {
  const token = getAuthToken();
  // FormData carries its own multipart boundary in the Content-Type header,
  // which the browser sets on send. Forcing application/json here would clobber
  // that boundary and the backend would parse zero fields. Detect FormData
  // and let the browser pick the header.
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers || {}),
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  // The local Vite proxy rewrites Host to localhost. Preserve the browser's
  // approved TMC origin so backend-generated links keep the branded domain.
  if (typeof window !== 'undefined' && window.location?.origin && !headers['X-Frontend-Origin']) {
    headers['X-Frontend-Origin'] = window.location.origin;
  }

  // Attach the active tenant header on every authed request.
  const activeTenantId = getActiveTenantId();
  if (activeTenantId != null && !headers['X-Active-Tenant']) {
    headers['X-Active-Tenant'] = String(activeTenantId);
  }

  const { silent, readDeleteResponse, retryTransient, ...fetchOpts } = options;

  let response;
  try {
    // Keep the HttpOnly auth cookie in sync with the bearer header. This is
    // important for browser navigations (links, new tabs, iframes and media)
    // because those requests cannot carry the Authorization header. Include
    // credentials by default so this also works when the SPA/API use separate
    // dev-server origins; callers can still explicitly override it.
    response = await fetch(url, { credentials: 'include', ...fetchOpts, headers });
    if (retryTransient && (!fetchOpts.method || fetchOpts.method.toUpperCase() === 'GET') &&
        [502, 503, 504].includes(response.status) && !fetchOpts.signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (fetchOpts.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      response = await fetch(url, { credentials: 'include', ...fetchOpts, headers });
    }
  } catch (networkErr) {
    // An AbortController cancellation is an intentional lifecycle event, not
    // a connectivity failure. React Strict Mode mounts, cleans up, and mounts
    // effects again in development, so converting the cleanup abort into the
    // generic network error can race the succeeding request and leave a page
    // showing both loaded totals and an error state. Preserve AbortError so
    // callers can ignore cancelled work without displaying a toast.
    if (networkErr?.name === 'AbortError' || fetchOpts.signal?.aborted) {
      if (networkErr?.name === 'AbortError') throw networkErr;
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    // No response at all — DNS failure, offline, CORS, etc.
    const msg = 'Network error — check your connection and try again.';
    if (!silent && _globalNotify) _globalNotify.error(msg);
    const err = new Error(msg);
    err.cause = networkErr;
    err.network = true;
    throw err;
  }

  if (!response.ok) {
    if (response.status === 401) {
      // #841 — background polls (Sidebar counters, dashboard refresh, queue
      // pollers, etc.) pass {silent:true}. Before this fix, ANY 401 — even from
      // a polling fetch that raced a token-rotation — force-navigated the user
      // to /login mid-flow. Users clicking an in-app link would land on the
      // login page because a sibling poll 401'd in the same tick.
      //
      // Foreground (user-initiated) requests still hard-redirect: a genuine
      // expired session must boot the user out. Background polls fail silently;
      // the next foreground request will surface the real 401 and redirect.
      clearAuthToken();
      if (!silent) {
        window.location.href = '/login';
        // Throw anyway so awaiting callers don't continue past this point.
        throw new Error('Session expired — please sign in again.');
      }
      const err = new Error('Unauthorized');
      err.status = 401;
      err.silent = true;
      throw err;
    }

    // #275: backend returns { error, code } (not { message }). Read both so
    // pre-existing { message } responses still surface their text. The auto-
    // toast at this level means even pages that don't .catch() see feedback.
    const errData = await response.json().catch(() => ({}));
    const serverMsg = errData.error || errData.message;
    const errorCode = errData.code || `HTTP_${response.status}`;
    let userMsg;
    if (response.status === 403) {
      // RBAC errors return a technical "requires module.action" string that's
      // not meaningful to end users. Detect the canonical RBAC codes and
      // surface a friendly fixed message instead. The raw err.message stays
      // on the thrown Error for any caller that wants the technical detail
      // (logging, dev consoles); only the user-facing toast is rewritten.
      if (errData.code === 'RBAC_DENIED' || errData.code === 'CUSTOMER_ACCESS_DENIED' || errData.code === 'PERMISSION_CHECK_FAILED') {
        userMsg = "You don't have permission to do this. Please contact your administrator if you need access.";
      } else {
        userMsg = serverMsg || 'You don’t have permission to do that.';
      }
    } else if (response.status === 404) {
      userMsg = serverMsg || 'Not found.';
    } else if (response.status >= 500) {
      // Never surface the raw server error text for a 5xx — it can be a raw
      // Prisma/driver message (column names, table names, connection
      // strings) that leaks internals to whoever's looking at the screen.
      // The error CODE is safe (an enum-like string, no data) and is what a
      // developer needs to correlate this toast with the matching backend
      // log line — so it rides along in small print / the console, not the
      // headline message.
      //
      // Two different 5xx shapes reach here, and they mean different things:
      //   - errData.code present ("REFUND_FAILED", "GATEWAY_UNAVAILABLE", …) —
      //     our OWN route handler ran, modeled the failure, and returned a
      //     structured { error, code } body. serverMsg is safe, specific,
      //     app-authored copy (never raw driver/SDK text) — show it.
      //   - errData.code absent (response.json() returned {} because the
      //     body wasn't JSON, or had no .code) — the request likely never
      //     reached our route handler at all: an infra-level 502/503/504
      //     from Nginx/PM2 (mid-deploy, backend restarting, briefly
      //     unreachable). The generic "something went wrong" text is
      //     genuinely correct there, but framed as a retry-shortly blip
      //     rather than an app error, since that's what it usually is.
      if (errData.code && serverMsg) {
        userMsg = serverMsg;
      } else if (response.status === 502 || response.status === 503 || response.status === 504) {
        userMsg = 'The server was temporarily unreachable (probably mid-deploy or restarting). Please wait a few seconds and try again.';
      } else {
        userMsg = GENERIC_SERVER_ERROR_MESSAGE;
      }
      console.error(`[api] ${response.status} ${errorCode} on ${url}:`, serverMsg || '(no server message)');
    } else {
      userMsg = serverMsg || `Request failed (${response.status}).`;
    }

    const isAiSetupRequired = errorCode === 'EMBEDDING_PROVIDER_NOT_CONFIGURED';
    if (isAiSetupRequired) {
      userMsg = 'AI setup is needed before new brochures can power trip recommendations. Your existing library is still available. Ask an administrator to add an AI provider in Settings.';
    }

    // The authenticated layout shows the renewal gate for subscription 402s.
    // Polling pages can otherwise stack the same error toast on every request.
    const isSubscriptionError = response.status === 402 &&
      (serverMsg === 'NO_ACTIVE_SUBSCRIPTION' || serverMsg === 'TRIAL_EXPIRED' ||
        errorCode === 'NO_ACTIVE_SUBSCRIPTION' || errorCode === 'TRIAL_EXPIRED');
    // The Callified campaigns request is an automatic Generic CRM Leads-page
    // probe (and its only frontend consumer). If its credentials are invalid,
    // show that actionable setup error once per login session. Logout clears
    // sessionToastKeys, so the next login can surface the error once again.
    const sessionToastKey =
      errorCode === 'CALLIFIED_AUTH_FAILED' &&
      String(url).split('?')[0] === '/api/callified/campaigns/with-lead-counts'
        ? 'generic-leads-callified-auth'
        : null;
    const alreadyShownThisSession = sessionToastKey && sessionToastKeys.has(sessionToastKey);
    if (!silent && _globalNotify && !isSubscriptionError && !alreadyShownThisSession) {
      // Append the error code in the toast for 5xx so a dev (or a user
      // screenshotting for support) can see it without opening DevTools —
      // it's a stable enum string, safe to show, and short enough to not
      // clutter the toast.
      const shouldShowAiNotice = !isAiSetupRequired || Date.now() - lastAiSetupNoticeAt > 10_000;
      if (shouldShowAiNotice) {
        if (isAiSetupRequired) lastAiSetupNoticeAt = Date.now();
        if (sessionToastKey) sessionToastKeys.add(sessionToastKey);
        const normalizedCode = String(errorCode || '').toUpperCase();
        const normalizedMessage = String(userMsg || '').toLowerCase();
        const integrationRoute = isAiSetupRequired || normalizedCode.includes('AI_PROVIDER')
          ? '/settings'
          : normalizedCode === 'NO_GATEWAY'
            ? '/payments?configure=razorpay'
            : normalizedMessage.includes('razorpay') || normalizedMessage.includes('payment gateway')
              ? '/payments'
            : normalizedCode.includes('DRIVE_NOT_CONNECTED') || normalizedCode.includes('KB_ROOT_NOT_CONFIGURED')
              ? '/travel/trip-knowledge'
              : normalizedMessage.includes('calendar not connected') || normalizedCode.includes('CALENDAR_NOT_CONNECTED')
                ? '/calendar-sync'
              : normalizedCode.includes('SENDGRID') || normalizedMessage.includes('sendgrid') || normalizedMessage.includes('email provider')
                ? '/settings'
                : null;
        if (integrationRoute) {
          _globalNotify.info(userMsg, {
            onClick: () => window.location.assign(integrationRoute),
          });
        } else {
          _globalNotify.error(userMsg);
        }
      }
    }
    const err = new Error(userMsg);
    err.status = response.status;
    err.code = errData.code || null;
    err.serverMessage = serverMsg || null;
    err.data = errData;
    throw err;
  }

  if (response.status === 204 || (options.method === 'DELETE' && !readDeleteResponse)) {
    return true;
  }

  return response.json();
};
