/**
 * /api/callified — operator wrapper for backend/services/callifiedClient.js
 *
 * Stub-mode today (Q1 cred-blocked per CREDS_TRACKER Cat 1). When Yasin's
 * Callified.ai handover arrives, the service swaps to real-mode and this
 * route stays unchanged.
 *
 * PRD_AI_CALLING_CALLIFIED DC-1/2/3/5/7 [RESOLVED 2026-05-24]: $100/mo cap +
 * 90s per-call ceiling + persona-per-sub-brand + counsel-batched TRAI + per-
 * tenant disable toggle. Cap via canonical getBudgetCap('ai_calling').
 *
 * Sibling wrapper routes (same pattern):
 *   - /api/adsgpt (commit 0d66a74)
 *   - /api/ratehawk (commit be67789)
 *
 * Next sibling wrapper: /api/booking-expedia (separate tick due to server.js
 * mount collision risk — 3 wrappers can't all edit server.js in one tick).
 */

const express = require("express");
const router = express.Router();
const { verifyToken } = require("../middleware/auth");
const {
  requirePermission,
  userHasPermission,
} = require("../middleware/requirePermission");
const callifiedClient = require("../services/callifiedClient");
const { writeAudit } = require("../lib/audit");
const { resolveSubBrand } = require("../lib/subBrandResolve");
const prisma = require("../lib/prisma");
const {
  CALL_STATUS,
  VALID_LEAD_STATUSES,
  normalizeLeadStatus,
  classifyLeadStatus,
  isManualLeadStatus,
  leadStatusVersion,
  isRetryStatus,
  preserveRetryStatus,
  automaticLeadStatusData,
  assignQualifiedLeadRoundRobin,
  assignQualifiedLeadsBatch,
} = require("../lib/callifiedLeadStatus");
const {
  scheduleDnpRetry,
  schedulePendingRetry,
} = require("../lib/callifiedDnpRetryEngine");
const { startBrowserCall } = require("../lib/callifiedAgentBridge");
const { sendCallifiedError } = require("../lib/callifiedErrors");
const { KEYS, getSetting, setSetting } = require("../lib/tenantSettings");

// Sub-brand isolation guard imported from ../lib/subBrandResolve (tick #106
// rule-of-3 promotion — previously inlined here, in ratehawk.js, and in
// booking_expedia.js byte-identically). Contract: API-key-scoped callers
// (req.apiKeySubBrand set by externalAuth/voyagrAuth) get force-pinned to
// their scope and mismatching body rejected as 403 SUB_BRAND_MISMATCH;
// operator JWT callers pass body through. See lib for full JSDoc.

// Minimum time between AI calls to the same CRM contact (default 1 minute for
// testing). Promoted to lib/callifiedRedialGuard.js when the wellness calling
// surface became the second consumer of the same guarantee.
const {
  REDIAL_COOLDOWN_MS,
  wasRecentlyDialed,
  redialCooldownError,
} = require("../lib/callifiedRedialGuard");
const DIAL_ALL_DELAY_MS = Number(process.env.CALLIFIED_DIAL_ALL_DELAY_MS) || 800;

function normalizeForDial(phone) {
  return callifiedClient.normalizeCallifiedPhone(phone);
}

function pickLatestReview(parsed) {
  const transcripts = Array.isArray(parsed?.transcripts) ? parsed.transcripts : [];
  const reviews = Array.isArray(parsed?.reviews) ? parsed.reviews : [];
  const goodReviews = reviews.filter((r) => r && !r.error && typeof r.quality_score === 'number');
  if (goodReviews.length === 0) return null;
  const reviewByTx = new Map();
  for (const r of goodReviews) {
    if (!reviewByTx.has(r.transcript_id)) reviewByTx.set(r.transcript_id, r);
  }
  const sortedTranscripts = transcripts
    .filter((t) => t && t.created_at)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  for (const t of sortedTranscripts) {
    const r = reviewByTx.get(t.id);
    if (r) return r;
  }
  return goodReviews[0];
}

/**
 * POST /api/callified/calls/initiate
 *
 * Body: { subBrand?, toPhone (required), leadId?, intent?, persona? }
 *
 * Requires the effective leads.write permission. Outbound AI calls cost real
 * money and reach real customers, so this remains a write-capability action.
 * Delegates to callifiedClient.initiateCall. Two structured error paths:
 *   - AI_CALLING_BUDGET_EXCEEDED → 402 with spent/cap cents
 *   - AI_CALLING_DISABLED        → 403 (per-tenant featureFlag DC-7)
 * Writes a CallifiedCall INITIATE audit row on success.
 */
router.post(
  "/calls/initiate",
  verifyToken,
  requirePermission("leads", "write"),
  async (req, res) => {
    try {
      const {
        subBrand: bodySubBrand,
        toPhone,
        leadId,
        intent,
        persona,
      } = req.body || {};

      if (!toPhone) {
        return res
          .status(400)
          .json({ error: "toPhone is required", code: "MISSING_TO_PHONE" });
      }

      const sb = resolveSubBrand(req, bodySubBrand);
      if (!sb.ok) return res.status(sb.status).json(sb.body);

      const result = await callifiedClient.initiateCall({
        tenantId: req.user.tenantId,
        subBrand: sb.effectiveSubBrand,
        toPhone,
        leadId,
        intent,
        persona,
      });

      await writeAudit(
        "CallifiedCall",
        "INITIATE",
        result && result.callId ? String(result.callId) : null,
        req.user.userId,
        req.user.tenantId,
        {
          subBrand: sb.effectiveSubBrand,
          toPhone,
          leadId: leadId || null,
          intent: intent || null,
        },
      );

      res.json(result);
    } catch (e) {
      if (e.code === "AI_CALLING_BUDGET_EXCEEDED") {
        return res.status(402).json({
          error: e.message,
          code: "AI_CALLING_BUDGET_EXCEEDED",
          spentCents: e.spentCents,
          capCents: e.capCents,
        });
      }
      if (e.code === "AI_CALLING_DISABLED") {
        return res.status(403).json({
          error: e.message,
          code: "AI_CALLING_DISABLED",
        });
      }
      if (e.status) {
        return res.status(e.status).json({ error: e.message, code: e.code });
      }
      console.error("[callified] calls/initiate error:", e.message);
      res.status(500).json({ error: "Failed to initiate call" });
    }
  },
);

/**
 * GET /api/callified/calls/:callId/result
 *
 * Fetch recording / transcript / summary post-call. Open to any
 * authenticated user — read-only, no role gate. Sub-brand isolation
 * is not applied here (the sub-brand scope was enforced at /initiate
 * time and callId already pins the record).
 */
router.get("/calls/:callId/result", verifyToken, async (req, res) => {
  try {
    const { callId } = req.params;
    const result = await callifiedClient.fetchCallResult({
      tenantId: req.user.tenantId,
      callId,
    });
    res.json(result);
  } catch (e) {
    if (e.status) {
      return res.status(e.status).json({ error: e.message, code: e.code });
    }
    console.error("[callified] calls/:callId/result error:", e.message);
    res.status(500).json({ error: "Failed to fetch call result" });
  }
});

/**
 * GET /api/callified/cap-status — integrations.read operator surface.
 *
 * Returns the current per-tenant cap utilisation so the operator UI can
 * render an "X% of monthly cap" indicator without firing a call.
 * Read-only — no audit row written.
 */
router.get(
  "/cap-status",
  verifyToken,
  requirePermission("integrations", "read", {
    availabilityPagePath: "/integrations/callified",
  }),
  async (req, res) => {
    try {
      const status = await callifiedClient.checkBudgetCap(req.user.tenantId);
      res.json({
        spentCents: status.spentCents,
        capCents: status.capCents,
        percent: status.percent,
        withinCap: status.withinCap,
        alertThreshold: status.alertThreshold,
      });
    } catch (e) {
      if (e.code === "AI_CALLING_BUDGET_EXCEEDED") {
        return res.status(402).json({
          error: e.message,
          code: "AI_CALLING_BUDGET_EXCEEDED",
          spentCents: e.spentCents,
          capCents: e.capCents,
        });
      }
      console.error("[callified] cap-status error:", e.message);
      res.status(500).json({ error: "Failed to read cap status" });
    }
  },
);

/**
 * GET /api/callified/enabled
 *
 * Returns { enabled: boolean } so the operator UI can decide whether to
 * render the "Place AI call" CTA. Open to any authenticated user — any
 * operator may need to know whether the feature is on (DC-7 per-tenant
 * disable toggle). Defaults to true when the TenantSetting is absent.
 */
router.get("/enabled", verifyToken, async (req, res) => {
  try {
    const enabled = await callifiedClient.isEnabledForTenant(
      req.user.tenantId,
    );
    res.json({ enabled: Boolean(enabled) });
  } catch (e) {
    console.error("[callified] enabled error:", e.message);
    res.status(500).json({ error: "Failed to read enabled flag" });
  }
});

// GET /api/callified/status
//
// Safe, non-secret integration status for Leads users. The full integration
// configuration remains ADMIN-only, but a custom role with leads.read must be
// able to determine whether campaign data should be loaded.
router.get(
  "/status",
  verifyToken,
  requirePermission("leads", "read"),
  async (req, res) => {
    try {
      const row = await prisma.integration.findUnique({
        where: {
          tenantId_provider: {
            tenantId: req.user.tenantId,
            provider: "callified",
          },
        },
        select: { isActive: true },
      });
      res.json({ isActive: Boolean(row?.isActive) });
    } catch (e) {
      console.error("[callified] status error:", e.message);
      res.status(500).json({ error: "Failed to read Callified status" });
    }
  },
);

/**
 * GET /api/callified/campaigns
 *
 * List active Callified campaigns so the CRM leads page can pick one before
 * dialing. Requires the effective leads.read permission.
 */
router.get(
  "/campaigns",
  verifyToken,
  requirePermission("leads", "read"),
  async (req, res) => {
    try {
      const campaigns = await callifiedClient.listCampaigns(req.user.tenantId);
      res.json({ campaigns: campaigns || [] });
    } catch (e) {
      if (e.code === "CALLIFIED_NOT_CONFIGURED" || e.code === "CALLIFIED_AUTH_FAILED") {
        return res.status(503).json({ error: e.message, code: e.code });
      }
      if (e.status) {
        return res.status(e.status).json({ error: e.message, code: e.code });
      }
      console.error("[callified] campaigns error:", e.message);
      res.status(500).json({ error: "Failed to fetch campaigns" });
    }
  },
);

/**
 * POST /api/callified/leads/:leadId/call
 *
 * Initiates an outbound AI call to a CRM lead/contact via Callified.
 * Body: { campaignId (required), interest? }
 * Creates a Callified lead, enrolls it in the chosen campaign, dials, and
 * persists a CRM CallLog row.
 */
router.post('/web-sim', verifyToken, requirePermission('leads', 'write'), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { tenantId, userId } = req.user;
  const { campaignId } = req.body || {};
  if (!Number.isSafeInteger(campaignId) || campaignId <= 0) {
    return res.status(400).json({ error: 'Choose a campaign.', code: 'INVALID_DEMO' });
  }
  try {
    if (!(await callifiedClient.isEnabledForTenant(tenantId))) {
      return res.status(403).json({ error: 'AI calling disabled.', code: 'AI_CALLING_DISABLED' });
    }
    await callifiedClient.checkBudgetCap(tenantId);
    const campaigns = await callifiedClient.listCampaigns(tenantId);
    if (!campaigns.some(c => Number(c.id) === campaignId)) {
      return res.status(404).json({ error: 'Campaign unavailable.', code: 'INVALID_CAMPAIGN' });
    }
    const session = await callifiedClient.startWebSim(tenantId, campaignId);
    const call = await prisma.callLog.create({ data: {
      tenantId, userId, provider: 'callified-web-sim', providerCallId: session.stream_sid,
      direction: 'DEMO', status: 'INITIATED', duration: 0,
      notes: JSON.stringify({ campaignId }),
    } });
    return res.json({ ...session, callId: call.id });
  } catch (err) {
    if (err.code === 'AI_CALLING_BUDGET_EXCEEDED') {
      return res.status(err.status || 403).json({ error: err.message, code: err.code });
    }
    return res.status(502).json({ error: 'Could not start the demo. Check Callified credentials and browser call permission.', code: 'WEB_SIM_FAILED' });
  }
});

router.post('/web-sim/:callId/end', verifyToken, requirePermission('leads', 'write'), async (req, res) => {
  const where = { id: Number(req.params.callId), tenantId: req.user.tenantId, userId: req.user.userId, provider: 'callified-web-sim' };
  try {
    const call = await prisma.callLog.findFirst({ where });
    if (!call) return res.status(404).json({ error: 'Demo unavailable.', code: 'DEMO_MISSING' });
    const notes = JSON.parse(call.notes);
    if (call.status === 'INITIATED') {
      const { duration, messages, connected } = req.body || {};
      if (!Number.isSafeInteger(duration) || duration < 0 || duration > 86400 || !Array.isArray(messages) ||
          !messages.every(m => ['user', 'agent'].includes(m?.role) && typeof m.text === 'string')) {
        return res.status(400).json({ error: 'Invalid call details.', code: 'INVALID_DEMO' });
      }
      notes.messages = messages.map(({ role, text }) => ({ role, text }));
      while (Buffer.byteLength(JSON.stringify(notes)) > 55000) notes.messages.splice(0, 10);
      await prisma.callLog.updateMany({ where: { ...where, status: 'INITIATED' }, data: {
        duration, notes: JSON.stringify(notes), status: connected ? 'COMPLETED' : 'FAILED',
      } });
    }
    return res.json({ saved: true });
  } catch {
    return res.status(500).json({ error: 'Could not save the demo.', code: 'DEMO_SAVE_FAILED' });
  }
});

router.get('/web-sim/:callId/review', verifyToken, requirePermission('leads', 'write'), async (req, res) => {
  const { tenantId, userId } = req.user;
  const where = { id: Number(req.params.callId), tenantId, userId, provider: 'callified-web-sim', status: 'COMPLETED' };
  try {
    const call = await prisma.callLog.findFirst({ where });
    if (!call) return res.status(404).json({ error: 'Demo unavailable.', code: 'DEMO_MISSING' });
    const notes = JSON.parse(call.notes);
    if (notes.review) return res.json(notes.review);
    const data = await callifiedClient.getWebSimResults(tenantId, call.providerCallId);
    if (data?.stream_sid && data.stream_sid !== call.providerCallId) throw new Error('Session mismatch');
    const status = String(data?.status || '').toLowerCase();
    if (['failed', 'error'].includes(status)) throw new Error('Analysis failed');
    const review = data?.results || data;
    if (!review || data.pending || data.ready === false || ['pending', 'processing', 'in_progress'].includes(status) ||
        !(review.summary || review.transcript || review.recording_url || review.score != null || review.quality_score != null)) {
      return res.status(202).json({ pending: true });
    }
    const result = {};
    const fields = {
      ...review,
      quality_score: review.quality_score ?? review.score ?? review.rating,
      call_outcome: review.call_outcome ?? review.outcome,
      lead_status: review.lead_status ?? review.lead_verdict ?? review.verdict,
      duration_s: review.duration_s ?? review.duration_seconds ?? review.duration,
    };
    for (const key of ['transcript_id', 'duration_s', 'summary', 'quality_score', 'sentiment', 'call_outcome', 'lead_status', 'language', 'what_went_well', 'what_went_wrong', 'recording_url', 'transcript']) {
      const value = fields[key];
      if (typeof value === 'string' || typeof value === 'number') result[key] = value;
    }
    if (Array.isArray(review.transcript)) {
      result.transcript = review.transcript.filter(line => typeof line?.text === 'string')
        .map(({ role, text }) => ({ role: String(role).toLowerCase(), text }));
    }
    for (const key of ['what_went_well', 'what_went_wrong']) {
      if (Array.isArray(review[key])) result[key] = review[key].filter(item => typeof item === 'string').join('\n');
    }
    const saved = JSON.stringify({ ...notes, review: result });
    await prisma.callLog.updateMany({ where, data: {
      notes: Buffer.byteLength(saved) <= 65535 ? saved : call.notes,
      recordingUrl: result.recording_url || null,
      duration: Number.isFinite(result.duration_s) ? Math.round(result.duration_s) : call.duration,
    } });
    return res.json(result);
  } catch (err) {
    if (err.status === 404) return res.status(202).json({ pending: true });
    return res.status(502).json({ error: 'Callified review unavailable.', code: 'DEMO_REVIEW_FAILED' });
  }
});

router.post(
  "/leads/:leadId/call",
  verifyToken,
  requirePermission("leads", "write"),
  async (req, res) => {
    try {
      const { leadId } = req.params;
      const { campaignId, interest } = req.body || {};

      if (!campaignId) {
        return res.status(400).json({ error: "campaignId is required", code: "MISSING_CAMPAIGN_ID" });
      }

      const recentDial = await wasRecentlyDialed(req.user.tenantId, leadId);
      if (recentDial) {
        return res.status(429).json({
          error: `Lead was called recently at ${recentDial.toISOString()}. Redial cooldown is ${REDIAL_COOLDOWN_MS / 3600000} hours.`,
          code: "CALLIFIED_REDIAL_COOLDOWN",
          redialAfter: new Date(Date.now() + REDIAL_COOLDOWN_MS).toISOString(),
        });
      }

      const where = { id: Number(leadId), tenantId: req.user.tenantId };
      const contact = await prisma.contact.findFirst({ where });
      if (!contact) return res.status(404).json({ error: "Lead not found", code: "LEAD_NOT_FOUND" });
      const result = await callifiedClient.initiateCallForContact({
        historyType: 'single',
        tenantId: req.user.tenantId,
        contactId: leadId,
        campaignId,
        userId: req.user.userId,
        interest,
      });
      await prisma.contact.updateMany({
        where: { ...where, ...leadStatusVersion(contact) },
        data: {
          callifiedLeadStatus: CALL_STATUS.CONNECTED,
          callifiedLeadStatusSource: "manual",
          callifiedLeadStatusReason: "Manual call in progress.",
          callifiedLeadStatusUpdatedAt: new Date(),
          callifiedDnpRetryCount: 0,
          callifiedDnpNextRetryAt: null,
        },
      });

      await writeAudit(
        "CallifiedCall",
        "INITIATE",
        String(result.callifiedLeadId),
        req.user.userId,
        req.user.tenantId,
        {
          contactId: Number(leadId),
          campaignId: Number(campaignId),
          interest: interest || null,
        },
      );

      res.json(result);
    } catch (e) {
      if (e.code === "AI_CALLING_BUDGET_EXCEEDED") {
        return res.status(402).json({
          error: e.message,
          code: "AI_CALLING_BUDGET_EXCEEDED",
          spentCents: e.spentCents,
          capCents: e.capCents,
        });
      }
      if (e.code === "AI_CALLING_DISABLED") {
        return res.status(403).json({ error: e.message, code: "AI_CALLING_DISABLED" });
      }
      if (e.code === "CALLIFIED_NOT_CONFIGURED" || e.code === "CALLIFIED_AUTH_FAILED") {
        return res.status(503).json({ error: e.message, code: e.code });
      }
      if (e.code === "MISSING_PHONE" || e.code === "CONTACT_NOT_FOUND") {
        return res.status(e.status || 400).json({ error: e.message, code: e.code });
      }
      if (e.status) {
        return res.status(e.status).json({ error: e.message, code: e.code });
      }
      console.error("[callified] leads/:leadId/call error:", e.message);
      res.status(500).json({ error: "Failed to initiate call" });
    }
  },
);

/**
 * POST /api/callified/leads/:leadId/browser-call
 *
 * Manual (human) call: Callified places the customer leg and bridges its
 * audio to a WebSocket that the agent's browser joins, so a real person —
 * not the AI agent — has the conversation.
 *
 * Body: { campaignId (required), interest?, exotelAccountId?, scheduledCallId? }
 *
 * The response carries a single-use `bridgeTicket` for the relay at
 * /ws/callified-agent. The raw Callified `agentUrl` is returned for
 * observability only — the browser must NOT dial it directly, because it
 * needs the tenant's Callified JWT (see lib/callifiedAgentBridge.js).
 */
router.post(
  "/leads/:leadId/browser-call",
  verifyToken,
  requirePermission("leads", "write"),
  async (req, res) => {
    try {
      const { leadId } = req.params;
      const { campaignId, interest, exotelAccountId, scheduledCallId } =
        req.body || {};

      if (!campaignId) {
        return res
          .status(400)
          .json({ error: "campaignId is required", code: "MISSING_CAMPAIGN_ID" });
      }

      // Same double-dial backstop the AI path has — a browser call reaches
      // the same real customer and costs the same real money.
      const recentDial = await wasRecentlyDialed(req.user.tenantId, leadId);
      if (recentDial) {
        return res.status(429).json(redialCooldownError(recentDial));
      }

      const result = await startBrowserCall({
        tenantId: req.user.tenantId,
        contactId: leadId,
        campaignId,
        userId: req.user.userId,
        interest,
        exotelAccountId,
        scheduledCallId,
      });

      await writeAudit(
        "CallifiedCall",
        "BROWSER_CALL",
        String(result.callifiedLeadId),
        req.user.userId,
        req.user.tenantId,
        {
          contactId: Number(leadId),
          campaignId: Number(campaignId),
          callSid: result.callSid,
        },
      );

      res.json(result);
    } catch (e) {
      sendCallifiedError(
        res,
        e,
        "[callified] leads/:leadId/browser-call",
        "Failed to start the manual call",
      );
    }
  },
);

/**
 * GET /api/callified/recordings/<callified recording path>
 *
 * Streams a call recording from Callified through the CRM.
 *
 * Transcripts return `recording_url` as a path on Callified's host, and that
 * endpoint requires their Bearer JWT. An `<audio src>` cannot send an
 * Authorization header, and the browser holds no Callified credential by
 * design — so the bytes come through here, authenticated as the CRM user and
 * fetched with the tenant's own Callified token.
 *
 * Range requests are forwarded so the player can seek instead of having to
 * buffer the whole file before it reports a duration.
 */
router.get("/recordings/*", verifyToken, async (req, res) => {
  try {
    const recordingKey = req.params[0] || "";
    const recordingPath = `/api/recordings/${recordingKey}`;
    const stored = await prisma.callLog.findFirst({
      where: { tenantId: req.user.tenantId, provider: "callified", recordingUrl: { contains: recordingKey } },
      orderBy: { createdAt: "desc" },
      select: { recordingUrl: true },
    });
    const upstream = stored?.recordingUrl && /^https:\/\/objectstorage\.ap-mumbai-1\.oraclecloud\.com\//i.test(stored.recordingUrl)
      ? await callifiedClient.fetchObjectStorageRecording(stored.recordingUrl, { range: req.headers.range })
      : await callifiedClient.fetchRecording(req.user.tenantId, recordingPath, { range: req.headers.range });

    const maxBytes = 50 * 1024 * 1024;
    const contentLength = Number(upstream.headers.get("content-length"));
    if (contentLength > maxBytes) {
      return res.status(413).json({ error: "Recording exceeds the maximum supported size", code: "RECORDING_TOO_LARGE" });
    }

    if (!upstream.ok && upstream.status !== 206) {
      return res.status(upstream.status === 404 ? 404 : 502).json({
        error:
          upstream.status === 404
            ? "Recording not available yet. Callified may still be processing this call."
            : `Callified returned ${upstream.status} for this recording`,
        code: upstream.status === 404 ? "RECORDING_NOT_FOUND" : "RECORDING_FETCH_FAILED",
      });
    }

    for (const header of [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
    ]) {
      const value = upstream.headers.get(header);
      if (value) res.setHeader(header, value);
    }
    if (!upstream.headers.get("content-type")) {
      res.setHeader("content-type", "audio/wav");
    }
    // Call audio is PHI-adjacent: let the browser cache it for the session but
    // never a shared proxy.
    res.setHeader("Cache-Control", "private, max-age=300");
    res.status(upstream.status === 206 ? 206 : 200);

    if (!upstream.body) return res.end();
    const { Readable } = require("stream");
    Readable.fromWeb(upstream.body).pipe(res);
  } catch (e) {
    sendCallifiedError(
      res,
      e,
      "[callified] recordings",
      "Failed to fetch the recording",
    );
  }
});

/**
 * GET /api/callified/calls/:callId/details
 *
 * Fetch Callified transcripts + AI reviews for a previously created Callified
 * lead (callId). Updates the CRM CallLog and returns the full details object.
 */
router.get(
  "/calls/:callId/details",
  verifyToken,
  async (req, res) => {
    try {
      const { callId } = req.params;
      const callLog = await prisma.callLog.findFirst({
        where: {
          tenantId: req.user.tenantId,
          provider: "callified",
          providerCallId: String(callId),
        },
      });

      const details = await callifiedClient.fetchAndStoreCallDetails({
        tenantId: req.user.tenantId,
        callifiedLeadId: callId,
        contactId: callLog?.contactId || null,
        updateScore: true,
      });

      res.json(details);
    } catch (e) {
      if (e.code === "CALLIFIED_NOT_CONFIGURED" || e.code === "CALLIFIED_AUTH_FAILED") {
        return res.status(503).json({ error: e.message, code: e.code });
      }
      if (e.status) {
        return res.status(e.status).json({ error: e.message, code: e.code });
      }
      console.error("[callified] calls/:callId/details error:", e.message);
      res.status(500).json({ error: "Failed to fetch call details" });
    }
  },
);

/**
 * Who may this caller see calls for?
 *
 * A call recording is a real patient discussing real treatment, so the default
 * is "your own only". Seeing the whole clinic's call log is a deliberate
 * grant:
 *
 *   - ADMIN / MANAGER            — always all (clinic-wide oversight, same as
 *                                  every other tenant-wide surface here)
 *   - `call_history.read_all`    — all, for a custom role such as a team lead
 *   - everyone else              — their own calls only
 *
 * Returns the scope so the caller can both filter AND tell the UI whether a
 * staff filter is meaningful.
 *
 * @returns {Promise<'all'|'own'>}
 */
async function resolveCallScope(req) {
  const role = req.user?.role;
  if (role === "ADMIN" || role === "MANAGER") return "all";
  const canSeeAll = await userHasPermission(req.user, "call_history", "read_all").catch(
    () => false,
  );
  return canSeeAll ? "all" : "own";
}

/**
 * GET /api/callified/calls
 *
 * Tenant-wide, paginated call history — the data behind the Call History page.
 *
 * The per-lead `/calls/lead/:leadId/attempts` endpoint returns EVERY attempt
 * for one contact with no paging, which is what made the drawer unreadable
 * once a lead had 29 calls. This is the list view: filterable, paged, and
 * joined to the contact so the table can show who was called without an N+1.
 *
 * Query: page, limit, from, to, status, mode (ai|browser), search
 *
 * `mode` lives inside the JSON `notes` blob rather than its own column, so it
 * is filtered with a substring match on the serialised key. Cheap and exact —
 * the writer is the only producer of that field.
 */
router.get("/calls", verifyToken, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(Math.max(1, parseInt(req.query.limit, 10) || 25), 100);

    const where = { tenantId: req.user.tenantId, provider: "callified" };

    if (req.query.status) where.status = String(req.query.status).toUpperCase();

    // Scope FIRST, then apply the requested filter — a staff filter must never
    // be able to widen what someone is allowed to see.
    const scope = await resolveCallScope(req);
    if (scope === "own") {
      where.userId = req.user.userId;
    } else {
      const userId = Number(req.query.userId);
      if (Number.isInteger(userId) && userId > 0) where.userId = userId;
    }

    if (req.query.from || req.query.to) {
      where.createdAt = {};
      if (req.query.from) where.createdAt.gte = new Date(req.query.from);
      if (req.query.to) where.createdAt.lte = new Date(req.query.to);
    }

    if (req.query.mode === "browser") {
      where.notes = { contains: '"mode":"browser"' };
    } else if (req.query.mode === "ai") {
      // AI calls predate the `mode` field, so "not browser" is the correct
      // test — an older row with no mode at all was an AI dial.
      where.NOT = { notes: { contains: '"mode":"browser"' } };
    }

    const search = String(req.query.search || "").trim();
    if (search) {
      where.OR = [
        { calleeNumber: { contains: search } },
        { contact: { is: { name: { contains: search } } } },
      ];
    }

    const [total, rows] = await Promise.all([
      prisma.callLog.count({ where }),
      prisma.callLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          createdAt: true,
          status: true,
          duration: true,
          recordingUrl: true,
          calleeNumber: true,
          notes: true,
          contactId: true,
          contact: { select: { id: true, name: true } },
          user: { select: { id: true, name: true, email: true } },
        },
      }),
    ]);

    const calls = rows.map((row) => {
      let notes = {};
      if (row.notes) {
        try {
          notes = JSON.parse(row.notes);
        } catch (_e) {
          notes = {};
        }
      }
      return {
        id: row.id,
        createdAt: row.createdAt,
        status: row.status,
        duration: row.duration,
        recordingUrl: row.recordingUrl,
        calleeNumber: row.calleeNumber,
        contactId: row.contactId,
        contactName: row.contact?.name || null,
        placedBy: row.user?.name || row.user?.email || null,
        // A row written before the browser flow existed has no mode; it was
        // an AI dial by definition.
        mode: notes.mode === "browser" ? "browser" : "ai",
        campaignId: notes.campaignId ?? null,
        callifiedLeadId: notes.callifiedLeadId ?? null,
        callSid: notes.callSid ?? null,
      };
    });

    res.json({
      calls,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      // 'own' means the list is already restricted to this user.
      scope,
    });
  } catch (e) {
    console.error("[callified] calls list error:", e.message);
    res.status(500).json({ error: "Failed to load call history", code: "CALL_HISTORY_FAILED" });
  }
});

/**
 * GET /api/callified/calls/agents
 *
 * The staff members who have actually placed calls, for the Call History
 * filter. Deliberately NOT the full staff roster: a clinic has many users and
 * only a handful ever dial, so listing everyone would bury the useful names.
 * Each entry carries its call count so the busiest agents sort to the top.
 */
router.get("/calls/agents", verifyToken, async (req, res) => {
  try {
    // Someone who can only see their own calls has nobody to filter by —
    // returning the roster would leak who else works the phones.
    const scope = await resolveCallScope(req);
    if (scope === "own") return res.json({ agents: [], scope });

    const grouped = await prisma.callLog.groupBy({
      by: ["userId"],
      where: {
        tenantId: req.user.tenantId,
        provider: "callified",
        userId: { not: null },
      },
      _count: { userId: true },
    });

    if (grouped.length === 0) return res.json({ agents: [], scope });

    const users = await prisma.user.findMany({
      where: { id: { in: grouped.map((g) => g.userId) }, tenantId: req.user.tenantId },
      select: { id: true, name: true, email: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));

    const agents = grouped
      .map((g) => {
        const user = byId.get(g.userId);
        if (!user) return null; // deleted user — nothing to filter by
        return {
          id: user.id,
          name: user.name || user.email,
          callCount: g._count.userId,
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.callCount - a.callCount);

    res.json({ agents, scope });
  } catch (e) {
    console.error("[callified] calls/agents error:", e.message);
    res.status(500).json({ error: "Failed to load agents", code: "CALL_AGENTS_FAILED" });
  }
});

/**
 * GET /api/callified/calls/lead/:leadId/attempts
 *
 * Returns every CRM CallLog attempt for a contact, newest first. Each attempt
 * includes the parsed notes (campaign, dial result, initiatedAt, fetched
 * transcripts/reviews) so the UI can render "Call #1", "Call #2", etc.
 */
router.get("/calls/lead/:leadId/attempts", verifyToken, async (req, res) => {
  try {
    const { leadId } = req.params;
    const attempts = await prisma.callLog.findMany({
      where: {
        tenantId: req.user.tenantId,
        contactId: Number(leadId),
        provider: "callified",
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        createdAt: true,
        status: true,
        duration: true,
        recordingUrl: true,
        calleeNumber: true,
        notes: true,
        user: { select: { id: true, name: true, email: true } },
      },
    });

    const parsed = attempts.map((a) => {
      let notes = {};
      if (a.notes) {
        try {
          notes = JSON.parse(a.notes);
        } catch (_) {
          // leave as raw string below
        }
      }
      return {
        ...a,
        notes: typeof notes === "object" && notes !== null ? notes : { raw: a.notes },
      };
    });

    res.json({ attempts: parsed });
  } catch (e) {
    console.error("[callified] calls/lead/:leadId/attempts error:", e.message);
    res.status(500).json({ error: "Failed to fetch call attempts" });
  }
});

/**
 * GET /api/callified/calls/lead/:leadId/latest
 *
 * Returns the most recent Callified CallLog providerCallId (Callified lead id)
 * for a CRM contact. Used by the leads list details icon to know which
 * Callified lead to poll.
 */
router.get("/calls/lead/:leadId/latest", verifyToken, async (req, res) => {
  try {
    const { leadId } = req.params;
    const log = await prisma.callLog.findFirst({
      where: {
        tenantId: req.user.tenantId,
        contactId: Number(leadId),
        provider: "callified",
      },
      orderBy: { createdAt: "desc" },
    });

    if (!log) {
      return res.json({ callifiedLeadId: null });
    }

    let callifiedLeadId = log.providerCallId;
    try {
      const parsed = JSON.parse(log.notes || "{}");
      if (parsed.callifiedLeadId) callifiedLeadId = String(parsed.callifiedLeadId);
    } catch (_) {
      // ignore malformed notes
    }

    res.json({ callifiedLeadId: callifiedLeadId || null });
  } catch (e) {
    console.error("[callified] calls/lead/:leadId/latest error:", e.message);
    res.status(500).json({ error: "Failed to fetch latest call" });
  }
});

/**
 * POST /api/callified/leads/:leadId/classify
 *
 * Classifies a CRM lead as qualified/junk/pending/dnp/yet_to_call based on the
 * latest Callified transcript conclusion. Qualified leads
 * with no current assignee are automatically assigned to the next staff user in
 * round-robin.
 */
const callStatusInclude = { assignedTo: { select: { id: true, name: true, email: true } } };

function leadStatusResponse(contact, reason = contact.callifiedLeadStatusReason) {
  return {
    id: contact.id,
    ...leadStatusVersion(contact),
    assignedToId: contact.assignedToId,
    assignedTo: contact.assignedTo,
    reason,
  };
}

router.post("/leads/:leadId/classify", verifyToken, async (req, res) => {
  try {
    const leadId = Number(req.params.leadId);
    const { tenantId } = req.user;
    if (!Number.isFinite(leadId) || leadId <= 0) {
      return res.status(400).json({ error: "Invalid leadId", code: "INVALID_LEAD_ID" });
    }

    const where = { id: leadId, tenantId };
    const contact = await prisma.contact.findFirst({ where, include: callStatusInclude });
    if (!contact) return res.status(404).json({ error: "Lead not found" });
    if (isManualLeadStatus(contact)) return res.json(leadStatusResponse(contact));

    const classification = await classifyLeadStatus(tenantId, leadId, { userId: req.user.userId });
    if (preserveRetryStatus(contact.callifiedLeadStatus, classification.status)) {
      return res.json(leadStatusResponse(contact));
    }
    // Prisma's optional String columns map to VARCHAR(191) by default. Provider
    // summaries can be much longer, so store a compact reason while returning
    // the complete reason to the caller.
    const data = automaticLeadStatusData(contact, classification);
    try {
      let updated = contact;
      if (contact.callifiedLeadStatus !== classification.status ||
          contact.callifiedLeadStatusSource !== classification.source ||
          contact.callifiedLeadStatusReason !== data.callifiedLeadStatusReason) {
        updated = await prisma.contact.update({
          where: { ...where, ...leadStatusVersion(contact) },
          data,
          include: callStatusInclude,
        });
        await require('../lib/callifiedAttemptStatus').recordStandaloneOutcome(tenantId, leadId, classification.status, req.user.userId, updated.callifiedLeadStatusUpdatedAt || new Date());
      }

      if (!updated.callifiedDnpNextRetryAt) {
        if (classification.status === CALL_STATUS.DNP) {
          await scheduleDnpRetry(tenantId, leadId).catch(() => {});
        } else if (classification.status === CALL_STATUS.PENDING) {
          await schedulePendingRetry(tenantId, leadId).catch(() => {});
        }
      }
      if (classification.status === CALL_STATUS.QUALIFIED && !updated.assignedToId) {
        const assignedToId = await assignQualifiedLeadRoundRobin(tenantId, leadId, classification.status);
        if (assignedToId) updated = await prisma.contact.findFirst({ where, include: callStatusInclude }) || updated;
      }
      res.json(leadStatusResponse(updated, classification.reason));
    } catch (updateErr) {
      if (updateErr.code === "P2025") {
        // An operator or worker changed the status while the provider was being read.
        const current = await prisma.contact.findFirst({ where, include: callStatusInclude });
        if (current) return res.json(leadStatusResponse(current));
        return res.status(404).json({ error: "Lead not found", code: "LEAD_NOT_FOUND" });
      }
      throw updateErr;
    }
  } catch (e) {
    console.error("[callified] leads/:leadId/classify error:", e.code || "UNKNOWN", e.message);
    res.status(500).json({ error: "Failed to classify lead", code: "CLASSIFICATION_FAILED" });
  }
});

/**
 * PUT /api/callified/leads/:leadId/lead-status
 *
 * Manual override of the Call Status. Also triggers round-robin assignment
 * when the status is set to qualified and the lead is currently unassigned.
 */
router.put("/leads/:leadId/lead-status", verifyToken, async (req, res) => {
  try {
    const leadId = Number(req.params.leadId);
    const { status } = req.body || {};
    const normalized = normalizeLeadStatus(status);
    if (!VALID_LEAD_STATUSES.includes(normalized)) {
      return res.status(400).json({ error: "Invalid status", code: "INVALID_STATUS" });
    }

    const contact = await prisma.contact.findFirst({
      where: { id: leadId, tenantId: req.user.tenantId },
    });
    if (!contact) return res.status(404).json({ error: "Lead not found" });

    const updateData = {
      callifiedLeadStatus: normalized,
      callifiedLeadStatusSource: "manual",
      callifiedLeadStatusReason: "Status changed manually by user.",
      callifiedLeadStatusUpdatedAt: new Date(),
    };
    if (!isRetryStatus(normalized) || normalizeLeadStatus(contact.callifiedLeadStatus) !== normalized) {
      updateData.callifiedDnpRetryCount = 0;
      updateData.callifiedDnpNextRetryAt = null;
    }
    if (normalized === CALL_STATUS.QUALIFIED && !contact.assignedToId) {
      const assignedToId = await assignQualifiedLeadRoundRobin(req.user.tenantId, leadId, normalized);
      if (assignedToId) updateData.assignedToId = assignedToId;
    }

    const updated = await prisma.contact.update({
      where: { id: leadId },
      data: updateData,
      include: { assignedTo: { select: { id: true, name: true, email: true } } },
    });

    // Sync DNP retry state with the manual status change.
    if (normalized === CALL_STATUS.DNP && !updated.callifiedDnpNextRetryAt) {
      await scheduleDnpRetry(req.user.tenantId, leadId).catch((e) => {
        console.error(`[callified] failed to schedule DNP retry for contact ${leadId}:`, e.message);
      });
    } else if (normalized === CALL_STATUS.PENDING && !updated.callifiedDnpNextRetryAt) {
      await schedulePendingRetry(req.user.tenantId, leadId).catch((e) => {
        console.error(`[callified] failed to schedule pending retry for contact ${leadId}:`, e.message);
      });
    }

    res.json({
      id: updated.id,
      callifiedLeadStatus: updated.callifiedLeadStatus,
      callifiedLeadStatusSource: updated.callifiedLeadStatusSource,
      callifiedLeadStatusUpdatedAt: updated.callifiedLeadStatusUpdatedAt,
      assignedToId: updated.assignedToId,
      assignedTo: updated.assignedTo,
    });
  } catch (e) {
    console.error("[callified] leads/:leadId/lead-status error:", e.message);
    res.status(500).json({ error: "Failed to update lead status" });
  }
});

/**
 * POST /api/callified/leads/ensure-assigned
 *
 * Backfills assignment for hot leads that are currently unassigned. This is
 * useful when:
 *   - existing hot leads were created before the auto-assignment feature
 *   - transient assignment failures left hot leads without an owner
 *   - an admin wants to reconcile the leads list without manually picking
 *     each assignee
 *
 * Body: { contactIds?: number[] } — if omitted, every hot unassigned lead in
 * the tenant is processed.
 *
 * Returns { assigned: number, skipped: number, details: [{ contactId, assignedToId, reason }] }.
 */
router.post("/leads/ensure-assigned", verifyToken, requirePermission('leads', 'update'), async (req, res) => {
  try {
    const { contactIds } = req.body || {};
    const tenantId = req.user.tenantId;

    const where = {
      tenantId,
      status: "Lead",
      deletedAt: null,
      callifiedLeadStatus: CALL_STATUS.QUALIFIED,
      assignedToId: null,
    };
    if (Array.isArray(contactIds) && contactIds.length > 0) {
      where.id = { in: contactIds.map((id) => Number(id)).filter(Number.isFinite) };
    }

    const qualifiedLeads = await prisma.contact.findMany({
      where,
      select: { id: true },
      orderBy: { id: "asc" },
      take: 100,
    });

    const vertical = req.permissionTenant?.vertical || (await prisma.tenant.findUnique({ where: { id: tenantId }, select: { vertical: true } }))?.vertical;
    if (vertical === 'generic') {
      const result = await assignQualifiedLeadsBatch(tenantId, qualifiedLeads.map((lead) => lead.id));
      return res.json({ ...result, batchLimit: 100, hasMore: qualifiedLeads.length === 100 });
    }

    const details = [];
    let assigned = 0;
    let skipped = 0;
    for (const lead of qualifiedLeads) {
      const assignedToId = await assignQualifiedLeadRoundRobin(tenantId, lead.id, CALL_STATUS.QUALIFIED);
      if (assignedToId) {
        assigned += 1;
        details.push({ contactId: lead.id, assignedToId, reason: "assigned" });
      } else {
        skipped += 1;
        details.push({ contactId: lead.id, assignedToId: null, reason: "not_assignable" });
      }
    }

    res.json({ assigned, skipped, details });
  } catch (e) {
    console.error("[callified] leads/ensure-assigned error:", e.message);
    res.status(500).json({ error: "Failed to ensure qualified leads are assigned" });
  }
});

/**
 * GET /api/callified/leads/call-status-history
 *
 * Returns the full Callified call status history for the tenant. Used by the
 * "Call Status" button in the generic CRM leads page. Reads from existing
 * CallLog rows so history survives refresh and cookie clearing.
 */
router.get("/leads/call-status-history", verifyToken, requirePermission('leads', 'read'), async (req, res) => {
  try {
    const logs = await prisma.callLog.findMany({
      where: {
        tenantId: req.user.tenantId,
        provider: "callified",
      },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: {
        id: true,
        createdAt: true,
        status: true,
        duration: true,
        calleeNumber: true,
        contactId: true,
        notes: true,
        user: { select: { id: true, name: true, email: true } },
        contact: { select: { id: true, name: true, email: true, phone: true, ...classificationFields } },
      },
    });

    const history = logs.map((log) => {
      log.status = attemptStatus(log);
      let notes = {};
      try {
        notes = JSON.parse(log.notes || "{}");
      } catch (_) {
        notes = { raw: log.notes };
      }
      return {
        ...log,
        notes,
        displayStatus: log.status === "INITIATED" || log.status === "RINGING"
          ? "Calling…"
          : log.status === "COMPLETED"
            ? "Call completed"
            : log.status === "MISSED" || log.status === "FAILED"
              ? "Lead hung up / did not answer"
              : log.status,
      };
    });

    res.json({ history });
  } catch (e) {
    console.error("[callified] leads/call-status-history error:", e.message);
    res.status(500).json({ error: "Failed to fetch call status history" });
  }
});

/**
 * DELETE /api/callified/leads/call-status-history
 *
 * Clears the Callified call status history for the tenant. Used by the
 * "Clear history" option in the Call Status button drawer.
 */
router.delete(
  "/leads/call-status-history",
  verifyToken,
  requirePermission("leads", "delete"),
  async (req, res) => {
  try {
    const { count } = await prisma.callLog.deleteMany({
      where: {
        tenantId: req.user.tenantId,
        provider: "callified",
      },
    });
    res.json({ deleted: count });
  } catch (e) {
    console.error("[callified] delete call-status-history error:", e.message);
    res.status(500).json({ error: "Failed to clear call status history" });
  }
  },
);

/**
 * POST /api/callified/leads/:leadId/ensure-hot-assigned
 *
 * Idempotent safety net: if a lead is Hot and is not currently assigned to an
 * active staff user, round-robin assign it. Used by the frontend on page load
 * for existing Hot leads and after manual status override.
 */
router.post(
  "/leads/:leadId/ensure-hot-assigned",
  verifyToken,
  requirePermission("leads", "update"),
  async (req, res) => {
  try {
    const leadId = Number(req.params.leadId);
    if (!Number.isFinite(leadId) || leadId <= 0) {
      return res.status(400).json({ error: "Invalid leadId", code: "INVALID_LEAD_ID" });
    }

    const contact = await prisma.contact.findFirst({
      where: { id: leadId, tenantId: req.user.tenantId },
    });
    if (!contact) return res.status(404).json({ error: "Lead not found" });
    if (contact.callifiedLeadStatus !== CALL_STATUS.QUALIFIED) {
      return res.status(400).json({ error: "Lead is not Qualified", code: "NOT_QUALIFIED" });
    }

    console.log(`[callified] ensure-hot-assigned: contact ${leadId} status=${contact.callifiedLeadStatus}, current assignedToId=${contact.assignedToId}`);
    const assignedToId = await assignQualifiedLeadRoundRobin(req.user.tenantId, leadId, CALL_STATUS.QUALIFIED);
    const updated = await prisma.contact.findUnique({
      where: { id: leadId },
      include: { assignedTo: { select: { id: true, name: true, email: true } } },
    });

    console.log(`[callified] ensure-hot-assigned: contact ${leadId} result assigned=${!!assignedToId}, assignedToId=${updated.assignedToId}`);
    res.json({
      id: updated.id,
      assignedToId: updated.assignedToId,
      assignedTo: updated.assignedTo,
      assigned: !!assignedToId,
    });
  } catch (e) {
    console.error("[callified] leads/:leadId/ensure-hot-assigned error:", e.message);
    res.status(500).json({ error: "Failed to ensure hot lead assignment" });
  }
  },
);

/**
 * POST /api/callified/leads/sync-call-statuses
 *
 * Polls Callified for every CRM CallLog still in INITIATED/RINGING/CONNECTED
 * state, fetches the latest transcript/review, and updates the CallLog status.
 * Used by the Call Status drawer to keep statuses fluid and real-time without
 * requiring the user to open each lead's details panel.
 */
router.post(
  "/leads/sync-call-statuses",
  verifyToken,
  requirePermission("leads", "update"),
  async (req, res) => {
  try {
    const { updated, errors, pending } = await callifiedClient.syncPendingCallifiedStatuses(req.user.tenantId);
    res.json({ updated, errors, pending });
  } catch (e) {
    console.error("[callified] leads/sync-call-statuses error:", e.message);
    res.status(500).json({ error: "Failed to sync call statuses" });
  }
  },
);

/**
 * GET /api/callified/auto-campaign-rules
 *
 * Returns the tenant's auto-campaign assignment rules. The frontend renders
 * these as a grid: lead column + normalised value -> Callified campaign id.
 */
router.get(
  "/auto-campaign-rules",
  verifyToken,
  requirePermission("leads", "read"),
  async (req, res) => {
  try {
    const config = await getSetting(req.user.tenantId, KEYS.CALLIFIED_AUTO_CAMPAIGN_RULES, {
      coerce: (v) => {
        if (!v || v === "" || v === "null") return { enabled: false, rules: [] };
        try {
          const parsed = JSON.parse(v);
          if (parsed && Array.isArray(parsed.rules)) return parsed;
          return { enabled: false, rules: [] };
        } catch (_e) {
          return { enabled: false, rules: [] };
        }
      },
      fallback: { enabled: false, rules: [] },
    });
    res.json({ enabled: !!config.enabled, rules: Array.isArray(config.rules) ? config.rules : [] });
  } catch (e) {
    console.error("[callified] auto-campaign-rules GET error:", e.message);
    res.status(500).json({ error: "Failed to read auto-campaign rules" });
  }
  },
);

function validateAutoCampaignRules(body) {
  if (!body || typeof body !== "object") return { error: "Invalid body", code: "INVALID_BODY" };
  const enabled = !!body.enabled;
  const rules = Array.isArray(body.rules) ? body.rules : [];
  const seen = new Set();
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!rule || typeof rule !== "object") {
      return { error: `Rule ${i + 1} is invalid`, code: "INVALID_RULE" };
    }
    if (typeof rule.column !== "string" || rule.column.trim() === "") {
      return { error: `Rule ${i + 1}: column is required`, code: "INVALID_RULE_COLUMN" };
    }
    if (rule.value == null || rule.value === "") {
      return { error: `Rule ${i + 1}: value is required`, code: "INVALID_RULE_VALUE" };
    }
    const campaignId = Number(rule.campaignId);
    if (!Number.isFinite(campaignId) || campaignId <= 0) {
      return { error: `Rule ${i + 1}: campaign is required`, code: "INVALID_RULE_CAMPAIGN" };
    }
    // Deduplicate exact (column, value, campaignId) triples to avoid accidental duplicates.
    const key = `${rule.column}|${String(rule.value).trim().toLowerCase()}|${campaignId}`;
    if (seen.has(key)) {
      return { error: `Rule ${i + 1}: duplicate rule`, code: "DUPLICATE_RULE" };
    }
    seen.add(key);
  }
  return { enabled, rules };
}

/**
 * PUT /api/callified/auto-campaign-rules
 *
 * Saves the tenant's auto-campaign assignment rules. New Leads will be
 * auto-assigned to the first matching campaign by POST /api/contacts and
 * POST /api/v1/external/leads when no explicit campaign is supplied.
 */
router.put(
  "/auto-campaign-rules",
  verifyToken,
  requirePermission("leads", "write"),
  async (req, res) => {
  try {
    const validation = validateAutoCampaignRules(req.body || {});
    if (validation.error) {
      return res.status(400).json({ error: validation.error, code: validation.code });
    }
    const { enabled, rules } = validation;
    const cleanRules = rules.map((rule) => ({
      ...(rule.id ? { id: String(rule.id) } : {}),
      enabled: !!rule.enabled,
      column: String(rule.column).trim(),
      value: String(rule.value).trim(),
      campaignId: Number(rule.campaignId),
    }));
    const stored = { enabled, rules: cleanRules };
    await setSetting(req.user.tenantId, KEYS.CALLIFIED_AUTO_CAMPAIGN_RULES, JSON.stringify(stored), {
      category: "feature-flag",
    });
    res.json({ enabled, rules: cleanRules });
  } catch (e) {
    console.error("[callified] auto-campaign-rules PUT error:", e.message);
    res.status(500).json({ error: "Failed to save auto-campaign rules" });
  }
  },
);

/**
 * GET /api/callified/campaigns/with-lead-counts
 *
 * Returns every active Callified campaign plus the number of CRM leads
 * currently assigned to each campaign via Contact.callifiedCampaignId.
 */
router.get(
  "/campaigns/with-lead-counts",
  verifyToken,
  // Campaign counts power assignment and bulk-dial controls, so keep this
  // integration surface behind the same write capability as those actions.
  // Read-only lead users must not reach the external Callified client.
  requirePermission("leads", "write"),
  async (req, res) => {
    try {
      const campaigns = await callifiedClient.listCampaigns(req.user.tenantId);
      const list = Array.isArray(campaigns) ? campaigns : [];
      const counts = await prisma.contact.groupBy({
        by: ["callifiedCampaignId"],
        where: {
          tenantId: req.user.tenantId,
          status: "Lead",
          deletedAt: null,
          callifiedCampaignId: { not: null },
        },
        _count: { callifiedCampaignId: true },
      });
      const countById = new Map(counts.map((c) => [c.callifiedCampaignId, c._count.callifiedCampaignId]));
      const enriched = list.map((c) => ({
        id: c.id,
        name: c.name,
        product_name: c.product_name || null,
        leadCount: countById.get(Number(c.id)) || 0,
      }));
      res.json({ campaigns: enriched });
    } catch (e) {
      if (e.code === "CALLIFIED_NOT_CONFIGURED" || e.code === "CALLIFIED_AUTH_FAILED") {
        return res.status(503).json({ error: e.message, code: e.code });
      }
      if (e.status) {
        return res.status(e.status).json({ error: e.message, code: e.code });
      }
      console.error("[callified] campaigns/with-lead-counts error:", e.message);
      res.status(500).json({ error: "Failed to fetch campaign counts" });
    }
  },
);

/**
 * POST /api/callified/campaigns/:campaignId/dial-all
 *
 * Dials every CRM lead assigned to the given Callified campaign.
 * Calls are initiated sequentially so Callified's queue receives them one
 * by one. Per-lead errors are captured and do not abort the batch.
 */
router.post(
  "/campaigns/:campaignId/dial-all",
  verifyToken,
  requirePermission("leads", "write"),
  async (req, res) => {
    try {
      const campaignId = Number(req.params.campaignId);
      if (!Number.isFinite(campaignId) || campaignId <= 0) {
        return res.status(400).json({ error: "Invalid campaignId", code: "INVALID_CAMPAIGN_ID" });
      }

      const leads = await prisma.contact.findMany({
        where: {
          tenantId: req.user.tenantId,
          status: "Lead",
          deletedAt: null,
          callifiedCampaignId: campaignId,
          phone: { not: null },
        },
        orderBy: { id: "asc" },
      });

      const results = [];
      const requestedAt = Date.now();
      let succeeded = 0;
      let failed = 0;
      let skippedCooldown = 0;
      let invalidPhone = 0;
      let lastDialAttempted = false;

      for (let i = 0; i < leads.length; i += 1) {
        const lead = leads[i];
        const normalizedPhone = normalizeForDial(lead.phone);
        if (!normalizedPhone) {
          invalidPhone += 1;
          results.push({ contactId: lead.id, ok: false, code: "INVALID_PHONE", skipped: true });
          continue;
        }

        const recentDial = await wasRecentlyDialed(req.user.tenantId, lead.id);
        if (recentDial) {
          skippedCooldown += 1;
          results.push({
            contactId: lead.id,
            ok: false,
            code: "CALLIFIED_REDIAL_COOLDOWN",
            skipped: true,
            recentDial: recentDial.toISOString(),
          });
          continue;
        }

        // Small delay between actual dial attempts so Callified/Exotel is not flooded.
        if (lastDialAttempted) {
          await new Promise((r) => setTimeout(r, DIAL_ALL_DELAY_MS));
        }
        lastDialAttempted = true;

        try {
          const result = await callifiedClient.initiateCallForContact({
            requestedAt,
            tenantId: req.user.tenantId,
            contactId: lead.id,
            campaignId,
            userId: req.user.userId,
            interest: "Bulk campaign dial",
          });
          await writeAudit(
            "CallifiedCall",
            "INITIATE",
            String(result.callifiedLeadId),
            req.user.userId,
            req.user.tenantId,
            { contactId: lead.id, campaignId, batch: true },
          );
          results.push({ contactId: lead.id, ok: true, callifiedLeadId: result.callifiedLeadId });
          succeeded += 1;
        } catch (e) {
          const code = e.code || `CALLIFIED_API_${e.status || "ERROR"}`;
          results.push({ contactId: lead.id, ok: false, error: e.message, code });
          failed += 1;
          // Fatal config/auth/budget errors should stop the batch.
          if (
            e.code === "AI_CALLING_BUDGET_EXCEEDED" ||
            e.code === "AI_CALLING_DISABLED" ||
            e.code === "CALLIFIED_NOT_CONFIGURED" ||
            e.code === "CALLIFIED_AUTH_FAILED"
          ) {
            break;
          }
        }
      }

      res.json({
        total: leads.length,
        succeeded,
        failed,
        skipped: skippedCooldown + invalidPhone,
        skippedCooldown,
        invalidPhone,
        results,
      });
    } catch (e) {
      if (e.code === "AI_CALLING_BUDGET_EXCEEDED") {
        return res.status(402).json({ error: e.message, code: e.code, spentCents: e.spentCents, capCents: e.capCents });
      }
      if (e.code === "AI_CALLING_DISABLED") {
        return res.status(403).json({ error: e.message, code: e.code });
      }
      if (e.code === "CALLIFIED_NOT_CONFIGURED" || e.code === "CALLIFIED_AUTH_FAILED") {
        return res.status(503).json({ error: e.message, code: e.code });
      }
      console.error("[callified] campaigns/:campaignId/dial-all error:", e.message);
      res.status(500).json({ error: "Failed to dial campaign leads" });
    }
  },
);

/**
 * GET /api/callified/leads/call-summary
 *
 * Batch endpoint: returns Callified call count and the latest quality score
 * for a set of CRM contacts. Used by the Leads table to render the call-count
 * badge and the Callified Score column without per-row requests.
 *
 * Query: ?contactIds=1,2,3 (comma-separated, max 100)
 */
router.get("/leads/call-summary", verifyToken, async (req, res) => {
  try {
    const raw = String(req.query.contactIds || "");
    const ids = raw
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (ids.length === 0) {
      return res.json({ summaries: {} });
    }
    const maxIds = 100;
    const limited = ids.slice(0, maxIds);

    const logs = await prisma.callLog.findMany({
      where: {
        tenantId: req.user.tenantId,
        contactId: { in: limited },
        provider: "callified",
      },
      orderBy: { createdAt: "desc" },
      select: { contactId: true, notes: true },
    });

    // Keep only the most recent log per contact (Prisma returns them ordered
    // newest-first, so the first row per contactId wins).
    const byContact = new Map();
    for (const log of logs) {
      if (!byContact.has(log.contactId)) {
        byContact.set(log.contactId, log);
      }
    }

    const callCounts = await prisma.callLog.groupBy({
      by: ["contactId"],
      where: {
        tenantId: req.user.tenantId,
        contactId: { in: limited },
        provider: "callified",
      },
      _count: { contactId: true },
    });
    const countByContact = new Map(callCounts.map((c) => [c.contactId, c._count.contactId]));

    const summaries = {};
    for (const contactId of limited) {
      const log = byContact.get(contactId);
      let lastScore = null;
      let lastCallifiedLeadId = null;
      if (log?.notes) {
        try {
          const parsed = JSON.parse(log.notes);
          lastCallifiedLeadId = parsed.callifiedLeadId ? String(parsed.callifiedLeadId) : null;
          const latestReview = pickLatestReview(parsed);
          if (latestReview) {
            lastScore = Math.round(Number(latestReview.quality_score));
          }
        } catch (_) {
          // ignore malformed notes
        }
      }
      summaries[contactId] = {
        callCount: countByContact.get(contactId) || 0,
        lastCallifiedLeadId,
        lastScore,
      };
    }

    res.json({ summaries });
  } catch (e) {
    console.error("[callified] leads/call-summary error:", e.message);
    res.status(500).json({ error: "Failed to fetch call summaries" });
  }
});

module.exports = router;
const { classificationFields, attemptStatus } = require('../lib/callifiedAttemptStatus');
