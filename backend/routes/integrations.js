const express = require("express");
const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");
const { verifyToken } = require("../middleware/auth");
const { roleOrWellnessPermissionForSharedRoute } = require("../middleware/wellnessPermissionGate");
const { requirePermission } = require("../middleware/requirePermission");
const prisma = require("../lib/prisma");
const { clearTokenCache: clearCallifiedTokenCache } = require("../services/callifiedClient");

const CALLIFIED_ENV_FILES = [
  path.resolve(__dirname, "../.env"),
  path.resolve(__dirname, "../../.env"),
];
let callifiedEnvCache = { signature: null, values: {} };

function loadCallifiedEnvSnapshot() {
  const signature = CALLIFIED_ENV_FILES.map((file) => {
    try {
      const stat = fs.statSync(file);
      return `${file}:${stat.mtimeMs}:${stat.size}`;
    } catch {
      return `${file}:missing`;
    }
  }).join("|");

  if (callifiedEnvCache.signature === signature) {
    return callifiedEnvCache.values;
  }

  const values = {};
  for (const file of CALLIFIED_ENV_FILES) {
    try {
      if (!fs.existsSync(file)) continue;
      Object.assign(values, dotenv.parse(fs.readFileSync(file)));
    } catch {
      /* ignore unreadable env files and fall back to process.env */
    }
  }

  callifiedEnvCache = { signature, values };
  return values;
}

function getCallifiedEnv(name) {
  const live = process.env[name];
  if (live && String(live).trim()) {
    return String(live).trim();
  }
  // In test mode environment variables must be fully controlled by the test
  // process (process.env) so local .env files do not leak and break assertions.
  if (process.env.NODE_ENV === 'test') {
    return null;
  }
  const snapshot = loadCallifiedEnvSnapshot();
  const fileValue = snapshot[name];
  return fileValue && String(fileValue).trim() ? String(fileValue).trim() : null;
}

function normalizeCallifiedAuthUrl(rawUrl) {
  if (!rawUrl) return null;
  const trimmed = String(rawUrl).trim().replace(/\/+$/, "");
  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname && parsed.pathname !== "/") {
      return trimmed;
    }
  } catch {
    if (trimmed.includes("/")) {
      return trimmed;
    }
  }
  return `${trimmed}/api/auth/sso/jwt`;
}

function getCallifiedDashboardUrl() {
  return normalizeCallifiedAuthUrl(
    getCallifiedEnv("CALLIFIED_DASHBOARD_URL") ||
    getCallifiedEnv("CALLIFIED_DASHBOAD_URL") ||
    getCallifiedEnv("CALLIFIED_BASE_URL"),
  );
}

function getCallifiedApiBaseUrl() {
  return (
    getCallifiedEnv("CALLIFIED_API_BASE_URL") ||
    getCallifiedEnv("CALLIFIED_API_URL") ||
    null
  );
}

function getAdsGptApiBaseUrl() {
  return (
    process.env.ADSGPT_API_BASE_URL ||
    process.env.ADSGPT_API_URL ||
    process.env.ADSGPT_API ||
    "https://socket.adsgpt.io"
  ).replace(/\/+$/, "");
}

function getAdsGptDashboardUrl() {
  return (
    process.env.ADSGPT_DASHBOARD_URL ||
    process.env.ADSGPT_DASHBOARD ||
    "https://dashboard.adsgpt.io"
  ).replace(/\/+$/, "");
}

const router = express.Router();
const integrationManageGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN"],
  [{ module: "integrations", action: "manage" }],
);
const AVAILABLE_INTEGRATIONS = [
  {
    provider: "slack",
    name: "Slack",
    description: "Send deal/contact notifications to Slack channels",
    category: "communication",
  },
  {
    provider: "google",
    name: "Google Workspace",
    description: "Calendar, Contacts, and Drive sync",
    category: "productivity",
  },
  {
    provider: "stripe",
    name: "Stripe",
    description: "Payment processing for invoices",
    category: "payments",
  },
  {
    provider: "razorpay",
    name: "Razorpay",
    description: "Indian payment gateway for invoices",
    category: "payments",
  },
  {
    provider: "mailchimp",
    name: "Mailchimp",
    description: "Email marketing campaign sync",
    category: "marketing",
  },
  {
    provider: "quickbooks",
    name: "QuickBooks",
    description: "Accounting & bookkeeping sync",
    category: "accounting",
  },
  {
    provider: "xero",
    name: "Xero",
    description: "Cloud accounting platform sync",
    category: "accounting",
  },
  {
    provider: "tally",
    name: "Tally Prime",
    description: "Indian accounting software sync",
    category: "accounting",
  },
  {
    provider: "zapier",
    name: "Zapier",
    description: "Connect to 5000+ apps via triggers & actions",
    category: "automation",
  },
  {
    provider: "whatsapp",
    name: "WhatsApp Business",
    description: "Send messages via WhatsApp Cloud API",
    category: "communication",
  },
  {
    provider: "indiamart",
    name: "IndiaMART",
    description: "Auto-import B2B leads",
    category: "marketplace",
  },
  {
    provider: "justdial",
    name: "JustDial",
    description: "Auto-import local business leads",
    category: "marketplace",
  },
];

router.get("/", verifyToken, async (req, res) => {
  try {
    // #920 slice 35: ?fields=summary slim-shape opt-in. Mirrors slices 1-33.
    // The default catalogue-overlay row carries marketing-card metadata
    // (name, description, category) plus connectedAt for the Settings →
    // Integrations UI. Status-check-only callers (cap banners, dashboard
    // "any active integration?" probes, OwnerDashboard fetch at
    // wellness/OwnerDashboard.jsx:147) don't need the metadata — they only
    // read provider + isActive (+ id for routing-by-row). When the caller
    // passes ?fields=summary we project to that minimal set. Opt-in additive
    // — existing callers (no ?fields, or any non-exact value) get the full
    // catalogue-overlay shape unchanged. The slim Prisma select also drops
    // any potential sensitive columns (token, settings) from the underlying
    // findMany even though the existing overlay never surfaces them — slim
    // by default is defense-in-depth in case the overlay shape ever drifts.
    const isSummary = req.query.fields === "summary";
    const findManyArgs = {
      where: { tenantId: req.user.tenantId },
    };
    if (isSummary) {
      findManyArgs.select = {
        id: true,
        provider: true,
        isActive: true,
      };
    }
    const connected = await prisma.integration.findMany(findManyArgs);
    const connectedMap = {};
    for (const c of connected) connectedMap[c.provider] = c;

    if (isSummary) {
      const integrations = AVAILABLE_INTEGRATIONS.map((a) => ({
        provider: a.provider,
        isActive: connectedMap[a.provider]?.isActive || false,
        id: connectedMap[a.provider]?.id || null,
      }));
      return res.json(integrations);
    }

    const integrations = AVAILABLE_INTEGRATIONS.map((a) => ({
      ...a,
      isActive: connectedMap[a.provider]?.isActive || false,
      connectedAt: connectedMap[a.provider]?.updatedAt || null,
      id: connectedMap[a.provider]?.id || null,
    }));
    res.json(integrations);
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch integrations" });
  }
});

router.post(
  "/connect",
  verifyToken,
  integrationManageGate,
  async (req, res) => {
    try {
      const { provider, token, settings } = req.body;
      if (!provider)
        return res.status(400).json({ error: "Provider required" });

      const integration = await prisma.integration.upsert({
        where: { tenantId_provider: { tenantId: req.user.tenantId, provider } },
        update: {
          isActive: true,
          token: token || null,
          settings: settings ? JSON.stringify(settings) : null,
        },
        create: {
          provider,
          isActive: true,
          token: token || null,
          settings: settings ? JSON.stringify(settings) : null,
          tenantId: req.user.tenantId,
        },
      });
      res.json(integration);
    } catch (_err) {
      res.status(500).json({ error: "Failed to connect integration" });
    }
  },
);

router.post(
  "/disconnect",
  verifyToken,
  integrationManageGate,
  async (req, res) => {
    try {
      const { provider } = req.body;
      await prisma.integration.updateMany({
        where: { tenantId: req.user.tenantId, provider },
        data: { isActive: false, token: null },
      });
      // A Callified JWT is cached per CRM tenant. Invalidate it immediately so
      // reconnecting a different Callified account cannot reuse the old
      // account's token until the normal cache TTL expires.
      if (provider === "callified") {
        clearCallifiedTokenCache(req.user.tenantId);
      }
      res.json({ success: true });
    } catch (_err) {
      res.status(500).json({ error: "Failed to disconnect" });
    }
  },
);

// Legacy toggle endpoint (kept for backwards compat). ADMIN-only — sister
// /connect + /disconnect already require ADMIN; toggle is the same write
// surface. Closes #409.
router.post("/toggle", verifyToken, integrationManageGate, async (req, res) => {
  try {
    const { provider, isActive } = req.body;
    const integration = await prisma.integration.upsert({
      where: { tenantId_provider: { tenantId: req.user.tenantId, provider } },
      update: { isActive },
      create: { provider, isActive, tenantId: req.user.tenantId },
    });
    res.json(integration);
  } catch (_err) {
    res.status(500).json({ error: "Failed to toggle integration" });
  }
});

// GET /api/integrations/marketplace/status
// Closes #437. Per-provider status chip data for the /marketplace-leads page
// header — lets the Owner see at a glance whether each marketplace integration
// is configured, when it last synced, and whether leads are flowing.
//
// Response shape:
//   [{
//     provider: "indiamart",
//     label:    "IndiaMART",
//     configured: true,           // a MarketplaceConfig row exists
//     isActive:   true,           // ...and isActive is set
//     lastSyncAt: "2026-05-06T...",
//     leadsLast30d: 47,
//     healthHint: "connected" | "idle" | "stale" | "never_configured" | "inactive"
//   }, ...]
//
// healthHint semantics (consumer-facing chip color cue):
//   - "connected"        — configured + isActive + leadsLast30d > 0 (green)
//   - "idle"             — configured + isActive + 0 leads in last 30d but
//                          lastSyncAt within last 24h (gray — "all quiet")
//   - "stale"            — configured + isActive + lastSyncAt older than 24h
//                          OR null (amber — "may be broken")
//   - "inactive"         — configured but isActive=false (gray)
//   - "never_configured" — no MarketplaceConfig row (gray + CTA)
//
// Non-admin readable so Owners + Managers can see the status row; the
// existing /api/marketplace-leads/config endpoint stays admin-only because
// it returns the (masked) API keys.
const MARKETPLACE_PROVIDERS = [
  { provider: "indiamart", label: "IndiaMART" },
  { provider: "justdial", label: "JustDial" },
  { provider: "tradeindia", label: "TradeIndia" },
];

router.get("/marketplace/status", verifyToken, async (req, res) => {
  try {
    const now = Date.now();
    const thirtyDaysAgo = new Date(now - 30 * 24 * 60 * 60 * 1000);
    const oneDayAgo = new Date(now - 24 * 60 * 60 * 1000);

    const tenantId = req.user.tenantId;

    // One round-trip for all configs; one count per provider for the
    // 30-day lead volume. The cron interval is every 5 min so 24h is
    // ample slack for the "stale" detection — anything older than 24h
    // means cron has been failing for 288+ ticks.
    const [configs, ...leadCounts] = await Promise.all([
      prisma.marketplaceConfig.findMany({
        where: { tenantId },
        select: { provider: true, isActive: true, lastSyncAt: true },
      }),
      ...MARKETPLACE_PROVIDERS.map(({ provider }) =>
        prisma.marketplaceLead.count({
          where: { tenantId, provider, createdAt: { gte: thirtyDaysAgo } },
        }),
      ),
    ]);

    const configMap = {};
    for (const c of configs) configMap[c.provider] = c;

    const status = MARKETPLACE_PROVIDERS.map((p, i) => {
      const cfg = configMap[p.provider];
      const leadsLast30d = leadCounts[i];
      let healthHint;
      if (!cfg) {
        healthHint = "never_configured";
      } else if (!cfg.isActive) {
        healthHint = "inactive";
      } else if (leadsLast30d > 0) {
        healthHint = "connected";
      } else if (cfg.lastSyncAt && cfg.lastSyncAt > oneDayAgo) {
        healthHint = "idle";
      } else {
        healthHint = "stale";
      }
      return {
        provider: p.provider,
        label: p.label,
        configured: !!cfg,
        isActive: !!(cfg && cfg.isActive),
        lastSyncAt: cfg?.lastSyncAt || null,
        leadsLast30d,
        healthHint,
      };
    });

    res.json(status);
  } catch (err) {
    console.error("[Integrations] Marketplace status error:", err);
    res.status(500).json({ error: "Failed to fetch marketplace status" });
  }
});

// GET /api/integrations/callified/auth-url
// Generates a signed JWT token for Callified SSO and returns the Callified auth URL.
// The JWT is signed with the shared Callified secret from environment variables.
router.get("/callified/auth-url", verifyToken, async (req, res) => {
  try {
    const jwt = require("jsonwebtoken");

    // Get the Callified SSO secret from environment — must match Callified's SSO_SHARED_SECRET
    const callifiedSecret = getCallifiedEnv("CALLIFIED_SSO_SECRET");
    if (!callifiedSecret) {
      return res.status(503).json({
        error:
          "Callified integration is not yet available. Please contact your administrator to configure it.",
      });
    }

    // 1. Load Callified integration config for this tenant (optional — dashboardUrl comes from here)
    const integration = await prisma.integration.findFirst({
      where: {
        tenantId: req.user.tenantId,
        provider: "callified",
        isActive: true,
      },
    });
    const settings = integration?.settings
      ? JSON.parse(integration.settings)
      : {};

    // 2. Fetch current user for email + name
    const user = await prisma.user.findUnique({
      where: { id: req.user.userId },
    });
    if (!user) return res.status(401).json({ error: "User not found" });

    // 3. Map CRM roles to Callified roles (admin, viewer, agent)
    // Callified has three role types with different visibility/permissions
    const callifiedRoleMap = {
      ADMIN: "admin", // Full access
      MANAGER: "agent", // Agent/team lead access
      USER: "viewer", // Viewer/read-only access
    };
    const callifiedRole = callifiedRoleMap[user.role] || "viewer";

    // 4. Sign the JWT — matches the Callified-specified format
    const payload = {
      iss: "globussoft-internal",
      aud: "callified",
      sub: settings.sub || "globussoft-crm",
      email: user.email,
      name: user.name,
      role: callifiedRole, // Use mapped Callified role
      org_id: parseInt(settings.orgId) || 1,
    };
    const token = jwt.sign(payload, callifiedSecret, {
      algorithm: "HS256",
      expiresIn: 1800,
    });

    // 4. Construct the Callified auth URL with token and redirect params
    // Default is the live Callified SSO endpoint so the integration works
    // out of the box. Override per-deploy with CALLIFIED_DASHBOARD_URL env
    // var, or per-tenant via Integration.settings.dashboardUrl (DB row).
    const callifiedBaseUrl = getCallifiedDashboardUrl() || settings.dashboardUrl || null;
    if (!callifiedBaseUrl) {
      return res.status(503).json({
        error: "Callified dashboard URL not configured",
        help: "Set CALLIFIED_DASHBOARD_URL in the backend environment",
      });
    }
    const redirect = settings.redirectPath || "/crm";
    const authUrl = `${callifiedBaseUrl}?token=${encodeURIComponent(token)}&redirect=${encodeURIComponent(redirect)}`;

    res.json({ authUrl });
  } catch (err) {
    console.error("[integrations] callified auth-url:", err);
    res.status(500).json({ error: "Failed to generate Callified auth URL" });
  }
});

// GET /api/integrations/callified/sso
// Direct redirect to Callified with JWT. Browser opens this URL immediately,
// no async/await needed on frontend. Solves popup blocker issues.
router.get("/callified/sso", verifyToken, async (req, res) => {
  try {
    const jwt = require("jsonwebtoken");

    const callifiedSecret = getCallifiedEnv("CALLIFIED_SSO_SECRET");
    if (!callifiedSecret) {
      return res
        .status(503)
        .send(
          "Callified integration is not yet available. Please contact your administrator to configure it.",
        );
    }

    const integration = await prisma.integration.findFirst({
      where: {
        tenantId: req.user.tenantId,
        provider: "callified",
        isActive: true,
      },
    });
    const settings = integration?.settings
      ? JSON.parse(integration.settings)
      : {};

    const user = await prisma.user.findUnique({
      where: { id: req.user.userId },
    });
    if (!user) return res.status(401).send("User not found");

    // Map CRM roles to Callified roles (admin, viewer, agent)
    const callifiedRoleMap = {
      ADMIN: "admin",
      MANAGER: "agent",
      USER: "viewer",
    };
    const callifiedRole = callifiedRoleMap[user.role] || "viewer";

    const payload = {
      iss: "globussoft-internal",
      aud: "callified",
      sub: settings.sub || "globussoft-crm",
      email: user.email,
      name: user.name,
      role: callifiedRole,
      org_id: parseInt(settings.orgId) || 1,
    };
    const token = jwt.sign(payload, callifiedSecret, {
      algorithm: "HS256",
      expiresIn: 1800,
    });

    const callifiedBaseUrl = getCallifiedDashboardUrl() || settings.dashboardUrl || null;
    if (!callifiedBaseUrl) {
      return res.status(503).json({
        error: "Callified dashboard URL not configured",
        help: "Set CALLIFIED_DASHBOARD_URL in the backend environment",
      });
    }
    const redirect = settings.redirectPath || "/crm";
    const authUrl = `${callifiedBaseUrl}?token=${encodeURIComponent(token)}&redirect=${encodeURIComponent(redirect)}`;

    // Redirect browser directly to Callified with JWT
    res.redirect(authUrl);
  } catch (err) {
    console.error("[integrations] callified sso:", err);
    res.status(500).send("Failed to redirect to Callified");
  }
});

// GET /api/integrations/callified/external-transcripts
// Fetches campaign and transcript data from Callified's external API.
// Uses API key from database (stored via Settings UI).
router.get("/callified/external-transcripts", verifyToken, async (req, res) => {
  try {
    const callifiedApiUrl = getCallifiedApiBaseUrl();
    const tenantId = req.user.tenantId;

    if (!callifiedApiUrl) {
      return res.status(503).json({
        error: "Callified API URL not configured",
        help: "Contact your administrator to configure Callified integration"
      });
    }

    // Get API key from database (Integration table)
    const integration = await prisma.integration.findFirst({
      where: {
        tenantId,
        provider: "callified",
        isActive: true
      }
    });

    if (!integration?.token) {
      return res.status(503).json({
        error: "Callified integration not configured for your organization",
        help: "Go to Settings → Integrations → Callified and add your Callified API key"
      });
    }

    const callifiedApiKey = getCallifiedEnv("CALLIFIED_API_KEY") || integration.token;

    console.log(`[integrations] Fetching Callified transcripts for tenant ${tenantId}`);

    // Call Callified API with X-API-Key header
    const response = await fetch(`${callifiedApiUrl}/api/external/transcripts`, {
      method: "GET",
      headers: {
        "X-API-Key": callifiedApiKey,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`[integrations] Callified transcripts error: ${response.status}`, errorText);

      if (response.status === 401) {
        return res.status(401).json({
          error: "Callified API key is invalid",
          help: "Update your API key in Settings → Integrations → Callified"
        });
      }

      throw new Error(`Callified API returned ${response.status}: ${response.statusText}`);
    }

    const data = await response.json();

    // Update lastUsed timestamp
    await prisma.integration.update({
      where: { id: integration.id },
      data: { updatedAt: new Date() }
    });

    res.json(data);
  } catch (err) {
    console.error("[integrations] callified external-transcripts:", err.message);

    let statusCode = 503;
    if (err.message?.includes("401")) statusCode = 401;
    else if (err.message?.includes("404")) statusCode = 404;

    res.status(statusCode).json({
      error: "Failed to fetch Callified data",
      details: process.env.NODE_ENV === "development" ? err.message : "Callified endpoint not available"
    });
  }
});

// AdsGPT Configuration — get/update tenant's AdsGPT aMember login (username or email)
// GET is public (all authenticated users can read to USE their tenant's config)
// PUT requires ADMIN (only admins can modify the config)
router.get("/adsgpt/config", verifyToken, async (req, res) => {
  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { adsgptLogin: true }
    });

    if (!tenant) return res.status(404).json({ error: "Tenant not found" });

    res.json({
      adsgptLogin: tenant.adsgptLogin || "",
      configured: !!tenant.adsgptLogin
    });
  } catch (err) {
    console.error("[integrations] adsgpt/config GET:", err);
    res.status(500).json({ error: "Failed to fetch AdsGPT configuration" });
  }
});

router.put("/adsgpt/config", verifyToken, integrationManageGate, async (req, res) => {
  try {
    const { adsgptLogin } = req.body;

    if (!adsgptLogin || typeof adsgptLogin !== "string") {
      return res.status(400).json({ error: "Username or email is required" });
    }

    const login = adsgptLogin.trim();

    // Validate format: either email or username
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(login);
    const isUsername = /^[a-zA-Z0-9_.-]+$/.test(login) && login.length >= 3;

    if (!isEmail && !isUsername) {
      return res.status(400).json({ error: "Enter a valid username (3+ characters) or email address" });
    }

    const tenant = await prisma.tenant.update({
      where: { id: req.user.tenantId },
      data: { adsgptLogin: login },
      select: { adsgptLogin: true, name: true }
    });

    res.json({
      success: true,
      adsgptLogin: tenant.adsgptLogin,
      message: `AdsGPT login updated to "${tenant.adsgptLogin}"`
    });
  } catch (err) {
    console.error("[integrations] adsgpt/config PUT:", err);
    res.status(500).json({ error: "Failed to update AdsGPT configuration" });
  }
});

// GET /api/integrations/adsgpt/sso-url
// Backend-proxied AdsGPT SSO handshake.
//
// Why this exists:
// the frontend previously called socket.adsgpt.io directly from the browser,
// which made the flow depend on AdsGPT allowing the CRM origin in CORS.
// Running the handshake server-side removes that browser CORS dependency.
router.get("/adsgpt/sso-url", verifyToken, async (req, res) => {
  try {
    const requestedLogin =
      typeof req.query.login === "string" ? req.query.login.trim() : "";

    let login = requestedLogin;
    if (!login) {
      const tenant = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { adsgptLogin: true },
      });
      login = String(tenant?.adsgptLogin || "").trim();
    }

    if (!login) {
      return res.status(400).json({
        error: "AdsGPT login not configured. Please set it in Settings.",
      });
    }

    const apiBase = getAdsGptApiBaseUrl();
    const dashboardBase = getAdsGptDashboardUrl();

    const tokenRes = await fetch(
      `${apiBase}/adsgpt/check-access/by-login/${encodeURIComponent(login)}`,
      {
        headers: { Accept: "application/json" },
      },
    );
    const tokenData = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenData?.ok || !tokenData?.token) {
      return res.status(tokenRes.status || 502).json({
        error:
          tokenData?.msg ||
          tokenData?.message ||
          `Token fetch failed (HTTP ${tokenRes.status || 502})`,
      });
    }

    const saveRes = await fetch(`${apiBase}/adsgpt/backup/save`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: "?sso=1", token: tokenData.token }),
    });
    const saveData = await saveRes.json().catch(() => ({}));
    if (!saveRes.ok || !saveData?.success || !saveData?.key) {
      return res.status(saveRes.status || 502).json({
        error:
          saveData?.message ||
          `SSO handoff failed (HTTP ${saveRes.status || 502})`,
      });
    }

    const authUrl = `${dashboardBase}/?forword=${encodeURIComponent(saveData.key)}`;
    res.json({ authUrl, login });
  } catch (err) {
    console.error("[integrations] adsgpt/sso-url:", err.message);
    res.status(500).json({ error: "Failed to generate AdsGPT SSO URL" });
  }
});

// Callified Configuration — read/update full tenant config (API key, fallback
// email/password, base URL, webhook secret). Stored in Integration row
// provider="callified" (token = apiKey, settings = JSON of the rest) so no
// schema migration is needed.
router.get("/callified/config", verifyToken, requirePermission("integrations", "read", {
  availabilityPagePath: "/integrations/callified",
}), async (req, res) => {
  try {
    const row = await prisma.integration.findUnique({
      where: { tenantId_provider: { tenantId: req.user.tenantId, provider: "callified" } },
    });

    let settings = {};
    if (row && row.settings) {
      try {
        settings = JSON.parse(row.settings);
      } catch (e) {
        console.warn("[integrations] callified/config invalid settings JSON:", e.message);
      }
    }

    const envBaseUrl = process.env.CALLIFIED_API_BASE_URL || process.env.CALLIFIED_API_URL || "https://app.callified.ai";

    res.json({
      apiKey: row?.token ? "••••••••••••••••" : "",
      // Never return fallback credentials to the browser. Besides reducing
      // exposure, blank fields prevent saved login details from becoming
      // editable form state in another tenant's browser session.
      email: "",
      password: "",
      hasFallbackAuth: !!(settings.email && settings.password),
      baseUrl: settings.baseUrl || envBaseUrl,
      webhookSecret: settings.webhookSecret ? "••••••••••••••••" : "",
      isActive: !!row?.isActive,
      updatedAt: row?.updatedAt || null,
    });
  } catch (err) {
    console.error("[integrations] callified/config GET:", err);
    res.status(500).json({ error: "Failed to fetch Callified configuration" });
  }
});

router.put("/callified/config", verifyToken, requirePermission("integrations", "write", {
  availabilityPagePath: "/integrations/callified",
}), async (req, res) => {
  try {
    const { apiKey, email, password, baseUrl, webhookSecret } = req.body || {};

    const row = await prisma.integration.findUnique({
      where: { tenantId_provider: { tenantId: req.user.tenantId, provider: "callified" } },
    });

    let existingSettings = {};
    if (row && row.settings) {
      try {
        existingSettings = JSON.parse(row.settings);
      } catch (e) {
        console.warn("[integrations] callified/config PUT invalid settings JSON:", e.message);
      }
    }

    const token = (typeof apiKey === "string" && apiKey.trim() && apiKey !== "••••••••••••••••")
      ? apiKey.trim()
      : (row?.token || null);

    const settings = {
      // The GET endpoint deliberately never returns stored credentials. The
      // settings form therefore sends empty credential fields when an admin
      // changes only the URL/webhook. Treat those blanks as "unchanged" so a
      // harmless save cannot silently disable fallback authentication.
      email: (typeof email === "string" && email.trim())
        ? email.trim()
        : (existingSettings.email || ""),
      password: (typeof password === "string" && password && password !== "••••••••••••••••")
        ? password
        : (existingSettings.password || ""),
      baseUrl: typeof baseUrl === "string" ? baseUrl.trim() : (existingSettings.baseUrl || ""),
      webhookSecret: (typeof webhookSecret === "string" && webhookSecret && webhookSecret !== "••••••••••••••••")
        ? webhookSecret
        : (existingSettings.webhookSecret || ""),
    };

    const integration = await prisma.integration.upsert({
      where: { tenantId_provider: { tenantId: req.user.tenantId, provider: "callified" } },
      update: {
        token,
        settings: JSON.stringify(settings),
        isActive: !!token || !!(settings.email && settings.password),
      },
      create: {
        provider: "callified",
        tenantId: req.user.tenantId,
        token,
        settings: JSON.stringify(settings),
        isActive: !!token || !!(settings.email && settings.password),
      },
    });

    // Credentials/base URL may have changed while the tenant still has a
    // cached JWT from the previous Callified account.
    clearCallifiedTokenCache(req.user.tenantId);

    res.json({
      success: true,
      isActive: integration.isActive,
      updatedAt: integration.updatedAt,
      message: "Callified configuration updated successfully",
    });
  } catch (err) {
    console.error("[integrations] callified/config PUT:", err);
    res.status(500).json({ error: "Failed to update Callified configuration" });
  }
});

module.exports = router;


