const path = require("path");
// Load env. Historical convention pointed at the repo root, but in practice
// the keys (GEMINI_API_KEY, OPENAI_API_KEY, Mailgun, etc.) live in
// backend/.env. Load root first (no-op if absent), then backend/.env with
// override so backend/.env wins on duplicates. Either file can be empty;
// system env still wins over both if exported in the shell.
require("dotenv").config({
  path: path.resolve(__dirname, "../.env"),
  override: false,
});
require("dotenv").config({
  path: path.resolve(__dirname, ".env"),
  override: true,
});
// One-line startup probe so an operator can confirm AI keys actually
// loaded without grepping logs for fail-soft messages later.
console.log(
  `[env] AI keys: GEMINI=${process.env.GEMINI_API_KEY ? "set" : "MISSING"} ` +
    `OPENAI=${process.env.OPENAI_API_KEY ? "set" : "MISSING"}`,
);

// Fail fast in production if JWT secrets are missing — refuses to boot rather than
// silently fall back to the dev secret baked into the source.
if (process.env.NODE_ENV === "production") {
  if (!process.env.JWT_SECRET) {
    throw new Error(
      "FATAL: JWT_SECRET must be set in production. Refusing to start with the dev fallback secret.",
    );
  }
  if (!process.env.PORTAL_JWT_SECRET) {
    console.warn(
      "[startup] PORTAL_JWT_SECRET not set — patient portal tokens will reuse JWT_SECRET. Set a separate value for defense in depth.",
    );
  }
}

// #447-follow-up + 940b4f0-wave learning: surface the canonical app version
// in /api/health + the / root response. Reading from package.json means the
// version field tracks bumps automatically — no more hardcoded literals
// drifting from reality (the previous "3.2.0" string sat in source for 5+
// release tags, misleading the deploy-divergence diagnosis in the
// triaging-stuck-deploy-gate skill). Required at top so the read happens
// once at boot, not per request.
const APP_VERSION = require("./package.json").version;
const { isConnectorBinaryAvailable } = require("./lib/tallyConnectorBinary");

const { initSentry } = require("./lib/sentry");

const express = require("express");
const cors = require("cors");
const {
  buildAllowedOrigins,
  isAllowedOrigin,
} = require("./lib/corsOrigins");
const http = require("http");
const { Server } = require("socket.io");
const swaggerUi = require("swagger-ui-express");
const YAML = require("yamljs");
const rateLimit = require("express-rate-limit");

// ── Issue #423 — validate numeric `:id` path params BEFORE any route file
// is loaded ─────────────────────────────────────────────────────────────
// Handlers like `/deals/:id`, `/tasks/:id`, `/tickets/:id` did
// `parseInt(req.params.id)` without isNaN check, then handed NaN to Prisma
// which threw and surfaced as a 500. The fix is one param callback that
// fires on every `:id`-bearing route. See middleware/validateNumericId.js
// for the audit (every `:id` in the codebase is numeric) and the
// 400-vs-404 trade-off.
//
// IMPORTANT: `app.param('id', fn)` does NOT propagate to mounted sub-routers
// (Express docs: "Param callback functions are local to the router on which
// they are defined. They are not inherited by mounted apps or routers.").
// Each `routes/*.js` exports its own `express.Router()`, so we monkey-patch
// the Router factory to auto-register the validator on every Router that
// gets constructed. The patch MUST run before any `require("./routes/...")`
// below — that's why this block sits up here, not down by the route mounts.
const { validateNumericId } = require("./middleware/validateNumericId");
const { resolveSubscriptionAccess } = require("./lib/subscriptionAccess");
const {
  shouldSkipLoginAccountLimiter,
  loginIpKey,
  getLoginIpLimit,
} = require("./lib/loginLimiterPolicy");
{
  const _RouterFactory = express.Router;
  // express.Router is a callable factory (not a class). Wrap it to attach
  // the param callback to every Router we construct from now on.
  express.Router = function patchedRouter(...args) {
    const r = _RouterFactory.apply(this, args);
    try {
      r.param("id", validateNumericId);
    } catch (_) {
      /* defensive */
    }
    return r;
  };
  // Preserve any static props the factory carries so `express.Router.someProp`
  // (rare) keeps working.
  Object.assign(express.Router, _RouterFactory);
}

const { verifyToken } = require("./middleware/auth");
const checkSubscription = require("./middleware/checkSubscription");

const app = express();
app.set("trust proxy", 1); // trust first proxy (Nginx)
const server = http.createServer(app);

// ── Express 4 Async Error Patch ─────────────────────────────────────
// Express 4 does not catch rejected promises in async route handlers.
// This patch wraps every route handler so that `throw` or a rejected
// promise inside an async handler is forwarded to `next(err)` and
// reaches the global error handler at the bottom of this file.
// Covers app.* methods and Router.prototype.* methods so sub-routers
// (routes/*.js) are protected too.
function patchAsyncErrorHandling(target, methods) {
  for (const method of methods) {
    const original = target[method];
    // Preserve `this` — Express's verb methods operate on the calling
    // router/app instance (this.stack etc.). Binding to `target` (the shared
    // prototype) would point them at the wrong object, so forward with .call.
    target[method] = function (path, ...handlers) {
      const wrapped = handlers.map((handler) => {
        if (typeof handler !== "function") return handler;
        return function (req, res, next) {
          const result = handler(req, res, next);
          if (result && typeof result.catch === "function") {
            result.catch(next);
          }
        };
      });
      return original.call(this, path, ...wrapped);
    };
  }
}
const HTTP_METHODS = ["get", "post", "put", "patch", "delete"];
patchAsyncErrorHandling(app, HTTP_METHODS);
// In Express 4 the verb methods live on the `express.Router` function object
// itself (router instances inherit from it via setPrototypeOf), NOT on
// `express.Router.prototype` — patch the former so sub-routers are covered.
patchAsyncErrorHandling(express.Router, HTTP_METHODS);

// Initialize Sentry early for full request capture (no-op if SENTRY_DSN not set)
initSentry(app);

// CORS — restrict to known origins. The canonical production origin is kept
// as a safe fallback, while FRONTEND_URL and CORS_ALLOWED_ORIGINS allow a
// domain move or additional deployment origin without a code change.
const ALLOWED_ORIGINS = buildAllowedOrigins();
// Public landing pages can be copied to a customer's domain over SFTP. Their
// forms and availability gate call the CRM's public GET/POST endpoints from
// that domain. These endpoints are already anonymous by design, so answer
// their CORS preflights for the requesting origin without widening any
// authenticated API surface.
app.use((req, res, next) => {
  const publicPageRuntimePath = /^\/api\/pages\/[^/]+\/(json|track|submit|registration-draft|registration-documents|payment-order|payment-status|payment-balance)\/?$/.test(req.path);
  const publicLandingPath = req.path.startsWith("/p/")
    || publicPageRuntimePath
    || req.path.startsWith("/api/landing-pages/public/")
    || req.path.startsWith("/api/travel/meeting-forms/public/");
  const origin = req.headers.origin;
  if (!publicLandingPath || !origin) return next();
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, X-GBS-Tracking, Idempotency-Key, X-Frontend-Origin");
  if (req.method === "OPTIONS") return res.status(204).end();
  return next();
});
app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (server-to-server, curl, Postman)
      if (!origin || isAllowedOrigin(origin, ALLOWED_ORIGINS))
        return callback(null, true);
      // GlobusCRM browser extension (2026-07-09) — chrome-extension://<id>
      // origins. The id is regenerated on every unpacked reload/reinstall
      // (and again once published to the Chrome Web Store), so an exact-
      // match allowlist entry would break on the next reload. Mirrors the
      // same allowance in middleware/originCheck.js — see that file's
      // comment for the trust-boundary rationale (verifyToken's JWT bearer
      // check is what actually gates these routes).
      if (origin.startsWith("chrome-extension://")) return callback(null, true);
      // #657 — for unknown origins, do NOT error-out (which sends a 500
      // and breaks the originCheck layer below). Just decline to set the
      // Access-Control-Allow-Origin response header — the browser will
      // refuse to read the response, AND the state-changing POSTs are
      // rejected with a proper 403 by originCheck (next middleware).
      callback(null, false);
    },
    credentials: true,
  }),
);
// ─── WhatsApp webhook (P1 — must mount BEFORE express.json) ──────────────
// Meta signs the raw request body with HMAC-SHA-256 using the tenant's saved
// App Secret (with the platform environment secret as a legacy fallback).
// Any JSON re-serialization would change the byte stream and break the
// signature check. We therefore mount the webhook router here — earlier
// than the global JSON body parser — with its own express.raw() so the
// middleware in middleware/metaWebhook.js sees a Buffer.
//
// The router responds 200 immediately and processes events asynchronously
// via setImmediate; downstream middlewares (express.json, helmet, auth
// guard, etc.) never run for these requests because the response is
// already flushed.
//
// Existing GET/POST /webhook stubs inside routes/whatsapp.js are tombstones
// that log + 503 if they ever fire — that would indicate this mount-order
// is wrong.
// Attach `req.io` BEFORE the webhook mount so the webhook handler can
// emit Socket.IO events to connected operators (real-time inbox push).
// Pre-fix: the matching middleware lower down (~line 322) ran AFTER
// the webhook router → `req.io` was undefined inside handleMessagesEvent
// → emit silently no-op'd → frontend never received the
// `whatsapp:received` event → users had to refresh manually.
app.use((req, _res, next) => {
  req.io = io;
  next();
});

app.use("/api/whatsapp/webhook", require("./routes/whatsapp_webhook"));

app.use(express.json({ limit: "25mb" }));
// Twilio voice/telephony/SMS webhooks and Mailgun/Razorpay form posts send
// `application/x-www-form-urlencoded`. Without this parser req.body is empty
// and every webhook 400s on a missing-field check. Found by the e2e smoke
// suite — every voice/telephony webhook test failed for the same reason.
app.use(express.urlencoded({ extended: true, limit: "25mb" }));

// Security middleware
const cookieParser = require("cookie-parser");
const {
  attachNonce,
  helmetMiddleware,
  helmetStrictReportOnlyMiddleware,
  permissionsPolicyMiddleware,
  sanitizeBody,
  stripTenantOverride,
  allowIframeEmbedding,
  readTenantEmbedAllowlist,
} = require("./middleware/security");
const { originCheck } = require("./middleware/originCheck");
// #917 slice S35 (FR-3.X) — CSP-nonce static-file middleware. Substitutes
// `__CSP_NONCE__` placeholders in frontend/index.html with the per-request
// nonce minted by attachNonce so the strict Report-Only CSP header's
// `'nonce-<base64>'` source-list value matches what the browser sees on the
// served inline `<script>` / `<style>` / `<meta name="csp-nonce">` tags.
const cspNonceStaticMiddleware = require("./middleware/cspNonceStaticMiddleware");
// #917 slice S1 (FR-3.2) — mint a per-request CSP nonce BEFORE the strict
// Report-Only CSP middleware runs. The CSP function-directives read
// res.locals.cspNonce to advertise `'nonce-<base64>'` on script-src/style-src.
app.use(attachNonce);
app.use(helmetMiddleware);
// #917 slice 1 — additive strict CSP in Report-Only mode (no 'unsafe-inline'
// on script-src/style-src). Browsers log violations to devtools without
// blocking. Promotion to enforce-mode is a future slice once inline-script /
// inline-style surface is migrated to external bundles + nonces.
app.use(helmetStrictReportOnlyMiddleware);
// #917 slice S119 (FR-3.X) — cspNonceStaticMiddleware mount MOVED to AFTER
// the swagger-ui mount further down. S115 placed it here, but the
// middleware's fall-through rules (GET + non-`/api/` prefix + no dot)
// MATCH `/api-docs` and `/api-docs/` — so the SPA index.html was being
// served instead of Swagger UI's HTML, reding the e2e api-docs spec and
// the per-push api_tests gate. See the new mount immediately after
// `app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(...))` below.
app.use(permissionsPolicyMiddleware); // #186 — Permissions-Policy header
app.use(cookieParser());
// #657 — CSRF defense layer for browser flows. Mounted EARLY (before
// rate-limiting + auth) so a forged-origin POST short-circuits to 403
// without burning rate-limit budget or hitting verifyToken's DB lookup.
// Webhook + external-API paths bypass internally; non-browser callers
// (no Origin/Referer headers) pass through.
app.use(originCheck);
app.use(sanitizeBody);
app.use(stripTenantOverride);

// Rate limiting
//
// Local dev / CI gate: NODE_ENV=test bumps the ceiling enormously so the
// full Playwright API gate (~1450 tests, retries, helper auth flows) doesn't
// exhaust the 5000 req/15min budget. Production stays at 5000.
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === "test" ? 100000 : 5000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests, please try again later." },
  validate: { trustProxy: false, xForwardedForHeader: false },
});
// Login brute-force defense (#191):
// Keep the IP limiter everywhere, but skip the account bucket on the shared
// demo/local login hosts so repeated QA attempts do not lock the demo out.
// Successful logins (2xx) do NOT count toward the limit, so a legitimate user
// who fat-fingers and then succeeds doesn't burn budget. The per-username
// limiter keys on the lowercased email so an attacker can't escape it by
// rotating IPs.
// IMPORTANT: only applied to /api/auth/login itself — /api/auth/2fa/verify
// is a separate endpoint with its own threat model.
const loginIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 min
  // CI runs thousands of API checks from one loopback IP, including
  // intentional invalid-login cases. Keep the limiter wired (and its headers
  // testable) without letting those negative tests lock out every later spec.
  // Production remains capped at 5 failed attempts per IP per 15 minutes.
  max: getLoginIpLimit(),
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => loginIpKey(req),
  message: {
    error: "Too many login attempts from this IP, please try again later.",
  },
  validate: { trustProxy: false, xForwardedForHeader: false },
});
const loginUsernameLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  // 10/hr was too tight for the 8-shard e2e-full release-validation run —
  // ~120+ spec files each do beforeAll login against admin@globussoft.com,
  // and under contention some return 5xx (counted as failures since
  // skipSuccessfulRequests only skips 2xx). The 10-budget got burned in
  // a single run, locking subsequent runs out until the 1-hour window
  // cleared. 200/hr still catches real credential-stuffing (an attacker
  // tries thousands/hr) but accommodates the legitimate CI burst.
  max: 200, // failed attempts per email per hour, regardless of IP
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const email = (req.body?.email || "").toLowerCase().trim();
    // If no email in body (malformed request), fall back to IP so we don't
    // collapse all anonymous traffic onto a single shared bucket.
    return email || `noemail:${loginIpKey(req)}`;
  },
  message: {
    error: "Too many login attempts for this account, please try again later.",
  },
  validate: { trustProxy: false, xForwardedForHeader: false },
});
const loginAccountLimiter = (req, res, next) => {
  if (shouldSkipLoginAccountLimiter(req)) return next();
  return loginUsernameLimiter(req, res, next);
};
// Order matters: per-IP first (cheap, blocks scrapers), per-username second
// (catches distributed attacks against one account). The account limiter is
// bypassed on demo/local hosts, but the IP limiter still runs before the
// route handler. Scoped to POST so OPTIONS preflight isn't counted.
app.post(
  "/api/auth/login",
  loginIpLimiter,
  loginAccountLimiter,
  (req, res, next) => next(),
);

// Super Admin login — a single, extremely high-privilege account with no
// account-lockout/2FA of its own, so brute-force protection matters even
// more here than on the regular multi-user login. Tighter budget than the
// app login (5/15min per IP is already tight; there's no legitimate-traffic
// reason for a burst against this one specific account).
const superAdminLoginIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => loginIpKey(req),
  message: { error: "Too many Super Admin login attempts from this IP, please try again later." },
  validate: { trustProxy: false, xForwardedForHeader: false },
});
app.post(
  "/api/super-admin/auth/login",
  superAdminLoginIpLimiter,
  (req, res, next) => next(),
);

// #531 (HI-02 mitigation): per-IP and per-email rate limiting on
// /api/auth/forgot-password. Mirrors the login limiter pattern. Without
// these, an attacker can hammer the endpoint to enumerate valid emails
// (HI-02) or to rate-limit-grief other users (DoS the password-reset
// flow). Quotas are looser than login because the forgot-password flow
// has higher legitimate-use churn (typo-prone email entry), but tight
// enough that a 1000-email enumeration attack hits the wall fast.
//
// Note we do NOT use skipSuccessfulRequests here — every successful call
// counts toward the budget regardless. /forgot-password's success branch
// already returns identical-shape response for known and unknown emails
// (per #526), so distinguishing "valid email" vs "noop" via skip count
// would itself be a new oracle.
const forgotPasswordIpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: process.env.NODE_ENV === "test" ? 10000 : 20, // 20 requests/hour/IP
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => loginIpKey(req),
  message: {
    error:
      "Too many password-reset requests from this IP, please try again later.",
  },
  validate: { trustProxy: false, xForwardedForHeader: false },
});
const forgotPasswordEmailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: process.env.NODE_ENV === "test" ? 10000 : 5, // 5 requests/hour/email
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => {
    const email = (req.body?.email || "").toLowerCase().trim();
    return email || `noemail:${loginIpKey(req)}`;
  },
  message: {
    error:
      "Too many password-reset requests for this email, please try again later.",
  },
  validate: { trustProxy: false, xForwardedForHeader: false },
});
app.post(
  "/api/auth/forgot-password",
  forgotPasswordIpLimiter,
  forgotPasswordEmailLimiter,
  (req, res, next) => next(),
);
app.post(
  "/api/portal/forgot",
  forgotPasswordIpLimiter,
  forgotPasswordEmailLimiter,
  (req, res, next) => next(),
);

// Email-existence pre-check used by the marketing /get-started wizard.
// Moderate limits: this is a normal onboarding step, but we still cap
// enumeration. Response shape is identical regardless of outcome.
const checkEmailIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 min
  max: process.env.NODE_ENV === "test" ? 10000 : 30, // 30 requests/15min/IP
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => loginIpKey(req),
  message: { error: "Too many requests from this IP, please try again later." },
  validate: { trustProxy: false, xForwardedForHeader: false },
});
const checkEmailEmailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: process.env.NODE_ENV === "test" ? 10000 : 10, // 10 requests/hour/email
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => {
    const email = (req.body?.email || "").toLowerCase().trim();
    return email || `noemail:${loginIpKey(req)}`;
  },
  message: {
    error: "Too many requests for this email, please try again later.",
  },
  validate: { trustProxy: false, xForwardedForHeader: false },
});
app.post(
  "/api/auth/check-email",
  checkEmailIpLimiter,
  checkEmailEmailLimiter,
  (req, res, next) => next(),
);

app.use("/api", apiLimiter);

// #545 (MED-04): reject unsupported Content-Type with 415 BEFORE the routes
// run. Without this, a POST with text/plain (or any non-JSON/-form/-multipart
// body) lands in the route with `req.body = {}` (because neither
// express.json nor express.urlencoded matched), then routes typically
// destructure missing fields and 500. Pen-test flagged the 500 as the
// wrong contract — should be 415 (Unsupported Media Type).
//
// Conservative matching:
//   - Only POST / PUT / PATCH (DELETE/GET don't carry bodies in our routes)
//   - Only when Content-Length > 0 (some POSTs are bodyless)
//   - Only when Content-Type is EXPLICITLY set to a non-supported value.
//     Missing Content-Type passes through (back-compat with curl + some
//     SDKs that omit the header on JSON bodies).
//   - Excludes /api/marketing/submit (public form submit, intentionally
//     accepts text/* per the embed widget contract). Add new exclusions
//     here as needed.
const SUPPORTED_CONTENT_TYPES = [
  "application/json",
  "application/x-www-form-urlencoded",
  "multipart/form-data",
];
// Wave 7A CSV import endpoints accept text/csv content type; let them
// bypass the JSON-only guard. The route's own readUploadedCsv() helper
// handles multipart-vs-raw-text intake.
const CONTENT_TYPE_GUARD_EXCLUDE_PREFIXES = [
  "/api/marketing/submit",
  "/api/csv/",
  // v3.9.1+ — travel CSV import endpoints accept text/csv same as /api/csv/.
  // Without these the global 415 guard fires BEFORE verifyToken, so the
  // gate spec's "401 without token" case sees 415 and fails — see commit
  // 2840d46 (first push of travel_csv_io.js) and 769c484 (extending to
  // seasons + markup-rules). Every new travel /<resource>/import.csv
  // endpoint must be added here.
  "/api/travel/cost-master/import.csv",
  "/api/travel/diagnostic-banks/import.csv",
  "/api/travel/seasons/import.csv",
  "/api/travel/markup-rules/import.csv",
  // #917 slice 2 — CSP violation reports use application/csp-report or
  // application/reports+json, neither of which is in SUPPORTED_CONTENT_TYPES.
  // The route's own express.json() parser handles them.
  "/api/csp/report",
  // #921 / FR-3.7 (S5) — new SecurityIncident-backed CSP report sink.
  // Same content-type handling rationale as /api/csp/report above.
  "/api/security/csp-report",
];
app.use("/api", (req, res, next) => {
  if (!["POST", "PUT", "PATCH"].includes(req.method)) return next();
  const lenHeader = req.headers["content-length"];
  if (!lenHeader || lenHeader === "0") return next();
  const ct = (req.headers["content-type"] || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!ct) return next(); // missing → back-compat pass-through
  if (SUPPORTED_CONTENT_TYPES.includes(ct)) return next();
  if (
    CONTENT_TYPE_GUARD_EXCLUDE_PREFIXES.some((p) =>
      req.originalUrl.startsWith(p),
    )
  )
    return next();
  return res.status(415).json({
    error: "Unsupported Media Type",
    code: "UNSUPPORTED_MEDIA_TYPE",
    received: ct,
    expected: SUPPORTED_CONTENT_TYPES,
  });
});

// Callified agent-bridge relay (human/manual browser calls).
//
// MUST be attached BEFORE socket.io: engine.io snapshots the HTTP server's
// existing 'upgrade' listeners when it attaches and delegates every
// non-socket.io upgrade back to them. A listener registered after socket.io
// would race engine.io's own abortConnection for unknown paths and the
// upgrade would be destroyed out from under it.
try {
  const {
    attachCallifiedAgentBridge,
  } = require("./lib/callifiedAgentBridge");
  attachCallifiedAgentBridge(server);
} catch (e) {
  console.error(
    "[server] callified agent bridge attach failed (non-fatal):",
    e.message,
  );
}

// Local Tally bridge. Attach before socket.io so engine.io delegates this
// dedicated raw-WebSocket path to the connector handler.
try {
  const { attachTallyConnectorBridge } = require("./lib/tallyConnectorBridge");
  attachTallyConnectorBridge(server);
} catch (e) {
  console.error(
    "[server] Tally connector bridge attach failed (non-fatal):",
    e.message,
  );
}

// Plain HTTP requests to the WebSocket bridge path must not fall through to
// the SPA shell. The upgrade listener above handles WebSocket handshakes;
// anything else on this path is a client error.
app.all("/ws/callified-agent", (_req, res) => {
  res.status(426).json({
    error: "Upgrade Required",
    code: "UPGRADE_REQUIRED",
  });
});

app.all("/ws/tally-connector", (_req, res) => {
  res.status(426).json({
    error: "Upgrade Required",
    code: "UPGRADE_REQUIRED",
  });
});

const io = new Server(server, {
  cors: {
    origin: (origin, callback) => {
      if (
        !origin
        || isAllowedOrigin(origin, ALLOWED_ORIGINS)
        || origin.startsWith("chrome-extension://")
      ) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
  },
});
// Socket.IO connections do not pass through Express' verifyToken middleware.
// Notification and presence clients supply a token; validate it before
// joining private rooms. Other unauthenticated app sockets remain supported.
const jwt = require("jsonwebtoken");
const { JWT_SECRET } = require("./config/secrets");
const presenceColors = [
  "#ef4444",
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#ec4899",
];
const activePresenceCursors = new Map();
const PRESENCE_CURSOR_TTL_MS = 30_000;

function prunePresenceCursors(tenantId, room) {
  const now = Date.now();
  for (const [socketId, cursor] of activePresenceCursors.entries()) {
    if (
      cursor.tenantId === tenantId
      && now - cursor.updatedAt > PRESENCE_CURSOR_TTL_MS
    ) {
      activePresenceCursors.delete(socketId);
      io.to(room).emit("user_left", socketId);
    }
  }
}

// Set global io reference for eventBus notifications
const { setIO } = require("./lib/eventBus");
setIO(io);

// Travel WhatsApp Web (QR-scan) transport (Q9) — hand the socket server to the
// session manager so QR codes + inbound messages + delivery receipts can be
// pushed live to the tenant room. Sessions are lazy (an operator scans the QR
// from the chat UI to link the number); LocalAuth resumes prior links on the
// first connect after a restart. Wrapped defensively so a transport hiccup
// never blocks server boot.
try {
  require("./services/whatsappWebClient").init(io);
} catch (e) {
  console.error(
    "[server] whatsappWebClient init failed (non-fatal):",
    e.message,
  );
}

// req.io is now attached at the top of the middleware chain (above the
// webhook mount) so the WhatsApp webhook handler can use it. No need
// to re-attach here — left as a comment marker only.

io.on("connection", (socket) => {
  console.log(`[Socket] Client connected: ${socket.id}`);
  const token = socket.handshake.auth?.token;
  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      if (payload.userId && !payload.patientId) {
        socket.join(`user:${payload.userId}`);
        const userId = Number(payload.userId);
        const tenantId = Number(payload.tenantId);
        if (
          Number.isSafeInteger(userId)
          && userId > 0
          && Number.isSafeInteger(tenantId)
          && tenantId > 0
        ) {
          socket.authenticatedUser = { userId, tenantId };
        }
      }
    } catch (_err) {
      // Non-notification sockets may connect without auth; invalid tokens do
      // not receive private notification-room membership.
    }
  }

  socket.on("join_presence", async () => {
    const identity = socket.authenticatedUser;
    if (!identity) return;
    try {
      const user = await prisma.user.findFirst({
        where: { id: identity.userId, tenantId: identity.tenantId },
        select: { name: true },
      });
      if (!user) return;
      const room = `presence:tenant:${identity.tenantId}`;
      socket.join(room);
      socket.userData = {
        id: socket.id,
        userId: identity.userId,
        tenantId: identity.tenantId,
        room,
        name: user.name || "Teammate",
        color: presenceColors[Math.floor(Math.random() * presenceColors.length)],
      };
      prunePresenceCursors(identity.tenantId, room);
      for (const cursor of activePresenceCursors.values()) {
        if (cursor.tenantId === identity.tenantId) {
          socket.emit("cursor_update", cursor.data);
        }
      }
    } catch (error) {
      console.error("[Socket] Could not join tenant presence:", error.message);
    }
  });

  socket.on("mouse_move", (data) => {
    if (!socket.userData) return;
    const rx = Number(data?.rx);
    const ry = Number(data?.ry);
    if (
      !Number.isFinite(rx)
      || !Number.isFinite(ry)
      || rx < 0
      || rx > 1
      || ry < 0
      || ry > 1
    ) return;
    prunePresenceCursors(socket.userData.tenantId, socket.userData.room);
    const cursor = {
      id: socket.id,
      rx,
      ry,
      name: socket.userData.name,
      color: socket.userData.color,
    };
    activePresenceCursors.set(socket.id, {
      tenantId: socket.userData.tenantId,
      updatedAt: Date.now(),
      data: cursor,
    });
    socket.to(socket.userData.room).emit("cursor_update", cursor);
  });

  socket.on("join_room", (room) => {
    socket.join(room);
  });

  socket.on("disconnect", () => {
    console.log(`[Socket] Client disconnected: ${socket.id}`);
    if (socket.userData) {
      activePresenceCursors.delete(socket.id);
      socket.to(socket.userData.room).emit("user_left", socket.id);
    }
  });
});

// Import Enterprise Routes
const authRoutes = require("./routes/auth");
// Public status page API — unauthenticated health/status endpoints (PRD_STATUS_PAGE.md).
const statusRoutes = require("./routes/status");
// Super Admin Portal — completely separate auth + module surface from the
// rest of the app (see middleware/superAdminAuth.js for the contract).
const superAdminAuthRoutes = require("./routes/super_admin_auth");
const superAdminCronRoutes = require("./routes/super_admin_cron");
const superAdminCronAnalyticsRoutes = require("./routes/super_admin_cron_analytics");
const superAdminApiAnalyticsRoutes = require("./routes/super_admin_api_analytics");
const superAdminTenantManagementRoutes = require("./routes/super_admin_tenant_management");
const { requireSuperAdmin } = require("./middleware/superAdminAuth");
const rolesRoutes = require("./routes/roles");
const widgetsRoutes = require("./routes/widgets");
const pagesRoutes = require("./routes/pages");
// /api/users — per-target user endpoints (currently just :userId/permissions).
// Sister surface to /api/auth/me/* but addresses ANY user, with same-tenant +
// roles.read guards inside the handler.
const usersRoutes = require("./routes/users");
const contactsRoutes = require("./routes/contacts");
const leadCustomFieldsRoutes = require("./routes/lead_custom_fields");
const tableColumnPreferencesRoutes = require("./routes/table_column_preferences");
const contactViewsRoutes = require("./routes/contact_views");
const dealsRoutes = require("./routes/deals");
const calendarRoutes = require("./routes/calendar");
const aiScoringRoutes = require("./routes/ai_scoring");
const workflowsRoutes = require("./routes/workflows");
const communicationsRoutes = require("./routes/communications");
const dealsDocumentsRoutes = require("./routes/deals_documents");
const marketingRoutes = require("./routes/marketing");
const reportsRoutes = require("./routes/reports");
const developerRoutes = require("./routes/developer");
const settingsRoutes = require("./routes/settings");
const googleMapsSettingsRoutes = require("./routes/google_maps_settings");
const genericEmailProviderRoutes = require("./routes/generic_email_provider");
// G009 (PRD_TRAVEL_MULTICHANNEL_LEADS FR-3.7) — admin surface for per-channel
// toggles + cooldowns + Meta form-ID → sub-brand routing mappings. Distinct
// from the generic settings route above (which owns webhook signing creds).
const leadCaptureSettingsRoutes = require("./routes/lead_capture_settings");
const billingRoutes = require("./routes/billing");
const v1InvoicesRoutes = require("./routes/v1_invoices");
const searchRoutes = require("./routes/search");
const aiRoutes = require("./routes/ai");
const ticketsRoutes = require("./routes/tickets");
const integrationsRoutes = require("./routes/integrations");
const customObjectsRoutes = require("./routes/custom_objects");
const sequencesRoutes = require("./routes/sequences");
const tasksRoutes = require("./routes/tasks");
const staffRoutes = require("./routes/staff");
const salesTeamsRoutes = require("./routes/sales_teams");
const expensesRoutes = require("./routes/expenses");
const contractsRoutes = require("./routes/contracts");
const estimatesRoutes = require("./routes/estimates");
const quotesRoutes = require("./routes/quotes");
const projectsRoutes = require("./routes/projects");
const supportRoutes = require("./routes/support");
const reportSchedulesRoutes = require("./routes/report_schedules");
const pipelineStagesRoutes = require("./routes/pipeline_stages");
const notificationsRoutes = require("./routes/notifications");
const subscriptionsRoutes = require("./routes/subscriptions");
const aiProviderManagementRoutes = require("./routes/ai_provider_management");
const aiSubscriptionsRoutes = require("./routes/ai_subscriptions");
const superAdminAiProviderManagementRoutes = require("./routes/super_admin_ai_provider_management");
const emailTemplatesRoutes = require("./routes/email_templates");
const emailRoutes = require("./routes/email");
const auditRoutes = require("./routes/audit");
const marketplaceLeadsRoutes = require("./routes/marketplace_leads");
const smsRoutes = require("./routes/sms");
const whatsappRoutes = require("./routes/whatsapp");
const telephonyRoutes = require("./routes/telephony");
const pushRoutes = require("./routes/push");
const {
  router: landingPagesRoutes,
  publicRouter: landingPagesPublic,
} = require("./routes/landing_pages");
const landingSitesRoutes = require("./routes/landing_sites");
const { renderPage } = require("./services/landingPageRenderer");
const tenantsRoutes = require("./routes/tenants");
const tenantSettingsRoutes = require("./routes/tenant_settings");
const { router: travelPromotionalWebsiteRoutes } = require("./routes/travel_promotional_website");
const travelEmailProviderRoutes = require("./routes/travel_email_provider");
const travelEmailAutomationRoutes = require("./routes/travel_email_automation");
// #870 — per-user preference surface (theme persistence for cross-device roaming).
const userPreferencesRoutes = require("./routes/user_preferences");
const tourProgressRoutes = require("./routes/tour_progress");
const auth2faRoutes = require("./routes/auth_2fa");
// #654 — step-up auth for destructive admin flows (5-min stepUpToken bound
// to (userId, tenantId)). See backend/routes/auth_stepup.js + the
// requireStepUp() middleware factory in middleware/auth.js.
const authStepupRoutes = require("./routes/auth_stepup");
const ssoRoutes = require("./routes/sso");
const calendarGoogleRoutes = require("./routes/calendar_google");
const gmailRoutes = require("./routes/gmail");
const calendarOutlookRoutes = require("./routes/calendar_outlook");
const calendarEventsRoutes = require("./routes/calendar_events");
const voiceRoutes = require("./routes/voice");
const emailInboundRoutes = require("./routes/email_inbound");
const gdprRoutes = require("./routes/gdpr");
const auditViewerRoutes = require("./routes/audit_viewer");
// Tier 1
const pipelinesRoutes = require("./routes/pipelines");
const forecastingRoutes = require("./routes/forecasting");
const dashboardsRoutes = require("./routes/dashboards");
const customReportsRoutes = require("./routes/custom_reports");
const bookingPagesRoutes = require("./routes/booking_pages");
const webFormsRoutes = require("./routes/web_forms");
const signaturesRoutes = require("./routes/signatures");
const knowledgeBaseRoutes = require("./routes/knowledge_base");
const portalRoutes = require("./routes/portal");
const tmcPortalRoutes = require("./routes/tmc_portal");
const currenciesRoutes = require("./routes/currencies");
const fieldPermissionsRoutes = require("./routes/field_permissions");
const emailSchedulingRoutes = require("./routes/email_scheduling");
// Tier 2
const leadRoutingRoutes = require("./routes/lead_routing");
const territoriesRoutes = require("./routes/territories");
const pickupPlotInventoryRoutes = require("./routes/pickup_plot_inventory");
const pickupPlotPayoutRoutes = require("./routes/pickup_plot_payouts");
const plotCommissionRoutes = require("./routes/plot_commissions");
const quotasRoutes = require("./routes/quotas");
const winLossRoutes = require("./routes/win_loss");
const attributionRoutes = require("./routes/attribution");
const abTestsRoutes = require("./routes/ab_tests");
const webVisitorsRoutes = require("./routes/web_visitors");
const chatbotsRoutes = require("./routes/chatbots");
const approvalsRoutes = require("./routes/approvals");
const documentTemplatesRoutes = require("./routes/document_templates");
const surveysRoutes = require("./routes/surveys");
const paymentsRoutes = require("./routes/payments");
const paymentGatewaysRoutes = require("./routes/payment_gateways");
const accountingRoutes = require("./routes/accounting");
const dealInsightsRoutes = require("./routes/deal_insights");
const dataEnrichmentRoutes = require("./routes/data_enrichment");
const slaRoutes = require("./routes/sla");
const leadSlaRoutes = require("./routes/lead_sla");
const cannedResponsesRoutes = require("./routes/canned_responses");
// #917 slice 2 — CSP violation-report ingestion (public, no-auth, browser-emitted)
const cspRoutes = require("./routes/csp");
// Tier 3
const scimRoutes = require("./routes/scim");
const sharedInboxRoutes = require("./routes/shared_inbox");
const sentimentRoutes = require("./routes/sentiment");
// Wave 4
const liveChatRoutes = require("./routes/live_chat");
const playbooksRoutes = require("./routes/playbooks");
const documentViewsRoutes = require("./routes/document_views");
const industryTemplatesRoutes = require("./routes/industry_templates");
const socialRoutes = require("./routes/social");
const sandboxRoutes = require("./routes/sandbox");
const funnelRoutes = require("./routes/funnel");
// Lead Reports cluster (generic vertical): productivity, lead quality,
// follow-up tracking, source analysis, lead-stage funnel builder, meetings &
// site visits, and visit-done-not-booked nurturing.
const leadReportsRoutes = require("./routes/lead_reports");
const zapierRoutes = require("./routes/zapier");
const voiceTranscriptionRoutes = require("./routes/voice_transcription");
const emailThreadingRoutes = require("./routes/email_threading");
// Travel CRM vertical (Day 1 scaffolding — Phase 1 per docs/TRAVEL_CRM_PRD.md).
// Hosts TMC (school trips), RFU (Umrah), Travel Stall, Visa Sure sub-brands.
const travelRoutes = require("./routes/travel");
const travelDiagnosticsRoutes = require("./routes/travel_diagnostics");
const travelDiagnosticsPublicRoutes = require("./routes/travel_diagnostics_public");
const diagnosticPagesPublicRoutes = require("./routes/diagnostic_pages_public");
const travelKnowledgeBaseRoutes = require("./routes/travel_knowledge_base");
const travelVisaAnalyticsRoutes = require("./routes/travel_visa_analytics");
const travelVisaRoutes = require("./routes/travel_visa");
const travelItinerariesRoutes = require("./routes/travel_itineraries");
const travelTripsRoutes = require("./routes/travel_trips");
const travelPaymentPortalRoutes = require("./routes/travel_payment_portal");
const travelCostMasterRoutes = require("./routes/travel_cost_master");
const travelSuppliersRoutes = require("./routes/travel_suppliers");
// PRD_TRAVEL_SUPPLIER_MASTER G035/G036/G037 — supplier PO ledger + state
// machine + PDF + auto-PO on booking-confirm.
const travelPurchaseOrdersRoutes = require("./routes/travel_purchase_orders");
const travelQuotesRoutes = require("./routes/travel_quotes");
const travelInvoicesRoutes = require("./routes/travel_invoices");
// G018 (PRD_TRAVEL_QUOTE_BUILDER DD-5.4) — FX-rate read endpoints.
// /api/fx/latest + /api/fx/history serve the cached rates that
// cron/fxRateEngine.js refreshes hourly.
const travelFxRoutes = require("./routes/travel_fx");
// Brand kits — multi-vertical (travel + generic + wellness). Mounted at
// /api/brand-kits, not /api/travel, because subBrand is optional.
const brandKitsRoutes = require("./routes/brand_kits");
// AdsGPT operator routes — thin wrapper around services/adsGptClient.js
// (stub today, real-mode post Q1 cred handover). Mounted at /api/adsgpt;
// not under /api/travel because the cap applies tenant-wide (any vertical).
const adsgptRoutes = require("./routes/adsgpt");
// RateHawk operator routes — thin wrapper around services/ratehawkClient.js
// (stub today, real-mode post Q19 cred handover). Mounted at /api/ratehawk;
// not under /api/travel because the cap applies tenant-wide (any vertical).
const ratehawkRoutes = require("./routes/ratehawk");
// Callified operator routes — thin wrapper around services/callifiedClient.js
// (stub today, real-mode post Q1 cred handover from Yasin). Mounted at
// /api/callified; AI calling cap + featureFlag gate live in the service.
const callifiedRoutes = require("./routes/callified");
// BookingExpedia operator routes — thin wrapper around services/bookingExpediaClient.js
// (stub today, real-mode post Q-cluster B6/C cred handover). Mounted at
// /api/booking-expedia; Booking.com is Phase 1, Expedia code paths throw
// 503 EXPEDIA_NOT_YET_ENABLED until DC-4 demand-threshold flips. FINAL
// wrapper in the cred-stub series (4/4 — adsgpt, ratehawk, callified, this).
const bookingExpediaRoutes = require("./routes/booking_expedia");
const travelMeetingFormsRoutes = require("./routes/travel_meeting_forms");
// Brochure Engine — wraps the vendored agentic-orchcrm engine behind the
// CRM's JWT + tenant guard. Subprocess-based bridge (see
// services/brochureEngineBridge.js) keeps the ESM/CJS boundary clean.
const travelBrochuresRoutes = require("./routes/travel_brochures");
const travelRfuProfilesRoutes = require("./routes/travel_rfu_profiles");
const travelReligiousPacketsRoutes = require("./routes/travel_religious_packets");
const travelPricingRoutes = require("./routes/travel_pricing");
const travelTripBillingRoutes = require("./routes/travel_trip_billing");
const travelWebcheckinRoutes = require("./routes/travel_webcheckin");
const travelReviewsRoutes = require("./routes/travel_reviews");
const travelCsvIoRoutes = require("./routes/travel_csv_io");
const travelDashboardRoutes = require("./routes/travel_dashboard");
const travelReportsRoutes = require("./routes/travel_reports");
const travelTravelStallRoutes = require("./routes/travel_travelstall");
// Visa Sure Phase 3 — EmbassyRule CRUD (PC-3 + PC-7 resolved 2026-05-24).
// Mounted at /api/embassy-rules (not under /api/travel) because authorship
// is tenant-wide ADMIN, not sub-brand-scoped. Backs the risk-flag engine.
const embassyRulesRoutes = require("./routes/embassy_rules");
// TMC (Travel) Phase 1 — TravelCurriculumMapping CRUD (PC-1 + PC-2/3/4/5
// resolved 2026-05-24). Mounted at /api/travel-curriculum (sibling of
// /api/embassy-rules) since authorship is tenant-wide ADMIN / advisor-head,
// not sub-brand-scoped. Backs the diagnostic-engine destination scoring.
const travelCurriculumRoutes = require("./routes/travel_curriculum");
const travelSchoolTermRoutes = require("./routes/travel_school_terms");
const travelContactProfilesRoutes = require("./routes/travel_contact_profiles");
// TS18 Phase 2 SHELL — Travel Stall personalised destination recommender
// (LLM consumer). Mounted at /api/travel-personalised-destinations so the
// URL is sibling-flat with /api/embassy-rules / /api/travel-curriculum
// (operator-tools that aren't sub-brand-scoped path-wise). STUB MODE
// per Q11 cred-block until Travel Stall LLM keys land.
const travelPersonalisedDestinationsRoutes = require("./routes/travel_personalised_destinations");
// Tick #183 — Per-tenant per-sub-brand default theme map (#876 + DD-5.3
// RESOLVED 2026-05-24). Backs the future frontend resolution chain
// user.themePreference → tenant.subBrandThemes[activeSubBrand] → 'system'.
const subBrandThemesRoutes = require("./routes/sub_brand_themes");
// Wellness vertical (Enhanced Wellness, future clinic clients)
const wellnessRoutes = require("./routes/wellness");
// Wave 11 Agent HH — Inventory backbone (categories, vendors, receipts,
// adjustments, auto-consumption rules). Mounted under /api/wellness so URLs
// stay uniform; routes/inventory.js declares only paths that wellness.js does
// not own.
const inventoryRoutes = require("./routes/inventory");
// Wellness Admin Support Chatbot — staff-facing AI help widget. Chat turns
// + ticket creation at /api/support-chat; BYOK provider config under
// /api/wellness/ai-provider-config.
const supportChatRoutes = require("./routes/support_chat");
const genericLeadsAssistantRoutes = require("./routes/generic_leads_assistant");
const { router: genericLandingChatRoutes } = require("./routes/generic_landing_chat");
const wellnessAiConfigRoutes = require("./routes/wellness_ai_config");
// Wellness ↔ Callified calling — AI dial + human browser (agent bridge) calls
// from the Appointments page. Thin wellness-shaped entry point over the SAME
// services/callifiedClient.js the generic CRM Leads page uses; declares only
// /callified/* paths that wellness.js does NOT own.
const wellnessCallifiedRoutes = require("./routes/wellness_callified");
// Wellness service packages — saleable bundles of services sold as N
// discounted sessions. Declares only /packages* paths that wellness.js does
// NOT own.
const wellnessPackagesRoutes = require("./routes/wellness_packages");
// Prescription renewal / medicine requests — the staff half of the workflow a
// patient starts from the Android app. Declares only /prescription-requests*
// paths that wellness.js does NOT own; the patient half lives on
// /portal/prescription-requests inside wellness.js (next to verifyPatientToken).
const wellnessPrescriptionRequestRoutes = require("./routes/wellness_prescription_requests");
// Wave 2 Agent II — POS / cash register / shift / sale backbone.
const posRoutes = require("./routes/pos");
// D16 Wallet Top-up Arc 1 slice 2-partial — read-only wallet endpoints
// (GET balance + GET transactions). PRD: docs/PRD_WALLET_TOPUP.md §3.
// Top-up/redeem/reverse/expiry routes land in subsequent slices once
// Agent A's WalletBonusRule + WalletCreditBatch schema lands.
const walletRoutes = require("./routes/wallet");
// Wave 2 Agent JJ — Staff Attendance + Biometric webhook + Leave Management.
const attendanceRoutes = require("./routes/attendance");
const leaveRoutes = require("./routes/leave");
// External partner API v1 (Callified.ai, Globus Phone, etc. — API key auth)
const externalRoutes = require("./routes/external");
// Flight Quotation plugin endpoint (#908) — API key auth via X-API-Key
const travelFlightQuotesRoutes = require("./routes/travel_flight_quotes");
// Voyagr (OJR) CMS lead-capture API v1 — API key auth via X-API-Key
// (mirror partner-API pattern). See docs/MANUAL_CODING_BACKLOG.md cluster F1.
// CORS: voyagr's server-to-server call (Next.js API route → CRM) has no
// Origin header so doesn't need CORS allowlist entry. If voyagr ever calls
// directly from the browser, the voyagr production domain(s) will need to
// be added to corsAllowlist below — left as a follow-up since prod domains
// are not finalised yet.
const voyagrRoutes = require("./routes/voyagr");
// Admin tooling — manual triggers + read APIs for ops actions (G-15 backup)
const adminRoutes = require("./routes/admin");
// Wave 7 Agent A — Service catalogue depth (PRD Gap §10):
//   service-categories: hierarchical taxonomy CRUD
//   drugs:              drug catalogue + typeahead
//   csv_io:             services / products / membership-plans import+export
//                       + bookings export-only
const serviceCategoriesRoutes = require("./routes/service_categories");
const drugsRoutes = require("./routes/drugs");
const csvIoRoutes = require("./routes/csv_io");
// Wave 3 — Staff availability blocks (breaks, leave, personal time)
const blockTimesRoutes = require("./routes/block-times");
// Issue #816 — per-entity CSV import/export with template + async modes for
// the wellness list pages (services, packages, products, customers, bookings).
const wellnessCsvRoutes = require("./routes/wellnessCsv");

// OpenAPI Swagger Bootloader
//
// #542: GET /api-docs/swagger.json must return the raw OpenAPI 3 spec as
// JSON so SDK generators (openapi-generator, swagger-codegen, Postman
// import) can consume it programmatically. swagger-ui-express's
// `setup()` mount only serves the *UI*, so without the explicit handler
// below `/api-docs/swagger.json` would fall through to the UI's
// catch-all and return text/html. The explicit handler MUST be
// registered BEFORE the `app.use('/api-docs', ...)` mount because
// Express matches handlers in declaration order.
//
// Both routes are public on purpose — docs discoverability is the
// whole point. The Nginx site config additionally proxies `/api-docs*`
// to the backend (commit applied via scripts/apply-api-docs-nginx.py
// closing #542). The button was removed from the Developer page UI.
const swaggerDocument = YAML.load(path.join(__dirname, "swagger.yaml"));
app.get("/api-docs/swagger.json", (req, res) => {
  res.json(swaggerDocument);
});
app.use(
  "/api-docs",
  swaggerUi.serve,
  swaggerUi.setup(swaggerDocument, {
    customCss: ".swagger-ui .topbar { display: none }",
    customSiteTitle: "Globussoft CRM Docs",
  }),
);

// Global auth guard — protects all /api/ routes EXCEPT auth login/signup and health
app.use("/api", (req, res, next) => {
  // /portal/set-password was previously in openPaths — that's a real
  // security hole: any anonymous caller could rewrite a contact's portal
  // password to a value of their choice. Per #537 + portal-api.spec.js:41
  // the route requires a staff (admin / manager) token — the staff user
  // promotes a contact to a portal user. Removing the entry routes the
  // unauthenticated case through the global guard's 401 (RFC 7235), and
  // the authenticated case continues unaffected.
  // Telegram authenticates this one callback with its registered secret header.
  if (req.method === 'POST' && /^\/telegram-alerts\/webhook(?:\/\d+)?\/?$/.test(req.path)) return next();
  const openPaths = [
    "/auth/login",
    "/auth/signup",
    "/auth/register",
    "/auth/customer/register",
    "/auth/email-otp",
    "/auth/check-email",
    "/auth/check-organization-name",
    "/auth/public/tenants",
    "/auth/public/lead-inquiry",
    "/auth/forgot-password",
    "/auth/reset-password",
    "/auth/2fa/verify",
    "/health",
    "/status",
    "/marketplace-leads/webhook",
    "/sms/webhook",
    "/whatsapp/webhook",
    "/telephony/webhook",
    "/push/subscribe/visitor",
    "/push/vapid-key",
    "/communications/track/",
    "/sso/google/callback",
    "/sso/microsoft/callback",
    "/sso/google/start",
    "/sso/microsoft/start",
    "/email/inbound",
    "/calendar/google/callback",
    "/gmail/callback",
    "/calendar/outlook/callback",
    "/voice/webhook",
    "/portal/login",
    "/portal/register",
    "/portal/forgot",
    "/portal/reset",
    "/portal/me",
    "/portal/tickets",
    "/portal/invoices",
    "/portal/contracts",
    "/portal/travel",
    "/portal/kyc",
    // TMC teacher/parent portal endpoints use their own Contact portal JWT
    // middleware. They must bypass the staff-token guard above so that the
    // route-level TMC auth can validate the portal token instead.
    "/portal/tmc",
    "/signatures/sign",
    "/surveys/respond",
    "/surveys/public",
    "/chatbots/chat",
    "/generic-landing-chat",
    "/web-visitors/track",
    "/payments/webhook",
    "/accounting/webhook",
    "/scim/v2",
    "/booking-pages/public",
    "/forms/public",
    "/knowledge-base/public",
    "/live-chat/visitor",
    "/document-views/track",
    "/zapier/webhook",
    "/marketing/submit",
    "/v1/external",
    "/v1/voyagr",
    "/v1/flight-plugin",
    "/wellness/public",
    "/wellness/portal",
    "/attendance/biometric/webhook",
    "/travel/meeting-forms/public",
    "/travel/diagnostics/public",
    "/diagnostic-pages/public",
    "/travel/itineraries/public",
    "/travel/payment-portal",
    "/travel/destination-photos/public",
    "/travel/reviews/public",
    "/travel/inbound/leads",
    "/travel/whatsapp/webhook",
    "/travel/whatsapp/media",
    "/v1/flyers/public",
    "/billing/public",
    "/csp/report",
    "/security/csp-report",
    "/privacy-policy",
    "/deleted-account-policy",
    "/terms-and-conditions",
    "/legal",
    "/landing-pages/public",
    "/pickup-plot-inventory/public",
    "/pickup-plot-payouts/public",
    // Explore public API intentionally disabled.
    // "/explore",
    "/landing-sites/public",
    "/landing-pages/wanderlux-static",
    "/brochure-assets",
    // Diagnostic PDFs are public by design (PRD §4.2) — the unguessable
    // 16-byte random suffix in the filename is the access-control mechanism.
    // They are opened via plain <a href> (no fetch, no Authorization header)
    // from the public report page, WhatsApp links, and email delivery.
    // Canonical /api/uploads path plus legacy /uploads fallback.
    "/api/uploads/diagnostics/",
    "/uploads/diagnostics/",
    // Public landing-page submit + tracking pixels are referenced by
    // rendered pages as /api/pages/<slug>/submit and /api/pages/<slug>/track.
    "/pages/",
    "/travel/knowledge-base/oauth/callback",
    // Super Admin Portal — deliberately its OWN auth system (env-based
    // credentials, no User/tenant table, dedicated JWT secret), so it must
    // bypass the app's verifyToken guard entirely. Every actual route
    // (except /super-admin/auth/login itself) is independently protected
    // by requireSuperAdmin at the route level — same pattern as /portal/*
    // above being globally open but individually gated by its own JWT.
    "/super-admin",
  ];
  if (openPaths.some((p) => req.path.startsWith(p))) return next();
  // Public marketing catalog — the /pricing page hits GET /subscriptions/plans
  // anonymously. Admin CRUD (POST/PUT/DELETE + GET /plans/admin) stays gated
  // by the route-level verifyToken+verifyRole middleware below.
  if (req.method === "GET" && req.path === "/subscriptions/plans")
    return next();
  // Public marketing landing page resolves its hero web form anonymously.
  // Exact-path + GET-only: /access and PUT stay behind the global
  // verifyToken guard + the route's own allowlist check.
  if (
    req.method === "GET" &&
    ["/landing-form-config", "/landing-form-config/embed"].includes(req.path)
  )
    return next();
  // Billing/self-serve subscription endpoints must stay reachable even when
  // the current subscription is expired, otherwise the admin cannot renew.
  // Route handlers below still enforce auth + ADMIN role, so this only
  // bypasses the paywall layer, not authorization.
  if (
    (req.method === "GET" && req.path === "/subscriptions/access") ||
    (req.method === "GET" && req.path === "/subscriptions/status") ||
    (req.method === "GET" && req.path === "/subscriptions/invoices") ||
    (req.method === "POST" && req.path === "/subscriptions/create-order") ||
    (req.method === "POST" && req.path === "/subscriptions/verify-payment")
  ) {
    return next();
  }
  // The travel itinerary PDF is opened in a NEW TAB via a plain <a href>
  // (no fetch → no Authorization header), so the frontend passes the bearer
  // JWT as a ?_t= query param. Promote it to the Authorization header so
  // verifyToken can validate. SCOPED to exactly /travel/itineraries/:id/pdf —
  // this does NOT broaden token-in-URL acceptance for any other route, and
  // verifyToken still fully validates the token (no auth bypass).
  if (
    req.method === "GET" &&
    !req.headers.authorization &&
    req.query &&
    req.query._t &&
    /^\/travel\/itineraries\/\d+\/pdf$/.test(req.path)
  ) {
    req.headers.authorization = `Bearer ${req.query._t}`;
  }
  // Brochure Engine SSE stream — EventSource (the browser SSE client)
  // intentionally rejects custom request headers, so the frontend passes
  // the JWT on the URL as ?token=<jwt> when subscribing to the live trace.
  // Same pattern + same trust boundary as the itinerary PDF case above:
  // promote the query param to the Authorization header so the normal
  // verifyToken flow validates it. Tightly scoped to GET + the exact route
  // shape so no other /travel/brochures sub-route accepts token-in-URL.
  if (
    req.method === "GET" &&
    !req.headers.authorization &&
    req.query &&
    req.query.token &&
    /^\/travel\/brochures\/runs\/[^/]+\/stream$/.test(req.path)
  ) {
    req.headers.authorization = `Bearer ${req.query.token}`;
  }
  // D1 — landing-page preview is opened in a NEW TAB via window.open()
  // (no fetch → no Authorization header), authorised by a short-lived
  // single-purpose `?previewToken=<jwt>` query param. The route handler
  // itself enforces auth via the previewAuth helper (validates the
  // previewToken JWT, falls back to Authorization header, then cookie).
  // The global guard's standard verifyToken would reject the
  // previewToken because it lacks userId, so we bypass and let the
  // route do its own three-mode auth. Tightly scoped to GET + the
  // exact route shape so other /landing-pages/:id/* sub-routes stay
  // gated by the global guard.
  if (req.method === "GET" && /^\/landing-pages\/\d+\/preview$/.test(req.path))
    return next();
  // Slice C9 — TravelQuote customer-share landing endpoints (PRD §3.7).
  // Public, JWT-gated by `:shareToken` segment (verified inside the route).
  // GET = read-only envelope; POST = accept|reject|counter customer actions.
  if (
    req.method === "GET" &&
    /^\/travel\/quotes\/public\/quote\/[^/]+$/.test(req.path)
  )
    return next();
  if (
    req.method === "POST" &&
    /^\/travel\/quotes\/public\/quote\/[^/]+\/(accept|reject|counter)$/.test(
      req.path,
    )
  )
    return next();
  // G092 (PRD_TRAVEL_PER_SUBBRAND_BRANDING FR-3.3.f) — Customer-portal
  // brand-kit consumer. The portal (TravelCustomerPortal.jsx) is auth-
  // gated by a separate PORTAL JWT but reads /api/brand-kits/by-subbrand/:sub
  // BEFORE the customer logs in (so the login screen itself can carry
  // the sub-brand chrome). We expose ONLY the public-safe fields (no
  // version history, no createdBy / audit metadata) — handler implements
  // the field filter. Sub-path is also reachable by public landing-page and
  // embed-widget consumers (G093 / G095) for the same reason. GET
  // only; mutations stay role-gated below.
  if (
    req.method === "GET" &&
    /^\/brand-kits\/by-subbrand\/[^/]+$/.test(req.path)
  )
    return next();
  verifyToken(req, res, async (err) => {
    if (err) return next(err);
    try {
      const access = await resolveSubscriptionAccess(req.user);
      if (!access) {
        return res.status(401).json({ error: "Subscription context missing" });
      }
      req.user.subscriptionStatus = access.subscriptionStatus;
      req.user.trialEndsAt = access.trialEndsAt;
      return checkSubscription(req, res, next);
    } catch (accessErr) {
      console.error("[subscription-access] refresh failed:", accessErr && accessErr.message);
      return next(accessErr);
    }
  });
});

// Strip dangerous fields (id, createdAt, updatedAt, tenantId, userId) from all request bodies
const { stripDangerous } = require("./middleware/validateInput");
const { genericPermissionGate } = require("./middleware/genericPermissionGate");
app.use("/api", genericPermissionGate);
app.use(stripDangerous);

// #426: scrub credential-shaped fields (currently: portalPasswordHash) from
// every API response payload — wraps res.json globally so direct queries AND
// nested `include: { contact: true }` are both covered. See middleware
// header for the full deny-list and extension protocol.
const { scrubResponse } = require("./middleware/scrubResponse");
app.use(scrubResponse);

// Apply the #423 numeric-id validator to the app itself too — covers any
// future `app.get('/foo/:id', …)` registered directly on the app rather
// than on a sub-router. The Router factory was already patched up top so
// every imported sub-router has the callback attached.
app.param("id", validateNumericId);

// Map API Endpoints
app.use("/api/auth", authRoutes);
// Super Admin Portal — /login is open (checked inside the route itself);
// every other /api/super-admin/* route is gated by requireSuperAdmin here
// at the mount point, so no individual route file can forget the guard.
app.use("/api/super-admin/auth", superAdminAuthRoutes);
app.use("/api/super-admin/telegram", requireSuperAdmin, require("./routes/super_admin_telegram"));
app.use("/api/super-admin/cron", requireSuperAdmin, superAdminCronRoutes);
app.use("/api/super-admin/cron-analytics", requireSuperAdmin, superAdminCronAnalyticsRoutes);
app.use("/api/super-admin/api-analytics", requireSuperAdmin, superAdminApiAnalyticsRoutes);
app.use("/api/super-admin/ai-management", requireSuperAdmin, superAdminAiProviderManagementRoutes);
app.use("/api/super-admin/tenant-management", requireSuperAdmin, superAdminTenantManagementRoutes);
app.use("/api/roles", rolesRoutes);
// SPEC §C3 — unified /api/me + /api/permissions endpoints. Both come
// from the same module so the SPEC-named endpoint surface is contiguous.
const { meRouter, permissionsRouter } = require("./routes/me");
app.use("/api/me", meRouter);
app.use("/api/permissions", permissionsRouter);
app.use("/api/widgets", widgetsRoutes);
app.use("/api/pages", pagesRoutes);
// Public landing-page submit + tracking pixels referenced by rendered
// pages as /api/pages/<slug>/submit and /api/pages/<slug>/track. Mounted
// AFTER pagesRoutes so /api/pages/catalog and /api/pages/me stay with
// the auth-gated catalog router.
app.use("/api/pages", landingPagesPublic);
app.use("/api/users", usersRoutes);
app.use("/api/contacts", contactsRoutes);
app.use("/api/lead-custom-fields", leadCustomFieldsRoutes);
app.use("/api/table-column-prefs", tableColumnPreferencesRoutes);
app.use("/api/contact-views", contactViewsRoutes);
app.use("/api/deals", dealsRoutes);
app.use("/api/calendar", calendarRoutes);
app.use("/api/ai_scoring", aiScoringRoutes);
app.use("/api/workflows", workflowsRoutes);
app.use("/api/communications", communicationsRoutes);
app.use("/api/deals_documents", dealsDocumentsRoutes);
app.use("/api/marketing/wellness-whatsapp", require("./routes/wellness_whatsapp_campaigns"));
app.use("/api/marketing", marketingRoutes);
app.use("/api/telegram-alerts/webhook", require("./routes/telegram_webhook"));
app.use("/api/telegram-alerts", require("./routes/telegram_alerts"));
app.use("/api/reports", reportsRoutes);
app.use("/api/developer", developerRoutes);
// G009 — mount BEFORE generic /api/settings so the more-specific prefix wins
// even though settings.js has no catch-all today; defensive against future
// surface additions on the generic settings router.
app.use("/api/settings/lead-capture", leadCaptureSettingsRoutes);
app.use("/api/settings/google-maps", googleMapsSettingsRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/billing", billingRoutes);
// PRD Gap §2 items 7a-d — `/api/v1/invoices` stable public-API alias for the
// legacy /api/billing surface. Includes a NEW POST /:id/payments endpoint
// (item 7c) and a /complete alias for mark-paid (item 7d). Mounted alongside
// /api/billing so existing consumers stay green.
app.use("/api/v1/invoices", v1InvoicesRoutes);
app.use("/api/search", searchRoutes);
app.use("/api/ai", aiRoutes);
// Public generic landing assistant. It resolves only the configured public
// Generic tenant; travel and wellness never enter this route.
app.use("/api/generic-landing-chat", genericLandingChatRoutes);
app.use("/api/tickets", ticketsRoutes);
app.use("/api/integrations", integrationsRoutes);
app.use("/api/custom_objects", customObjectsRoutes);
app.use("/api/sequences", sequencesRoutes);
app.use("/api/support", supportRoutes);
app.use("/api/tasks", tasksRoutes);
app.use("/api/staff", staffRoutes);
app.use("/api/sales-teams", salesTeamsRoutes);
app.use("/api/expenses", expensesRoutes);
app.use("/api/subscriptions", subscriptionsRoutes);
app.use("/api/ai-provider-management", aiProviderManagementRoutes);
app.use("/api/ai-subscriptions", aiSubscriptionsRoutes);
app.use("/api/contracts", contractsRoutes);
app.use("/api/estimates", estimatesRoutes);
app.use("/api/quotes", quotesRoutes);
app.use("/api/projects", projectsRoutes);
app.use("/api/report-schedules", reportSchedulesRoutes);
app.use("/api/pipeline_stages", pipelineStagesRoutes);
app.use("/api/notifications", notificationsRoutes);
app.use("/api/email_templates", emailTemplatesRoutes);
// Compatibility alias used by the Generic CRM campaign template picker.
// Keep the underscore route above unchanged for existing callers.
app.use("/api/email-templates", emailTemplatesRoutes);
app.use("/api/email", emailRoutes);
app.use("/api/audit", auditRoutes);
app.use("/api/marketplace-leads", marketplaceLeadsRoutes);
app.use("/api/sms", smsRoutes);
app.use("/api/whatsapp", whatsappRoutes);
// Vertical-agnostic WhatsApp Web (QR-scan) transport — same engine as travel,
// scoped to req.user.tenantId, so the wellness inbox can use scan-and-connect
// instead of the Meta Cloud API. Mounted AFTER /api/whatsapp so the shared
// threads CRUD is unaffected.
app.use("/api/whatsapp-web", require("./routes/whatsapp_web"));
// P2: WhatsApp embedded-signup onboarding routes. Mounted as a separate
// router under /api/whatsapp/onboard so the rate-limiter + auth guard
// pipeline above applies, but the route handlers live in
// routes/whatsapp_onboard.js. Feature-flagged via WHATSAPP_EMBEDDED_SIGNUP_ENABLED.
app.use("/api/whatsapp/onboard", require("./routes/whatsapp_onboard"));
// Phase 1-2: Gateway webhook for receiving normalized transport events from
// wa-gateway. Mounted at /internal/ (outside /api/) to bypass global auth guard;
// uses shared-secret X-Internal-Key auth instead.
app.use("/internal/whatsapp", require("./routes/whatsapp_gateway_webhook"));
app.use("/api/telephony", telephonyRoutes);
app.use("/api/push", pushRoutes);
app.use("/api/landing-pages", landingPagesRoutes);
app.use("/api/landing-sites", landingSitesRoutes);
app.use("/api/tenants", tenantsRoutes);
app.use("/api/travel/promotional-website", travelPromotionalWebsiteRoutes);
app.use("/api/travel/email-provider", travelEmailProviderRoutes);
app.use("/api/generic/email-provider", genericEmailProviderRoutes);
app.use("/api/travel/email-automation", travelEmailAutomationRoutes);
// /api/tenant-settings — operator-writable cap-override surface backing the
// per-tenant cap pattern (helper at backend/lib/tenantSettings.js). Mounted
// next to /api/tenants because the URL space + audience are sibling concerns.
app.use("/api/tenant-settings", tenantSettingsRoutes);
// #870 — GET/PUT /api/user/theme; per-user theme preference for cross-device roaming.
app.use("/api/user", userPreferencesRoutes);
app.use("/api/tours", tourProgressRoutes);
app.use("/api/auth/2fa", auth2faRoutes);
// #654 — POST /api/auth/step-up — mints a 5-min stepUpToken for destructive
// admin flows. Mounted after /api/auth/2fa so the URL space stays tidy.
app.use("/api/auth/step-up", authStepupRoutes);
app.use("/api/sso", ssoRoutes);
app.use("/api/calendar/google", calendarGoogleRoutes);
app.use("/api/gmail", gmailRoutes);
app.use("/api/calendar/outlook", calendarOutlookRoutes);
app.use("/api/calendar/events", calendarEventsRoutes);
app.use("/api/voice", voiceRoutes);
app.use("/api/email/inbound", emailInboundRoutes);
app.use("/api/gdpr", gdprRoutes);
app.use("/api/audit-viewer", auditViewerRoutes);
// Tier 1
app.use("/api/pipelines", pipelinesRoutes);
app.use("/api/forecasting", forecastingRoutes);
app.use("/api/dashboards", dashboardsRoutes);
app.use("/api/custom-reports", customReportsRoutes);
app.use("/api/booking-pages", bookingPagesRoutes);
app.use("/api/forms", webFormsRoutes);
app.use("/api/landing-form-config", require("./routes/landing_form_config"));
app.use("/api/signatures", signaturesRoutes);
app.use("/api/knowledge-base", knowledgeBaseRoutes);
app.use("/api/portal", portalRoutes);
// Dedicated TMC teacher/parent portal APIs. These are intentionally mounted
// beside (not inside) the existing customer-portal handlers so the other
// travel sub-brands keep their current portal contract unchanged.
app.use("/api/portal/tmc", tmcPortalRoutes);
app.use("/api/currencies", currenciesRoutes);
app.use("/api/field-permissions", fieldPermissionsRoutes);
app.use("/api/email-scheduling", emailSchedulingRoutes);
// Tier 2
app.use("/api/lead-routing", leadRoutingRoutes);
app.use("/api/territories", territoriesRoutes);
app.use("/api/pickup-plot-inventory", pickupPlotInventoryRoutes);
// Deposit distribution is an additive, tenant-flagged surface. The route
// itself returns a not-found envelope while disabled, leaving the legacy
// pickup/plot inventory and payment flow untouched.
app.use("/api/pickup-plot-payouts", pickupPlotPayoutRoutes);
// Finance → Commissions. This is a separate, plot-level rule/records surface;
// the older deposit-distribution route above remains available for legacy
// payout and partner-confirmation flows.
app.use("/api/commissions", plotCommissionRoutes);
app.use("/api/quotas", quotasRoutes);
app.use("/api/win-loss", winLossRoutes);
app.use("/api/attribution", attributionRoutes);
app.use("/api/ab-tests", abTestsRoutes);
app.use("/api/web-visitors", webVisitorsRoutes);
app.use("/api/chatbots", chatbotsRoutes);
app.use("/api/approvals", approvalsRoutes);
app.use("/api/document-templates", documentTemplatesRoutes);
app.use("/api/surveys", surveysRoutes);
app.use("/api/payments", paymentsRoutes);
app.use("/api/payment-gateways", paymentGatewaysRoutes);
app.use("/api/accounting", accountingRoutes);
app.use("/api/deal-insights", dealInsightsRoutes);
app.use("/api/data-enrichment", dataEnrichmentRoutes);
app.use("/api/sla", slaRoutes);
app.use("/api/lead-sla", leadSlaRoutes);
app.use("/api/canned-responses", cannedResponsesRoutes);
// #917 slice 2 — public CSP violation-report endpoint. Exempt from auth via
// openPaths (above) and from the JSON-content-type guard via
// CONTENT_TYPE_GUARD_EXCLUDE_PREFIXES (browsers send application/csp-report).
app.use("/api/csp", cspRoutes);
// Tier 3
app.use("/api/scim", scimRoutes);
app.use("/api/shared-inbox", sharedInboxRoutes);
app.use("/api/sentiment", sentimentRoutes);
// Wave 4
app.use("/api/live-chat", liveChatRoutes);
app.use("/api/playbooks", playbooksRoutes);
app.use("/api/document-views", documentViewsRoutes);
app.use("/api/industry-templates", industryTemplatesRoutes);
app.use("/api/social", socialRoutes);
app.use("/api/sandbox", sandboxRoutes);
app.use("/api/funnel", funnelRoutes);
app.use("/api/lead-reports", leadReportsRoutes);
app.use("/api/zapier", zapierRoutes);
app.use("/api/voice-transcription", voiceTranscriptionRoutes);
app.use("/api/email-threading", emailThreadingRoutes);
// Travel vertical (Day 1-8: /health, diagnostics, itineraries, trips, cost-master)
app.use("/api/travel", travelRoutes);
// v3.9.1 — CSV I/O routes MUST mount BEFORE the CRUD routes below.
// `/cost-master/export.csv` would otherwise be caught by `/cost-master/:id`
// in travelCostMasterRoutes (with id="export.csv" → parseInt → NaN → 400
// INVALID_ID); same for `/diagnostic-banks/export.csv` vs
// `/diagnostic-banks/:id` in travelDiagnosticsRoutes. The CRUD routes
// use `:id` as a numeric route param so the more-specific export/import
// paths in travelCsvIoRoutes need precedence.
app.use("/api/travel", travelCsvIoRoutes);
// Dashboard mounts BEFORE the CRUD route files for the same reason as
// travelCsvIoRoutes — /dashboard would otherwise look like a `:id` capture
// in any travel route that uses `:id` at the path's first segment. (No
// current collision, but defensive ordering keeps it that way.)
app.use("/api/travel", travelDashboardRoutes);
app.use("/api/travel", travelReportsRoutes);
app.use("/api/travel", travelDiagnosticsRoutes);
app.use("/api/travel", travelDiagnosticsPublicRoutes);
app.use("/api/diagnostic-pages", diagnosticPagesPublicRoutes);
app.use("/api/travel/knowledge-base", travelKnowledgeBaseRoutes);
app.use("/api/travel/visa/analytics", travelVisaAnalyticsRoutes);
app.use("/api/travel/visa", travelVisaRoutes);
app.use("/api/travel", travelReviewsRoutes); // literal /reviews paths — mount before parametric itinerary routes
app.use("/api/travel", travelItinerariesRoutes);
app.use("/api/travel", travelTripsRoutes);
app.use("/api/travel", travelPaymentPortalRoutes);
// Slice C2 — passport OCR upload + verification queue (stub-mode pending PC-1).
app.use("/api/travel/passport", require("./routes/travel_passport"));
app.use("/api/travel", travelCostMasterRoutes);
app.use("/api/travel", travelSuppliersRoutes);
// PRD_TRAVEL_SUPPLIER_MASTER G035/G036/G037 — supplier PO ledger.
app.use("/api/travel", travelPurchaseOrdersRoutes);
// Slice C9 — TravelQuote customer-share public landing (PRD §3.7).
// MUST be mounted BEFORE travelQuotesRoutes — the operator route has
// `:id` capture on `/quotes/:id` which would otherwise match `/quotes/public/...`
// at validateNumericId and 400 INVALID_ID before reaching the public router.
app.use("/api/travel/quotes/public", require("./routes/travel_quotes_public"));
// Public destination-photo proxy (Pexels server-side, Wikipedia fallback on the
// client). Mounted at the dedicated prefix; the /public sub-path is auth-exempt
// via openPaths. Consumed by customer-facing quote, itinerary, and landing pages.
app.use("/api/travel/destination-photos", require("./routes/travel_destination_photos"));
app.use(
  "/api/travel/quote-templates",
  require("./routes/travel_quote_templates"),
);
// Mount at "/api/travel" (NOT "/api/travel/cancellation-policies"): the
// router already carries the full "/cancellation-policies" path segment on
// every route internally (matching its vitest mount `app.use('/api/travel',
// router)`). Mounting at the over-specific prefix double-prefixed every path
// to /api/travel/cancellation-policies/cancellation-policies, so the real
// /api/travel/cancellation-policies fell through to the global 404.
app.use("/api/travel", require("./routes/travel_cancellation_policies"));
app.use("/api/travel", require("./routes/travel_item_types"));
app.use("/api/travel", travelQuotesRoutes);
// G018 — FX-rate read endpoints. Mounted at /api/fx (cross-currency
// reference data; tenant-agnostic; verifyToken at the router level).
app.use("/api/fx", travelFxRoutes);
// MUST mount travel_invoice_ledgers BEFORE travelInvoicesRoutes — the latter has
// GET /invoices/:id which would otherwise catch /invoices/customer-ledger,
// /invoices/tds-register, /invoices/commission-ledger as :id="customer-ledger" etc.
// See G030 spec failure (run 27463877000) for the original collision report.
app.use("/api/travel", require("./routes/travel_invoice_ledgers"));
app.use("/api/travel", travelInvoicesRoutes);
app.use("/api/travel/tally/connector", require("./routes/travel_tally_connector"));
app.use("/api/travel", require("./routes/travel_tally"));
app.use("/api/travel", require("./routes/travel_reconciliation"));
app.use("/api/travel", require("./routes/travel_flyer_templates"));
// S78 (Marketing Flyer #908) — mount the mixed-auth flyer share + public render
// router. POST /:id/share is auth-gated inside the router (verifyToken +
// verifyRole + requireTravelTenant); GET /public/:slug + /public/:slug/meta
// bypass auth via the '/v1/flyers/public' entry added to openPaths above.
// Same shape as travel_quotes_public mount (line 877).
app.use("/api/v1/flyers", require("./routes/travel_flyer_public"));
app.use("/api/travel", require("./routes/travel_commission_profiles"));
// PRD_TRAVEL_SUPPLIER_MASTER G045 (FR-3.1.e, FR-3.5.a, FR-3.5.b) —
// supplier-side commission ledger CRUD + per-FY statement + CSV + stats.
// Distinct from travel_commission_profiles (B2B sub-agent commission shapes):
// this ledger tracks SUPPLIER-side commissions EARNED on confirmed bookings.
app.use("/api/travel", require("./routes/travel_supplier_commissions"));
// PRD_TRAVEL_GST_COMPLIANCE G030 + G031 + G032 (FR-3.4.4 / FR-3.4.6 / FR-3.4.7) —
// GST ledger endpoints cluster (customer-ledger + TDS register + commission-ledger).
// Read-only analytics on existing TravelInvoice + TravelPaymentSchedule +
// TravelSupplierCommissionEntry rows. JSON or CSV per ?format=csv flag.
// NOTE: also mounted above (before travelInvoicesRoutes) to avoid /invoices/:id
// collision on /invoices/customer-ledger etc. This second mount is a no-op
// because Express short-circuits on the first match; leaving the line documents
// the route's location in the topology.
// PRD_TRAVEL_SUPPLIER_MASTER G044 + G046 (FR-3.3.c, FR-3.4.a-c) —
// supplier-statement reconciliation (PNR-keyed line match + tolerance +
// bulk-reconcile) plus supplier-invoice PDF uploads + match-to-payable.
// Distinct file from travel_suppliers.js to avoid merge collisions with
// G040-G043 (status/payment-terms enums) which is concurrently editing
// the parent suppliers router.
app.use("/api/travel", require("./routes/travel_supplier_reconciliation"));
// PRD_TRAVEL_BILLING G022 (FR-3.5.e) — supplier-payable batch runs.
// Groups N payables into a single bank-transfer run + CSV export. State
// machine: draft → approved → sent_to_bank → settled (or cancelled).
app.use("/api/travel", require("./routes/travel_payable_batches"));
// PRD_TRAVEL_BILLING G024 (FR-3.6.c) — settlement-timeline aggregator that
// drives the SettlementGantt.jsx Gantt-chart view (inflow + outflow on
// one date axis).
app.use("/api/travel", require("./routes/travel_settlement_timeline"));
// WS-1 — sub-brand session scope (POST /session/switch-brand + GET
// /session/active-brand). Authoritative server-side validation behind the
// sidebar sub-brand switcher; reuses middleware/travelGuards.js plumbing.
app.use("/api/travel", require("./routes/travel_session"));
// Q9 — travel 2-way WhatsApp chat (Wati transport): /whatsapp/status +
// /whatsapp/send + /whatsapp/webhook. Router carries the full /whatsapp/*
// segment internally, so the mount prefix is /api/travel (NOT
// /api/travel/whatsapp — see the cancellation-policies double-prefix
// post-mortem at the mount above). The webhook sub-path is in openPaths.
// Wellness/generic WhatsApp (routes/whatsapp*.js, Meta Cloud) is untouched.
app.use("/api/travel", require("./routes/travel_whatsapp"));
app.use("/api/brand-kits", brandKitsRoutes);
app.use("/api/adsgpt", adsgptRoutes);
app.use("/api/ratehawk", ratehawkRoutes);
app.use("/api/callified/dial-jobs", require("./routes/generic_lead_dial_jobs"));
app.use("/api/callified", callifiedRoutes);
app.use("/api/booking-expedia", bookingExpediaRoutes);
app.use("/api/travel", travelMeetingFormsRoutes);
// Brochure Engine — paths internally start with /brochures; route file owns
// verifyToken + requireTravelTenant + requirePermission per endpoint.
app.use("/api/travel", travelBrochuresRoutes);
app.use("/api/travel", travelRfuProfilesRoutes);
app.use("/api/travel", travelReligiousPacketsRoutes);
app.use("/api/travel", travelPricingRoutes);
app.use("/api/travel", travelTripBillingRoutes);
app.use("/api/travel", travelWebcheckinRoutes);
app.use("/api/travel", travelTravelStallRoutes);
app.use("/api/travel", require("./routes/travel_inbound_leads"));
// TBO flight/hotel SEARCH (quote builder) — literal /search/* paths, data-only.
app.use("/api/travel", require("./routes/travel_search"));
// PRD_TRAVEL_MULTICHANNEL_LEADS G015 — canonical body-channel alias.
// Routes to /api/leads/intake; the alias router forwards to the legacy
// /api/travel/inbound/leads/:channel handler so both surfaces share one
// envelope, idempotency contract, Touchpoint write, and cooldown gate.
app.use("/api/leads", require("./routes/leads_intake"));
// Browser-extension lead capture (Gmail/WhatsApp Web scraping) — vertical-
// agnostic, authenticated as a normal logged-in staff user (verifyToken),
// distinct from the travel-specific multi-channel intake above.
app.use("/api/leads", require("./routes/leads_extension_capture"));
app.use(
  "/api/travel/itinerary-templates",
  require("./routes/travel_itinerary_templates"),
);
app.use("/api/travel/sightseeing", require("./routes/travel_sightseeing"));
app.use("/api/travel/pois", require("./routes/travel_pois"));
// Vertical-neutral place search / reverse geocoding (Photon-backed, no
// API key). Shared by the travel itinerary editor and the wellness
// clinic geofence picker — see lib/geocodeProxy.js.
app.use("/api/geocode", require("./routes/geocode"));
app.use("/api/embassy-rules", embassyRulesRoutes);
app.use("/api/travel-curriculum", travelCurriculumRoutes);
app.use("/api/travel-school-terms", travelSchoolTermRoutes);
app.use("/api/travel", travelContactProfilesRoutes);
app.use(
  "/api/travel-personalised-destinations",
  travelPersonalisedDestinationsRoutes,
);
app.use("/api/travel-tmc-catalogue", require("./routes/travel_tmc_catalogue"));
// Explore public API intentionally disabled. The route module is retained for
// possible future restoration, but it must not be mounted or make Pexels calls.
// app.use("/api/explore", require("./routes/explore_public"));
app.use(
  "/api/travel/engine-weights",
  require("./routes/travel_engine_weights"),
);
app.use("/api/tenant/sub-brand-themes", subBrandThemesRoutes);
// Wellness vertical
app.use("/api/wellness", wellnessRoutes);
app.use("/api/wellness", require("./routes/wellness_whatsapp_automations"));
// Wellness Admin Support Chatbot — AI chat turns + ticket creation
// (wellness-tenant gated inside the router).
app.use("/api/support-chat", supportChatRoutes);
// Generic CRM Leads assistant. The router gates the tenant vertical and keeps
// all LLM work behind the tenant-scoped CRM tool executor.
app.use("/api/leads-assistant", genericLeadsAssistantRoutes);
// BYOK provider config for the chatbot. Mounted on /api/wellness so it
// sits beside the other wellness admin surfaces; declares only
// /ai-provider-config paths that wellness.js does NOT own.
app.use("/api/wellness", wellnessAiConfigRoutes);
// Callified calling for the wellness Appointments page (/callified/* paths).
app.use("/api/wellness", wellnessCallifiedRoutes);
// Wellness service packages (/packages* paths).
app.use("/api/wellness", wellnessPackagesRoutes);
// Prescription renewal / medicine requests (/prescription-requests* paths).
app.use("/api/wellness", wellnessPrescriptionRequestRoutes);
// Standalone geofence zones + bulk staff assignment (/geofence-zones,
// /geofence-zone-assignments/* paths). Decoupled from clinic Location — see
// routes/wellness_geofence_zones.js for the global-fallback design.
app.use("/api/wellness", require("./routes/wellness_geofence_zones"));
// Wave 11 Agent HH — Inventory backbone. Mounted on /api/wellness so paths
// like /api/wellness/inventory/receipts work; declares only paths wellness.js
// does NOT own (product-categories, vendors, inventory/receipts,
// inventory/adjustments, inventory/movements, auto-consumption-rules).
app.use("/api/wellness", inventoryRoutes);
// Wave 3 — Staff availability blocks (breaks, leave, personal time). Wellness-gated.
app.use("/api/wellness/block-times", blockTimesRoutes);
// Wave 7 Agent A — Service catalogue depth + Drug catalogue + CSV io.
app.use("/api/wellness/service-categories", serviceCategoriesRoutes);
app.use("/api/wellness/drugs", drugsRoutes);
app.use("/api/csv", csvIoRoutes);
// Issue #816 — /api/wellness/csv/:entity/{template|export|import|import/async|jobs}.
app.use("/api/wellness/csv", wellnessCsvRoutes);
// Wave 2 Agent II — POS / cash register / shift / sale backbone. Mounted at
// /api/pos. Wellness-vertical-gated; generic tenants get a clean 403.
app.use("/api/pos", posRoutes);
// D16 Wallet Top-up Arc 1 slice 2-partial — GET /api/wallet/:patientId/balance
// + GET /api/wallet/:patientId/transactions. phiReadGate-protected.
// Slice 5b — admin bonus-rule CRUD at /api/wallet/rules. MUST mount BEFORE
// the `/api/wallet` line below so the `:patientId` segment doesn't catch
// '/rules' first.
// D16 polish — POST /api/wallet/admin/run-expiry admin manual trigger for
// walletExpiryEngine (mirror of /api/forecasting/snapshot/run pattern).
// MUST mount BEFORE `/api/wallet/rules` AND `/api/wallet` for the same
// `:patientId`-segment-shadowing reason.
app.use("/api/wallet/admin", require("./routes/wallet_admin"));
app.use("/api/wallet/rules", require("./routes/wallet_rules"));
app.use("/api/wallet", walletRoutes);
// Wave 2 Agent JJ — Staff Attendance + Biometric webhook + Leave Management.
// Cross-vertical (wellness AND generic). Mounted top-level. The biometric
// webhook (POST /api/attendance/biometric/webhook) is in openPaths and
// authenticates via X-API-Key against BiometricDevice.apiKey.
app.use("/api/attendance", attendanceRoutes);
app.use("/api/leave", leaveRoutes);
// External partner API (API key auth, versioned)
app.use("/api/v1/external", externalRoutes);
// Voyagr (OJR) CMS lead-capture API (API key auth — bypasses global
// verifyToken via /v1/voyagr entry in openPaths above; uses its own
// X-API-Key middleware).
app.use("/api/v1/voyagr", voyagrRoutes);
// Flight Quotation plugin endpoint (#908 FR-5) — X-API-Key auth (externalAuth);
// applies markup server-side + persists a flight ItineraryItem.
app.use("/api/v1/flight-plugin", travelFlightQuotesRoutes);
// Admin tooling (ADMIN-only ops triggers + read APIs)
app.use("/api/admin", adminRoutes);

// PRD_TRAVEL_SECURITY_ARCHITECTURE FR-3.7 (S5) — SecurityIncident ingest
// + ADMIN triage listing. POST /api/security/csp-report is public (exempt
// via openPaths + CONTENT_TYPE_GUARD_EXCLUDE_PREFIXES); GET /incidents and
// POST /incidents/:id/review re-assert verifyToken + verifyRole(['ADMIN'])
// at the route. Separate from /api/csp (slice 2 of #917) — see route header.
app.use("/api/security", require("./routes/security_reports"));

// Public landing pages (outside /api/ prefix, no auth guard).
// The Modern Classroom hosts a thin shell on its own domain that frames
// the published CRM landing page so the existing public renderer keeps
// owning layout, CSS, JS, forms, and analytics without duplication.
// Keep the allowlist tight to the client's production origin pair only.
app.use(
  "/p",
  allowIframeEmbedding({
    allowList: [
      "https://themodernclassroom.in",
      "https://www.themodernclassroom.in",
      // Local QA path for the standalone host HTML. The public /p/* page
      // still stays non-framable for arbitrary origins; we only mirror the
      // local HTTP ports already CORS-allowed above.
      "http://localhost:8000",
      "http://127.0.0.1:8000",
    ],
  }),
);
app.use("/p", landingPagesPublic);

// Public legal/policy pages — rendered from Markdown (no auth)
app.use(require("./routes/legal"));

// Public /trips marketing surface — root renders the featured travel
// page when one exists, while /trips/:id-or-slug serves the direct share
// link for other published travel trips. When no featured page exists,
// /trips falls through to the SPA shell so the frontend TripsResolver can
// show the hardcoded Japan TripsLanding fallback instead of a bare 404.
// No nginx changes are required for this flow.
app.use("/trips", require("./routes/trips_public").router);

// #917 slice S119 (FR-3.X) — CSP-nonce static-file middleware.
// Substitutes `__CSP_NONCE__` placeholders in the SPA index.html with the
// per-request nonce minted by attachNonce. Mounted AFTER the public landing
// page route (`/p/*`) so server-rendered pages are served by the backend
// renderer, not by this SPA shell fallback. It still intercepts all other
// client-side routes (e.g. /login, /dashboard) because they have no Express
// handler and need the nonce-substituted index.html.
//
// Positional constraints:
//   - AFTER `attachNonce` and helmet (populate/set CSP nonce/header)
//   - AFTER swagger-ui mount (/api-docs wins)
//   - AFTER `/p` public landing-page route (rendered HTML must win)
//   - AFTER `/legal` public Markdown pages
//   - BEFORE the final SPA catch-all/static fallback (so we substitute nonce)

// Travel CRM — public diagnostic-form embed iframe-ancestors override.
//
// The published branded diagnostic form (/diagnostic-form/:tenantSlug/:subBrand
// and its /report/:slug sibling) is an SPA route with no dedicated Express
// handler — it's served by cspNonceStaticMiddleware just below, which sends
// the same global CSP that every other app page gets: frame-ancestors 'none'
// + X-Frame-Options: DENY (S4, commit 6561bdc). That's correct for the app
// itself but wrong for this ONE route: it's meant to be iframed into a
// tenant's own external site via the standalone embed HTML
// (frontend/public/embed/diagnostic-page.html) exactly like the existing
// /embed/lead-form.html widget below. Verified locally (2026-08-20): without
// this override, a client-hosted embed page gets a hard
// ERR_BLOCKED_BY_RESPONSE on the iframe navigation — the JSON describer call
// succeeds (CORS is a separate concern, handled in diagnostic_pages_public.js)
// but the actual form never renders.
//
// Reuses the SAME per-tenant Tenant.embedAllowlistJson column + admin UI
// (frontend/src/pages/admin/EmbedAllowlist.jsx) already built for the
// lead-form widget below — a tenant self-services which of their OWN domains
// may frame their public content, no server code change/deploy needed per
// new client site. Unlike the lead-form mount's back-compat wildcard
// default, this is a brand-new surface with nothing depending on open-by-
// default behaviour, so an unconfigured tenant defaults to `'self'` (i.e.
// not embeddable anywhere external) until they explicitly add a domain via
// that admin page.
//
// Must run BEFORE cspNonceStaticMiddleware — that middleware terminates the
// response (res.send) for any SPA-shell path, so header mutations have to
// land first. Resolving the tenant from the :tenantSlug path segment (unlike
// /embed/*'s ?key= indirection) because this URL always carries it already.
app.use("/diagnostic-form/:tenantSlug", async (req, res, next) => {
  let allowList = ["'self'"];
  try {
    const tenantSlug = req.params.tenantSlug;
    if (tenantSlug) {
      const prismaClient = require("./lib/prisma");
      const tenant = await prismaClient.tenant.findFirst({
        where: { slug: tenantSlug, vertical: "travel", isActive: true },
        select: { id: true },
      });
      if (tenant) {
        const perTenant = await readTenantEmbedAllowlist(prismaClient, tenant.id);
        if (Array.isArray(perTenant) && perTenant.length > 0) {
          allowList = perTenant;
        }
      }
    }
  } catch (e) {
    // Fail-soft, matching the /embed/* mount below: a lookup error must
    // never turn into a 500 on a public, unauthenticated route. Falls back
    // to the 'self' default rather than the /embed mount's wildcard — this
    // route has no existing consumers to preserve back-compat for.
    console.warn("[diagnostic-form] embed allowlist lookup failed:", e.message);
  }
  return allowIframeEmbedding({ allowList })(req, res, next);
});

app.use(cspNonceStaticMiddleware);

// #921 slice S38 → S66 → S129 — wire the iframe-embedding override on /embed/*
// BEFORE the lead-form gate handler. S4 (commit 6561bdc) made the global
// default X-Frame-Options: DENY + CSP frame-ancestors 'none' so no page
// can be iframed by anyone — but the embed widget is the ONE intentionally-
// public iframe surface (partner sites embed our /embed/lead-form.html
// into their own pages via an iframe pointing at our origin). Without
// this override every partner-side embed silently broke when S4 landed.
//
// S38 (commit 7a229c92) shipped this mount with a hardcoded
// `allowList: ['*']` because `Tenant.embedAllowlistJson` didn't exist yet.
// S39 (commit 56832537) added the column + flipped `readTenantEmbedAllowlist`
// from a stub-returning-null to a real Prisma read. S66 connected them:
// the embed mount reads the tenant's allowlist at REQUEST time via a thin
// async middleware that delegates to the per-request resolver.
//
// S129 (this slice, 2026-06-11) closes the per-tenant-enforcement loop for
// the DOMINANT use case: cross-origin partner iframes. S66's per-tenant
// lookup needs `req.user?.tenantId`, but partner-iframe requests are
// fundamentally unauthenticated + sit OUTSIDE the `/api` prefix, so the
// global JWT guard never runs and `req.user` is always undefined → the
// S66 lookup short-circuited to the wildcard fallback for every real-
// world partner embed. The fix is to give partners an EXPLICIT opt-in
// channel: append `?key=glbs_…` to the iframe src. The new pre-S66
// middleware below resolves that key → tenant via `prisma.apiKey.findUnique`
// and synthesises `req.user = { tenantId: apiKey.tenantId, userId: null }`
// so S66's existing logic finds the tenant and applies its per-tenant
// `embedAllowlistJson` allowlist.
//
// Tenant resolution (in order):
//   - `?key=glbs_…` query param (S129 — partner-iframe opt-in path,
//     resolved by the pre-mount middleware below).
//   - `req.user?.tenantId` already populated by upstream auth — e.g. a
//     future "preview your own embed inside the admin UI" flow.
//   - Otherwise: `req.user` remains undefined, S66 short-circuits to null,
//     wildcard `['*']` is applied (the partner-iframe back-compat default).
//
// Fail-soft per the canonical middleware/auth.js pattern: a Prisma error
// or shape-invalid key never 500s the /embed/* response — it leaves
// `req.user` unset and lets the S66 wildcard fallback do its job. The
// existing #297 `/embed/lead-form.html` 404 gate handler runs AFTER this
// middleware (different express verb mount), so an unknown key still 404s
// at the lead-form level while the CSP override remains permissive for
// any other /embed/* asset that may legitimately load before the gate
// fires (e.g. preflight, future /embed/preview/*).
app.use("/embed", async (req, res, next) => {
  // S129 — pre-mount tenant resolution from `?key=glbs_…`. Only fires
  // when `req.user` is currently undefined (so an upstream-auth flow that
  // already set it wins) AND the query param is present + shape-valid.
  if (!req.user && req.query && typeof req.query.key === "string") {
    const key = req.query.key;
    // Same shape check as the #297 lead-form gate so behaviour stays
    // consistent across both handlers: `glbs_` prefix + ≥8 base64ish chars.
    if (/^glbs_[A-Za-z0-9_-]{8,}$/.test(key)) {
      try {
        const prismaClient = require("./lib/prisma");
        const apiKey = await prismaClient.apiKey.findUnique({
          where: { keySecret: key },
          select: { tenantId: true },
        });
        if (apiKey && apiKey.tenantId) {
          // Synthesise the minimal req.user shape S66 reads. userId stays
          // null because this is an unauthenticated partner-iframe path —
          // anything downstream that wants a real user must re-authenticate.
          req.user = { tenantId: apiKey.tenantId, userId: null };
        }
        // Unknown key → leave req.user unset → S66 falls back to wildcard.
        // (The #297 gate handler will still 404 the lead-form for an
        // unknown key; the wildcard CSP applies to any other /embed/*
        // path the partner might request alongside the form.)
      } catch (e) {
        // Fail-soft per middleware/auth.js Issue #180 pattern — log + leave
        // req.user unset so the S66 wildcard fallback keeps partner embeds
        // alive even if the lookup blows up unexpectedly.
        console.warn("[embed] ?key= → tenant resolution failed:", e.message);
      }
    }
  }
  // Meeting Forms use an isolated public form key rather than the generic
  // glbs_ API key. Resolve it here so the existing per-tenant iframe CSP
  // allowlist also protects the meeting widget.
  if (!req.user && req.query && typeof req.query.form === "string") {
    try {
      const prismaClient = require("./lib/prisma");
      const meetingForm = await prismaClient.travelMeetingForm.findFirst({
        where: { publicKey: req.query.form, isActive: true },
        select: { tenantId: true },
      });
      if (meetingForm) {
        req.user = { tenantId: meetingForm.tenantId, userId: null };
      }
    } catch (e) {
      console.warn("[embed] meeting form tenant resolution failed:", e.message);
    }
  }
  // S66 — resolve per-tenant allowlist from req.user.tenantId. The S129
  // block above is what populates req.user.tenantId on the partner-iframe
  // `?key=` path; this block reads it (whether S129 set it or upstream
  // auth set it) and falls through to wildcard when no tenant is resolved.
  let allowList = Array.isArray(req.meetingFormEmbedAllowList) ? req.meetingFormEmbedAllowList : ["*"];
  try {
    const tenantId = req.user && req.user.tenantId;
    if (tenantId && !req.meetingFormEmbedAllowList) {
      // Lazy-require the prisma singleton — the canonical const lives
      // further down in the file (line ~1117 below); this mount runs
      // earlier in the middleware stack than that declaration, but
      // `require()` is idempotent + the cached module exports work fine.
      const prismaClient = require("./lib/prisma");
      const perTenant = await readTenantEmbedAllowlist(prismaClient, tenantId);
      if (Array.isArray(perTenant) && perTenant.length > 0) {
        allowList = perTenant;
      }
    }
  } catch (e) {
    // Fail-open — log + fall back to wildcard so partner embeds keep
    // working even if the per-tenant lookup blows up unexpectedly.
    console.warn("[embed] per-tenant allowlist lookup failed:", e.message);
  }
  return allowIframeEmbedding({ allowList })(req, res, next);
});

// #297: /embed/lead-form.html — server-side gate so a malformed/revoked
// API key returns 404 at GET time rather than letting the form render and
// only failing on submit. Pre-fix the static file always loaded with 200
// regardless of key, so bots probing /embed?key=garbage got a 200 +
// fully-rendered form. Now: shape-check the key first; if it's well-formed
// look it up in the ApiKey table; only serve the static HTML when the
// key is missing (slug-mode), or shape+DB valid. In production Nginx
// serves the static asset directly from /var/www/.../embed/, but the
// per-push API gate (against the Express backend on :5000) hits this
// route — see public-booking-api.spec.js for the contract pin.
app.get("/embed/lead-form.html", async (req, res, next) => {
  try {
    const key = req.query.key ? String(req.query.key) : null;
    if (key) {
      // Real keys are issued as `glbs_<base64ish>` (see ApiKey model + seed).
      // A well-formed but unknown key still 404s, same as a malformed one.
      if (!/^glbs_[A-Za-z0-9_-]{8,}$/.test(key)) {
        return res.status(404).type("text/plain").send("Form not found");
      }
      // Lazy-require to avoid cyclic init concerns; the canonical singleton
      // is at lib/prisma.js so all callers share one client.
      const prismaClient = require("./lib/prisma");
      const apiKey = await prismaClient.apiKey.findUnique({
        where: { keySecret: key },
        select: { id: true },
      });
      if (!apiKey) {
        return res.status(404).type("text/plain").send("Form not found");
      }
    }
    // Pass through to the static-file fallback (Nginx in prod; for the
    // local stack the file lives at frontend/public/embed/lead-form.html).
    const embedPath = path.join(
      __dirname,
      "..",
      "frontend",
      "public",
      "embed",
      "lead-form.html",
    );
    return res.sendFile(embedPath, (err) => {
      if (err) next();
    });
  } catch (e) {
    console.error("[embed] gate failed:", e.message);
    return next();
  }
});

// Travel Meeting Forms widget. The public form key resolves the tenant above,
// which means the normal per-tenant embed allowlist controls who may frame it.
app.get("/embed/meeting-form.html", async (req, res, next) => {
  try {
    const publicKey = req.query.form ? String(req.query.form) : "";
    if (!/^tmcmf_[A-Za-z0-9_-]{20,}$/.test(publicKey)) {
      return res.status(404).type("text/plain").send("Meeting form not found");
    }
    const prismaClient = require("./lib/prisma");
    const form = await prismaClient.travelMeetingForm.findFirst({
      where: { publicKey, isActive: true },
      select: { id: true },
    });
    if (!form) return res.status(404).type("text/plain").send("Meeting form not found");
    const embedPath = path.join(__dirname, "..", "frontend", "public", "embed", "meeting-form.html");
    return res.sendFile(embedPath, (err) => { if (err) next(); });
  } catch (e) {
    console.error("[embed] meeting form gate failed:", e.message);
    return next();
  }
});

// Server File Uploads Statically.
// Mounted at BOTH `/uploads` (legacy, kept for any non-Nginx setups that
// proxy the bare path) AND `/api/uploads` (canonical). The `/api/uploads`
// mount is the one that actually works on the deployed demo + the Vite dev
// server, because Nginx only proxies `/api/*` to the backend (and the Vite
// dev proxy is configured the same way). Bare `/uploads/*` requests hit
// the static-frontend host first and fall through the SPA catch-all → the
// browser renders the React index.html as if it were an image → broken
// image. New upload routes should return `/api/uploads/...` URLs; the
// PHI gating remains the route-level concern (filenames are
// pseudo-random, but the static mount itself is intentionally public so
// `<img src>` works without an Authorization header).
// EXCEPTION — visa docs (passport / bank scans) are private. Block direct
// static access to /uploads/visa-docs/* unless the request carries a valid
// short-lived signed `?t=` token, minted by the authed view-url endpoints
// after a staff role/sub-brand OR owning-customer check. (S3-backed visa docs
// never hit this path — their signed URL points straight at AWS.) Registered
// BEFORE the static mounts so it intercepts first.
const visaDocStore = require("./lib/visaDocStore");
const passportFileStore = require("./lib/passportFileStore");
const gateVisaDocs = (req, res, next) => {
  if (visaDocStore.verifyDiskToken(path.basename(req.path || ""), req.query.t))
    return next();
  return res
    .status(403)
    .json({
      error:
        "Forbidden — open this document from your portal or the advisor app.",
    });
};
app.use("/uploads/visa-docs", gateVisaDocs);
app.use("/api/uploads/visa-docs", gateVisaDocs);
const gatePassportScans = (req, res, next) => {
  if (passportFileStore.verifyDiskToken(path.basename(req.path || ""), req.query.t))
    return next();
  return res
    .status(403)
    .json({
      error:
        "Forbidden — open this passport image from the passport screen.",
    });
};
app.use("/api/uploads/passport-ocr", gatePassportScans);
app.use("/api/uploads", require("./routes/file-uploads"));
// Web-form attachments: force download + nosniff so a forged HTML/JS file
// cannot execute in the user's browser if the upload mimetype was spoofed.
app.use(
  "/uploads/web-forms",
  express.static(path.join(__dirname, "uploads", "web-forms"), {
    setHeaders: (res) => {
      res.setHeader("Content-Disposition", "attachment");
      res.setHeader("X-Content-Type-Options", "nosniff");
    },
  }),
);
app.use("/uploads", express.static(path.join(__dirname, "uploads")));
app.use("/api/uploads", express.static(path.join(__dirname, "uploads")));
// Brochure Engine — serves PDFs generated by the agentic-orchcrm subprocess.
// The engine writes into <repo>/agentic-orchcrm/apps/web/public/generated/
// (or GENERATED_DIR env if set); this static mount exposes them at
// /brochure-assets/<file>.pdf so the operator UI can preview / download.
// Files are tenant-scoped only by virtue of being unguessable filenames
// (engine-generated unique ids). A future hardening pass can move this
// behind a per-tenant signed-URL gate similar to gateVisaDocs above.
const {
  GENERATED_DIR: BROCHURE_ASSETS_DIR,
} = require("./services/brochureEngineBridge");
app.use("/brochure-assets", express.static(BROCHURE_ASSETS_DIR));
app.use("/api/brochure-assets", express.static(BROCHURE_ASSETS_DIR));

// Favicon explicit handler — serves logo-header-nobg.png with correct MIME type.
// Essential for /trips (server-rendered) and any subroute that doesn't benefit
// from the SPA's frontend dist static serving. Without this, favicon requests
// from /trips, /api/*, and other non-SPA paths would 404 or get wrong MIME type.
// Mounted BEFORE the generic static mount so this explicit handler wins.
app.get("/logo-header-nobg.png", (req, res) => {
  const logoPath = path.join(__dirname, "..", "frontend", "dist", "logo-header-nobg.png");
  res.type("image/png");
  res.set("Cache-Control", "public, max-age=31536000, immutable");
  res.sendFile(logoPath, (err) => {
    if (err) {
      // Fallback to public folder if dist doesn't exist (dev mode)
      const fallbackPath = path.join(__dirname, "..", "frontend", "public", "logo-header-nobg.png");
      res.sendFile(fallbackPath, (fallbackErr) => {
        if (fallbackErr) {
          res.status(404).json({ error: "Favicon not found" });
        }
      });
    }
  });
});

// Health Check Endpoint
const prisma = require("./lib/prisma");

// #543 (MED-02): /api/health is unauthenticated by design (load-balancer
// + uptime probes need to reach it without creds). The pen-test flagged
// the public response as leaking the full version string + uptime to any
// caller, which lets attackers fingerprint the deployed build for
// vulnerable-version targeting.
//
// Two-tier response now:
//   - Unauthenticated (no Authorization header) → minimal body:
//     { status, timestamp } only. Enough for liveness/readiness probes
//     and the demo-monitor cron. No version, no uptime, no DB string.
//   - Authenticated (any valid JWT) → full body: status, version,
//     uptime, timestamp, database. For ops + the
//     `triaging-stuck-deploy-gate` skill's deploy-divergence check.
//
// Detection of "authenticated" is intentionally minimal — just the
// presence of an Authorization header. We do NOT verify the JWT here
// (that would add a DB round-trip for revoked-token check on every
// liveness probe). The server only DISCLOSES extra fields to callers
// who can present a token; it doesn't grant any access. If a stolen
// token is used to probe /api/health, the worst outcome is fingerprint
// disclosure to a caller who already has a tenant credential — not a
// new escalation.
// Public status page API (PRD_STATUS_PAGE.md). Mounted before the global
// auth guard's route-level checks because /api/status/* is in openPaths.
app.use("/api/status", statusRoutes);

app.get("/api/health", async (req, res) => {
  let dbStatus = "disconnected";
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbStatus = "connected";
  } catch (err) {
    dbStatus = `error: ${err.message}`;
  }

  const status = dbStatus === "connected" ? "healthy" : "degraded";
  const minimal = { status, timestamp: new Date().toISOString() };

  if (!req.headers.authorization) {
    return res.json(minimal);
  }
  res.json({
    ...minimal,
    version: APP_VERSION,
    uptime: process.uptime(),
    database: dbStatus,
    tallyConnectorBinaryAvailable: isConnectorBinaryAvailable(),
  });
});

app.get("/", (req, res) => {
  // #543: same minimal-by-default policy applied to the API root. Public
  // callers see "the API is up"; authenticated callers see the version.
  if (!req.headers.authorization) {
    return res.json({ message: "Enterprise CRM API Core Online" });
  }
  res.json({ message: "Enterprise CRM API Core Online", version: APP_VERSION });
});

// #532 / #535 (PT-03): JSON 404 for unmatched /api/* paths. Express's default
// 404 returns text/html "Cannot GET /api/foo" which broke SPA error handling
// and made API consumers (Callified, AdsGPT) parse HTML on a missed route.
// The pen-test surfaced 17 of 36 detail endpoints as systemic offenders + 1
// specific leaf (#532 /api/wellness/loyalty). One middleware closes both
// classes by returning a stable {error, code, path} envelope that matches
// the rest of the API's error shape. Anything outside /api/ falls through
// to Nginx (which serves the SPA's index.html for client-side routing).
app.use("/api", (req, res) => {
  res.status(404).json({
    error: "Endpoint not found",
    code: "API_ROUTE_NOT_FOUND",
    path: req.originalUrl,
    method: req.method,
  });
});

// Global JSON error handler — must come AFTER all routes.
// Catches express.json() body-parse errors, Prisma exceptions, and anything
// uncaught downstream. Returns JSON instead of Express's default HTML page
// so API consumers (browsers, Callified, AdsGPT) always get a parseable body.
//
// #544 (MED-03): canonical response envelope is { error, code } across the
// whole API. The catch-alls below now ALL include `code` so SPA/SDK error
// handlers can branch on stable identifiers instead of regexing the message.
// (Per-route handlers that still return { message: ... } for delete-success
// shapes are tracked under #549 — separate sweep, not blocking this fix.)
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (
    err &&
    (err.type === "entity.parse.failed" || err instanceof SyntaxError)
  ) {
    return res
      .status(400)
      .json({
        error: "Invalid JSON body",
        code: "INVALID_JSON_BODY",
        detail: err.message,
      });
  }
  if (err && err.type === "entity.too.large") {
    return res
      .status(413)
      .json({ error: "Payload too large", code: "PAYLOAD_TOO_LARGE" });
  }
  console.error(
    "[server] unhandled error:",
    err && err.stack ? err.stack : err,
  );
  const status = err && err.status ? err.status : 500;
  res.status(status).json({
    error: (err && err.message) || "Internal server error",
    code:
      status === 500 ? "INTERNAL_ERROR" : (err && err.code) || `HTTP_${status}`,
  });
});

const PORT = process.env.PORT || 5000;

// RBAC is part of the request-serving contract: the first authenticated
// request can ask for /auth/me/permissions immediately after the server
// becomes reachable. Keep this reconciliation ahead of listen() so a fresh
// login cannot cache a partially-provisioned permission set and render a
// permanently incomplete sidebar until the next login.
const { runRbacBootSync } = require("./lib/rbacBootSync");

const runRbacBootBeforeTraffic = () => {
  if (process.env.DISABLE_RBAC_BOOT_SYNC === "1") return Promise.resolve(null);
  return runRbacBootSync();
};

const startHttpServer = () => server.listen(PORT, () => {
  console.log(
    `[Backend] Enterprise Express Server running securely on port ${PORT}`,
  );

  // Reconcile User.wellnessRole against the canonical RBAC role on every
  // wellness-tenant user. Heals any drift where a user holds a DOCTOR /
  // NURSE / RECEPTIONIST / TELECALLER RBAC role but their wellnessRole
  // column is stale (null, or pointing at a previous role). Without this,
  // the /api/wellness/doctors/availability picker — which reads
  // wellnessRole as its source of truth — silently omits the affected
  // user. Idempotent; users already in sync are no-op reads.
  // Set DISABLE_WELLNESS_ROLE_BOOT_SYNC=1 to opt out.
  if (process.env.DISABLE_WELLNESS_ROLE_BOOT_SYNC !== "1") {
    const {
      backfillWellnessRolesOnBoot,
      backfillRbacRolesFromWellnessRolesOnBoot,
    } = require("./lib/wellnessRoleSync");

    // Forward direction: derive wellnessRole from RBAC for users whose
    // wellnessRole is null. Heals "promoted via Roles & Permissions but
    // wellnessRole stayed null" cases (Dr manose).
    backfillWellnessRolesOnBoot()
      .then((stats) => {
        if (!stats) return;
        if (stats.changed > 0) {
          console.log(
            `[wellness-role-boot] forward — reconciled ${stats.changed} user(s) — set:${stats.set} cleared:${stats.cleared} (scanned ${stats.usersScanned} users across ${stats.tenantsScanned} tenant(s))`,
          );
        } else {
          console.log(
            `[wellness-role-boot] forward — already in sync (scanned ${stats.usersScanned} users across ${stats.tenantsScanned} tenant(s)).`,
          );
        }
      })
      .catch((err) =>
        console.error(
          "[wellness-role-boot] forward non-fatal error:",
          err && err.message ? err.message : err,
        ),
      );

    // Reverse direction: attach the matching RBAC role for users with
    // wellnessRole='doctor'/'nurse'/'telecaller' who are still on USER /
    // CUSTOMER / no role. Heals seeded clinical staff (Harsh / Meena /
    // Vikas) so they have actual DOCTOR permissions, not just the tag.
    // Won't override ADMIN / MANAGER — those are explicit admin choices.
    backfillRbacRolesFromWellnessRolesOnBoot()
      .then((stats) => {
        if (!stats) return;
        if (stats.promoted > 0) {
          console.log(
            `[wellness-role-boot] reverse — promoted ${stats.promoted} user(s) to matching RBAC role (scanned ${stats.usersScanned} tagged users across ${stats.tenantsScanned} tenant(s))`,
          );
        } else {
          console.log(
            `[wellness-role-boot] reverse — already in sync (scanned ${stats.usersScanned} tagged users across ${stats.tenantsScanned} tenant(s)).`,
          );
        }
      })
      .catch((err) =>
        console.error(
          "[wellness-role-boot] reverse non-fatal error:",
          err && err.message ? err.message : err,
        ),
      );
  }

  // Self-heal the SubscriptionPlan catalog so a fresh install / wiped DB /
  // partial seed always has the 3 canonical plans on /pricing. Idempotent —
  // existing rows are left alone (Owner edits via Manage Plans persist
  // across restarts). Fire-and-forget; never crash boot on a DB hiccup.
  // Set DISABLE_PLANS_BOOT_SYNC=1 to opt out.
  if (process.env.DISABLE_PLANS_BOOT_SYNC !== "1") {
    const ensureSubscriptionPlans = require("./lib/ensureSubscriptionPlans");
    ensureSubscriptionPlans().catch((err) =>
      console.error(
        "[plans-boot] non-fatal error:",
        err && err.message ? err.message : err,
      ),
    );
  }

  // Live drift guard for Travel Cost Master. Older builds allowed duplicate
  // logical rates, so toggling/deleting one row appeared to succeed while an
  // identical stale row stayed visible. Keep the newest copy per natural key.
  if (process.env.DISABLE_COST_MASTER_DEDUP_BOOT_SYNC !== "1") {
    const {
      collapseCostMasterDuplicatesOnBoot,
    } = require("./lib/travelCostMasterDedupe");
    collapseCostMasterDuplicatesOnBoot()
      .then((stats) => {
        if (!stats) return;
        if (stats.removed > 0) {
          console.log(
            `[cost-master-boot] removed ${stats.removed} duplicate row(s) from ${stats.scanned} scanned.`,
          );
        } else {
          console.log(
            `[cost-master-boot] no duplicate rows found (${stats.scanned} scanned).`,
          );
        }
      })
      .catch((err) =>
        console.error(
          "[cost-master-boot] non-fatal error:",
          err && err.message ? err.message : err,
        ),
      );
  }
});

// Complete the Generic-only stage-assignment backfill before accepting HTTP
// traffic. This prevents a newly deployed process from briefly returning an
// empty board for legacy Generic pipelines. Fail-open keeps older local
// databases bootable until `prisma generate` and `prisma db push` run.
const { ensureGenericPipelineStageAssignments } = require("./scripts/ensureGenericPipelineStageAssignments");
const { ensureGenericContactStatuses } = require("./scripts/ensureGenericContactStatuses");
runRbacBootBeforeTraffic()
  .then(async () => {
    const stageStats = await ensureGenericPipelineStageAssignments();
    const statusStats = process.env.DISABLE_GENERIC_STATUS_BOOT_SYNC === "1"
      ? null
      : await ensureGenericContactStatuses();
    return { stageStats, statusStats };
  })
  .then(({ stageStats, statusStats }) => {
    if (stageStats?.assignmentsCreated > 0) {
      console.log(
        `[generic-stage-boot] backfilled ${stageStats.assignmentsCreated} assignment(s) across ${stageStats.pipelines} Generic pipeline(s)`,
      );
    }
    if (statusStats?.updated > 0) {
      console.log(
        `[generic-status-boot] normalized ${statusStats.updated} Generic contact status value(s) for backend automation`,
      );
    }
  })
  .catch((err) =>
    console.error(
      "[generic-boot] non-fatal stage/status normalization error:",
      err && err.message ? err.message : err,
    ),
  )
  .finally(startHttpServer);

// Graceful shutdown — required for c8 / V8 line coverage to flush its temp
// files (V8 only dumps coverage on clean process exit; SIGTERM-without-handler
// kills before it can flush). Also benefits production: no half-served
// requests on `pm2 restart`.
let _shuttingDown = false;
const _gracefulShutdown = (signal) => {
  if (_shuttingDown) return; // SIGINT after SIGTERM (pm2) must not double-run
  _shuttingDown = true;
  console.log(`[shutdown] ${signal} received — closing server`);
  // Destroy the WhatsApp Web puppeteer clients FIRST so Chromium flushes its
  // LocalAuth credential store cleanly. Without this, a pm2 restart kills
  // Chromium mid-write → corrupt session → the CRM shows a fresh QR on the next
  // boot even though the phone still has the device linked. Best-effort + time-
  // boxed so a hung client can't block the rest of shutdown.
  Promise.resolve()
    .then(() => {
      // Kill in-flight brochure engine subprocesses FIRST — they're disposable
      // (the operator can re-run), and their Chromes would otherwise survive
      // the restart as orphans reparented to init.
      try {
        require("./services/brochureEngineBridge").shutdown();
      } catch (e) {
        console.warn("[shutdown] brochure bridge shutdown warn:", e && e.message);
      }
    })
    .then(() => require("./services/whatsappWebClient").shutdown())
    .catch((e) =>
      console.warn("[shutdown] whatsapp shutdown warn:", e && e.message),
    )
    .finally(() => {
      server.close(() => {
        console.log("[shutdown] server closed cleanly");
        process.exit(0);
      });
    });
  setTimeout(() => {
    console.warn("[shutdown] timeout — forcing exit");
    process.exit(0);
  }, 12000).unref();
};
process.on("SIGTERM", () => _gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => _gracefulShutdown("SIGINT"));
// nodemon restarts the dev server on every file save by sending SIGUSR2. Without
// trapping it the WhatsApp Web puppeteer client is killed mid-write — corrupting
// / locking its LocalAuth profile so the next boot can't resume the link and the
// CRM shows a fresh QR ("won't reconnect after restart"). Destroy the clients
// cleanly first, then re-raise SIGUSR2 (with no listener left) so nodemon's own
// handler performs the actual restart. POSIX-only — wrapped because Windows Node
// can't register SIGUSR2 (nodemon there hard-kills, which the next boot's
// stale-lock cleanup recovers from instead).
try {
  process.once("SIGUSR2", () => {
    console.log(
      "[shutdown] SIGUSR2 (nodemon restart) — flushing WhatsApp sessions before restart",
    );
    Promise.resolve()
      .then(() => require("./services/whatsappWebClient").shutdown())
      .catch((e) =>
        console.warn(
          "[shutdown] whatsapp SIGUSR2 shutdown warn:",
          e && e.message,
        ),
      )
      .finally(() => {
        try {
          process.kill(process.pid, "SIGUSR2");
        } catch {
          process.exit(0);
        }
      });
  });
} catch (e) {
  console.warn(
    "[shutdown] SIGUSR2 handler not registered (non-POSIX platform):",
    e && e.message,
  );
}

// Callified dialing and retry processing are operational queue services, not
// optional reporting/maintenance crons. Keep them running in local development
// even when DISABLE_CRONS=1; otherwise new-lead calls work while DNP/Pending
// retries silently never run. Automated tests remain opted out.
if (process.env.NODE_ENV !== "test" && process.env.DISABLE_CALLIFIED_AUTOMATION !== "1") {
  const { startProcessor: startCallifiedAutoDial } = require("./lib/callifiedAutoDialQueue");
  startCallifiedAutoDial();
  const { startDnpRetryEngine } = require("./lib/callifiedDnpRetryEngine");
  startDnpRetryEngine();
  require('./lib/genericLeadDialJobs').start();
}

// DISABLE_CRONS=1 lets us boot a side-by-side instance (e.g. for c8 line-
// coverage runs on a different port) without double-firing reminders, blasts,
// orchestrator runs, etc. against the shared DB. Set ONLY on the secondary
// instance — production PM2 should leave it unset.
if (process.env.DISABLE_CRONS === "1") {
  console.log(
    "[crons] DISABLE_CRONS=1 — skipping all cron init (coverage / sandbox mode)",
  );
} else {
  // Scheduled Report Engine (checks hourly for due report schedules)
  const { initReportCron } = require("./cron/reportEngine");
  initReportCron();

  // Initialize Sequence Engine
  const { initSequenceCron } = require("./cron/sequenceEngine");
  initSequenceCron();
  const { initTravelEmailAutomationCron } = require("./cron/travelEmailAutomationEngine");
  initTravelEmailAutomationCron();

  // Initialize Lead Scoring Engine (runs every 10 min, immediate first tick)
  const { initLeadScoringCron } = require("./cron/leadScoringEngine");
  initLeadScoringCron(io);

  // Initialize Recurring Invoice Engine (runs daily at 6 AM)
  const { initRecurringInvoiceCron } = require("./cron/recurringInvoiceEngine");
  initRecurringInvoiceCron(io);

  // Marketplace Sync Engine — registers via cronRegistry with
  // defaultEnabled:false (no tenant has an active MarketplaceConfig today,
  // so it ships OFF by default). Now visible + one-click-enable from the
  // Super Admin Cron Maintenance table instead of being invisible.
  const { initMarketplaceCron } = require("./cron/marketplaceEngine");
  initMarketplaceCron(io);

  // Initialize GDPR Retention Engine (runs daily at 3 AM)
  const { initRetentionCron } = require("./cron/retentionEngine");
  initRetentionCron();

  // Initialize Scheduled Email Engine (runs every minute)
  const { initScheduledEmailCron } = require("./cron/scheduledEmailEngine");
  initScheduledEmailCron();

  // Initialize Sentiment Analysis Engine (runs every 15 min)
  const { initSentimentCron } = require("./cron/sentimentEngine");
  initSentimentCron();

  // Public status page — health probes every 5 min + daily snapshot at 00:05 UTC.
  const { initStatusSnapshotCron } = require("./cron/statusSnapshot");
  initStatusSnapshotCron();

  // Initialize AI Deal Insights Engine (runs every 6 hours)
  const { initDealInsightsCron } = require("./cron/dealInsightsEngine");
  initDealInsightsCron(io);

  // Initialize Forecast Snapshot Engine (weekly Monday 1 AM)
  const { initForecastSnapshotCron } = require("./cron/forecastSnapshotEngine");
  initForecastSnapshotCron();

  // Initialize Workflow Trigger Engine (event-driven, not polled)
  const { initWorkflowEngine } = require("./cron/workflowEngine");
  initWorkflowEngine(io);

  // Initialize Campaign Send Engine (processes scheduled campaigns every minute)
  const { initCampaignCron } = require("./cron/campaignEngine");
  initCampaignCron();

  // Initialize Automated Backup Engine (daily at 2 AM)
  const { initBackupCron } = require("./cron/backupEngine");
  initBackupCron();

  // Initialize Wellness Orchestrator (daily 07:00 IST)
  const { initOrchestratorCron } = require("./cron/orchestratorEngine");
  initOrchestratorCron();

  // Initialize Appointment Reminders Engine (every 15 min, wellness tenants)
  const {
    initAppointmentRemindersCron,
    initNoShowRiskCron,
  } = require("./cron/appointmentRemindersEngine");
  initAppointmentRemindersCron();
  // PRD Gap §12 #4e — daily 08:30 IST no-show risk Notification fan-out.
  initNoShowRiskCron();

  // Initialize Calendar Reminder Engine (every minute, meeting notifications)
  const { initCalendarReminderCron } = require("./cron/calendarReminderEngine");
  initCalendarReminderCron(io);

  // Initialize Wellness Ops Engine (hourly: NPS surveys + junk-lead retention)
  const { initWellnessOpsCron } = require("./cron/wellnessOpsEngine");
  initWellnessOpsCron();

  // Daily patient-facing Wellness WhatsApp service, product, package and
  // membership reminders. Sends only approved templates through Meta config.
  const { initWellnessWhatsAppAutomationCron } = require("./cron/wellnessWhatsAppAutomationEngine");
  initWellnessWhatsAppAutomationCron();

  // Initialize Travel CRM post-trip feedback cron (daily 06:13 IST).
  // PRD §4.8 + §6.3 — creates a Survey row for TmcTrips whose returnDate
  // is 1-7 days ago. WhatsApp/email dispatch slots in once Wati BSP creds
  // (Q9) land; for now the survey link is just logged.
  const {
    initTripPostTripFeedbackCron,
  } = require("./cron/tripPostTripFeedback");
  initTripPostTripFeedbackCron();

  // Initialize Travel CRM payment reminders cron (daily 07:13 IST).
  // PRD §4.4 + §6.3 — creates a Notification row for each
  // TripInstalmentPayment in pre-due or overdue windows (per
  // TripPaymentPlan.instalmentsJson reminderDays per entry). Dedupes
  // via (entityType, entityId, type). WhatsApp/email dispatch lands
  // once Wati BSP creds (Q9) arrive.
  const {
    initTripPaymentRemindersCron,
  } = require("./cron/tripPaymentReminders");
  initTripPaymentRemindersCron();

  // C8 (PRD_TRAVEL_BILLING UC-2.4) — daily 09:13 IST TravelPaymentSchedule
  // T-7 / T-3 / T-1 reminder sweep. Fires SMS + email customer reminders
  // (WA leg stub pending Q9 Wati creds) per milestone whose dueDate lands
  // in window; bumps remindersSentCount + lastReminderSentAt on the row.
  const {
    initCron: initPaymentScheduleReminderCron,
  } = require("./cron/paymentScheduleReminderEngine");
  initPaymentScheduleReminderCron();

  // Initialize Travel CRM diagnostic-to-advisor escalation (every 5 min).
  // PRD §6.3 row 6 — diagnostics stalled >30 min without advisor outreach
  // surface as high-priority Notification rows on the advisor dashboard.
  // Outreach detected via Activity / Task created after the diagnostic.
  const {
    initTravelDiagnosticAlertsCron,
  } = require("./cron/travelDiagnosticAdvisorAlerts");
  initTravelDiagnosticAlertsCron();

  // Initialize Travel CRM RFU journey reminders (every 30 min).
  // PRD §4.8 + §6.3 — fires fixed-point milestones (T-7d / T-3d / T-1d /
  // T-0 / T+2d / T+7d) for RFU accepted itineraries. WhatsApp/email
  // dispatch deferred to Wati BSP creds; Notification row is the
  // visible Phase 1 output.
  const {
    initTravelJourneyRemindersCron,
  } = require("./cron/travelJourneyReminders");
  initTravelJourneyRemindersCron();

  // Pre-trip "countdown" nudge engine (2026-06-16) — emails PAID travel
  // customers (itinerary status ∈ {advance_paid, fully_paid}) a short creative
  // reminder daily through the final week (T-30/T-14 then T-7…T-0).
  // LLM-generated copy (task "trip-countdown") with a template fallback; real
  // SendGrid email; idempotent per (itinerary, day-bucket). Accepted-but-unpaid
  // bookings are owned by the payment-deadline engine below instead.
  const { initTripCountdownCron } = require("./cron/tripCountdownEngine");
  initTripCountdownCron();

  // Pay-or-cancel deposit-deadline engine (2026-06-16) — chases an `accepted`
  // (but unpaid) travel booking for its 50% deposit T-10…T-7 (deadline T-7),
  // then at T-6 emails an at-risk notice + raises an advisor "review for
  // cancellation" flag and stamps Itinerary.paymentOverdueAt. NO auto-cancel —
  // an advisor sets status "expired". All sub-brands except Visa Sure.
  const { initPaymentDeadlineCron } = require("./cron/paymentDeadlineEngine");
  initPaymentDeadlineCron();

  // Web check-in reminder EMAIL engine (2026-06-16) — the customer-facing
  // email layer over the EXISTING WebCheckin rows (the webCheckinScheduler
  // above owns their status lifecycle + WhatsApp + agent fallback). Emails the
  // passenger at T-36h/T-24h/T-12h before the flight's departureAt when the
  // parent itinerary is PAID + non-Visa-Sure; the portal "Yes, I've checked in"
  // flips the rows to "done" so this engine AND the scheduler both stop.
  // Travel-only (reads WebCheckin rows).
  const { initWebCheckinCron } = require("./cron/webCheckinEngine");
  initWebCheckinCron();

  // Post-trip review engine (2026-06-16) — once a committed (accepted/paid),
  // non-Visa-Sure trip's endDate passes, emails the customer a fixed-question review (destination
  // woven into the wording) linking to a public review page (/p/review/:token);
  // they can also submit from the portal. Daily 09:07; idempotent (one
  // TravelTripReview row per trip). Travel-only (scans Itinerary).
  const { initTravelReviewCron } = require("./cron/travelReviewEngine");
  initTravelReviewCron();

  // Initialize Visa Sure risk-flagging engine (every 6 hours, SHELL).
  // PRD Phase 3 §3 FR-3 (rows V5-V7, cluster B3) — scans VisaApplication
  // rows in pending/intake/docs-pending/docs-collected status; writes
  // high-priority Notification rows for complex-case / rejection-history /
  // readinessLevel-4 / existing-flag signals. Real rule-set pending
  // PRD §5 PC-1..PC-5 product calls.
  const { initVisaRiskFlagCron } = require("./cron/visaRiskFlagEngine");
  initVisaRiskFlagCron();
  console.log("✓ Cron engine: visaRiskFlagEngine (every 6 hours)");

  // Initialize Travel CRM web check-in scheduler (every 15 min).
  // Notifies the assigned agent (or all admins/managers if unassigned) when a
  // pending WebCheckin has departureAt within the next 24 hours. Status model
  // is binary pending/done; no automation, no fallback-agent transitions.
  const { initWebCheckinSchedulerCron } = require("./cron/webCheckinScheduler");
  initWebCheckinSchedulerCron();

  // Initialize Travel CRM web check-in AUTOMATION engine (every 15 min).
  // PRD_AIRLINE_WEBCHECKIN_AUTOMATION FR-1 — picks up `reminded`/retry-eligible
  // rows on PAID, non-Visa-Sure itineraries, resolves the per-airline adapter
  // (services/airlineAdapters) and performs the check-in: success → done +
  // boarding pass; captcha/not-implemented → fallback-agent; transient → 3x
  // retry w/ 1/5/15-min backoff then fallback-agent. Adapters are stubbed
  // (return not-implemented) until DC-1/DC-3/DC-5 land, so this is a
  // safe no-op-to-fallback in prod; set WEBCHECKIN_AUTOMATION_STUB=1 to drive
  // the full loop with the deterministic stub adapter. Per-attempt health rows
  // land in WebCheckinAutomationRun (GET /api/travel/automation-health/per-airline).
  const { initWebCheckinAutomationCron } = require("./cron/webCheckinAutomation");
  initWebCheckinAutomationCron();

  // Initialize Travel CRM contact greetings (daily 08:13 IST) — Phase 2.
  // PRD §4.8 Phase 2 birthday/anniversary greetings. Year-agnostic
  // month+day match on Contact.birthDate + Contact.anniversary; one
  // Notification per occasion per year. Wati dispatch deferred to Q9.
  const { initContactGreetingsCron } = require("./cron/contactGreetingsEngine");
  initContactGreetingsCron();

  // Initialize Travel CRM religious-guidance delivery (daily 09:13 IST) —
  // PRD §4.8 + §4.10 RFU sub-brand. Scans RFU itineraries in the next
  // 14-day window; for each active ReligiousGuidancePacket whose
  // dayOffset === daysToDeparture, creates one Notification per
  // (packet, itinerary, year) dedup window. WA dispatch deferred to Q9.
  const {
    initReligiousGuidanceCron,
  } = require("./cron/religiousGuidanceEngine");
  initReligiousGuidanceCron();

  // Slice C9 — Travel CRM quote expiry sweep (daily 09:00 IST).
  // PRD_TRAVEL_QUOTE_BUILDER §3.7 — flips Draft/Sent quotes with validUntil<now
  // to status='Expired' + writes a TravelQuoteSnapshot history row per transition.
  const {
    initCron: initQuoteExpirySweepCron,
  } = require("./cron/quoteExpirySweep");
  initQuoteExpirySweepCron();

  // G018 (PRD_TRAVEL_QUOTE_BUILDER DD-5.4) — hourly FX-rate cache refresh.
  // Polls frankfurter.dev for a fixed (base, quote) pair list and upserts
  // FxRate rows. The /api/fx/latest read endpoint then serves cached rates
  // in O(1). DISABLE_CRONS=1 guard inside the engine.
  const { initCron: initFxRateCron } = require("./cron/fxRateEngine");
  initFxRateCron();

  // #902 GST slice 12 — daily GSTR filing reminder sweep (05:00 UTC = 10:30 IST).
  // Iterates active tenants and emits a tiered reminder (T-7d / T-3d / T-1d / T-0)
  // for each one whose prior-month GSTR filing is approaching its deadline. Notify
  // half is a console-log stub today; real WhatsApp / email dispatch lands when
  // Q9 creds drop. Respects DISABLE_CRONS=1 via the outer guard. Now registers
  // via cronRegistry (Super Admin Portal / Cron Maintenance) instead of a raw
  // _cron.schedule() call, so it's manageable from the Super Admin UI too.
  const { initCron: initGstrFilingReminderCron } = require("./cron/gstrFilingReminderEngine");
  initGstrFilingReminderCron();

  // Initialize Low-Stock Inventory Alerts (daily 09:00 IST, wellness tenants)
  const { initLowStockCron } = require("./cron/lowStockEngine");
  initLowStockCron();

  // AI Subscription & Credit Management — low-balance alert sweep
  // (25%/10%/5% remaining thresholds, every 30 min, all tenants with a
  // CRM-managed AI credit wallet).
  const { initAiCreditLowBalanceCron } = require("./cron/aiCreditLowBalanceEngine");
  initAiCreditLowBalanceCron();

  // Wave 11 Agent HH — Auto-consumption listener. Subscribes to 'visit.completed'
  // events and applies all active AutoConsumptionRule rows for the visit's
  // service: writes ServiceConsumption rows + decrements Product.currentStock.
  // Idempotent boot; failures are logged and never propagate to the visit
  // response (clinical record stays intact).
  const {
    start: startAutoConsumption,
  } = require("./lib/autoConsumptionApplier");
  startAutoConsumption();

  // Initialize SLA Breach Engine (every 5 min — flips Ticket.breached + emits 'sla.breached')
  const { initSlaBreachCron } = require("./cron/slaBreachEngine");
  initSlaBreachCron();

  // Time-based workflow triggers (schedule.date_field / schedule.recurring),
  // the `wait` action's resume queue, and the invoice.overdue emitter.
  const { initWorkflowScheduler } = require("./cron/workflowScheduler");
  initWorkflowScheduler();

  // WhatsApp SaaS P3 — async outbound delivery (every 30s) + media download
  // pipeline (every 60s). Both engines no-op gracefully when the underlying
  // WhatsAppConfig is missing or token is unset, so they're safe to enable
  // even before any tenant has completed onboarding. The outbound engine
  // receives `io` to broadcast whatsapp:sent events back to the frontend
  // as queued messages complete delivery.
  const { initWhatsappOutboundCron } = require("./cron/whatsappOutboundEngine");
  initWhatsappOutboundCron(io);
  const { initWhatsappMediaCron } = require("./cron/whatsappMediaEngine");
  initWhatsappMediaCron();

  // WhatsApp SaaS P4 — daily token-refresh probe + template-sync safety net.
  // Token refresh proactively extends short-lived tokens 7 days before expiry
  // via fb_exchange_token; surfaces unrecoverable expiry via Notification +
  // soft-disconnect. Template sync pulls every approved template from Meta
  // nightly so the local table stays in sync even when webhook events drop.
  const {
    initWhatsappTokenRefreshCron,
  } = require("./cron/whatsappTokenRefreshEngine");
  initWhatsappTokenRefreshCron();
  const {
    initWhatsappTemplateSyncCron,
  } = require("./cron/whatsappTemplateSyncEngine");
  initWhatsappTemplateSyncCron();

  // #541 (OPS-1): Demo Hygiene — hourly purge of `_QA_PROBE_*` /
  // `E2E_FLOW_*` test residue from patient list + admin-config models.
  // Set DEMO_HYGIENE_DISABLED=1 in non-demo environments (CI / local) to
  // skip — see backend/cron/demoHygieneEngine.js.
  const { initDemoHygieneCron } = require("./cron/demoHygieneEngine");
  initDemoHygieneCron();

  // Initialize Lead-side SLA Breach Engine (every 2 min — flips Contact.slaBreached
  // + emits 'lead.sla_breached' for the PRD §6.4 lead first-response SLA)
  const { initLeadSlaCron } = require("./cron/leadSlaEngine");
  initLeadSlaCron();

  // Wave 8b — POS receipt dispatcher subscribes to sale.completed events
  // and queues SMS (always) + WhatsApp (if Contact opted-in) receipt rows.
  // Event-driven, no cron tick. Fire-and-forget: a dispatch hiccup never
  // affects the sale itself.
  const {
    start: startPosReceiptDispatcher,
  } = require("./lib/posReceiptDispatcher");
  startPosReceiptDispatcher();

  // Wave 8b — Leave Policy Engine (daily 02:30 IST). Detects fiscal
  // year-end per LeavePolicy and applies carry-forward + encashment
  // payouts where the policy specifies them. Idempotent on a
  // per-(tenant,policy,user,year) basis via LeaveBalance lookups.
  const { initLeavePolicyCron } = require("./cron/leavePolicyEngine");
  initLeavePolicyCron();

  // D16 Wallet Top-up — Arc 1 Slice 6 (PRD_WALLET_TOPUP §3.5 Phase 2).
  // Daily 03:30 IST sweep: flips ACTIVE WalletCreditBatch rows whose
  // expiresAt has passed to EXPIRED, debits Wallet.balance, writes a
  // signed-negative EXPIRY WalletTransaction row, audits WALLET_EXPIRY.
  // Idempotent (status filter is the set-once gate).
  const { initWalletExpiryCron } = require("./cron/walletExpiryEngine");
  initWalletExpiryCron();

  // Super Admin Portal / Cron Maintenance — purges CronExecutionLog rows
  // past the configured retention window (daily 03:15, admin-configurable
  // via PUT /api/super-admin/cron/settings/log-retention).
  const { initCronLogRetentionCron } = require("./cron/cronLogRetentionEngine");
  initCronLogRetentionCron();

  // Super Admin Portal / API Analytics — purges LlmCallLog + ApiCallLog
  // rows past the configured retention window (daily 03:20, admin-
  // configurable via PUT /api/super-admin/api-analytics/settings/log-retention).
  const { initApiCallLogRetentionCron } = require("./cron/apiCallLogRetentionEngine");
  initApiCallLogRetentionCron();

  // Super Admin Portal / Cron Maintenance — re-register any admin-created
  // dynamic crons (isSystem:false) from CronConfig so they survive server
  // restarts without requiring an admin to re-save each one.
  const { loadDynamicCrons } = require("./lib/cronRegistry");
  loadDynamicCrons().catch((e) => console.error("[server] loadDynamicCrons failed:", e.message));

  // Initialize Notification Rules Engine — event-driven notifications for
  // business events (SLA breaches, approvals, expenses, leave requests).
  // Subscribes to eventBus events and creates notifications via notificationService.
  const notificationRules = require("./lib/notificationRulesEngine");
  notificationRules.init(io);
} // end DISABLE_CRONS guard

// SPA catch-all — serves index.html for any non-API path that reaches
// Express (e.g. direct navigation to /p/quote/:token when the upstream
// reverse proxy falls through to the backend instead of serving
// index.html itself). Placed after all API routes so it only fires on
// unmatched paths. Guarded by existsSync so CI / local dev without a
// built frontend dist is unaffected.
const FRONTEND_DIST = path.join(__dirname, "..", "frontend", "dist");
if (require("fs").existsSync(FRONTEND_DIST)) {
  app.use(express.static(FRONTEND_DIST));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(FRONTEND_DIST, "index.html"));
  });
}

// nodemon restart trigger
