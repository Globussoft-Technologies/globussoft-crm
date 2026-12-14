//
// Meta WhatsApp Cloud API — HTTP client.
//
// Existing exports (kept stable for backwards compatibility with callers in
// routes/whatsapp.js, the workflow engine, sequence engine, etc.):
//   - sendTemplate({ to, templateName, language, parameters, phoneNumberId, accessToken })
//   - sendText({ to, body, phoneNumberId, accessToken })
//   - verifyWebhook(req, verifyToken)
//
// New exports (P1+P3 scaffolding):
//   - downloadMediaUrl({ mediaId, accessToken })       resolves a Graph media URL
//   - downloadMediaBytes({ url, accessToken })         fetches the bytes
//   - sendImage / sendDocument                         (P3 send variants — stubs that
//                                                        return the same shape as sendText)
//
// GRAPH_API_VERSION is read from META_GRAPH_VERSION env at module load with a
// sane default. Bumping the version is a one-line env change + restart; we
// do not read per-request to avoid lookup overhead.

const https = require("https");

const GRAPH_API_VERSION = process.env.META_GRAPH_VERSION || "v22.0";

// Verbose terminal logging for Meta Graph traffic. Default OFF — set
// WHATSAPP_DEBUG_LOG=true in backend/.env to re-enable when debugging.
const WA_DEBUG = String(process.env.WHATSAPP_DEBUG_LOG || "false").toLowerCase() === "true";

// Redact obviously-sensitive fields before printing. Mutates a shallow
// clone so we never touch the caller's object.
function waRedact(obj) {
  if (obj == null || typeof obj !== "object") return obj;
  const clone = Array.isArray(obj) ? obj.slice() : { ...obj };
  const SECRET_KEYS = ["access_token", "accessToken", "input_token", "fb_exchange_token", "client_secret", "appSecret", "pin", "code"];
  for (const k of Object.keys(clone)) {
    if (SECRET_KEYS.includes(k) && typeof clone[k] === "string" && clone[k].length > 0) {
      clone[k] = `***REDACTED(${clone[k].length})***`;
    } else if (clone[k] && typeof clone[k] === "object") {
      clone[k] = waRedact(clone[k]);
    }
  }
  return clone;
}

function waLog(tag, payload) {
  if (!WA_DEBUG) return;
  try {
    const pretty = typeof payload === "string" ? payload : JSON.stringify(waRedact(payload), null, 2);
    console.log(`[whatsapp] ${tag} ${pretty}`);
  } catch (e) {
    console.log(`[whatsapp] ${tag} <log-serialize-failed: ${e.message}>`);
  }
}

/**
 * Send a WhatsApp template message via Meta Cloud API
 * @param {Object} opts
 * @param {string} opts.to - Recipient phone number
 * @param {string} opts.templateName - Template name
 * @param {string} opts.language - Language code (e.g. "en_US")
 * @param {Array} [opts.parameters] - Template parameters array
 * @param {string} opts.phoneNumberId - Meta phone number ID
 * @param {string} opts.accessToken - Meta access token
 * @returns {Promise<{success: boolean, providerMsgId?: string, error?: string}>}
 */
function sendTemplate({ to, templateName, language, parameters, phoneNumberId, accessToken, templateComponents = [] }) {
  const components = [...templateComponents];
  if (parameters && parameters.length > 0) {
    components.push({
      type: "body",
      parameters: parameters.map((p) => ({
        type: "text",
        // Generic web-form automation stores Meta-shaped parameter objects,
        // while older callers pass plain strings. Normalize both shapes so
        // object parameters do not become the literal "[object Object]".
        text: String(p && typeof p === "object" ? p.text ?? "" : p),
      })),
    });
  }

  const payload = {
    messaging_product: "whatsapp",
    to: to,
    type: "template",
    template: {
      name: templateName,
      language: { code: language || "en_US" },
    },
  };

  if (components.length > 0) {
    payload.template.components = components;
  }

  // Trace the resolved template request — the `components` array and the
  // language code are exactly what Meta validates against the approved
  // template. Mismatches here are the #1 cause of template-send rejections.
  waLog("sendTemplate resolved", {
    to,
    templateName,
    language: language || "en_US",
    paramCount: parameters ? parameters.length : 0,
    components,
  });

  return postToMeta({ phoneNumberId, accessToken, payload });
}

/**
 * Send a WhatsApp text message (session message within 24h window)
 * @param {Object} opts
 * @param {string} opts.to - Recipient phone number
 * @param {string} opts.body - Message text
 * @param {string} opts.phoneNumberId - Meta phone number ID
 * @param {string} opts.accessToken - Meta access token
 * @returns {Promise<{success: boolean, providerMsgId?: string, error?: string}>}
 */
function sendText({ to, body, phoneNumberId, accessToken }) {
  const payload = {
    messaging_product: "whatsapp",
    to: to,
    type: "text",
    text: { body: body },
  };

  return postToMeta({ phoneNumberId, accessToken, payload });
}

/**
 * Send a WhatsApp image (P3 scaffold).
 * @param {Object} opts
 * @param {string} opts.to
 * @param {string} opts.linkOrId - public HTTPS URL or Meta media id
 * @param {string} [opts.caption]
 * @param {string} opts.phoneNumberId
 * @param {string} opts.accessToken
 */
function sendImage({ to, linkOrId, caption, phoneNumberId, accessToken }) {
  const image = linkOrId.startsWith("http") ? { link: linkOrId } : { id: linkOrId };
  if (caption) image.caption = caption;
  return postToMeta({
    phoneNumberId,
    accessToken,
    payload: { messaging_product: "whatsapp", to, type: "image", image },
  });
}

/**
 * Send a WhatsApp document (P3 scaffold).
 */
function sendDocument({ to, linkOrId, filename, caption, phoneNumberId, accessToken }) {
  const document = linkOrId.startsWith("http") ? { link: linkOrId } : { id: linkOrId };
  if (filename) document.filename = filename;
  if (caption) document.caption = caption;
  return postToMeta({
    phoneNumberId,
    accessToken,
    payload: { messaging_product: "whatsapp", to, type: "document", document },
  });
}

/**
 * POST to Meta Graph API messages endpoint
 */
function postToMeta({ phoneNumberId, accessToken, payload }) {
  return new Promise((resolve) => {
    const data = JSON.stringify(payload);

    const options = {
      hostname: "graph.facebook.com",
      path: `/${GRAPH_API_VERSION}/${phoneNumberId}/messages`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
        "Content-Length": Buffer.byteLength(data),
      },
    };

    waLog("→ POST graph.facebook.com" + options.path, { payload });

    const req = https.request(options, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => {
        let parsedForLog = body;
        try { parsedForLog = JSON.parse(body); } catch { /* keep raw */ }
        waLog(`← HTTP ${res.statusCode} graph.facebook.com${options.path}`, parsedForLog);
        try {
          const parsed = JSON.parse(body);
          if (res.statusCode < 300 && parsed.messages && parsed.messages.length > 0) {
            resolve({
              success: true,
              providerMsgId: parsed.messages[0].id,
            });
          } else {
            const err =
              parsed.error?.message ||
              parsed.error?.error_user_msg ||
              JSON.stringify(parsed);
            // Always-on error log (mirrors graphRequest's behaviour). The
            // top-level `message` is often generic ("Invalid parameter"); the
            // actionable detail is in error_data.details / error_user_msg and
            // the numeric `code`/`error_subcode`. Print the full body so
            // debugging never depends on which helpful field Meta populated.
            console.error(
              `[whatsapp] Meta send rejected HTTP ${res.statusCode} ` +
                `code=${parsed.error?.code ?? "?"} ` +
                `subcode=${parsed.error?.error_subcode ?? "?"}:`,
              JSON.stringify(parsed),
            );
            resolve({ success: false, error: err });
          }
        } catch {
          resolve({ success: false, error: body || `HTTP ${res.statusCode}` });
        }
      });
    });

    req.on("error", (err) => {
      waLog(`✗ network error graph.facebook.com${options.path}`, { error: err.message });
      resolve({ success: false, error: err.message });
    });

    req.write(data);
    req.end();
  });
}

/**
 * Verify Meta webhook subscription (GET request)
 * @param {Object} req - Express request object
 * @param {string} verifyToken - Expected verify token
 * @returns {{ verified: boolean, challenge?: string }}
 */
function verifyWebhook(req, verifyToken) {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === verifyToken) {
    return { verified: true, challenge };
  }
  return { verified: false };
}

/**
 * Resolve a Meta media id to a short-lived download URL.
 * Used by cron/whatsappMediaEngine.js.
 *
 * @param {{ mediaId: string, accessToken: string }} opts
 * @returns {Promise<{ url?: string, mimeType?: string, sizeBytes?: number, error?: string }>}
 */
function downloadMediaUrl({ mediaId, accessToken }) {
  return new Promise((resolve) => {
    const options = {
      hostname: "graph.facebook.com",
      path: `/${GRAPH_API_VERSION}/${mediaId}`,
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
    };
    const req = https.request(options, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          const parsed = JSON.parse(body);
          if (res.statusCode < 300 && parsed.url) {
            resolve({ url: parsed.url, mimeType: parsed.mime_type, sizeBytes: parsed.file_size });
          } else {
            resolve({ error: parsed.error?.message || `HTTP ${res.statusCode}` });
          }
        } catch {
          resolve({ error: body || `HTTP ${res.statusCode}` });
        }
      });
    });
    req.on("error", (err) => resolve({ error: err.message }));
    req.end();
  });
}

/**
 * Download the actual media bytes from the Graph media URL. The URL is
 * already signed but Meta still requires the Bearer token on the request.
 *
 * @param {{ url: string, accessToken: string }} opts
 * @returns {Promise<Buffer>}
 */
function downloadMediaBytes({ url, accessToken }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const options = {
      hostname: u.hostname,
      port: u.port || 443,
      path: u.pathname + u.search,
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
    };
    const req = https.request(options, (res) => {
      // Meta media URLs often 302 to a CDN; follow once.
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        downloadMediaBytes({ url: res.headers.location, accessToken })
          .then(resolve)
          .catch(reject);
        return;
      }
      if (res.statusCode >= 400) {
        reject(new Error(`media bytes HTTP ${res.statusCode}`));
        return;
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks)));
    });
    req.on("error", reject);
    req.end();
  });
}

// ────────────────────────────────────────────────────────────────────────
// P2 onboarding HTTP helpers
// ────────────────────────────────────────────────────────────────────────
//
// These are the Graph endpoints the embedded-signup flow hits. Each one
// returns { ok, data?, error? } so the orchestrator can branch cleanly.
// All accept an explicit accessToken so the same helpers work for the
// platform-level System User token AND per-tenant tokens depending on
// which Graph endpoint requires which.

function graphRequest({ method, path, accessToken, payload, query }) {
  return new Promise((resolve) => {
    const qs = query
      ? "?" + Object.entries(query)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join("&")
      : "";
    const body = payload ? JSON.stringify(payload) : null;
    const options = {
      hostname: "graph.facebook.com",
      path: `/${GRAPH_API_VERSION}${path}${qs}`,
      method,
      headers: {
        ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
        ...(body && { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }),
      },
    };

    waLog(`→ ${method} graph.facebook.com/${GRAPH_API_VERSION}${path}`, {
      query: waRedact(query || {}),
      payload: payload ? waRedact(payload) : null,
      authHeader: accessToken ? "Bearer ***REDACTED***" : "none",
    });

    const req = https.request(options, (res) => {
      let buf = "";
      res.on("data", (c) => (buf += c));
      res.on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(buf); } catch { parsed = null; }
        waLog(`← HTTP ${res.statusCode} ${method} graph.facebook.com/${GRAPH_API_VERSION}${path}`, parsed != null ? parsed : buf);
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve({ ok: true, data: parsed, status: res.statusCode });
        } else {
          // Surface the SPECIFIC rejection reason Meta puts in
          // error_user_msg / error_data.details — the top-level
          // "message" is usually just "Invalid parameter" which tells
          // the operator nothing actionable. Always log the raw
          // response body so debugging never depends on the helpful
          // fields being present.
          const err = parsed?.error || {};
          const specific = err.error_user_msg || err.error_data?.details || err.message || buf || `HTTP ${res.statusCode}`;
          console.error("[whatsapp-graph] Meta error response:", JSON.stringify(parsed || buf, null, 2));
          resolve({
            ok: false,
            error: specific,
            code: err.code,
            subcode: err.error_subcode,
            userTitle: err.error_user_title || null,
            details: err.error_data?.details || null,
            status: res.statusCode,
          });
        }
      });
    });
    req.on("error", (err) => {
      waLog(`✗ network error ${method} graph.facebook.com/${GRAPH_API_VERSION}${path}`, { error: err.message });
      resolve({ ok: false, error: err.message });
    });
    if (body) req.write(body);
    req.end();
  });
}

/**
 * Exchange a Meta OAuth code (from embedded signup) for an access token.
 * @param {{ code: string, appId: string, appSecret: string, redirectUri?: string }} opts
 */
function exchangeCode({ code, appId, appSecret, redirectUri }) {
  return graphRequest({
    method: "GET",
    path: "/oauth/access_token",
    query: {
      client_id: appId,
      client_secret: appSecret,
      code,
      ...(redirectUri && { redirect_uri: redirectUri }),
    },
  });
}

/**
 * Extend a short-lived access token into a longer-lived one (60d).
 * @param {{ token: string, appId: string, appSecret: string }} opts
 */
function extendToken({ token, appId, appSecret }) {
  return graphRequest({
    method: "GET",
    path: "/oauth/access_token",
    query: {
      grant_type: "fb_exchange_token",
      client_id: appId,
      client_secret: appSecret,
      fb_exchange_token: token,
    },
  });
}

/**
 * Inspect a token — returns { is_valid, app_id, expires_at, scopes, ... }
 * Uses the app-access-token style auth: `<appId>|<appSecret>`.
 * @param {{ token: string, appId: string, appSecret: string }} opts
 */
function debugToken({ token, appId, appSecret }) {
  return graphRequest({
    method: "GET",
    path: "/debug_token",
    query: {
      input_token: token,
      access_token: `${appId}|${appSecret}`,
    },
  });
}

/**
 * Subscribe THIS app to a WhatsApp Business Account so Meta delivers
 * webhooks for this WABA's events to our configured callback URL.
 * @param {{ wabaId: string, accessToken: string }} opts
 */
function subscribeApp({ wabaId, accessToken }) {
  return graphRequest({
    method: "POST",
    path: `/${wabaId}/subscribed_apps`,
    accessToken,
  });
}

/**
 * Unsubscribe THIS app from a WABA — used by /onboard/disconnect.
 * @param {{ wabaId: string, accessToken: string }} opts
 */
function unsubscribeApp({ wabaId, accessToken }) {
  return graphRequest({
    method: "DELETE",
    path: `/${wabaId}/subscribed_apps`,
    accessToken,
  });
}

/**
 * Register a phone number for Cloud API messaging. Required before the
 * number can send via Graph API. The 6-digit PIN is a Two-Step
 * Verification PIN — Meta requires it but for first-time registrations a
 * fresh PIN is acceptable.
 * @param {{ phoneNumberId: string, accessToken: string, pin: string }} opts
 */
function registerPhone({ phoneNumberId, accessToken, pin }) {
  return graphRequest({
    method: "POST",
    path: `/${phoneNumberId}/register`,
    accessToken,
    payload: { messaging_product: "whatsapp", pin },
  });
}

/**
 * Fetch the list of phone numbers attached to a WABA.
 * @param {{ wabaId: string, accessToken: string }} opts
 */
function listPhoneNumbers({ wabaId, accessToken }) {
  return graphRequest({
    method: "GET",
    path: `/${wabaId}/phone_numbers`,
    accessToken,
    query: { fields: "id,display_phone_number,verified_name,quality_rating,name_status,code_verification_status" },
  });
}

/**
 * Submit a NEW template to Meta for review. The template is created in
 * PENDING state; Meta typically approves or rejects within 1-24 hours.
 * Status updates arrive via the `message_template_status_update` webhook
 * field and update WhatsAppTemplate.status automatically.
 *
 * @param {Object} opts
 * @param {string} opts.wabaId
 * @param {string} opts.accessToken
 * @param {string} opts.name          unique per-WABA, lowercase snake_case (Meta rule)
 * @param {string} opts.language      e.g. "en_US", "en", "hi"
 * @param {string} opts.category      "MARKETING" | "UTILITY" | "AUTHENTICATION"
 * @param {string} opts.body          body text — placeholders {{1}}, {{2}} ok
 * @param {string} [opts.header]      optional header text (TEXT format)
 * @param {string} [opts.footer]      optional footer text
 * @param {Array<{type: string, text: string}>} [opts.buttons] optional quick replies
 * @returns {Promise<{ ok, data?, error?, code? }>}
 */
async function uploadMessageMedia({ phoneNumberId, accessToken, buffer, mime, filename }) {
  const body = new FormData();
  body.append("messaging_product", "whatsapp");
  body.append("file", new Blob([buffer], { type: mime }), filename);
  const response = await fetch(`https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(phoneNumberId)}/media`, {
    method: "POST", headers: { Authorization: `Bearer ${accessToken}` }, body, redirect: "error", signal: AbortSignal.timeout(60000),
  });
  const data = await response.json();
  if (!response.ok || !data.id) throw new Error(data.error?.message || "Could not upload campaign media to WhatsApp.");
  return data.id;
}

async function uploadTemplateSample({ appId, accessToken, file }) {
  const graph = `https://graph.facebook.com/${GRAPH_API_VERSION}`;
  const query = new URLSearchParams({ file_name: file.originalname, file_type: file.mimetype, file_length: String(file.size) });
  const post = async (path, headers, body) => {
    const response = await fetch(graph + path, {
      method: "POST", headers: { Authorization: `OAuth ${accessToken}`, ...headers },
      body, signal: AbortSignal.timeout(60000), redirect: "error",
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.error_user_msg || data.error?.message || "Meta rejected the sample upload.");
    return data;
  };
  const session = await post(`/${encodeURIComponent(appId)}/uploads?${query}`);
  if (!session.id?.startsWith("upload:")) throw new Error("Meta did not return an upload session.");
  const result = await post("/" + session.id, { file_offset: "0", "Content-Type": "application/octet-stream" }, file.buffer);
  if (!result.h) throw new Error("Meta did not return a sample handle.");
  return result.h;
}

function submitTemplateToMeta({ wabaId, accessToken, name, language, category, body, header, mediaHeader, footer, buttons }) {
  // Meta requires `example` blocks on any component that contains
  // `{{N}}` placeholders. Without these, the API returns
  // "Invalid parameter" subcode 2388299. We auto-generate plausible
  // sample values so operators don't have to fill them manually.
  // Format: BODY example is `{ body_text: [[sample1, sample2, ...]] }`,
  // HEADER example is `{ header_text: [sample1] }` (only one placeholder
  // allowed in headers).
  const placeholderCount = (s) => {
    if (!s) return 0;
    const matches = s.match(/\{\{\d+\}\}/g) || [];
    return new Set(matches).size;
  };
  const samplesFor = (count) => {
    const fallbacks = ["John", "Jan 5", "10:30 AM", "Dr. Smith", "Enhanced Wellness", "Clinic Address"];
    const out = [];
    for (let i = 0; i < count; i += 1) {
      out.push(fallbacks[i] || `sample${i + 1}`);
    }
    return out;
  };

  const components = [];
  if (mediaHeader) {
    components.push({ type: "HEADER", format: mediaHeader.format, example: { header_handle: [mediaHeader.handle] } });
  } else if (header) {
    const headerComp = { type: "HEADER", format: "TEXT", text: header };
    const headerPh = placeholderCount(header);
    if (headerPh > 0) {
      headerComp.example = { header_text: samplesFor(headerPh) };
    }
    components.push(headerComp);
  }
  const bodyComp = { type: "BODY", text: body };
  const bodyPh = placeholderCount(body);
  if (bodyPh > 0) {
    bodyComp.example = { body_text: [samplesFor(bodyPh)] };
  }
  components.push(bodyComp);
  if (footer) {
    // Footers don't support variables on Meta — just plain text.
    components.push({ type: "FOOTER", text: footer });
  }
  const actions = Array.isArray(buttons)
    ? buttons.filter(button => ["QUICK_REPLY", "URL", "PHONE_NUMBER"].includes(button?.type))
    : [];
  if (actions.length) components.push({ type: "BUTTONS", buttons: actions });
  return graphRequest({
    method: "POST",
    path: `/${wabaId}/message_templates`,
    accessToken,
    payload: {
      name,
      language,
      category,
      components,
    },
  });
}

/**
 * Fetch all approved templates for a WABA — used by templateSyncEngine.
 * @param {{ wabaId: string, accessToken: string, limit?: number }} opts
 */
function listTemplates({ wabaId, accessToken, limit }) {
  return graphRequest({
    method: "GET",
    path: `/${wabaId}/message_templates`,
    accessToken,
    query: {
      fields: "name,language,status,category,components,quality_score,rejected_reason,id",
      ...(limit && { limit }),
    },
  });
}

/**
 * Delete a template from Meta before removing the corresponding CRM row.
 * Deleting only the local row is not durable because the next Meta sync will
 * import the still-existing remote template again.
 * @param {{ wabaId: string, accessToken: string, name: string }} opts
 */
function deleteTemplateFromMeta({ wabaId, accessToken, name }) {
  return graphRequest({
    method: "DELETE",
    path: `/${wabaId}/message_templates`,
    accessToken,
    query: { name },
  });
}

/**
 * Send a WhatsApp interactive message (buttons or list).
 * @param {{ to, type: 'button'|'list', body, header?, footer?, action, phoneNumberId, accessToken }} opts
 */
function sendInteractive({ to, type, body, header, footer, action, phoneNumberId, accessToken }) {
  const interactive = {
    type,
    body: { text: body },
    action,
  };
  if (header) interactive.header = header;
  if (footer) interactive.footer = { text: footer };
  return postToMeta({
    phoneNumberId,
    accessToken,
    payload: { messaging_product: "whatsapp", to, type: "interactive", interactive },
  });
}

module.exports = {
  uploadTemplateSample,
  uploadMessageMedia,
  submitTemplateToMeta,
  sendTemplate,
  sendText,
  sendImage,
  sendDocument,
  sendInteractive,
  verifyWebhook,
  downloadMediaUrl,
  downloadMediaBytes,
  exchangeCode,
  extendToken,
  debugToken,
  subscribeApp,
  unsubscribeApp,
  registerPhone,
  listPhoneNumbers,
  listTemplates,
  deleteTemplateFromMeta,
  graphRequest,
  GRAPH_API_VERSION,
};
