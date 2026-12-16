/**
 * PDF Renderer — Wellness vertical
 *
 * Uses pdfkit (already in deps). Each exported function returns a Promise<Buffer>.
 *
 *   renderPrescriptionPdf(prescription, patient, clinic)
 *   renderConsentPdf(consent, patient, service, clinic, signatureDataUrl)
 *   renderBrandedInvoicePdf(invoice, contact, clinic)
 *
 * The `clinic` argument is typically the primary Location row:
 *   { name, addressLine, city, state, pincode, phone, email }
 *
 * Callers are responsible for tenant-scoped lookups.
 */

const PDFDocument = require("pdfkit");
const nodePath = require("path");
const { PDFDocument: PdfLibDocument } = require("pdf-lib");
const fontkit = require("fontkit");
const { parseImportedPrescriptionPayload } = require("../lib/prescriptionHelpers");

// Embedded Unicode fonts for the travel quote PDF. PDFKit's built-in Helvetica
// is WinAnsi-encoded and has NO glyph for the Indian rupee sign (₹ U+20B9 →
// renders as "¹") or arrows (→ U+2192 → "!'"). Poppins is a small, modern,
// static family that includes ₹ and the middot, so embedding it fixes the
// currency rendering AND gives the proposal a cleaner, branded typeface.
const QUOTE_FONT_DIR = nodePath.join(__dirname, "..", "assets", "fonts");
const QUOTE_FONTS = {
  regular: nodePath.join(QUOTE_FONT_DIR, "Poppins-Regular.ttf"),
  semibold: nodePath.join(QUOTE_FONT_DIR, "Poppins-SemiBold.ttf"),
  bold: nodePath.join(QUOTE_FONT_DIR, "Poppins-Bold.ttf"),
};

// Replace arrow variants (which even Poppins lacks) with a supported chevron so
// flight/transfer routes read "Bangalore › Makkah" instead of a tofu/blank box.
function sanitizePdfText(s) {
  return String(s == null ? "" : s).replace(/\s*(?:→|->|⟶|➝|➔|⇒|=>)\s*/g, " › ");
}

// Re-register the embedded Poppins family UNDER the built-in Helvetica names so
// EVERY doc.font("Helvetica" | "Helvetica-Bold" | "Helvetica-Oblique") call in a
// renderer resolves to a font that HAS the ₹ (U+20B9) glyph. PDFKit's built-in
// Helvetica is WinAnsi-encoded and renders ₹ as "¹", so any currency-bearing PDF
// must call this immediately after `new PDFDocument(...)`. (This was originally
// inlined only in renderTravelQuotePdf; promoted to a shared helper so the
// itinerary / invoice / PO / patient / POS PDFs stop printing "¹" for rupees.)
//
// NODE_ENV==='test' keeps the built-in Helvetica so the unit tests' naive PDF
// text extractor can still read the content (an embedded TrueType subset encodes
// glyph-ids, not readable text). Best-effort: missing font files leave the
// built-in Helvetica in place. Returns the heading display-font name
// ("RupeeDisplay" when the bold weight embedded, else "Helvetica-Bold").
function applyRupeeCapableFonts(doc) {
  let displayFont = "Helvetica-Bold";
  try {
    const fsMod = require("fs");
    if (process.env.NODE_ENV !== "test"
      && fsMod.existsSync(QUOTE_FONTS.regular) && fsMod.existsSync(QUOTE_FONTS.semibold)) {
      doc.registerFont("Helvetica", QUOTE_FONTS.regular);
      doc.registerFont("Helvetica-Bold", QUOTE_FONTS.semibold);
      doc.registerFont("Helvetica-Oblique", QUOTE_FONTS.regular);
      // PDFKit pre-caches the default "Helvetica" at construction, which would
      // SHADOW the registration above (the regular weight kept rendering the
      // built-in WinAnsi font, so ₹ stayed "¹" in unit/subtotal cells — only the
      // never-pre-cached bold totals switched). Drop the cached standard families
      // so the next doc.font(...) loads the registered Poppins.
      if (doc._fontFamilies) {
        delete doc._fontFamilies["Helvetica"];
        delete doc._fontFamilies["Helvetica-Bold"];
        delete doc._fontFamilies["Helvetica-Oblique"];
      }
      if (fsMod.existsSync(QUOTE_FONTS.bold)) {
        doc.registerFont("RupeeDisplay", QUOTE_FONTS.bold);
        displayFont = "RupeeDisplay";
      }
    }
  } catch (_e) {
    // best-effort — fall back to the built-in Helvetica
  }
  return displayFont;
}

// Travel diagnostic PDFs need the rupee glyph for the submitted answer line,
// but we do NOT want to remap the standard Helvetica family because that
// changes the layout metrics of the whole page. Register a separate alias so
// only the budget answer uses the rupee-capable font.
function registerTravelRupeeFont(doc) {
  try {
    const fsMod = require("fs");
    if (process.env.NODE_ENV !== "test"
      && fsMod.existsSync(QUOTE_FONTS.regular) && fsMod.existsSync(QUOTE_FONTS.semibold)) {
      doc.registerFont("TravelRupee", QUOTE_FONTS.regular);
      doc.registerFont("TravelRupee-Bold", QUOTE_FONTS.semibold);
      return true;
    }
  } catch (_e) {
    // fall back to built-in Helvetica when the embedded font is unavailable
  }
  return false;
}

// Slice 8 of the #902 GST & Compliance module — surfaces per-line SAC
// codes + CGST/SGST/IGST split + HSN/SAC summary in the travel invoice
// PDF. We require the two helpers as `module.exports.<fn>` indirection
// so a future vitest can spy on the surface; for the consumer it's the
// same shape.
const hsnSacMapper = require("../lib/hsnSacMapper");
const gstCalculation = require("../lib/gstCalculation");
const { READINESS_LEVELS, getReadinessLevel } = require("../lib/travelDiagnosticScoring");
const { MAX_TOP_K: MAX_RECOMMENDATIONS_SAFETY_CAP } = require("../lib/diagnosticRecommendationSettings");

// ── S51 logo-image fetch + in-memory LRU cache ──────────────────────
// Contract (called from renderTravelInvoicePdf):
//   fetchLogoBuffer(url, opts?) -> Promise<Buffer|null>
//
//   - Returns null on ANY fetch failure (404, network error, timeout,
//     non-image content-type, oversize body). The PDF renderer treats
//     null as "skip the doc.image() call" — invoice still renders, just
//     without a logo. Fail-soft because a flaky CDN should NOT block an
//     accountant from downloading their invoice.
//   - In-memory Map cache (process-lifetime). Max 50 entries; FIFO
//     eviction when full. TTL 1h (3_600_000 ms).
//   - HTTP timeout 5s, max content-length 5MB.
//   - opts: { axios?, ttlMs?, maxEntries?, cache? } — DI hooks for tests.
//
// axios is lazy-required inside the function so unit tests that never
// touch this code path don't pull the axios surface.
const LOGO_CACHE = new Map();
const LOGO_CACHE_TTL_MS = 60 * 60 * 1000;
const LOGO_CACHE_MAX = 50;
const LOGO_FETCH_TIMEOUT_MS = 5_000;
const LOGO_FETCH_MAX_BYTES = 5 * 1024 * 1024;

async function fetchLogoBuffer(url, opts) {
  if (!url || typeof url !== "string") return null;
  const o = opts || {};
  const ttl = typeof o.ttlMs === "number" ? o.ttlMs : LOGO_CACHE_TTL_MS;
  const max = typeof o.maxEntries === "number" ? o.maxEntries : LOGO_CACHE_MAX;
  const cache = o.cache || LOGO_CACHE;
  const now = Date.now();

  const hit = cache.get(url);
  if (hit && hit.expiresAt > now) return hit.buf;
  if (hit) cache.delete(url);

  while (cache.size >= max) {
    const firstKey = cache.keys().next().value;
    if (firstKey === undefined) break;
    cache.delete(firstKey);
  }

  let buf = null;
  try {
    const axios = o.axios || require("axios");
    const resp = await axios.get(url, {
      responseType: "arraybuffer",
      timeout: LOGO_FETCH_TIMEOUT_MS,
      maxContentLength: LOGO_FETCH_MAX_BYTES,
      validateStatus: (s) => s >= 200 && s < 300,
    });
    if (!resp || !resp.data) return null;
    buf = Buffer.isBuffer(resp.data) ? resp.data : Buffer.from(resp.data);
    if (buf.length === 0 || buf.length > LOGO_FETCH_MAX_BYTES) return null;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      `[pdfRenderer/S51] logo fetch failed for ${url}: ${err && err.message ? err.message : err}`,
    );
    return null;
  }

  cache.set(url, { buf, expiresAt: now + ttl });
  return buf;
}

function _resetLogoCache() {
  LOGO_CACHE.clear();
}

// ── Helpers ────────────────────────────────────────────────────────

function streamToBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
}

function computeAge(dob) {
  if (!dob) return "—";
  try {
    const d = new Date(dob);
    if (isNaN(d.getTime())) return "—";
    const now = new Date();
    let age = now.getFullYear() - d.getFullYear();
    const m = now.getMonth() - d.getMonth();
    if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age--;
    return String(age);
  } catch {
    return "—";
  }
}

function formatDate(d) {
  if (!d) return "—";
  try {
    return new Date(d).toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  } catch {
    return String(d);
  }
}

function formatMoney(n, currency = "INR") {
  const v = Number(n) || 0;
  const symbol = currency === "INR" ? "\u20B9" : currency === "USD" ? "$" : "";
  return `${symbol}${v.toFixed(2)}`;
}

function safeClinic(clinic) {
  return {
    name: clinic?.name || "Clinic",
    addressLine: clinic?.addressLine || "",
    city: clinic?.city || "",
    state: clinic?.state || "",
    pincode: clinic?.pincode || "",
    country: clinic?.country || "",
    phone: clinic?.phone || "",
    email: clinic?.email || "",
  };
}

function drawClinicHeader(doc, clinic) {
  const c = safeClinic(clinic);
  doc.font("Helvetica-Bold").fontSize(18).fillColor("#111").text(c.name);
  doc.font("Helvetica").fontSize(10).fillColor("#555");
  const addr = [c.addressLine, [c.city, c.state, c.pincode].filter(Boolean).join(", ")]
    .filter(Boolean)
    .join("\n");
  if (addr) doc.text(addr);
  const contact = [c.phone, c.email].filter(Boolean).join("  |  ");
  if (contact) doc.text(contact);
  doc.moveDown(0.5);
  // Divider
  const y = doc.y;
  doc.moveTo(doc.page.margins.left, y)
    .lineTo(doc.page.width - doc.page.margins.right, y)
    .lineWidth(0.7)
    .strokeColor("#999")
    .stroke();
  doc.moveDown(0.8);
  doc.fillColor("#111");
}

// Render an array of [label, value] pairs as one continued line with the
// labels bold and the values regular weight. Used by the case-history
// visit summary so "Service: …  •  Doctor: …" shows each label clearly.
function renderBoldLabeledLine(doc, pairs, x, width, sep = "   •   ") {
  const startX = x;
  doc.fillColor("#111").fontSize(10);
  pairs.forEach(([label, value], i) => {
    if (i === 0) {
      doc.font("Helvetica-Bold").text(`${label}: `, startX, doc.y, { continued: true });
    } else {
      doc.font("Helvetica").fillColor("#9ca3af").text(sep, { continued: true });
      doc.font("Helvetica-Bold").fillColor("#111").text(`${label}: `, { continued: true });
    }
    const isLast = i === pairs.length - 1;
    doc.font("Helvetica").fillColor("#333")
      .text(String(value), isLast ? { width } : { continued: true });
  });
}

// Render a free-text notes block where embedded "Label:" tokens
// (Services:, Products:, Employee:, Location: …) become bold AND start
// on their own line. The legacy free-text format mashed every labelled
// section onto one wrapping paragraph which made the structure invisible
// — e.g. "AFTProducts: …" with no separator between value and next
// label. Splitting into one line per label gives a clean list view.
function renderNotesWithBoldLabels(doc, raw, x, width) {
  if (!raw || typeof raw !== "string") return;
  doc.fillColor("#111").fontSize(10);
  const indent = 12;

  // Always lead with a bold "Notes:" header on its own line so the row
  // is clearly a notes block and not a continuation of the summary line
  // above.
  doc.font("Helvetica-Bold").fillColor("#111").text("Notes:", x, doc.y, { width });

  // Tokenize: split on the capture group so the alternating array
  // yields [pre, label, mid, label, …, post]. The "pre" before the
  // first label is any free-text that came BEFORE any labelled chunk
  // (rare in practice but we still print it). After that, every
  // (label, value) pair gets its OWN line, indented under the Notes
  // header so the structure reads as a list.
  const labelRe = /(\b[A-Z][A-Za-z][\w&/-]*:)/g;
  const parts = raw.split(labelRe);

  // Stitch into rows: { label, value }. The very first segment (parts[0])
  // is any unlabelled prefix.
  const rows = [];
  if (parts[0] && parts[0].trim()) rows.push({ label: null, value: parts[0].trim() });
  for (let i = 1; i < parts.length; i += 2) {
    const label = parts[i];
    const value = (parts[i + 1] || "").trim();
    rows.push({ label, value });
  }

  for (const row of rows) {
    if (row.label) {
      doc.font("Helvetica-Bold").fillColor("#111")
        .text(`${row.label} `, x + indent, doc.y, { continued: true });
      doc.font("Helvetica").fillColor("#333")
        .text(row.value || "—", { width: width - indent });
    } else {
      doc.font("Helvetica").fillColor("#333")
        .text(row.value, x + indent, doc.y, { width: width - indent });
    }
  }
}

/**
 * Format a prescribed drug's strength for display.
 *
 * A prescription SNAPSHOTS the catalogue strength at issue time, so repairing
 * a bad Drug row does not retro-fix scripts already written off it. The
 * catalogue accepted strengthValue "-" with strengthUnit "-gm" before the
 * write path was validated, and a plain join printed that as "--gm" on the
 * PDF, the preview and the ledger.
 *
 * A value with no digit in it is not a strength, and a unit with no value is
 * meaningless on its own — both yield "".
 */
function formatDrugStrength(d) {
  const value = d?.strengthValue == null ? "" : String(d.strengthValue).trim();
  const unit = d?.strengthUnit == null ? "" : String(d.strengthUnit).trim();
  if (/[0-9]/.test(value)) return [value, unit].filter(Boolean).join("");
  const legacy = d?.strength == null ? "" : String(d.strength).trim();
  return /[0-9]/.test(legacy) ? legacy : "";
}

/**
 * Merge a prescription's real clinical columns over the values recovered from
 * its free-text `instructions`.
 *
 * Chief Complaint / Diagnosis / Investigations / Advice are Prescription
 * columns as of the prescription_clinical_fields migration. parseRxInstructions
 * stays as the fallback reader for Zylu-imported rows, whose narrative lives
 * inline in `instructions` and whose columns are NULL. Column wins when set,
 * so a clinician's typed value is never overridden by a stray prefix that
 * happened to appear in their free text.
 */
function withClinicalFields(parsed, prescription) {
  const merged = { ...parsed };
  for (const key of ["chiefComplaint", "diagnosis", "investigations", "advice"]) {
    const column = prescription?.[key];
    if (column != null && String(column).trim()) merged[key] = String(column).trim();
  }
  return merged;
}

function parseDrugs(drugs) {
  if (!drugs) return [];
  if (Array.isArray(drugs)) return drugs;
  if (typeof drugs === "string") {
    try {
      const v = JSON.parse(drugs);
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }
  if (typeof drugs === "object") return [drugs];
  return [];
}

function parsePrescriptionProducts(products) {
  if (Array.isArray(products)) return products;
  if (typeof products !== "string" || !products.trim()) return [];
  try {
    const parsed = JSON.parse(products);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Parse Zylu-style structured `instructions` into clinical sections. Mirrors
// frontend/src/pages/wellness/PatientDetail.jsx's parseRxInstructions so the
// PDF and the on-screen modal render the same sections.
function parseRxInstructions(raw) {
  const out = { zyluId: "", chiefComplaint: "", diagnosis: "", investigations: "", advice: "", status: "", notes: "" };
  if (!raw || typeof raw !== "string") return out;
  const imported = parseImportedPrescriptionPayload(raw);
  if (imported) {
    return {
      ...out,
      zyluId: imported.zyluId,
      chiefComplaint: imported.chiefComplaint,
      diagnosis: imported.diagnosis,
      investigations: imported.investigations,
      advice: imported.advice,
      status: imported.status,
      notes: imported.notes,
      importedDrugs: imported.drugs,
      sourceDoctorName: imported.doctorName,
      sourcePrescriptionNumber: imported.prescriptionNumber,
      sourcePrescriptionDate: imported.prescriptionDate,
    };
  }
  const lines = raw.split(/\r?\n/);
  const leftover = [];
  let bucket = null;
  for (const line of lines) {
    const z = line.match(/^\s*\[ZYLU-#?(\d+)\]\s*$/i);
    if (z) { out.zyluId = z[1]; bucket = null; continue; }
    const m = line.match(/^\s*(chief complaint|diagnosis|investigations?|advice|advice\/referrals?|status|notes?)\s*:\s*(.*)$/i);
    if (m) {
      const key = m[1].toLowerCase();
      const val = m[2].trim();
      if (key.startsWith("chief")) { out.chiefComplaint = val; bucket = "chiefComplaint"; }
      else if (key.startsWith("diagnosis")) { out.diagnosis = val; bucket = "diagnosis"; }
      else if (key.startsWith("invest")) { out.investigations = val; bucket = "investigations"; }
      else if (key.startsWith("advice")) { out.advice = val; bucket = "advice"; }
      else if (key.startsWith("status")) { out.status = val; bucket = null; }
      else if (key.startsWith("note")) { out.notes = val; bucket = "notes"; }
      continue;
    }
    if (bucket && line.trim()) {
      out[bucket] = (out[bucket] ? out[bucket] + "\n" : "") + line.trim();
    } else if (line.trim()) {
      leftover.push(line.trim());
    }
  }
  if (!out.notes && leftover.length) out.notes = leftover.join("\n");
  return out;
}

// ── Branded design system (shared by Prescription + Patient Summary) ─
// Single source of truth for the colours, pills, header band, info strip,
// timeline dots, watermark and footer so both PDFs read like one product.
// Pinned vitest strings (BEFORE (N), AFTER (N), +N more, (image), Patient
// Summary, Prescription, No clinical notes recorded., etc.) stay verbatim.

const BRAND = {
  teal: "#265855",
  tealDark: "#1d4744",
  tealDeep: "#13322F",   // deeper teal for plan / wallet hero cards (white text on it)
  tealSoft: "#E8F2EE",   // pale teal — info-strip background under the header band
  blush: "#CD9481",
  gold: "#E0A04E",        // warm amber-gold accent stripe (matches the reference's golden stripe)
  cream: "#FAF6F0",
  panelBg: "#F8FAFA",
  border: "#E5E7EB",
  borderSoft: "#EEF2F2",
  textDark: "#111111",
  textBody: "#1F2937",
  textMuted: "#6B7280",
  labelMuted: "#9CA3AF",
};

// Serif font family — Playfair Display in the reference, but PDFKit only
// ships the standard 14 PostScript fonts, so we use Times-Bold for the
// elegant display-level character (brand name, section titles, patient
// name, big amounts). Names referenced via constants so the whole
// document's serif voice can swap together if a custom font is registered
// later.
const SERIF_BOLD = "Times-Bold";
const SERIF_REG = "Times-Roman";

const STATUS_PILL = {
  success: { bg: "#DCFCE7", text: "#065F46", border: "#16A34A" },
  danger:  { bg: "#FEE2E2", text: "#991B1B", border: "#DC2626" },
  warning: { bg: "#FEF3C7", text: "#92400E", border: "#D97706" },
  info:    { bg: "#DBEAFE", text: "#1E3A8A", border: "#2563EB" },
  neutral: { bg: "#F3F4F6", text: "#374151", border: "#9CA3AF" },
};

// Map a status / state string to a semantic pill kind. Keeps the pill
// vocabulary consistent across visits, prescriptions, treatment plans,
// invoices and memberships.
function statusKind(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (!v) return "neutral";
  if (/(complet|paid|active|issued|approved|confirm|success|signed)/.test(v)) return "success";
  if (/(cancel|fail|expir|reject|void)/.test(v)) return "danger";
  if (/(draft|pending|schedul|hold|review)/.test(v)) return "warning";
  if (/(book|new|open|in[\s_-]?progress)/.test(v)) return "info";
  return "neutral";
}

// Rounded pill. Returns the right edge so callers can chain content
// after the pill on the same baseline.
function drawStatusPill(doc, label, x, y, opts = {}) {
  let text = String(label || "—").toUpperCase();
  const kind = opts.kind || statusKind(label);
  const palette = STATUS_PILL[kind] || STATUS_PILL.neutral;
  const padX = opts.padX != null ? opts.padX : 8;
  const padY = opts.padY != null ? opts.padY : 3;
  const fontSize = opts.fontSize || 8;
  doc.save();
  doc.font("Helvetica-Bold").fontSize(fontSize);
  // Opt-in cap: when maxWidth is supplied, truncate the label (".." — the "…"
  // glyph is absent from WinAnsi Helvetica) so the pill never overflows its
  // column. Callers that omit maxWidth keep the original auto-size behaviour.
  if (opts.maxWidth) {
    const maxTextW = opts.maxWidth - padX * 2;
    if (doc.widthOfString(text) > maxTextW) {
      const ell = "..";
      while (text.length > 1 && doc.widthOfString(text + ell) > maxTextW) {
        text = text.slice(0, -1);
      }
      text = text.replace(/\s+$/, "") + ell;
    }
  }
  const textW = doc.widthOfString(text);
  const w = textW + padX * 2;
  const h = fontSize + padY * 2;
  doc.roundedRect(x, y, w, h, h / 2).fillAndStroke(palette.bg, palette.border);
  doc.fillColor(palette.text).text(text, x + padX, y + padY, { width: textW + 2, lineBreak: false });
  doc.restore();
  return { x: x + w, y: y, w, h };
}

// Full-width branded header band. Teal background with white logo+brand
// name on the left and clinic address+phone+email on the right; a thin
// gold accent stripe sits flush below the band. Returns the y-cursor
// past the band so the caller can start the document body cleanly.
function drawBrandedHeader(doc, { brandName, tagline, clinic, logoBuffer, leftX, rightX }) {
  const c = safeClinic(clinic);
  const bandY = 0;
  const bandH = 86;
  const usableW = rightX - leftX;

  // Teal band — bleeds to the page edges so the design reads as a
  // proper letterhead rather than a margin-bound block.
  doc.save();
  doc.rect(0, bandY, doc.page.width, bandH).fill(BRAND.teal);
  doc.restore();

  // Logo disc (white circular plate with the supplied logo clipped
  // inside). Falls back to a heart glyph drawn in teal when no logo
  // buffer is supplied so the corner never reads empty.
  const discR = 24;
  const discCX = leftX + discR;
  const discCY = bandY + bandH / 2;
  doc.save();
  doc.circle(discCX, discCY, discR).fill("#FFFFFF");
  doc.restore();
  if (logoBuffer) {
    try {
      doc.save();
      doc.circle(discCX, discCY, discR - 2).clip();
      doc.image(logoBuffer, discCX - (discR - 2), discCY - (discR - 2), {
        fit: [(discR - 2) * 2, (discR - 2) * 2],
        align: "center",
        valign: "center",
      });
      doc.restore();
    } catch (_e) {
      doc.restore();
    }
  } else {
    // Simple heart silhouette in teal — two arcs + a triangle.
    const hx = discCX, hy = discCY + 2, s = 12;
    doc.save();
    doc.fillColor(BRAND.teal);
    doc.circle(hx - s / 3, hy - s / 4, s / 3).fill();
    doc.circle(hx + s / 3, hy - s / 4, s / 3).fill();
    doc.moveTo(hx - s / 1.8, hy - s / 5)
      .lineTo(hx + s / 1.8, hy - s / 5)
      .lineTo(hx, hy + s / 1.6)
      .closePath().fill();
    doc.restore();
  }

  // Brand name + tagline (left of header). Serif voice (Times-Bold) for
  // the brand name to match the reference's Playfair-Display feel; tagline
  // stays in sans uppercase with letter-spacing as the small-caps line
  // under the wordmark.
  const brandX = discCX + discR + 14;
  const brandW = usableW * 0.55 - (discR * 2 + 14);
  doc.fillColor("#FFFFFF").font(SERIF_BOLD).fontSize(22)
    .text(brandName || c.name || "Clinic", brandX, bandY + 22, { width: brandW, lineBreak: false });
  if (tagline) {
    doc.font("Helvetica").fontSize(8.5).fillColor("#E6EFEE")
      .text(String(tagline).toUpperCase(), brandX, bandY + 52, {
        width: brandW, characterSpacing: 1.6, lineBreak: false,
      });
  }

  // Clinic address + phone + email — right-rail, white-on-teal.
  const rightColW = usableW * 0.42;
  const rightColX = rightX - rightColW;
  doc.fillColor("#FFFFFF").font("Helvetica").fontSize(8.5);
  const addrLines = [];
  if (c.addressLine) addrLines.push(c.addressLine);
  const cityLine = [c.city, c.state, c.pincode].filter(Boolean).join(", ");
  if (cityLine) addrLines.push(cityLine);
  // Plain-text labels — PDFKit's standard Helvetica (WinAnsi) has no ☎/✉
  // glyphs, so those Unicode icons render as garbage ("&" / "'"). Use clear
  // ASCII labels instead.
  if (c.phone) addrLines.push(`Tel: ${c.phone}`);
  if (c.email) addrLines.push(`Email: ${c.email}`);
  // Compose the whole right-rail as one block so vertical centring is honest.
  const blockH = addrLines.length * 11;
  let ry = bandY + (bandH - blockH) / 2;
  for (const line of addrLines) {
    doc.text(line, rightColX, ry, { width: rightColW, align: "right", lineBreak: false });
    ry += 11;
  }

  // Thin gold accent stripe flush against the band.
  doc.save();
  doc.rect(0, bandY + bandH, doc.page.width, 4).fill(BRAND.gold);
  doc.restore();

  return bandY + bandH + 4;
}

// Soft-teal info strip with N evenly-spaced LABEL/value columns. Sits
// flush below the header gold-stripe and carries the document meta
// (PATIENT, PATIENT ID, GENERATED, DOCUMENT). Pale teal tint (BRAND.tealSoft)
// continues the brand voice from the header band without competing for
// attention with the body's section titles.
function drawInfoStrip(doc, pairs, { x, y, w }) {
  const colW = w / pairs.length;
  const pairHeights = pairs.map((pair) => {
    const cw = colW - 24;
    const value = pair.value == null || pair.value === "" ? "—" : String(pair.value);
    doc.font("Helvetica-Bold").fontSize(7.5);
    const labelH = doc.heightOfString(String(pair.label || "").toUpperCase(), {
      width: cw,
      lineGap: 0,
    });
    doc.font("Helvetica-Bold").fontSize(11);
    const valueH = doc.heightOfString(value, { width: cw, lineGap: 0 });
    return Math.max(labelH, 0) + valueH;
  });
  const stripH = Math.max(42, 23 + Math.max(...pairHeights, 0) + 9);
  doc.save();
  doc.rect(x, y, w, stripH).fill(BRAND.tealSoft);
  doc.restore();
  pairs.forEach((pair, i) => {
    const cx = x + colW * i + 12;
    const cw = colW - 24;
    const value = pair.value == null || pair.value === "" ? "—" : String(pair.value);
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor(BRAND.teal)
      .text(String(pair.label || "").toUpperCase(), cx, y + 9, {
        width: cw, characterSpacing: 1.3,
      });
    doc.font("Helvetica-Bold").fontSize(11).fillColor(BRAND.tealDark)
      .text(value, cx, y + 23, { width: cw, ellipsis: true });
  });
  return y + stripH;
}
// Serif section title with a muted subtitle below. The reference uses a
// large display-serif chapter heading with NO underline accent — the
// generous size + subtitle pairing carries enough visual weight on its
// own. Subtitle stays in regular sans muted gray.
function drawSectionTitle(doc, title, subtitle, { x, w }) {
  doc.font(SERIF_BOLD).fontSize(26).fillColor(BRAND.tealDark)
    .text(title, x, doc.y, { width: w, lineBreak: false });
  let endY = doc.y;
  if (subtitle) {
    doc.font("Helvetica").fontSize(10).fillColor(BRAND.textMuted)
      .text(subtitle, x, doc.y + 2, { width: w, lineBreak: false });
    endY = doc.y;
  }
  doc.y = endY + 10;
}

// Small uppercase section label (e.g. "CASE HISTORY · 9 RECORDS") with a
// thin rule that runs from the end of the label out to the right edge —
// matches the reference's case-history divider. Caller supplies the
// padding; we don't move doc.y past it (caller controls content cadence).
function drawSectionLabelWithRule(doc, label, { x, w }) {
  doc.font("Helvetica-Bold").fontSize(8.5).fillColor(BRAND.teal)
    .text(String(label || "").toUpperCase(), x, doc.y, {
      characterSpacing: 1.4, lineBreak: false,
    });
  const labelW = doc.widthOfString(String(label || "").toUpperCase()) + label.length * 1.4;
  const lineY = doc.y + 5;
  const ruleStart = x + labelW + 10;
  const ruleEnd = x + w;
  if (ruleEnd > ruleStart) {
    doc.save();
    doc.moveTo(ruleStart, lineY).lineTo(ruleEnd, lineY)
      .lineWidth(0.5).strokeColor(BRAND.border).stroke();
    doc.restore();
  }
  doc.y = lineY + 8;
}

// Rounded card with optional left teal accent + optional top accent. The
// caller draws content inside the returned content-rect; the card is
// painted but no content is rendered here. `accentColor` overrides the
// default teal accent (used for cancelled visits → red accent).
function drawCardFrame(doc, { x, y, w, h, leftAccent = false, topAccent = false, bg = "#FFFFFF", border = BRAND.border, accentColor = BRAND.teal }) {
  doc.save();
  doc.roundedRect(x, y, w, h, 6).fillAndStroke(bg, border);
  if (leftAccent) {
    doc.save();
    doc.roundedRect(x, y, 4, h, 2).fill(accentColor);
    doc.restore();
  }
  if (topAccent) {
    doc.save();
    // Top accent painted as a 3pt stripe rounded at the top corners.
    // Defaults to teal; passed as red for cancelled visit cards.
    doc.rect(x + 1, y, w - 2, 3).fill(accentColor);
    doc.restore();
  }
  doc.restore();
}

// Two-column key/value grid (e.g. DOB / Gender / Source / Phone / Email
// / Status). Each cell is a small bordered card with an uppercase label
// and the value in regular weight.
function drawKvGrid(doc, rows, { x, y, w, cols = 3 }) {
  const gap = 10;
  const cellW = (w - gap * (cols - 1)) / cols;
  const cellH = 46;
  rows.forEach((row, i) => {
    const col = i % cols;
    const r = Math.floor(i / cols);
    const cx = x + col * (cellW + gap);
    const cy = y + r * (cellH + gap);
    doc.save();
    doc.roundedRect(cx, cy, cellW, cellH, 4).fillAndStroke(BRAND.panelBg, BRAND.borderSoft);
    doc.restore();
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor(BRAND.textMuted)
      .text(String(row.label || "").toUpperCase(), cx + 10, cy + 9, {
        width: cellW - 20, characterSpacing: 1.1, lineBreak: false,
      });
    doc.font("Helvetica-Bold").fontSize(11).fillColor(BRAND.textDark)
      .text(row.value == null || row.value === "" ? "—" : String(row.value),
        cx + 10, cy + 23, { width: cellW - 20, lineBreak: false, ellipsis: true });
  });
  const totalRows = Math.ceil(rows.length / cols);
  return y + totalRows * cellH + (totalRows - 1) * gap;
}

// Coloured callout box (post-procedure care, warnings). Renders an icon
// glyph + bold heading + body text on a tinted background with a left
// accent stripe. `kind` selects the tone (warning|info|success). On
// return, `doc.y` is parked at the bottom of the callout so the next
// element flows directly below — callers should NOT add extra offset
// (the function used to leak doc.y from its internal text() call which
// caused callers to double-advance and triggered phantom auto-pages).
function measureCalloutHeight(doc, { w, heading, body }) {
  const padX = 14;
  const padY = 12;
  const bodyH = body ? doc.heightOfString(body, { width: w - padX * 2 - 16 }) : 0;
  const headH = heading ? 14 : 0;
  return padY * 2 + headH + (heading && body ? 4 : 0) + bodyH;
}

function drawCalloutBox(doc, { x, y, w, heading, body, kind = "warning" }) {
  const palette = STATUS_PILL[kind] || STATUS_PILL.warning;
  const padX = 14, padY = 12;
  doc.font("Helvetica").fontSize(9.5);
  const headH = heading ? 14 : 0;
  const h = measureCalloutHeight(doc, { w, heading, body });
  doc.save();
  doc.roundedRect(x, y, w, h, 4).fillAndStroke(palette.bg, palette.border);
  doc.rect(x, y, 4, h).fill(palette.border);
  doc.restore();
  if (heading) {
    // No leading glyph — "⚠" isn't in Helvetica's WinAnsi set and renders as
    // "&". The coloured box + left accent already mark this as a callout.
    doc.font("Helvetica-Bold").fontSize(10).fillColor(palette.text)
      .text(heading, x + padX + 4, y + padY, { width: w - padX * 2 - 8, lineBreak: false });
  }
  if (body) {
    doc.font("Helvetica").fontSize(9.5).fillColor(palette.text)
      .text(body, x + padX + 4, y + padY + headH + (heading ? 4 : 0), {
        width: w - padX * 2 - 8,
      });
  }
  // Park doc.y at the bottom of the painted callout so callers can chain
  // the next element directly with moveDown / a fresh draw at doc.y.
  doc.y = y + h;
  return y + h;
}

// Solid Rx mark (calligraphic) drawn at the top-left of each Rx card —
// reference shows a small classical Rx symbol directly above the
// medications table. Same width/height bounding as the watermark above
// to keep LineWrapper from triggering auto-pagination on the large glyph.
function drawRxMark(doc, { x, y, size = 22, color = BRAND.tealDark }) {
  doc.save();
  doc.fillColor(color).font(SERIF_BOLD).fontSize(size)
    .text("R", x, y, { lineBreak: false, width: size, height: size });
  doc.font("Times-BoldItalic").fontSize(size * 0.62)
    .text("x", x + size * 0.55, y + size * 0.35, {
      lineBreak: false, width: size * 0.62, height: size * 0.62,
    });
  doc.restore();
}

// Timeline event — vertical guide line + coloured dot + heading row.
// `dotKind` accepts the same vocabulary as statusKind so cancelled
// events render with a red dot, completed with green, etc. Returns the
// content x-position so the caller can render body text aligned with
// the heading.
function drawTimelineMarker(doc, { x, y, dotKind = "success", first = false, last = false, drawConnectors = true }) {
  const palette = STATUS_PILL[dotKind] || STATUS_PILL.success;
  const dotR = 4;
  const lineX = x + 6;
  // Fixed-length guide stubs. Skipped when the caller draws its own
  // dot-to-dot connectors (so the line spans the real gap between events
  // regardless of their height — see the case-history timeline).
  if (drawConnectors) {
    if (!first) {
      doc.save();
      doc.moveTo(lineX, y - 8).lineTo(lineX, y + dotR).lineWidth(1).strokeColor(BRAND.border).stroke();
      doc.restore();
    }
    if (!last) {
      doc.save();
      doc.moveTo(lineX, y + dotR).lineTo(lineX, y + 38).lineWidth(1).strokeColor(BRAND.border).stroke();
      doc.restore();
    }
  }
  doc.save();
  doc.circle(lineX, y + dotR, dotR).fillAndStroke(palette.border, palette.border);
  doc.restore();
  return { contentX: lineX + 14, lineX, dotR };
}

// Branded footer drawn on every page during the final buffered-pages
// flush. Caller passes the section label captured for each page index.
//
// Both text() calls below pin a `height` option to the available band
// space. Without it, pdfkit's LineWrapper treats the text as "could
// continue past page end" and silently calls continueOnNewPage even
// with lineBreak:false — producing phantom blank pages bolted onto the
// end of the document.
function drawBrandedFooter(doc, { brandName, sectionLabel, pageIndex, pageCount, leftX, rightX }) {
  const footerY = doc.page.height - 32;
  doc.save();
  doc.rect(0, footerY, doc.page.width, 32).fill(BRAND.cream);
  doc.rect(0, footerY, doc.page.width, 1).fill(BRAND.gold);
  doc.restore();
  const textY = footerY + 11;
  const textHeight = 14;
  doc.font("Helvetica-Bold").fontSize(9).fillColor(BRAND.tealDark)
    .text(brandName || "Clinic", leftX, textY, { lineBreak: false, height: textHeight });
  const rightW = rightX - leftX;
  const pageMeta = `${sectionLabel || ""}  ${sectionLabel ? "|" : ""}  Page ${pageIndex + 1} of ${pageCount}`.trim();
  doc.font("Helvetica").fontSize(9).fillColor(BRAND.textMuted)
    .text(pageMeta, leftX, textY, { width: rightW, align: "right", lineBreak: false, height: textHeight });
}

// ── Consent templates ──────────────────────────────────────────────

const CONSENT_TEMPLATES = {
  "hair-transplant": `I hereby give my informed consent to undergo a hair transplant procedure at the above clinic. I understand that the procedure involves the surgical extraction of hair follicles from a donor area and their implantation into the recipient area. I have been informed of the risks including (but not limited to) infection, scarring, temporary shock-loss, variable graft survival, and less-than-expected density. I acknowledge that individual results may vary and that no specific outcome has been guaranteed. I confirm I have disclosed all relevant medical history, current medications and allergies.`,
  "botox-fillers": `I consent to the administration of botulinum toxin and/or dermal filler injections. I understand the procedure's purpose, technique, and the temporary nature of its effects. I have been informed of the potential risks including bruising, swelling, asymmetry, infection, vascular occlusion, and allergic reaction. I confirm I am not pregnant or breastfeeding and have disclosed all relevant medical history.`,
  "laser": `I consent to laser treatment for the indicated condition. I understand that multiple sessions may be required and that results vary between individuals. I have been informed of possible side effects including erythema, pigmentation changes, blistering, scarring, and rare adverse reactions. I agree to follow post-procedure care instructions including sun avoidance.`,
  "chemical-peel": `I consent to a chemical peel procedure. I understand the procedure involves the controlled application of a chemical solution which will cause the superficial layers of skin to exfoliate. I have been informed of risks including erythema, prolonged flaking, pigmentary changes, infection, and scarring. I agree to strict sun protection and post-care instructions.`,
  "general": `I hereby give my informed consent for the treatment/procedure described above. I acknowledge that the nature, purpose, risks and alternatives of the procedure have been explained to me and that I have had the opportunity to ask questions. I confirm that I have disclosed all relevant medical history, current medications and known allergies.`,
};

function getConsentBody(templateName) {
  const normalized = String(templateName || "general")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (CONSENT_TEMPLATES[normalized]) return CONSENT_TEMPLATES[normalized];
  const matchingKey = Object.keys(CONSENT_TEMPLATES)
    .find((key) => normalized.startsWith(`${key}-`));
  return matchingKey ? CONSENT_TEMPLATES[matchingKey] : CONSENT_TEMPLATES.general;
}

// ── 1. Prescription PDF ────────────────────────────────────────────

/**
 * Render a prescription PDF with the canonical wellness-vertical visual
 * language (branded header tile + teal section bands + uppercase-label
 * key-value rows + clean medications table). Matches the Patient Summary
 * PDF design so every clinical artefact looks like it came from the
 * same brand system.
 *
 * Signature kept 4-positional for back-compat with existing tests and
 * the older /prescriptions/:id/pdf caller; pass `opts.tenant` (for the
 * brand name) and `opts.logoBuffer` (Buffer with the logo bytes) to
 * render the full branded header. When opts is omitted, the header
 * falls back to `clinic.name` as the title and skips the logo tile.
 */
async function renderPrescriptionPdf(prescription, patient, clinic, doctorInput, opts = {}) {
  const { tenant = null, logoBuffer = null, treatmentName = null } = opts || {};
  const doc = new PDFDocument({ size: "A4", margin: 50, bufferPages: true });
  const bufPromise = streamToBuffer(doc);

  const parsed = withClinicalFields(parseRxInstructions(prescription?.instructions), prescription);
  const status = parsed.status || prescription?.status || "Issued";
  const drugsFromRow = parseDrugs(prescription?.drugs);
  const drugs = drugsFromRow.length ? drugsFromRow : (parsed.importedDrugs || []);
  const products = parsePrescriptionProducts(prescription?.products);
  const doctor = parsed.sourceDoctorName
    ? { ...(doctorInput || {}), name: parsed.sourceDoctorName }
    : doctorInput;
  const prescriptionLabel = parsed.sourcePrescriptionNumber || prescription?.id;

  const leftX = 50;
  const pageRight = doc.page.width - doc.page.margins.right; // 545
  const usableW = pageRight - leftX;
  const contentBottom = doc.page.height - 56; // leave room for footer band

  const c = safeClinic(clinic);
  const brandName = tenant?.name || c.name || "Clinic";
  const headerTagline =
    tenant?.tagline || (brandName.toLowerCase().includes("wellness") ? "Wellness Clinic" : null);

  // Continuation pages start below the repeated header band (header is 90px).
  const CONTENT_TOP = 102;

  // Per-page section labels for the buffered-pages footer pass. Updated
  // every time we cross a new logical section so the footer reads e.g.
  // "Prescription · Page 2 of 3". Every NEW page also repeats the branded
  // header band so a multi-page Rx reads as one letterhead throughout.
  const pageSectionLabels = ["Prescription"];
  let currentSection = "Prescription";
  doc.on("pageAdded", () => {
    pageSectionLabels.push(currentSection);
    drawBrandedHeader(doc, {
      brandName, tagline: headerTagline, clinic: c, logoBuffer, leftX, rightX: pageRight,
    });
    doc.y = CONTENT_TOP;
  });

  // ── Local layout helpers (use the shared design system) ──────────
  const ensureSpace = (needed) => {
    if (doc.y + needed > contentBottom) {
      doc.addPage();
      doc.y = CONTENT_TOP;
    }
  };

  const KV_LABEL_W = 130;
  const kv = (label, value, opts2 = {}) => {
    const v = value == null || value === "" ? "—" : String(value);
    ensureSpace(18);
    const y = doc.y;
    const labelW = opts2.labelWidth || KV_LABEL_W;
    doc.font("Helvetica-Bold").fontSize(8).fillColor(BRAND.textMuted)
      .text(String(label).toUpperCase(), leftX, y + 2, {
        width: labelW, characterSpacing: 1, lineBreak: false,
      });
    doc.font("Helvetica").fontSize(10).fillColor(BRAND.textDark)
      .text(v, leftX + labelW, y, { width: usableW - labelW });
    doc.y = Math.max(doc.y, y + 16);
    doc.moveDown(0.1);
  };

  // ── Branded header band ──────────────────────────────────────────
  drawBrandedHeader(doc, {
    brandName,
    tagline: tenant?.tagline || (brandName.toLowerCase().includes("wellness") ? "Wellness Clinic" : null),
    clinic: c,
    logoBuffer,
    leftX,
    rightX: pageRight,
  });

  // ── Document meta info-strip (PATIENT / ID / ISSUED / VALID / Rx #) ─
  // `validUntil` is the stored column; older rows carry only `validityDays`,
  // so derive from the issue date in that case rather than showing nothing.
  const rxValidUntil = prescription?.validUntil
    ? new Date(prescription.validUntil)
    : (prescription?.validityDays && prescription?.createdAt
      ? new Date(new Date(prescription.createdAt).getTime()
        + Number(prescription.validityDays) * 24 * 60 * 60 * 1000)
      : null);
  const rxValidUntilText = rxValidUntil && !Number.isNaN(rxValidUntil.getTime())
    ? formatDate(rxValidUntil)
    : "—";

  const infoStripY = drawInfoStrip(
    doc,
    [
      { label: "Patient", value: patient?.name || "—" },
      { label: "Patient ID", value: patient?.id != null ? String(patient.id) : "—" },
      { label: "Issued", value: formatDate(parsed.sourcePrescriptionDate || prescription?.createdAt) },
      // Validity was captured on the prescription (validUntil / validityDays)
      // and shown in the on-screen preview, but never reached the PDF — so the
      // printed artefact a patient or pharmacist actually holds gave no expiry
      // at all. drawInfoStrip divides the width by pairs.length and ellipsises
      // each value, so adding a column re-flows the strip rather than
      // overflowing it.
      { label: "Valid until", value: rxValidUntilText },
      { label: "Document", value: prescriptionLabel != null ? `Rx #${prescriptionLabel}` : "Prescription" },
    ],
    { x: leftX, y: 100, w: usableW },
  );

  doc.y = infoStripY + 12;

  // ── Title row — section title + status pill ──────────────────────
  drawSectionTitle(doc, `Prescription${prescriptionLabel != null ? ` #${prescriptionLabel}` : ""}`,
    "Medication plan & clinician advice", { x: leftX, w: usableW - 120 });
  // Status pill, right-aligned with the title baseline.
  drawStatusPill(doc, status, pageRight - 80, doc.y - 32);

  // Clear gap so the subtitle never collides with the cards' top accent.
  doc.y += 8;

  // ── Patient + Prescriber as side-by-side cards ───────────────────
  const cardGap = 12;
  const cardW = (usableW - cardGap) / 2;
  const cardsTopY = doc.y;
  const cardH = 102;
  ensureSpace(cardH + 12);

  drawCardFrame(doc, { x: leftX, y: cardsTopY, w: cardW, h: cardH, topAccent: true });
  doc.font("Helvetica-Bold").fontSize(7.5).fillColor(BRAND.teal)
    .text("PATIENT", leftX + 14, cardsTopY + 12, { characterSpacing: 1.4, lineBreak: false });
  doc.font("Helvetica-Bold").fontSize(13).fillColor(BRAND.textDark)
    .text(patient?.name || "—", leftX + 14, cardsTopY + 26, { width: cardW - 28, ellipsis: true, lineBreak: false });
  let py = cardsTopY + 46;
  const pLines = [];
  if (patient?.dob) pLines.push(`DOB · ${formatDate(patient.dob)} (age ${computeAge(patient.dob)})`);
  if (patient?.gender) pLines.push(`Gender · ${patient.gender}`);
  if (patient?.phone) pLines.push(`Phone · ${patient.phone}`);
  if (patient?.email) pLines.push(`Email · ${patient.email}`);
  doc.font("Helvetica").fontSize(9).fillColor(BRAND.textBody);
  for (const line of pLines.slice(0, 4)) {
    doc.text(line, leftX + 14, py, { width: cardW - 28, ellipsis: true, lineBreak: false });
    py += 13;
  }

  const docCardX = leftX + cardW + cardGap;
  drawCardFrame(doc, { x: docCardX, y: cardsTopY, w: cardW, h: cardH, topAccent: true });
  doc.font("Helvetica-Bold").fontSize(7.5).fillColor(BRAND.teal)
    .text("PRESCRIBER", docCardX + 14, cardsTopY + 12, { characterSpacing: 1.4, lineBreak: false });
  doc.font("Helvetica-Bold").fontSize(13).fillColor(BRAND.textDark)
    .text(doctor?.name || "—", docCardX + 14, cardsTopY + 26, { width: cardW - 28, ellipsis: true, lineBreak: false });
  let dy = cardsTopY + 46;
  const dLines = [];
  if (treatmentName) dLines.push(`Treatment · ${treatmentName}`);
  if (doctor?.phone) dLines.push(`Phone · ${doctor.phone}`);
  if (doctor?.email) dLines.push(`Email · ${doctor.email}`);
  if (doctor?.registrationNumber) dLines.push(`Reg. No · ${doctor.registrationNumber}`);
  if (prescription?.visitId != null) dLines.push(`Appointment · #${prescription.visitId}`);
  doc.font("Helvetica").fontSize(9).fillColor(BRAND.textBody);
  for (const line of dLines.slice(0, 4)) {
    doc.text(line, docCardX + 14, dy, { width: cardW - 28, ellipsis: true, lineBreak: false });
    dy += 13;
  }
  doc.y = cardsTopY + cardH + 12;

  // ── Clinical Notes — only when we have content (keeps tight Rx tight) ─
  const hasClinical = parsed.chiefComplaint || parsed.diagnosis || parsed.investigations;
  if (hasClinical) {
    currentSection = "Clinical Notes";
    drawSectionTitle(doc, "Clinical Notes", "Chief complaint, diagnosis & investigations",
      { x: leftX, w: usableW });
    kv("Chief Complaint", parsed.chiefComplaint);
    kv("Diagnosis", parsed.diagnosis);
    kv("Investigations", parsed.investigations);
    doc.moveDown(0.3);
  }

  // ── Medications table — 5-column reference layout ─────────────────
  currentSection = "Medications";
  drawSectionTitle(doc, "Medications", `${drugs.length || "No"} item${drugs.length === 1 ? "" : "s"} prescribed`,
    { x: leftX, w: usableW });
  ensureSpace(40);
  // The table follows the section title directly — no decorative Rx mark.
  doc.y += 8;

  doc.x = leftX;
  // Widths are declared once and the x-offsets derived, so the columns cannot
  // drift out of alignment the way six hand-written `leftX + n` constants
  // would. The LAST column absorbs whatever remains of usableW, which keeps
  // the header bar, the zebra stripes and the outline rect exactly flush
  // regardless of page size.
  //
  // Qty is new: the prescribing form has always captured it (and it drives
  // stock movement), but the printed Rx omitted it entirely — so a pharmacist
  // could not tell how many units to dispense.
  // Widths are MEASURED, not guessed. Each header is drawn at 8.5pt
  // Helvetica-Bold with characterSpacing 1.1 into (w - 16), so the minimum a
  // column can be is its header width + 16:
  //   #  21.8 · MEDICATION 80.1 · DOSAGE 59.0
  //   FREQUENCY 79.2 · DURATION 68.9 · QTY 36.8   (345.7 of usableW 495)
  // A first cut gave Duration 62 and the header rendered as "DURATIO N" —
  // wrapped inside its own cell. Every width below clears its header with
  // ≥9pt to spare, and Medication additionally clears a 113pt drug name.
  const COL_LABELS = ["#", "Medication", "Dosage", "Frequency", "Duration", "Qty"];
  const COL_WIDTHS = [30, 155, 73, 90, 82];
  const cols = [];
  {
    let cx = leftX;
    COL_LABELS.forEach((label, i) => {
      const w = i < COL_WIDTHS.length ? COL_WIDTHS[i] : usableW - (cx - leftX);
      cols.push({ label, x: cx, w });
      cx += w;
    });
  }

  let tableTop = doc.y;
  if (tableTop + 30 > contentBottom) { doc.addPage(); tableTop = CONTENT_TOP; }
  // Teal header bar with white column labels.
  doc.save();
  doc.rect(leftX, tableTop, usableW, 24).fill(BRAND.teal);
  doc.restore();
  doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(8.5);
  for (const col of cols) {
    doc.text(col.label.toUpperCase(), col.x + 8, tableTop + 8, {
      width: col.w - 16, characterSpacing: 1.1, lineBreak: false,
    });
  }

  let rowY = tableTop + 24;
  if (drugs.length === 0) {
    doc.save();
    doc.rect(leftX, rowY, usableW, 28).fill(BRAND.panelBg);
    doc.restore();
    doc.font("Helvetica-Oblique").fontSize(10).fillColor(BRAND.textMuted)
      .text("(no medications listed)", leftX, rowY + 9, { width: usableW, align: "center" });
    rowY += 28;
  } else {
    for (let i = 0; i < drugs.length; i++) {
      const d = drugs[i];
      const strength = formatDrugStrength(d);
      const dosageText = [d.dosage, strength].filter(Boolean).join(" ").trim() || "—";
      const subParts = [d.preparation || d.dosageForm, d.route, d.direction].filter(Boolean);
      const subText = subParts.join(" · ");
      const medName = d.name || d.drug || "—";
      const freq = d.frequency || "—";
      // Label the unit — a bare "2" in a Duration column reads ambiguously
      // next to a "2" dosage.
      const duration = d.duration ? `${d.duration} day${Number(d.duration) === 1 ? "" : "s"}` : "—";
      // Blank qty dispenses 1 (see the Qty input's title in PrescribeTab),
      // so print that rather than an em dash the pharmacist has to guess at.
      const qty = d.qty ? String(d.qty) : "1";

      // Row height — taller when there's a Form · Route subline; shorter
      // and tighter when the medication is single-line. Keeps long-list
      // prescriptions paginating around the reference's natural density
      // (50 short rows ≈ 3 pages; reference Rx with sublines ≈ 1 page).
      const medW = cols[1].w - 16;
      doc.font("Helvetica-Bold").fontSize(11);
      const medH = doc.heightOfString(medName, { width: medW, lineGap: 0 });
      const subH = subText
        ? (doc.font("Helvetica").fontSize(8.5), doc.heightOfString(subText, { width: medW, lineGap: 0 }))
        : 0;
      const contentH = 8 + medH + (subText ? 4 + subH : 0) + 8;
      const rowH = Math.max(subText ? 44 : 32, contentH);

      if (rowY + rowH > contentBottom) {
        doc.addPage();
        rowY = CONTENT_TOP;
        // Re-paint header on the new page so the table reads correctly.
        doc.save();
        doc.rect(leftX, rowY, usableW, 24).fill(BRAND.teal);
        doc.restore();
        doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(8.5);
        for (const col of cols) {
          doc.text(col.label.toUpperCase(), col.x + 8, rowY + 8, {
            width: col.w - 16, characterSpacing: 1.1, lineBreak: false,
          });
        }
        rowY += 24;
      }
      // Zebra-stripe alternate rows.
      if (i % 2 === 1) {
        doc.save();
        doc.rect(leftX, rowY, usableW, rowH).fill(BRAND.panelBg);
        doc.restore();
      }
      // # column
      doc.font("Helvetica").fontSize(10).fillColor(BRAND.textMuted)
        .text(String(i + 1), cols[0].x + 12, rowY + rowH / 2 - 6, {
          width: cols[0].w - 16, lineBreak: false,
        });
      // MEDICATION — bold name + optional Form · Route subline
      doc.font("Helvetica-Bold").fontSize(11).fillColor(BRAND.tealDark)
        .text(medName, cols[1].x + 8, subText ? rowY + 8 : rowY + rowH / 2 - medH / 2, {
          width: medW, ellipsis: true,
        });
      if (subText) {
        doc.font("Helvetica").fontSize(8.5).fillColor(BRAND.textMuted)
          .text(subText, cols[1].x + 8, rowY + 8 + medH + 4, {
            width: medW, ellipsis: true,
          });
      }
      // DOSAGE
      doc.font("Helvetica").fontSize(10).fillColor(BRAND.textBody)
        .text(dosageText, cols[2].x + 8, rowY + rowH / 2 - 6, {
          width: cols[2].w - 16, ellipsis: true, lineBreak: false,
        });
      // FREQUENCY pill — capped to the column so long values (e.g.
      // "THREE TIMES DAILY (TDS) AS NEEDED") truncate instead of bleeding
      // into the Duration column.
      drawStatusPill(doc, freq, cols[3].x + 8, rowY + rowH / 2 - 8, {
        kind: "success", fontSize: 8, padX: 8, padY: 3,
        maxWidth: cols[3].w - 16,
      });
      // DURATION
      doc.font("Helvetica").fontSize(10).fillColor(BRAND.textBody)
        .text(duration, cols[4].x + 8, rowY + rowH / 2 - 6, {
          width: cols[4].w - 16, ellipsis: true, lineBreak: false,
        });
      // QTY
      doc.font("Helvetica").fontSize(10).fillColor(BRAND.textBody)
        .text(qty, cols[5].x + 8, rowY + rowH / 2 - 6, {
          width: cols[5].w - 16, ellipsis: true, lineBreak: false,
        });
      doc.moveTo(leftX, rowY + rowH).lineTo(pageRight, rowY + rowH)
        .lineWidth(0.3).strokeColor(BRAND.borderSoft).stroke();
      rowY += rowH;
    }
  }
  // Outline the whole table.
  doc.lineWidth(0.5).strokeColor(BRAND.border)
    .rect(leftX, tableTop, usableW, rowY - tableTop).stroke();
  doc.x = leftX;
  doc.y = rowY + 8;

  if (products.length > 0) {
    ensureSpace(38);
    doc.moveDown(0.25);
    drawSectionLabelWithRule(doc, `PRODUCTS · ${products.length} RECOMMENDED`, { x: leftX, w: usableW });
    doc.y += 14;
    for (let i = 0; i < products.length; i++) {
      const product = products[i];
      const name = String(product.name || "Product");
      const packSize = [product.volume, product.unit].filter(Boolean).join(" ");
      const detail = [packSize, product.instructions].filter(Boolean).join(" · ");
      const rowH = detail ? 38 : 28;
      ensureSpace(rowH + 4);
      const productRowY = doc.y;
      if (i % 2 === 1) {
        doc.save();
        doc.rect(leftX, productRowY, usableW, rowH).fill(BRAND.panelBg);
        doc.restore();
      }
      doc.font("Helvetica-Bold").fontSize(10).fillColor(BRAND.textDark)
        .text(name, leftX + 8, productRowY + 6, { width: usableW - 90, ellipsis: true, lineBreak: false });
      doc.font("Helvetica").fontSize(9).fillColor(BRAND.textBody)
        .text(`Qty ${product.quantity || 1}`, pageRight - 72, productRowY + 6, { width: 64, align: "right", lineBreak: false });
      if (detail) {
        doc.font("Helvetica").fontSize(8.5).fillColor(BRAND.textMuted)
          .text(detail, leftX + 8, productRowY + 20, { width: usableW - 16, ellipsis: true, lineBreak: false });
      }
      doc.moveTo(leftX, productRowY + rowH).lineTo(pageRight, productRowY + rowH)
        .lineWidth(0.3).strokeColor(BRAND.borderSoft).stroke();
      doc.y = productRowY + rowH;
    }
    doc.moveDown(0.3);
  }

  // ── Additional Advice — rendered as a coloured callout (amber). ──
  // Keep advice and notes together in one labelled block to preserve space
  // for the prescriber's signature on imported prescriptions.
  const instructionLines = [
    parsed.advice ? `Advice: ${parsed.advice}` : "",
    parsed.notes ? `Notes: ${parsed.notes}` : "",
  ].filter(Boolean);
  const instructionsHeading = instructionLines.length ? "Instructions" : "Notes";
  const instructionsBody = instructionLines.length
    ? instructionLines.join("\n\n")
    : "No clinical notes recorded.";

  // ── Notes / Instructions callout ─────────────────────────────────
  // Empty prescriptions keep the existing notes placeholder for clarity.
  // Imported advice and notes are labelled separately in the shared body.
  // The canonical no-notes text remains useful for incomplete historical data.
  // "No clinical notes recorded." placeholder — vitest pins both shapes.
  const instructionsH = measureCalloutHeight(doc, {
    w: usableW,
    heading: instructionsHeading,
    body: instructionsBody,
  });
  ensureSpace(instructionsH + 12);
  drawCalloutBox(doc, {
    x: leftX, y: doc.y, w: usableW,
    heading: instructionsHeading,
    body: instructionsBody,
    kind: "warning",
  });
  doc.moveDown(0.3);

  // ── Doctor's signature block ─────────────────────────────────────
  // Guard against fires when doc.y was already pushed past page bottom by
  // the preceding callouts — without the ensureSpace check, text() with
  // an explicit y near contentBottom triggers pdfkit's continueOnNewPage
  // and silently adds a blank trailing page (4 phantom pages observed
  // before this guard).
  ensureSpace(36);
  const sigBaseY = Math.min(Math.max(doc.y, contentBottom - 36), contentBottom - 36);
  const sigLineY = sigBaseY + 18;
  if (doctor?.name) {
    doc.font("Helvetica").fontSize(10).fillColor(BRAND.textBody)
      .text(doctor.name, 340, sigLineY - 14, {
        width: 205, align: "center", lineBreak: false, height: 14,
      });
  }
  doc.moveTo(340, sigLineY).lineTo(pageRight, sigLineY)
    .lineWidth(0.5).strokeColor(BRAND.textMuted).stroke();
  doc.font("Helvetica").fontSize(9).fillColor(BRAND.textMuted)
    .text("Doctor's Signature", 340, sigLineY + 4, {
      width: 205, align: "center", lineBreak: false, height: 14,
    });

  // ── Branded footer pass (page numbers + section label) ────────────
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    drawBrandedFooter(doc, {
      brandName,
      sectionLabel: pageSectionLabels[i] || "Prescription",
      pageIndex: i,
      pageCount: range.count,
      leftX,
      rightX: pageRight,
    });
  }

  doc.end();
  return bufPromise;
}

// ── 2. Consent PDF ─────────────────────────────────────────────────
//
// G091 (PRD_TRAVEL_PER_SUBBRAND_BRANDING FR-3.3.c) — Travel-vertical
// consent forms (PRD_TRAVEL_BILLING liability waivers, PRD_TRAVEL_VISA
// data-consent forms, PRD_TRAVEL_TMC parent consents) need the same
// brand-kit treatment the itinerary / quote / invoice PDFs already get.
//
// The 6th positional `opts` is additive and backward-compatible. Existing
// wellness callers pass 5 args — `opts` defaults to `{}` and the renderer
// behaves exactly as it did pre-G091 (clinic-header band, no sub-brand
// band, no logo, no brand-kit footer text). Travel callers (or future
// wellness multi-tenant consent flows) pass `opts.subBrand` (+ optionally
// `opts.tenant` for `subBrandConfigJson` cascade, `opts.branding` for
// per-render overrides) to opt into the brand-kit header band.
//
// Brand-kit shape consumed (mirrors the S52 sibling renderers):
//   - branding.headerColor  → top-of-page accent band (replaces the
//                             clinic-header pre-render when set).
//   - branding.thumbnailUrl → logo embedded into the band's top-right
//                             via fetchLogoBuffer (same self-mocking
//                             seam the itinerary renderer uses).
//   - opts.branding.footerText → optional small-print line ABOVE the
//                                signature block. Lets each sub-brand
//                                carry its own legal disclaimer / contact
//                                line into the rendered consent form.
async function renderConsentPdf(consent, patient, service, clinic, signatureDataUrl, opts = {}) {
  const doc = new PDFDocument({ size: "A4", margin: 50 });
  applyRupeeCapableFonts(doc); // ₹ glyph fix — built-in Helvetica drops/mangles this in diagnostic PDFs
  const bufPromise = streamToBuffer(doc);
  const linkedVisit = opts && opts.visit;

  // Travel-vertical consent: opt into the brand-kit header band when
  // opts.subBrand is supplied. Wellness path (no subBrand) is unchanged.
  const subBrand = opts && typeof opts.subBrand === "string" && opts.subBrand
    ? opts.subBrand
    : null;
  let branding = null;
  let brandSource = null;
  if (subBrand) {
    const resolved = resolveTravelHeaderBrandKit(subBrand, opts);
    branding = resolved.branding;
    brandSource = resolved.source;

    // Resolve the per-sub-brand logo BEFORE drawing (pdfkit needs the
    // buffer synchronously). Goes through module.exports.fetchLogoBuffer
    // so unit tests can vi.spyOn(...) the seam without reaching into
    // axios. Fail-soft: null buffer → render the band without a logo
    // (back-compat with pre-G091 output shape).
    const logoBuffer = branding && branding.thumbnailUrl
      ? await module.exports.fetchLogoBuffer(branding.thumbnailUrl)
      : null;

    // Brand header band — mirrors the S52 sibling renderers'
    // 60px-high top band shape so a parent flipping between a TMC
    // itinerary and a TMC consent form sees one consistent header.
    const bandColor = branding.headerColor || INVOICE_BRAND_KIT_FALLBACKS._generic.headerColor;
    doc.rect(0, 0, doc.page.width, 60).fill(bandColor);
    const subLabel = SUB_BRAND_LABEL[subBrand] || (clinic && clinic.name) || "Consent Form";
    doc.font("Helvetica-Bold").fontSize(18).fillColor("#fff")
      .text(subLabel, 50, 22, { align: "left" });

    // Brand logo into the header band's top-right when uploaded.
    if (logoBuffer) {
      try {
        const LOGO_W = 80;
        const LOGO_H = 40;
        const LOGO_X = doc.page.width - LOGO_W - 50;
        const LOGO_Y = 10;
        doc.image(logoBuffer, LOGO_X, LOGO_Y, { fit: [LOGO_W, LOGO_H] });
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn(
          `[pdfRenderer/G091] doc.image() rejected logo buffer (consent): ${err && err.message ? err.message : err}`,
        );
      }
    }
    doc.fillColor("#111");
    doc.x = doc.page.margins.left;
    doc.y = 90;
  } else {
    drawClinicHeader(doc, clinic);
  }

  const tplName = consent?.templateName || "general";
  const title = `Consent Form — ${tplName.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}`;
  doc.font("Helvetica-Bold").fontSize(14).fillColor("#111").text(title, { align: "center" });
  doc.moveDown(0.6);

  if (service?.name) {
    doc.font("Helvetica-Oblique").fontSize(10).fillColor("#555").text(`Service: ${service.name}`, { align: "center" });
    doc.moveDown(0.6);
  }
  if (linkedVisit?.visitDate) {
    doc.font("Helvetica-Oblique").fontSize(10).fillColor("#555")
      .text(`Visit: ${formatDate(linkedVisit.visitDate)}`, { align: "center" });
    doc.moveDown(0.6);
  }

  // Consent body
  doc.font("Helvetica").fontSize(11).fillColor("#222").text(getConsentBody(tplName), {
    align: "justify",
    width: 495,
  });
  doc.moveDown(1);

  // Patient declaration
  doc.font("Helvetica-Bold").fontSize(11).fillColor("#111").text("Declaration");
  doc.font("Helvetica").fontSize(10).fillColor("#222").text(
    `I, ${patient?.name || "—"}, confirm that I have read and understood the above. ` +
      `I have had the opportunity to ask questions and all my questions have been answered ` +
      `to my satisfaction. I voluntarily give my consent to proceed.`,
    { width: 495 },
  );
  doc.moveDown(1.2);

  // Signature
  const sigTop = doc.y;
  let sigPlaced = false;
  if (signatureDataUrl && typeof signatureDataUrl === "string") {
    const m = signatureDataUrl.match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/i);
    if (m) {
      try {
        const buf = Buffer.from(m[2], "base64");
        doc.image(buf, 50, sigTop, { fit: [200, 70] });
        sigPlaced = true;
      } catch (_e) {
        // fall through to line
      }
    }
  }
  if (!sigPlaced) {
    doc.moveTo(50, sigTop + 50).lineTo(250, sigTop + 50).lineWidth(0.5).strokeColor("#444").stroke();
  }
  const labelY = sigTop + 78;
  doc.font("Helvetica").fontSize(10).fillColor("#333").text("Patient Signature", 50, labelY);
  doc.text(`Name: ${patient?.name || "—"}`, 50, labelY + 14);
  doc.text(`Signed: ${formatDate(consent?.signedAt || new Date())}`, 50, labelY + 28);

  // G091 — brand-kit footer text. Sourced from opts.branding.footerText
  // (per-render override, precedence layer 1). When set AND a sub-brand
  // is active, render a small disclaimer line at the bottom margin so
  // each sub-brand can carry its own legal note (e.g. "© 2026 Travel
  // Stall Holidays — All consents acknowledged under IT Act 2000 §43A.").
  // Wellness path (no subBrand) skips this — clinic-level footers aren't
  // managed by the brand-kit resolver.
  if (subBrand && opts && opts.branding && typeof opts.branding.footerText === "string" && opts.branding.footerText.trim()) {
    const footerY = doc.page.height - doc.page.margins.bottom - 24;
    doc.font("Helvetica").fontSize(8).fillColor("#777")
      .text(
        opts.branding.footerText.trim(),
        50,
        footerY,
        { width: doc.page.width - 100, align: "center" },
      );
  }

  // G091 — observability hint: stamp the brand-kit resolution source into
  // PDF Producer metadata so on-demand inspections can tell whether the
  // PDF picked up subBrandConfigJson or fell back to the hard-coded
  // INVOICE_BRAND_KIT_FALLBACKS palette. Same pattern S34 introduced for
  // the invoice renderer.
  if (subBrand && brandSource) {
    try {
      doc.info.Producer = `pdfkit/consent brandKit=${brandSource}`;
    } catch (_e) { /* metadata write is best-effort */ }
  }

  doc.end();
  return bufPromise;
}

// ── 3. Branded Invoice PDF ─────────────────────────────────────────

async function renderBrandedInvoicePdf(invoice, contact, clinic) {
  const doc = new PDFDocument({ size: "A4", margin: 50 });
  applyRupeeCapableFonts(doc); // ₹ glyph fix — built-in Helvetica renders ₹ as "¹"
  const bufPromise = streamToBuffer(doc);

  const c = safeClinic(clinic);

  // Header block — clinic name (bold, logo placeholder) + address on left, invoice meta on right
  const headerTop = doc.y;
  doc.font("Helvetica-Bold").fontSize(20).fillColor("#111").text(c.name, 50, headerTop);
  doc.font("Helvetica").fontSize(10).fillColor("#555");
  const addr = [c.addressLine, [c.city, c.state, c.pincode].filter(Boolean).join(", ")]
    .filter(Boolean)
    .join("\n");
  if (addr) doc.text(addr, 50, doc.y);

  // Right-hand invoice meta
  doc.font("Helvetica-Bold").fontSize(18).fillColor("#111").text("INVOICE", 380, headerTop, { width: 165, align: "right" });
  doc.font("Helvetica").fontSize(10).fillColor("#333");
  doc.text(`Invoice #: ${invoice?.invoiceNum || invoice?.id || "—"}`, 380, headerTop + 26, { width: 165, align: "right" });
  doc.text(`Issued: ${formatDate(invoice?.issuedDate || new Date())}`, 380, headerTop + 40, { width: 165, align: "right" });
  doc.text(`Due: ${formatDate(invoice?.dueDate)}`, 380, headerTop + 54, { width: 165, align: "right" });
  doc.text(`Status: ${invoice?.status || "UNPAID"}`, 380, headerTop + 68, { width: 165, align: "right" });

  // Move cursor below both columns
  doc.y = Math.max(doc.y, headerTop + 90);
  doc.moveDown(0.8);
  const divY = doc.y;
  doc.moveTo(50, divY).lineTo(545, divY).lineWidth(0.7).strokeColor("#999").stroke();
  doc.moveDown(0.8);

  // Bill To
  doc.font("Helvetica-Bold").fontSize(11).fillColor("#111").text("Bill To");
  doc.font("Helvetica").fontSize(10).fillColor("#222");
  doc.text(contact?.name || "—");
  if (contact?.company) doc.text(contact.company);
  if (contact?.email) doc.text(contact.email);
  if (contact?.phone) doc.text(contact.phone);
  doc.moveDown(1);

  // Table header
  const tableTop = doc.y;
  doc.font("Helvetica-Bold").fontSize(10).fillColor("#333");
  doc.text("Description", 50, tableTop);
  doc.text("Amount", 450, tableTop, { width: 95, align: "right" });
  doc.moveTo(50, tableTop + 14).lineTo(545, tableTop + 14).lineWidth(0.5).strokeColor("#bbb").stroke();

  // Single line (flat-amount invoices)
  const lineY = tableTop + 22;
  doc.font("Helvetica").fontSize(10).fillColor("#222");
  doc.text(`Invoice ${invoice?.invoiceNum || invoice?.id || ""}`.trim(), 50, lineY, { width: 380 });
  const amount = Number(invoice?.amount) || 0;
  doc.text(formatMoney(amount), 450, lineY, { width: 95, align: "right" });

  // Totals
  const totalsY = lineY + 40;
  doc.moveTo(350, totalsY).lineTo(545, totalsY).lineWidth(0.5).strokeColor("#bbb").stroke();
  doc.font("Helvetica-Bold").fontSize(11).fillColor("#111");
  doc.text("Total", 350, totalsY + 8, { width: 95, align: "right" });
  doc.text(formatMoney(amount), 450, totalsY + 8, { width: 95, align: "right" });

  // Terms
  const termsY = totalsY + 60;
  doc.font("Helvetica-Bold").fontSize(10).fillColor("#333").text("Terms", 50, termsY);
  doc.font("Helvetica").fontSize(9).fillColor("#555").text(
    "Payment is due by the date indicated above. Please quote the invoice number on any payment or correspondence.",
    50,
    termsY + 14,
    { width: 495 },
  );

  // Footer
  const footerY = 780;
  doc.font("Helvetica").fontSize(9).fillColor("#777");
  const footerLine = [c.phone, c.email].filter(Boolean).join("  |  ");
  if (footerLine) doc.text(footerLine, 50, footerY, { width: 495, align: "center" });

  doc.end();
  return bufPromise;
}

// ── 4. Patient Summary PDF ─────────────────────────────────────────
// Full multi-page dossier: profile, case history (visits + Rx + consents
// chronologically), detailed prescriptions, treatment plans, wallet ledger,
// and memberships. One file per patient, downloadable from PatientDetail.

// Strip every customer-facing reference to the upstream Zylu POS — source
// values like "zylu-import", "[ZYLU-#nnn]" markers, "Zylu booking #N"
// strings — mirroring the same UI rule applied in PatientDetail.jsx.
function scrubZyluText(text) {
  if (!text || typeof text !== 'string') return text || '';
  let t = text.replace(/\bzylu\s+booking\s*#?\s*\d+\.?/gi, '').trim();
  t = t.replace(/\[\s*zylu-?#?\d+\s*\]/gi, '').trim();
  t = t.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return t;
}
function scrubZyluSource(v) {
  if (!v || (typeof v === 'string' && /^zylu/i.test(v.trim()))) return null;
  return v;
}

// Parse a Visit.photosBefore / photosAfter column. Schema stores them as
// `String? @db.Text` containing a JSON array of URLs; tolerate null,
// already-decoded arrays, and malformed JSON without throwing.
function parsePhotoUrls(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter((u) => typeof u === 'string' && u.length);
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((u) => typeof u === 'string' && u.length) : [];
    } catch {
      return [];
    }
  }
  return [];
}

async function renderPatientSummaryPdf({
  patient,
  tenant,
  clinic,
  wallet,
  walletTransactions,
  memberships,
  logoBuffer,
  photoBuffers,
}) {
  const doc = new PDFDocument({ size: "A4", margin: 50, bufferPages: true });
  applyRupeeCapableFonts(doc); // ₹ glyph fix — built-in Helvetica renders ₹ as "¹"
  const bufPromise = streamToBuffer(doc);
  const pageRight = doc.page.width - doc.page.margins.right;
  const leftX = 50;
  const usableW = pageRight - leftX;
  const contentBottom = doc.page.height - 56; // leave room for footer band

  // Continuation pages start below the repeated header band (header is 90px).
  const CONTENT_TOP = 102;

  // Per-page section labels — every time we advance into a new logical
  // section we update `currentSection`, and the `pageAdded` listener
  // propagates it to any auto-paginated page so the footer reads e.g.
  // "Patient Profile · Page 2 of 7". Every NEW page also repeats the branded
  // header band so a multi-page summary reads as one letterhead throughout.
  const pageSectionLabels = ["Patient Profile & Case History"];
  let currentSection = "Patient Profile & Case History";
  doc.on("pageAdded", () => {
    pageSectionLabels.push(currentSection);
    drawBrandedHeader(doc, {
      brandName,
      tagline: tenant?.tagline || (brandName.toLowerCase().includes("wellness") ? "Wellness Clinic" : null),
      clinic: c,
      logoBuffer,
      leftX,
      rightX: pageRight,
    });
    doc.y = CONTENT_TOP;
  });

  const ensureSpace = (needed) => {
    if (doc.y + needed > contentBottom) {
      doc.addPage();
      doc.y = CONTENT_TOP;
    }
  };

  // Local section title — calls the shared helper but reserves vertical
  // breathing room so consecutive sections don't visually collide.
  const sectionTitle = (text, subtitle) => {
    ensureSpace(50);
    doc.moveDown(1.0);
    drawSectionTitle(doc, text, subtitle, { x: leftX, w: usableW });
  };

  // Label-value row — two fixed columns (uppercase grey label, then the
  // value in normal weight). Used inside the Treatment Plans / Wallet /
  // Memberships sections for free-form rows the card grid can't hold.
  const KV_LABEL_W = 140;
  const kv = (label, value, opts = {}) => {
    const v = value == null || value === "" ? "—" : String(value);
    ensureSpace(18);
    const y = doc.y;
    doc.font("Helvetica-Bold").fontSize(8.5).fillColor(BRAND.textMuted)
      .text(String(label).toUpperCase(), leftX, y + 2, {
        width: opts.labelWidth || KV_LABEL_W, characterSpacing: 1, lineBreak: false,
      });
    doc.font("Helvetica").fontSize(10).fillColor(BRAND.textDark)
      .text(v, leftX + (opts.labelWidth || KV_LABEL_W), y, {
        width: usableW - (opts.labelWidth || KV_LABEL_W),
      });
    doc.y = Math.max(doc.y, y + 16);
    doc.moveDown(0.1);
  };

  const currency = wallet?.currency || patient?.currency || "INR";

  const visits = patient?.visits || [];
  const prescriptions = patient?.prescriptions || [];
  const consents = patient?.consents || [];
  const treatmentPlans = patient?.treatmentPlans || [];
  const membershipList = memberships || [];
  const transactions = walletTransactions || [];
  const hasWalletActivity = wallet && (Number(wallet.balance) !== 0 || transactions.length > 0);

  const brandName = tenant?.name || clinic?.name || "Clinic";
  const c = safeClinic(clinic);

  // ── Branded header band (logo, brand, address) ────────────────────
  drawBrandedHeader(doc, {
    brandName,
    tagline: tenant?.tagline || (brandName.toLowerCase().includes("wellness") ? "Wellness Clinic" : null),
    clinic: c,
    logoBuffer,
    leftX,
    rightX: pageRight,
  });

  // ── Document meta info-strip (PATIENT / PATIENT ID / GENERATED / DOC) ─
  const generatedAt = new Date().toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: true,
  });
  const stripBottomY = drawInfoStrip(
    doc,
    [
      { label: "Patient", value: patient?.name || "—" },
      { label: "Patient ID", value: patient?.id != null ? String(patient.id) : "—" },
      { label: "Generated", value: generatedAt },
      { label: "Document", value: "Patient Summary" },
    ],
    { x: leftX, y: 100, w: usableW },
  );
  doc.y = stripBottomY + 24;

  // ── Profile section ──────────────────────────────────────────────
  currentSection = "Patient Profile";
  sectionTitle("Patient Profile", "Overview & demographic information");

  // Profile card — soft panel with the serif name and green ID pill.
  // (Avatar circle removed: records have no photo, so we lead with the
  // name + ID rather than an empty placeholder disc.)
  ensureSpace(110);
  const profileCardY = doc.y;
  const profileCardH = 96;
  drawCardFrame(doc, {
    x: leftX, y: profileCardY, w: usableW, h: profileCardH,
    bg: BRAND.panelBg, border: BRAND.borderSoft,
  });
  const profileTextX = leftX + 28;
  const profileTextW = usableW - (profileTextX - leftX) - 18;
  doc.font(SERIF_BOLD).fontSize(24).fillColor(BRAND.tealDark)
    .text(patient?.name || "—", profileTextX, profileCardY + 22, {
      width: profileTextW, lineBreak: false, ellipsis: true,
    });
  if (patient?.id != null) {
    drawStatusPill(doc, `Patient ID · ${patient.id}`, profileTextX, profileCardY + 56, {
      kind: "success", fontSize: 8,
    });
  }
  doc.y = profileCardY + profileCardH + 18;

  // KV grid — DOB / Gender / Source / Phone / Email / Status as cards.
  const dobValue = patient?.dob ? `${formatDate(patient.dob)} (age ${computeAge(patient.dob)})` : "—";
  const sourceValue = scrubZyluSource(patient?.source) || "—";
  const gridRows = [
    { label: "Date of Birth", value: dobValue },
    { label: "Gender", value: patient?.gender || "—" },
    { label: "Source", value: sourceValue },
    { label: "Phone", value: patient?.phone || "—" },
    { label: "Email", value: patient?.email || "—" },
    { label: "Status", value: patient?.status || "Active" },
  ];
  const gridEndY = drawKvGrid(doc, gridRows, { x: leftX, y: doc.y, w: usableW, cols: 3 });
  doc.y = gridEndY + 12;

  // Optional supplementary rows that don't fit the card grid.
  if (patient?.bloodGroup) kv("Blood Group", patient.bloodGroup);
  if (patient?.address) kv("Address", patient.address);
  if (patient?.allergies) kv("Allergies", patient.allergies);
  if (patient?.medicalHistory) kv("Medical History", patient.medicalHistory);
  if (patient?.notes) kv("Notes", patient.notes);

  doc.moveDown(1.0);

  // ── Case history (chronological) ──────────────────────────────────
  const events = [
    ...visits.map((v) => ({ kind: "Visit", date: v.visitDate, data: v })),
    ...prescriptions.map((p) => ({ kind: "Prescription", date: p.createdAt, data: p })),
    ...consents.map((c) => ({ kind: "Consent", date: c.signedAt, data: c })),
  ].sort((a, b) => new Date(b.date) - new Date(a.date));

  if (events.length > 0) {
    currentSection = "Case History";
    // Reference uses a small uppercase label with a thin rule extending
    // right (not a full chapter title) — keeps the case-history list
    // visually anchored to the Patient Profile section above.
    ensureSpace(40);
    doc.moveDown(0.4);
    drawSectionLabelWithRule(doc, `Case History · ${events.length} Records`, { x: leftX, w: usableW });

    const KIND_PILL_KIND = { Visit: "info", Prescription: "success", Consent: "warning" };

    // Track the previous event's dot centre so we can draw a continuous
    // guide line that spans the real (now roomier) gap between events,
    // instead of the fixed-length stub that broke once spacing grew.
    let prevDotCenterY = null;
    const TL_LINE_X = leftX + 6;
    const TL_DOT_R = 4;
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      const isFirst = i === 0;
      const isLast = i === events.length - 1;
      ensureSpace(78);

      // Status dot colour follows the actual event status (cancelled →
      // red, completed/issued/signed → green) rather than the event kind.
      const statusForDot = e.kind === "Visit" ? (e.data.status || "completed")
        : e.kind === "Prescription" ? (parseRxInstructions(e.data.instructions).status || "issued")
        : "signed";
      const eventY = doc.y;

      // Connect the previous dot to this one — but only on the same page
      // (a page break resets eventY to the top, so prevDotCenterY would be
      // BELOW it; skip the connector in that case to avoid a stray line).
      if (prevDotCenterY != null && eventY > prevDotCenterY) {
        doc.save();
        doc.moveTo(TL_LINE_X, prevDotCenterY + TL_DOT_R)
          .lineTo(TL_LINE_X, eventY)
          .lineWidth(1).strokeColor(BRAND.border).stroke();
        doc.restore();
      }

      const tl = drawTimelineMarker(doc, {
        x: leftX, y: eventY, dotKind: statusKind(statusForDot),
        first: isFirst, last: isLast, drawConnectors: false,
      });
      prevDotCenterY = eventY + TL_DOT_R;

      // Header row: date · kind pill + service / Rx number, status pill on right.
      doc.font("Helvetica-Bold").fontSize(10).fillColor(BRAND.textDark)
        .text(formatDate(e.date), tl.contentX, eventY, { lineBreak: false });
      const datePillX = tl.contentX + doc.widthOfString(formatDate(e.date)) + 10;
      drawStatusPill(doc, e.kind, datePillX, eventY - 2, {
        kind: KIND_PILL_KIND[e.kind] || "neutral", fontSize: 7.5, padX: 6, padY: 2,
      });
      doc.y = eventY + 16;

      // Deterministic vertical layout for the record body so the title, the
      // doctor sub-line, and the Notes line each get real breathing room
      // (the title uses lineBreak:false, whose auto y-advance is unreliable,
      // so we position each line explicitly instead of via moveDown).
      const titleY = eventY + 16;     // title sits below the date row
      const bodyTop = titleY + 17;    // clear gap under the title
      const bodyW = usableW - (tl.contentX - leftX);
      if (e.kind === "Visit") {
        const v = e.data;
        doc.font("Helvetica-Bold").fontSize(11).fillColor(BRAND.tealDark)
          .text(v.service?.name || "Visit", tl.contentX, titleY, { width: bodyW - 80, ellipsis: true, lineBreak: false });
        if (v.status) {
          drawStatusPill(doc, v.status, pageRight - 70, titleY - 1, { fontSize: 7.5, padX: 6, padY: 2 });
        }
        const sub = [];
        if (v.doctor?.name) sub.push(v.doctor.name);
        if (v.amount != null) sub.push(formatMoney(v.amount, currency));
        let lineY = bodyTop;
        if (sub.length) {
          // Doctor name (+ amount) — darker than the old muted grey so it
          // reads clearly under the title.
          doc.font("Helvetica").fontSize(9).fillColor(BRAND.textBody)
            .text(sub.join("   ·   "), tl.contentX, lineY, { width: bodyW });
          lineY = doc.y + 4;
        }
        const n = scrubZyluText(v.notes);
        if (n) {
          doc.font("Helvetica").fontSize(9).fillColor(BRAND.textBody)
            .text(`Notes: ${n}`, tl.contentX, lineY, { width: bodyW });
        } else {
          doc.y = lineY;
        }
      } else if (e.kind === "Prescription") {
        const p = e.data;
        const drugs = parseDrugs(p.drugs);
        const products = parsePrescriptionProducts(p.products);
        const items = [
          ...drugs.map((d) => d.name || d.drug || "").filter(Boolean),
          ...products.map((product) => product.name ? `${product.name} (product)` : "").filter(Boolean),
        ];
        const summary = items.length ? items.join(", ") : "(no medicines or products listed)";
        doc.font("Helvetica-Bold").fontSize(11).fillColor(BRAND.tealDark)
          .text(`Rx #${p.id} — ${summary}`, tl.contentX, titleY, { width: bodyW, ellipsis: true, lineBreak: false });
        if (p.doctor?.name) {
          doc.font("Helvetica").fontSize(9).fillColor(BRAND.textBody)
            .text(`Prescribed by ${p.doctor.name}`, tl.contentX, bodyTop, { width: bodyW });
        } else {
          doc.y = bodyTop;
        }
      } else if (e.kind === "Consent") {
        const cn = e.data;
        const title = cn.templateName || "general";
        const tail = cn.service?.name ? ` — ${cn.service.name}` : "";
        doc.font("Helvetica-Bold").fontSize(11).fillColor(BRAND.tealDark)
          .text(`${title}${tail}`, tl.contentX, titleY, { width: bodyW, ellipsis: true, lineBreak: false });
        doc.font("Helvetica").fontSize(9).fillColor(BRAND.textMuted)
          .text("Consent signed", tl.contentX, bodyTop, { width: bodyW });
      }

      // Per-event bottom padding — roomier so records breathe and don't
      // read as one dense block. The continuous connector above bridges
      // whatever gap this produces.
      doc.moveDown(1.4);
    }
    doc.moveDown(0.6);
  }

  // ── Visits (detailed) — start on a fresh page ─────────────────────
  // currentSection is set BEFORE addPage so the pageAdded listener
  // captures the right section name on the new page (it fires inside
  // addPage and reads currentSection at that moment).
  if (visits.length > 0) {
    currentSection = "Visits";
    doc.addPage();
    doc.y = CONTENT_TOP;
    sectionTitle(`Visits`, `${visits.length} visit${visits.length === 1 ? "" : "s"} on record · with before / after documentation`);
    for (let i = 0; i < visits.length; i++) {
      const v = visits[i];
      const beforeUrls = parsePhotoUrls(v.photosBefore);
      const afterUrls = parsePhotoUrls(v.photosAfter);
      const hasPhotos = photoBuffers && (beforeUrls.length || afterUrls.length);

      // Pre-size the visit card so the rounded frame wraps the contents.
      // Header (44pt) + meta row (28pt) + optional notes (16pt) + photos
      // (200pt when present — bigger thumbnails per the reference).
      const noteText = scrubZyluText(v.notes);
      doc.font("Helvetica").fontSize(9);
      const noteH = noteText
        ? doc.heightOfString(`Notes · ${noteText}`, { width: usableW - 32, lineGap: 0 })
        : 0;
      const baseH = 44 + 32 + (noteText ? noteH + 8 : 0);
      const photoH = hasPhotos ? 220 : 0;
      const cardH = baseH + photoH + 14;
      ensureSpace(cardH + 14);

      // Top accent colour follows the visit status — red for cancelled,
      // teal for everything else. Matches the reference where cancelled
      // visit cards are unmistakably red-flagged.
      const visitKind = statusKind(v.status || "completed");
      const visitAccent = visitKind === "danger" ? STATUS_PILL.danger.border : BRAND.teal;
      const cardY = doc.y;
      drawCardFrame(doc, {
        x: leftX, y: cardY, w: usableW, h: cardH,
        topAccent: true, bg: "#FFFFFF", border: BRAND.border,
        accentColor: visitAccent,
      });

      // Visit number (serif voice) + date right-aligned
      doc.font(SERIF_BOLD).fontSize(16).fillColor(BRAND.tealDark)
        .text(`Visit #${v.id}`, leftX + 16, cardY + 14, { lineBreak: false });
      doc.font("Helvetica").fontSize(10).fillColor(BRAND.textMuted)
        .text(formatDate(v.visitDate), leftX + 16, cardY + 17, {
          width: usableW - 32, align: "right", lineBreak: false,
        });

      // Three-column meta row: SERVICE / DOCTOR / STATUS
      const metaY = cardY + 38;
      const metaColW = (usableW - 32) / 3;
      const metaCols = [
        { label: "Service", value: v.service?.name || "—" },
        { label: "Doctor", value: v.doctor?.name || "—" },
        { label: "Status", value: v.status || "—", isPill: true },
      ];
      metaCols.forEach((m, idx) => {
        const mx = leftX + 16 + metaColW * idx;
        doc.font("Helvetica-Bold").fontSize(7.5).fillColor(BRAND.textMuted)
          .text(m.label.toUpperCase(), mx, metaY, {
            width: metaColW - 8, characterSpacing: 1.1, lineBreak: false,
          });
        if (m.isPill && v.status) {
          drawStatusPill(doc, v.status, mx, metaY + 12, { fontSize: 8, padX: 7, padY: 2 });
        } else {
          doc.font("Helvetica-Bold").fontSize(10).fillColor(BRAND.textDark)
            .text(m.value, mx, metaY + 12, { width: metaColW - 8, lineBreak: false, ellipsis: true });
        }
      });

      // Optional 4th meta row: Amount + Payment + Notes
      let cursorY = metaY + 30;
      const extras = [];
      if (v.amount != null) extras.push(`Amount · ${formatMoney(v.amount, currency)}`);
      if (v.paymentMode) extras.push(`Payment · ${v.paymentMode}`);
      if (extras.length) {
        doc.font("Helvetica").fontSize(9).fillColor(BRAND.textMuted)
          .text(extras.join("   ·   "), leftX + 16, cursorY, {
            width: usableW - 32, lineBreak: false, ellipsis: true,
          });
        cursorY += 14;
      }
      if (noteText) {
        doc.font("Helvetica-Bold").fontSize(9).fillColor(BRAND.textMuted)
          .text("Notes · ", leftX + 16, cursorY, { continued: true })
          .font("Helvetica").fillColor(BRAND.textBody).text(noteText, { width: usableW - 64 });
        cursorY += noteH + 2;
      }

      // Before / After photo strip — green dot bullets, large hero
      // thumbnails (one per side, fills the column width). Matches the
      // reference's "Visit #977" panel layout where each side gets a
      // single big BEFORE / AFTER image rather than a strip of small ones.
      if (hasPhotos) {
        const colGap = 18;
        const colW = (usableW - 32 - colGap) / 2;
        const thumbSize = colW;     // square that fills the column width
        const thumbH = 160;          // landscape ratio close to the reference
        const MAX_PER_SIDE = 1;
        const beforeColX = leftX + 16;
        const afterColX = leftX + 16 + colW + colGap;

        const labelY = cursorY + 6;

        // Left-side: green dot bullet + "BEFORE (N)"
        doc.save();
        doc.circle(beforeColX + 3, labelY + 4, 3).fill(STATUS_PILL.success.border);
        doc.restore();
        doc.font("Helvetica-Bold").fontSize(8.5).fillColor(BRAND.textMuted)
          .text(`BEFORE (${beforeUrls.length})`, beforeColX + 12, labelY, {
            width: colW - 12, characterSpacing: 1.1, lineBreak: false,
          });

        doc.save();
        doc.circle(afterColX + 3, labelY + 4, 3).fill(STATUS_PILL.success.border);
        doc.restore();
        doc.font("Helvetica-Bold").fontSize(8.5).fillColor(BRAND.textMuted)
          .text(`AFTER (${afterUrls.length})`, afterColX + 12, labelY, {
            width: colW - 12, characterSpacing: 1.1, lineBreak: false,
          });

        const thumbY = labelY + 16;

        const drawThumbStrip = (urls, xStart) => {
          const shown = urls.slice(0, MAX_PER_SIDE);
          for (const url of shown) {
            const buf = photoBuffers.get(url);
            let rendered = false;
            if (buf) {
              try {
                doc.save();
                doc.roundedRect(xStart, thumbY, thumbSize, thumbH, 8).clip();
                doc.image(buf, xStart, thumbY, {
                  fit: [thumbSize, thumbH],
                  align: "center",
                  valign: "center",
                });
                doc.restore();
                rendered = true;
              } catch (_e) {
                doc.restore();
                rendered = false;
              }
            }
            if (!rendered) {
              doc.save();
              doc.roundedRect(xStart, thumbY, thumbSize, thumbH, 8).fill(BRAND.panelBg);
              doc.restore();
              doc.font("Helvetica").fontSize(9).fillColor(BRAND.labelMuted)
                .text("(image)", xStart, thumbY + thumbH / 2 - 5, {
                  width: thumbSize, align: "center", lineBreak: false,
                });
            }
            doc.lineWidth(0.6).strokeColor(BRAND.border)
              .roundedRect(xStart, thumbY, thumbSize, thumbH, 8).stroke();
          }
          const extras2 = urls.length - shown.length;
          if (extras2 > 0) {
            doc.font("Helvetica").fontSize(8).fillColor(BRAND.textMuted)
              .text(`+${extras2} more`, xStart, thumbY + thumbH + 4, {
                width: colW, lineBreak: false,
              });
          }
        };

        drawThumbStrip(beforeUrls, beforeColX);
        drawThumbStrip(afterUrls, afterColX);
      }

      doc.y = cardY + cardH + 12;
    }
  }

  // ── Prescriptions — flowing layout matching the reference ─────────
  // Reference (page 4) stacks Rx #96 + Rx #95 on the SAME page when there's
  // room. We start the section on a fresh page, render its header once,
  // and let subsequent Rxes flow with `ensureSpace` — a new page is only
  // added when an Rx genuinely doesn't fit the remaining vertical space.
  if (prescriptions.length > 0) {
    currentSection = "Prescriptions";
    doc.addPage();
    doc.y = CONTENT_TOP;
    sectionTitle(
      "Prescriptions",
      `${prescriptions.length} prescription${prescriptions.length === 1 ? "" : "s"} issued`,
    );
    for (let i = 0; i < prescriptions.length; i++) {
      const p = prescriptions[i];
      const parsed = withClinicalFields(parseRxInstructions(p.instructions), p);
      const status = parsed.status || "Issued";
      const drugsFromRow = parseDrugs(p.drugs);
      const drugs = drugsFromRow.length ? drugsFromRow : (parsed.importedDrugs || []);
      const products = parsePrescriptionProducts(p.products);
      const doctor = parsed.sourceDoctorName
        ? { ...(p.doctor || {}), name: parsed.sourceDoctorName }
        : (p.doctor || null);

      // Pre-estimate the Rx block height (header card + Rx mark + table +
      // 2 callouts). If it doesn't fit on the current page, force a new
      // page so the Rx block stays visually contiguous.
      const adviceH = parsed.advice
        ? measureCalloutHeight(doc, { w: usableW, heading: "Instructions", body: parsed.advice })
        : 0;
      const notesHeadingPre = parsed.notes ? "Instructions" : "Notes";
      const notesBodyPre = parsed.notes || "No clinical notes recorded.";
      const notesH = measureCalloutHeight(doc, {
        w: usableW,
        heading: notesHeadingPre,
        body: notesBodyPre,
      });
      const rowsH = 24 + drugs.length * 44 + products.length * 34 + 24 + 14;
      const blockH = 100 + 36 + rowsH + adviceH + notesH + 30;
      if (i > 0) ensureSpace(blockH);

      // Rx card — header band with Rx #, date · appt #, PRESCRIBED BY
      // row, and a green ISSUED status pill (matches the reference's
      // Rx #96 / Rx #95 layout).
      const rxCardY = doc.y;
      const rxHeaderH = 100;
      drawCardFrame(doc, {
        x: leftX, y: rxCardY, w: usableW, h: rxHeaderH,
        bg: "#FFFFFF", border: BRAND.border,
      });

      // Rx number (serif) + right-aligned issued date · appt #
      doc.font(SERIF_BOLD).fontSize(18).fillColor(BRAND.tealDark)
        .text(`Rx #${parsed.sourcePrescriptionNumber || p.id || ""}`, leftX + 18, rxCardY + 16, { lineBreak: false });
      doc.font("Helvetica").fontSize(10).fillColor(BRAND.textMuted)
        .text(
          `${formatDate(parsed.sourcePrescriptionDate || p.createdAt)}${p.visitId != null ? ` · Appt #${p.visitId}` : ""}`,
          leftX + 18, rxCardY + 20,
          { width: usableW - 36, align: "right", lineBreak: false },
        );

      // PRESCRIBED BY + STATUS row.
      doc.font("Helvetica-Bold").fontSize(7.5).fillColor(BRAND.textMuted)
        .text("PRESCRIBED BY", leftX + 18, rxCardY + 50, {
          characterSpacing: 1.3, lineBreak: false,
        });
      doc.font("Helvetica-Bold").fontSize(8).fillColor(BRAND.textMuted)
        .text("STATUS", leftX + 200, rxCardY + 50, {
          characterSpacing: 1.3, lineBreak: false,
        });
      doc.font("Helvetica-Bold").fontSize(11).fillColor(BRAND.textDark)
        .text(doctor?.name ? (doctor.name.startsWith("Dr.") ? doctor.name : `Dr. ${doctor.name}`) : "—",
          leftX + 18, rxCardY + 66, { width: 170, ellipsis: true, lineBreak: false });
      drawStatusPill(doc, status, leftX + 200, rxCardY + 66, { kind: "success" });

      // Decorative Rx mark in the lower-left of the header card (matches
      // the reference's small calligraphic Rx above the medication table).
      drawRxMark(doc, { x: leftX + 18, y: rxCardY + rxHeaderH - 4, size: 22 });

      doc.y = rxCardY + rxHeaderH + 26;

      // Clinical notes block (rendered as compact rows only when present).
      const hasClinical = parsed.chiefComplaint || parsed.diagnosis || parsed.investigations;
      if (hasClinical) {
        doc.font("Helvetica-Bold").fontSize(11).fillColor(BRAND.tealDark)
          .text("Clinical Notes", leftX, doc.y);
        doc.moveDown(0.3);
        const medRows = [
          ["Chief Complaint", parsed.chiefComplaint || "—"],
          ["Diagnosis", parsed.diagnosis || "—"],
          ["Investigations", parsed.investigations || "—"],
        ];
        for (const [k, vv] of medRows) {
          const y = doc.y;
          doc.font("Helvetica-Bold").fontSize(8.5).fillColor(BRAND.textMuted)
            .text(String(k).toUpperCase(), leftX, y + 2, {
              width: 130, characterSpacing: 1, lineBreak: false,
            });
          doc.font("Helvetica").fontSize(10).fillColor(BRAND.textBody)
            .text(String(vv), leftX + 130, y, { width: usableW - 130 });
          doc.y = Math.max(doc.y, y + 16);
        }
        doc.moveDown(0.4);
      }

      // Prescription Medications table — reference's 5-column layout:
      //   #  |  MEDICATION (with Form · Route subline)  |  DOSAGE
      //   |  FREQUENCY (rendered as a green pill)  |  DURATION
      // No "Instructions" column on the reference; per-drug instructions
      // flow into the post-table Notes block instead.
      const tableTop = doc.y;
      const cols = [
        { label: "#",          x: leftX,        w: 36 },
        { label: "Medication", x: leftX + 36,  w: 175 },
        { label: "Dosage",     x: leftX + 211, w: 95 },
        { label: "Frequency",  x: leftX + 306, w: 120 },
        { label: "Duration",   x: leftX + 426, w: usableW - 426 },
      ];
      doc.save();
      doc.rect(leftX, tableTop, usableW, 24).fill(BRAND.teal);
      doc.restore();
      doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(8.5);
      for (const col of cols) {
        doc.text(col.label.toUpperCase(), col.x + 8, tableTop + 8, {
          width: col.w - 16, characterSpacing: 1.1, lineBreak: false,
        });
      }

      let rowY = tableTop + 24;
      if (drugs.length === 0) {
        doc.save();
        doc.rect(leftX, rowY, usableW, 28).fill(BRAND.panelBg);
        doc.restore();
        doc.font("Helvetica-Oblique").fontSize(10).fillColor(BRAND.textMuted)
          .text("(no medications listed)", leftX, rowY + 9, { width: usableW, align: "center" });
        rowY += 28;
      } else {
        for (let di = 0; di < drugs.length; di++) {
          const d = drugs[di];
          const strength = formatDrugStrength(d);
          // DOSAGE: combine free-text dosage + strength on one line.
          const dosageText = [d.dosage, strength].filter(Boolean).join(" ").trim() || "—";
          // MEDICATION subline: Form · Route (e.g. "Topical · scalp").
            const subParts = [d.preparation || d.dosageForm, d.route, d.direction].filter(Boolean);
          const subText = subParts.join(" · ");
          const medName = d.name || d.drug || "—";
          const freq = d.frequency || "—";
          const duration = d.duration || "—";

          // Row height — taller when there's a Form · Route subline, tight
          // when it's a single-line medication. Matches the reference's
          // natural row density (two-line rows ≈ 44pt, one-liners ≈ 32pt).
          const medW = cols[1].w - 16;
      doc.font("Helvetica-Bold").fontSize(11);
      const medH = doc.heightOfString(medName, { width: medW, lineGap: 0 });
      const subH = subText
        ? (doc.font("Helvetica").fontSize(8.5), doc.heightOfString(subText, { width: medW, lineGap: 0 }))
        : 0;
      const contentH = 8 + medH + (subText ? 4 + subH : 0) + 8;
      const rowH = Math.max(subText ? 44 : 32, contentH);

          if (rowY + rowH > contentBottom) {
            doc.addPage();
            rowY = CONTENT_TOP;
            doc.save();
            doc.rect(leftX, rowY, usableW, 24).fill(BRAND.teal);
            doc.restore();
            doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(8.5);
            for (const col of cols) {
              doc.text(col.label.toUpperCase(), col.x + 8, rowY + 8, {
                width: col.w - 16, characterSpacing: 1.1, lineBreak: false,
              });
            }
            rowY += 24;
          }
          if (di % 2 === 1) {
            doc.save();
            doc.rect(leftX, rowY, usableW, rowH).fill(BRAND.panelBg);
            doc.restore();
          }
          // # column — small muted number, vertically centred.
          doc.font("Helvetica").fontSize(10).fillColor(BRAND.textMuted)
            .text(String(di + 1), cols[0].x + 12, rowY + rowH / 2 - 6, {
              width: cols[0].w - 16, lineBreak: false,
            });
          // MEDICATION — bold name + optional Form · Route subline.
          doc.font("Helvetica-Bold").fontSize(11).fillColor(BRAND.tealDark)
            .text(medName, cols[1].x + 8, subText ? rowY + 8 : rowY + rowH / 2 - medH / 2, {
              width: medW, ellipsis: true,
            });
          if (subText) {
            doc.font("Helvetica").fontSize(8.5).fillColor(BRAND.textMuted)
              .text(subText, cols[1].x + 8, rowY + 8 + medH + 4, {
                width: medW, ellipsis: true,
              });
          }
          // DOSAGE — regular weight, dark body.
          doc.font("Helvetica").fontSize(10).fillColor(BRAND.textBody)
            .text(dosageText, cols[2].x + 8, rowY + rowH / 2 - 6, {
              width: cols[2].w - 16, ellipsis: true, lineBreak: false,
            });
          // FREQUENCY — green pill, vertically centred.
          drawStatusPill(doc, freq, cols[3].x + 8, rowY + rowH / 2 - 8, {
            kind: "success", fontSize: 8, padX: 8, padY: 3,
          });
          // DURATION — regular weight.
          doc.font("Helvetica").fontSize(10).fillColor(BRAND.textBody)
            .text(duration, cols[4].x + 8, rowY + rowH / 2 - 6, {
              width: cols[4].w - 16, ellipsis: true, lineBreak: false,
            });
          doc.moveTo(leftX, rowY + rowH).lineTo(pageRight, rowY + rowH)
            .lineWidth(0.3).strokeColor(BRAND.borderSoft).stroke();
          rowY += rowH;
        }
      }
      doc.lineWidth(0.5).strokeColor(BRAND.border)
        .rect(leftX, tableTop, usableW, rowY - tableTop).stroke();
      doc.x = leftX;
      doc.y = rowY + 14;

      if (products.length > 0) {
        ensureSpace(36);
        drawSectionLabelWithRule(doc, `PRODUCTS · ${products.length} RECOMMENDED`, { x: leftX, w: usableW });
        doc.y += 14;
        for (let pi = 0; pi < products.length; pi++) {
          const product = products[pi];
          const lineH = product.instructions || product.volume || product.unit ? 34 : 24;
          ensureSpace(lineH + 2);
          const productRowY = doc.y;
          if (pi % 2 === 1) {
            doc.save();
            doc.rect(leftX, productRowY, usableW, lineH).fill(BRAND.panelBg);
            doc.restore();
          }
          const productName = String(product.name || "Product");
          const productDetails = [
            [product.volume, product.unit].filter(Boolean).join(" "),
            product.instructions,
          ].filter(Boolean).join(" · ");
          doc.font("Helvetica-Bold").fontSize(9.5).fillColor(BRAND.textDark)
            .text(productName, leftX + 8, productRowY + 5, { width: usableW - 100, ellipsis: true, lineBreak: false });
          doc.font("Helvetica").fontSize(9).fillColor(BRAND.textBody)
            .text(`Qty ${product.quantity || 1}`, pageRight - 82, productRowY + 5, { width: 74, align: "right", lineBreak: false });
          if (productDetails) {
            doc.font("Helvetica").fontSize(8).fillColor(BRAND.textMuted)
              .text(productDetails, leftX + 8, productRowY + 19, { width: usableW - 16, ellipsis: true, lineBreak: false });
          }
          doc.moveTo(leftX, productRowY + lineH).lineTo(pageRight, productRowY + lineH)
            .lineWidth(0.3).strokeColor(BRAND.borderSoft).stroke();
          doc.y = productRowY + lineH;
        }
        doc.y += 8;
      }

      // Post-procedure care advice — amber callout (matches the reference's
      // "Post-Procedure Care" callout under Rx #96).
      if (parsed.advice) {
        drawCalloutBox(doc, {
          x: leftX, y: doc.y, w: usableW,
          heading: "Post-Procedure Care",
          body: parsed.advice,
          kind: "warning",
        });
        doc.moveDown(0.8);
      }
      doc.x = leftX;
      // Notes block — same amber callout shape as Post-Procedure Care so
      // the two read as a coherent pair. The reference's Rx #95 panel uses
      // a cream/amber "Notes:" box with the "No clinical notes recorded."
      // fallback when clinical notes are absent. The pinned string stays
      // verbatim for the vitest contract.
      drawCalloutBox(doc, {
        x: leftX, y: doc.y, w: usableW,
        heading: "Notes",
        body: parsed.notes || "No clinical notes recorded.",
        kind: "warning",
      });
      doc.moveDown(0.8);
    }
  }

  // ── Treatment plans (dark-teal hero cards) ────────────────────────
  // Reference uses a deep-teal card with cream/white text + a serif
  // amount on the right. The left accent stripe is brighter teal so the
  // cards read as a hierarchy of brand layers (header band > plan cards
  // > body content).
  if (treatmentPlans.length > 0) {
    // New page so the financial summary opens cleanly. currentSection set
    // BEFORE addPage so the new page's footer carries the right label.
    currentSection = "Treatment Plans & Wallet";
    doc.addPage();
    doc.y = CONTENT_TOP;
    sectionTitle("Treatment Plans & Wallet", "Financial summary");

    drawSectionLabelWithRule(doc, `Treatment Plans · ${treatmentPlans.length}`, { x: leftX, w: usableW });
    doc.moveDown(0.2);

    for (let i = 0; i < treatmentPlans.length; i++) {
      const t = treatmentPlans[i];
      const rowH = 72;
      ensureSpace(rowH + 12);
      const ry = doc.y;

      // Dark-teal hero card with a brighter teal left accent.
      doc.save();
      doc.roundedRect(leftX, ry, usableW, rowH, 6).fill(BRAND.tealDeep);
      doc.roundedRect(leftX, ry, 4, rowH, 2).fill(BRAND.teal);
      doc.restore();

      // Plan title (serif voice, cream/white)
      doc.font(SERIF_BOLD).fontSize(14).fillColor("#FFFFFF")
        .text(`Plan #${t.id} · ${t.service?.name || "—"}`, leftX + 22, ry + 16, {
          width: usableW - 240, ellipsis: true, lineBreak: false,
        });
      if (t.status) {
        drawStatusPill(doc, t.status, leftX + 22, ry + 42, {
          kind: "success", fontSize: 8, padX: 8,
        });
      }

      // Right-aligned amount (serif, cream/white) — matches the reference's
      // "₹ 1,25,000.00" treatment plan amount style.
      if (t.totalPrice != null) {
        doc.font(SERIF_BOLD).fontSize(20).fillColor("#FAF6F0")
          .text(formatMoney(t.totalPrice, currency), leftX, ry + 24, {
            width: usableW - 22, align: "right", lineBreak: false,
          });
      }

      // Sessions / notes — small cream subtitle inline after the status pill.
      const subBits = [];
      if (t.sessionsTotal != null || t.sessionsCompleted != null) {
        subBits.push(`Sessions ${t.sessionsCompleted ?? 0} / ${t.sessionsTotal ?? "—"}`);
      }
      if (t.notes) subBits.push(scrubZyluText(t.notes));
      if (subBits.length) {
        doc.font("Helvetica").fontSize(9).fillColor("#CFE3DE")
          .text(subBits.join("   ·   "), leftX + 22 + 84, ry + 46, {
            width: usableW - 280, lineBreak: false, ellipsis: true,
          });
      }
      doc.y = ry + rowH + 10;
    }
    doc.moveDown(0.6);
  }

  // ── Wallet ────────────────────────────────────────────────────────
  if (hasWalletActivity) {
    if (treatmentPlans.length === 0) {
      currentSection = "Wallet";
      doc.addPage();
      doc.y = CONTENT_TOP;
      sectionTitle("Wallet", "Financial summary");
    }
    drawSectionLabelWithRule(doc, "Wallet", { x: leftX, w: usableW });
    doc.moveDown(0.2);

    const walletCardH = 86;
    ensureSpace(walletCardH + 12);
    const wy = doc.y;
    // Deep-teal hero card matching the treatment-plan cards above —
    // cream/white label + serif balance + credit-card glyph on the right.
    doc.save();
    doc.roundedRect(leftX, wy, usableW, walletCardH, 6).fill(BRAND.tealDeep);
    doc.restore();
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#CFE3DE")
      .text("CURRENT BALANCE", leftX + 22, wy + 18, {
        characterSpacing: 1.5, lineBreak: false,
      });
    doc.font(SERIF_BOLD).fontSize(28).fillColor("#FAF6F0")
      .text(formatMoney(wallet.balance, currency), leftX + 22, wy + 34, { lineBreak: false });
    doc.font("Helvetica").fontSize(9).fillColor("#CFE3DE")
      .text(`Currency · ${currency}`, leftX + 22, wy + 68, { lineBreak: false });

    // Credit-card glyph on the right — cream rectangle with a magnetic
    // stripe + accent strip beneath, matches the reference's wallet card.
    const glyphX = pageRight - 80;
    const glyphY = wy + 26;
    doc.save();
    doc.roundedRect(glyphX, glyphY, 56, 34, 5).fillAndStroke("#FAF6F0", BRAND.gold);
    doc.rect(glyphX + 4, glyphY + 22, 14, 3).fill(BRAND.tealDeep);
    doc.rect(glyphX + 32, glyphY + 22, 20, 3).fill(BRAND.gold);
    doc.restore();
    doc.y = wy + walletCardH + 14;

    if (transactions.length > 0) {
      drawSectionLabelWithRule(doc, `Recent Transactions · ${transactions.length}`, { x: leftX, w: usableW });
      doc.moveDown(0.2);
      const tableTop = doc.y;
      const cols = [
        { label: "Date", x: leftX, w: 90 },
        { label: "Type", x: leftX + 90, w: 110 },
        { label: "Amount", x: leftX + 200, w: 90 },
        { label: "Reason", x: leftX + 290, w: usableW - 290 },
      ];
      doc.save();
      doc.rect(leftX, tableTop, usableW, 22).fill(BRAND.teal);
      doc.restore();
      doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(8.5);
      for (const cc of cols) doc.text(cc.label, cc.x + 4, tableTop + 7, { width: cc.w - 8, lineBreak: false });
      let rowY = tableTop + 22;
      for (let ti = 0; ti < transactions.length; ti++) {
        const tx = transactions[ti];
        const cells = [
          formatDate(tx.createdAt),
          String(tx.type || "").replace(/_/g, " "),
          `${tx.amount >= 0 ? "+" : ""}${formatMoney(tx.amount, currency)}`,
          tx.reason || "—",
        ];
        const heights = cells.map((val, idx) => doc.heightOfString(String(val), { width: cols[idx].w - 8 }));
        const rowH = Math.max(18, ...heights) + 6;
        if (rowY + rowH > contentBottom) {
          doc.addPage();
          rowY = CONTENT_TOP;
        }
        if (ti % 2 === 1) {
          doc.save();
          doc.rect(leftX, rowY, usableW, rowH).fill(BRAND.panelBg);
          doc.restore();
        }
        const amtKind = (Number(tx.amount) || 0) >= 0 ? "success" : "danger";
        doc.font("Helvetica").fontSize(9).fillColor(BRAND.textBody);
        cells.forEach((val, idx) => {
          // Color the amount column with semantic intent.
          if (idx === 2) {
            doc.fillColor(STATUS_PILL[amtKind].border)
              .font("Helvetica-Bold")
              .text(String(val), cols[idx].x + 4, rowY + 5, { width: cols[idx].w - 8 });
            doc.font("Helvetica").fillColor(BRAND.textBody);
          } else {
            doc.text(String(val), cols[idx].x + 4, rowY + 5, { width: cols[idx].w - 8 });
          }
        });
        doc.moveTo(leftX, rowY + rowH).lineTo(pageRight, rowY + rowH)
          .lineWidth(0.3).strokeColor(BRAND.borderSoft).stroke();
        rowY += rowH;
      }
      doc.lineWidth(0.5).strokeColor(BRAND.border)
        .rect(leftX, tableTop, usableW, rowY - tableTop).stroke();
      doc.y = rowY + 12;
    }
  }

  // ── Memberships ───────────────────────────────────────────────────
  if (membershipList.length > 0) {
    // currentSection set BEFORE the ensureSpace check that may trigger
    // addPage, so the new page (if any) gets the right footer label.
    currentSection = "Memberships";
    ensureSpace(80);
    sectionTitle("Memberships", `${membershipList.length} membership${membershipList.length === 1 ? "" : "s"}`);
    for (let i = 0; i < membershipList.length; i++) {
      const m = membershipList[i];
      const rowH = 70;
      ensureSpace(rowH + 10);
      const ry = doc.y;
      drawCardFrame(doc, { x: leftX, y: ry, w: usableW, h: rowH, leftAccent: true });

      doc.font("Helvetica-Bold").fontSize(13).fillColor(BRAND.tealDark)
        .text(m.plan?.name || "Plan", leftX + 18, ry + 12, {
          width: usableW - 200, ellipsis: true, lineBreak: false,
        });
      doc.font("Helvetica").fontSize(9).fillColor(BRAND.textMuted)
        .text(`Membership #${m.id}`, leftX + 18, ry + 30, { lineBreak: false });

      const mBits = [];
      if (m.startDate) mBits.push(`Start · ${formatDate(m.startDate)}`);
      if (m.endDate) mBits.push(`End · ${formatDate(m.endDate)}`);
      doc.font("Helvetica").fontSize(9).fillColor(BRAND.textMuted)
        .text(mBits.join("   ·   "), leftX + 18, ry + 46, {
          width: usableW - 200, ellipsis: true, lineBreak: false,
        });

      if (m.status) drawStatusPill(doc, m.status, pageRight - 80, ry + 14);
      if (m.plan?.price != null) {
        doc.font("Helvetica-Bold").fontSize(14).fillColor(BRAND.tealDark)
          .text(formatMoney(m.plan.price, m.plan.currency || currency), leftX, ry + 38, {
            width: usableW - 16, align: "right", lineBreak: false,
          });
      }
      doc.y = ry + rowH + 8;
    }
  }

  // ── Branded footer pass (page numbers + section label) ────────────
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    drawBrandedFooter(doc, {
      brandName,
      sectionLabel: pageSectionLabels[i] || "Patient Summary",
      pageIndex: i,
      pageCount: range.count,
      leftX,
      rightX: pageRight,
    });
  }

  doc.end();
  return bufPromise;
}

// ── POS receipt PDF (D17 Arc 1 slice 6) ────────────────────────────
//
// Pure helper: caller fetches tenant-scoped sale/lines/payments/patient/
// tenant rows via prisma and passes plain objects in — we turn them into
// PDF bytes ready for res.send() or disk write. Layout per PRD §3.7 +
// §6.4; mirrors renderBrandedInvoicePdf primitives (A4, 50pt margin).
//
// NOTE: this helper was lost when PR #916 merged a stale rewrite of
// pdfRenderer.js (slice 6 had landed via commit 4ee88c47 prior). Restored
// here against the original spec so backend/test/services/pdfRenderer-
// pos-receipt.test.js can pin the contract again.

function generatePosReceiptPdf(opts) {
  const {
    sale = {},
    lines = [],
    payments = [],
    patient = null,
    tenant = null,
  } = opts || {};

  const currency = sale.currency || "INR";
  function fmt(n) {
    const v = Number(n) || 0;
    if (currency === "INR") return `₹${v.toFixed(2)}`;
    if (currency === "USD") return `$${v.toFixed(2)}`;
    if (currency === "GBP") return `£${v.toFixed(2)}`;
    return `${currency} ${v.toFixed(2)}`;
  }

  const doc = new PDFDocument({ size: "A4", margin: 50 });
  applyRupeeCapableFonts(doc); // ₹ glyph fix — built-in Helvetica renders ₹ as "¹"
  const bufPromise = streamToBuffer(doc);

  // ── Top header: tenant name + address + invoice meta ──────────────
  const tenantName = (tenant && tenant.name) || "Clinic";
  const addrParts = tenant
    ? [
        tenant.addressLine,
        [tenant.city, tenant.state, tenant.pincode].filter(Boolean).join(", "),
      ].filter(Boolean)
    : [];
  const tenantContact = tenant
    ? [tenant.phone, tenant.email].filter(Boolean).join("  |  ")
    : "";

  doc.font("Helvetica-Bold").fontSize(16).fillColor("#111").text(tenantName, 50, 50);
  doc.font("Helvetica").fontSize(10).fillColor("#555");
  if (addrParts.length > 0) doc.text(addrParts.join("\n"), 50, doc.y);
  if (tenantContact) doc.text(tenantContact, 50, doc.y);

  // Right-column: invoice number + completedAt
  const invoiceNumber = `INV-${sale.id != null ? sale.id : "?"}`;
  doc.font("Helvetica-Bold").fontSize(14).fillColor("#111")
    .text("RECEIPT", 380, 50, { width: 165, align: "right" });
  doc.font("Helvetica").fontSize(10).fillColor("#333");
  doc.text(invoiceNumber, 380, 70, { width: 165, align: "right" });
  doc.text(formatDate(sale.completedAt || new Date()), 380, 84, {
    width: 165,
    align: "right",
  });

  // Advance below both columns
  doc.y = Math.max(doc.y, 110);
  doc.moveDown(0.6);
  const divY = doc.y;
  doc.moveTo(50, divY).lineTo(545, divY).lineWidth(0.7).strokeColor("#999").stroke();
  doc.moveDown(0.8);
  doc.fillColor("#111");

  // ── Patient block ─────────────────────────────────────────────────
  if (patient) {
    doc.font("Helvetica-Bold").fontSize(11).fillColor("#111").text("Customer", 50, doc.y);
    doc.font("Helvetica").fontSize(10).fillColor("#222");
    if (patient.name) doc.text(patient.name, 50, doc.y);
    if (patient.phone) doc.text(patient.phone, 50, doc.y);
    doc.moveDown(0.6);
  }

  // ── Line items table ──────────────────────────────────────────────
  const tableTop = doc.y;
  const colX = { desc: 50, qty: 300, unit: 370, total: 460 };
  doc.font("Helvetica-Bold").fontSize(10).fillColor("#333");
  doc.text("Description", colX.desc, tableTop);
  doc.text("Qty", colX.qty, tableTop, { width: 50, align: "right" });
  doc.text("Unit Price", colX.unit, tableTop, { width: 80, align: "right" });
  doc.text("Line Total", colX.total, tableTop, { width: 85, align: "right" });
  doc.moveTo(50, tableTop + 14)
    .lineTo(545, tableTop + 14)
    .lineWidth(0.5)
    .strokeColor("#bbb")
    .stroke();

  let rowY = tableTop + 22;
  doc.font("Helvetica").fontSize(10).fillColor("#222");
  if (!Array.isArray(lines) || lines.length === 0) {
    doc.fillColor("#777").text("(No line items.)", colX.desc, rowY, { width: 480 });
    rowY += 18;
  } else {
    for (const ln of lines) {
      if (rowY > 700) {
        doc.addPage();
        rowY = 60;
      }
      const qty = Number(ln.qty) || 0;
      const unit = Number(ln.unitPrice) || 0;
      const total = ln.lineTotal != null ? Number(ln.lineTotal) : qty * unit;
      doc.fillColor("#222");
      doc.text(String(ln.description || "—"), colX.desc, rowY, { width: 240 });
      doc.text(String(qty), colX.qty, rowY, { width: 50, align: "right" });
      doc.text(fmt(unit), colX.unit, rowY, { width: 80, align: "right" });
      doc.text(fmt(total), colX.total, rowY, { width: 85, align: "right" });
      rowY += 20;
    }
  }
  doc.y = rowY + 4;

  // ── Totals block (right-aligned) ──────────────────────────────────
  const subtotal = Number(sale.subtotal) || 0;
  const discount = Number(sale.discount) || 0;
  const tax = Number(sale.tax) || 0;
  const grandTotal =
    sale.grandTotal != null
      ? Number(sale.grandTotal)
      : subtotal - discount + tax;

  doc.moveDown(0.5);
  const totalsY = doc.y;
  doc.moveTo(350, totalsY).lineTo(545, totalsY).lineWidth(0.5).strokeColor("#bbb").stroke();
  let ty = totalsY + 8;
  doc.font("Helvetica").fontSize(10).fillColor("#333");
  doc.text("Subtotal", 350, ty, { width: 95, align: "right" });
  doc.text(fmt(subtotal), 450, ty, { width: 95, align: "right" });
  ty += 16;

  // Discount + Tax rows only render when non-zero (PRD §6.4: hide-or-zero
  // is acceptable; we hide to keep the receipt visually tight).
  if (discount > 0) {
    doc.text("Discount", 350, ty, { width: 95, align: "right" });
    doc.text(`-${fmt(discount)}`, 450, ty, { width: 95, align: "right" });
    ty += 16;
  }
  if (tax > 0) {
    doc.text("Tax", 350, ty, { width: 95, align: "right" });
    doc.text(fmt(tax), 450, ty, { width: 95, align: "right" });
    ty += 16;
  }

  // Grand-total line (bold)
  doc.moveTo(350, ty).lineTo(545, ty).lineWidth(0.5).strokeColor("#bbb").stroke();
  ty += 6;
  doc.font("Helvetica-Bold").fontSize(11).fillColor("#111");
  doc.text("Grand Total", 350, ty, { width: 95, align: "right" });
  doc.text(fmt(grandTotal), 450, ty, { width: 95, align: "right" });
  ty += 22;

  doc.y = ty + 8;

  // ── Payments section (split-tender shows every row) ───────────────
  doc.font("Helvetica-Bold").fontSize(11).fillColor("#111").text("Payments", 50, doc.y);
  doc.font("Helvetica").fontSize(10).fillColor("#222");
  if (!Array.isArray(payments) || payments.length === 0) {
    doc.fillColor("#777").text("(No payments recorded.)", 50, doc.y, { width: 480 });
  } else {
    for (const p of payments) {
      const method = String(p.method || "—");
      const amount = Number(p.amount) || 0;
      doc.fillColor("#222").text(`${method} ... ${fmt(amount)}`, 50, doc.y);
    }
  }
  doc.moveDown(1.2);

  // ── Footer: thank-you + powered-by ────────────────────────────────
  const footerY = doc.page.height - doc.page.margins.bottom - 36;
  doc.moveTo(50, footerY).lineTo(doc.page.width - 50, footerY).lineWidth(0.4).strokeColor("#bbb").stroke();
  doc.font("Helvetica").fontSize(10).fillColor("#333").text(
    "Thank you for your visit",
    50,
    footerY + 8,
    { width: doc.page.width - 100, align: "center" },
  );
  doc.font("Helvetica-Oblique").fontSize(8).fillColor("#888").text(
    "Powered by Globussoft CRM",
    50,
    footerY + 22,
    { width: doc.page.width - 100, align: "center" },
  );

  doc.end();
  return bufPromise;
}

// ── Travel CRM — diagnostic report ──────────────────────────────────
//
// PRD §4.2: "Auto-generated branded PDF report — sub-brand logo/colors/
// fonts; sent by WhatsApp + email immediately on completion."

const SUB_BRAND_LABEL = {
  tmc: "TMC — School Trips",
  rfu: "RFU — Umrah Readiness",
  travelstall: "Travel Stall — Family Travel",
  visasure: "Visa Sure — Visa Readiness",
};
const SUB_BRAND_ACCENT = {
  tmc: "#0B4F6C",
  rfu: "#2F7A4D",
  travelstall: "#122647",
  visasure: "#7A2F5C",
};

// ---------------------------------------------------------------------------
// Brand-kit-aware invoice PDF defaults — S34 (TRAVEL_BIG_SCOPE_BACKLOG.md,
// PRD_TRAVEL_BILLING.md "Per-sub-brand PDF invoice templates").
//
// Same shape as the S13 itinerary-template selector
// (backend/routes/travel_itinerary_templates.js, commit 1541a063) — same key
// set, same fallback hex values per sub-brand, same precedence chain. The
// FALLBACKS constant is replicated VERBATIM from S13 to keep cross-doc
// consistency between itinerary templates + invoice PDFs (an admin who
// configures a sub-brand block once gets matching colors across both surfaces).
//
// On PDF render, when the caller doesn't override branding, we read
// `tenant.subBrandConfigJson` (legacy admin-curated per-sub-brand kit) and
// resolve deterministic defaults for the invoice's `subBrand` (or top-level /
// generic fall-through).
//
// Q22 (Yasin brand pack) is the content-blocker for the actual logo asset URLs
// + final-approved hex codes; until then `subBrandConfigJson` is typically
// empty/null in production, so this slice falls back to a hard-coded
// sensible-default palette per sub-brand. When the brand pack lands, an ADMIN
// PATCH of the tenant's subBrandConfigJson (single update) cascades into every
// future invoice + itinerary render — no per-route edit needed.
//
// JSON shape consumed (one of):
//   { tmc:        { thumbnailUrl?, primaryColor?, accentColor?,
//                   headerColor?, fontFamily? },
//     rfu:        { ... }, travelstall: { ... }, visasure: { ... },
//     // optional top-level fallback used when invoice has no subBrand
//     thumbnailUrl?, primaryColor?, accentColor?, headerColor?, fontFamily?
//   }
//
// Output (consumed by renderTravelInvoicePdf):
//   - branding.headerColor   ← cfg.headerColor   (top-band fill)
//   - branding.primaryColor  ← cfg.primaryColor  (totals + section accents)
//   - branding.accentColor   ← cfg.accentColor   (divider rules, secondary)
//   - branding.fontFamily    ← cfg.fontFamily    (reserved — pdfkit is
//                                                 limited to Helvetica /
//                                                 Times / Courier built-ins,
//                                                 so this field is recorded
//                                                 for forward-compat once
//                                                 we wire a custom font
//                                                 loader; today it's a
//                                                 metadata-only field).
//   - branding.thumbnailUrl  ← cfg.thumbnailUrl  (logo for top-band; null
//                                                 fallback means "skip logo
//                                                 image" — operator hasn't
//                                                 uploaded one yet).
//   - branding._source       ← "subBrandConfig" | "fallback"
//
// Caller precedence (highest first):
//   1. Explicit per-render override (opts.branding.*)
//   2. Per-sub-brand block in subBrandConfigJson[subBrand]
//   3. Top-level block in subBrandConfigJson
//   4. Hard-coded fallback per sub-brand (INVOICE_BRAND_KIT_FALLBACKS below)
//
// Backward compat: wellness invoices (renderBrandedInvoicePdf) don't have
// a `subBrand` and don't pass through this selector at all — that path is
// unchanged. Travel invoices without a subBrand (defensive — TravelInvoice's
// schema requires subBrand so this is a paranoid fallback) drop to _generic.
const INVOICE_BRAND_KIT_FIELDS = [
  "thumbnailUrl",
  "primaryColor",
  "accentColor",
  "headerColor",
  "fontFamily",
];

// Per-sub-brand fallback defaults — replicated VERBATIM from S13's
// BRAND_KIT_FALLBACKS (backend/routes/travel_itinerary_templates.js:123-129).
// Colors are WCAG-AA on white; Inter is the same family Marketing Flyer Studio
// + main app use. thumbnailUrl=null because Q22 hasn't landed (operator
// uploads on save).
const INVOICE_BRAND_KIT_FALLBACKS = {
  tmc:         { thumbnailUrl: null, primaryColor: "#1F4E79", accentColor: "#F2B544", headerColor: "#1F4E79", fontFamily: "Inter, sans-serif" },
  rfu:         { thumbnailUrl: null, primaryColor: "#0B5345", accentColor: "#D4AC0D", headerColor: "#0B5345", fontFamily: "Inter, sans-serif" },
  travelstall: { thumbnailUrl: null, primaryColor: "#C0392B", accentColor: "#F39C12", headerColor: "#922B21", fontFamily: "Inter, sans-serif" },
  visasure:    { thumbnailUrl: null, primaryColor: "#283747", accentColor: "#5DADE2", headerColor: "#283747", fontFamily: "Inter, sans-serif" },
  _generic:    { thumbnailUrl: null, primaryColor: "#1F4E79", accentColor: "#F2B544", headerColor: "#1F4E79", fontFamily: "Inter, sans-serif" },
};

function parseInvoiceSubBrandConfig(jsonString) {
  if (!jsonString || typeof jsonString !== "string") return {};
  try {
    const obj = JSON.parse(jsonString);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
    return obj;
  } catch (_e) {
    // Malformed JSON → return empty so we fall through to hard-coded
    // fallback. Don't throw — a bad admin-saved blob shouldn't kill an
    // invoice download.
    return {};
  }
}

// S52 — alias for the parser so the generic name (`parseTravelSubBrandConfig`)
// is available to sibling travel PDF helpers (itinerary / quote / diagnostic /
// tmc-readiness / travelstall-personalised) that now consume the same selector.
// `parseInvoiceSubBrandConfig` is kept as the S34 export name for back-compat
// with the existing brand-kit test suite + the invoice renderer.
const parseTravelSubBrandConfig = parseInvoiceSubBrandConfig;

// Pick brand-kit fields for a given sub-brand from the parsed config blob.
// Sub-brand block first, then top-level fallback, then hard-coded
// per-sub-brand defaults. Returns { fields: {...}, source: "..." } where
// source ∈ {"subBrandConfig" | "fallback"} for downstream callers + tests
// that want to assert the resolution path.
function resolveInvoiceBrandKit(cfg, subBrand) {
  const out = {};
  let usedConfig = false;
  const subBlock = subBrand && cfg && typeof cfg[subBrand] === "object" && !Array.isArray(cfg[subBrand])
    ? cfg[subBrand]
    : null;

  for (const f of INVOICE_BRAND_KIT_FIELDS) {
    if (subBlock && subBlock[f] !== undefined && subBlock[f] !== null && subBlock[f] !== "") {
      out[f] = subBlock[f];
      usedConfig = true;
    } else if (cfg && cfg[f] !== undefined && cfg[f] !== null && cfg[f] !== "") {
      out[f] = cfg[f];
      usedConfig = true;
    }
  }

  // Backfill missing fields from the hard-coded fallback so the returned
  // object is always shape-complete. Source remains "subBrandConfig" if at
  // least one field came from config; "fallback" only when ZERO fields came
  // from config.
  const fallbackKey = subBrand && INVOICE_BRAND_KIT_FALLBACKS[subBrand] ? subBrand : "_generic";
  const fallback = INVOICE_BRAND_KIT_FALLBACKS[fallbackKey];
  for (const f of INVOICE_BRAND_KIT_FIELDS) {
    if (out[f] === undefined) out[f] = fallback[f];
  }

  return { fields: out, source: usedConfig ? "subBrandConfig" : "fallback" };
}

// S52 — alias the resolver under the generic name (`resolveTravelBrandKit`)
// so sibling travel PDF helpers don't carry an "Invoice" suffix when reading
// it. Same body, same shape, same precedence chain. Keeping the original
// `resolveInvoiceBrandKit` name as an alias retains the S34 test surface +
// the invoice renderer's call-site verbatim.
const resolveTravelBrandKit = resolveInvoiceBrandKit;

// S52 — shared brand-kit resolution helper for the 5 sibling travel PDF
// helpers (itinerary / quote / diagnostic / tmc-readiness / travelstall-
// personalised). Each renderer threads `opts.tenant` + `opts.branding` and
// calls this once at top-of-body to resolve the effective brand kit.
//
// Precedence (matches S34 for invoice PDFs):
//   1. opts.branding override fields (per-render explicit, layer 1)
//   2. tenant.subBrandConfigJson[subBrand] (per-sub-brand config, layer 2)
//   3. tenant.subBrandConfigJson top-level keys (top-level fallback, layer 3)
//   4. INVOICE_BRAND_KIT_FALLBACKS[subBrand] (hard-coded, layer 4)
//
// Returns { branding, source } where:
//   - branding has every BRAND_KIT_FIELD shape-complete (headerColor,
//     primaryColor, accentColor, thumbnailUrl, fontFamily).
//   - source ∈ {"subBrandConfig", "fallback"} for observability (the invoice
//     renderer stamps it into PDF Producer metadata; the sibling renderers
//     don't currently surface it but the same field is available).
//
// Sibling helpers used to read `accent = SUB_BRAND_ACCENT[sub] || "#111111"`.
// After S52, the call site reads `branding.headerColor` from this helper,
// which sources from tenant.subBrandConfigJson when available and falls back
// to INVOICE_BRAND_KIT_FALLBACKS otherwise. The SUB_BRAND_ACCENT constant is
// retained for any non-travel call sites (none today, but leaving it in case
// a future deletion would surface an unexpected consumer).
function resolveTravelHeaderBrandKit(subBrand, opts = {}) {
  const tenant = opts && opts.tenant;
  const cfg = parseTravelSubBrandConfig(tenant && tenant.subBrandConfigJson);
  const { fields, source } = resolveTravelBrandKit(cfg, subBrand);
  const callerBranding = (opts && opts.branding && typeof opts.branding === "object")
    ? opts.branding
    : {};
  const branding = { ...fields, ...callerBranding };
  return { branding, source };
}
// ---------------------------------------------------------------------------

function resolveAnswerLabel(question, rawAnswer) {
  if (rawAnswer == null) return "—";
  if (Array.isArray(question?.options) && question.options.length > 0) {
    const lookup = (val) => {
      const opt = question.options.find((o) => o && o.value === val);
      return opt ? (opt.label || opt.value) : String(val);
    };
    if (Array.isArray(rawAnswer)) return rawAnswer.map(lookup).join(", ");
    return lookup(rawAnswer);
  }
  if (Array.isArray(rawAnswer)) return rawAnswer.join(", ");
  return String(rawAnswer);
}

// ── Travel CRM — dynamic viewer-identity watermark (PRD §4.7, gap A3) ──
//
// applyViewerWatermark(doc, { viewerName, viewerEmail, timestamp })
//
// Draws a light diagonal repeating "<name> · <email> · <ISO timestamp>"
// text watermark across the CURRENT page so a leaked/forwarded travel
// document identifies who pulled it and when. Distinct from the wellness
// design-system watermark (a static brand mark) — this one is per-viewer
// and only applied when a renderer is called with `opts.viewerWatermark`
// (default OFF, so existing callers + pinned vitest output are
// byte-stable).
//
// Drawn FIRST on each page so real content paints over it — at 0.08 fill
// opacity the body text stays fully readable. Cursor (doc.x/doc.y) and
// graphics state are restored afterwards so the watermark never disturbs
// the calling renderer's layout flow. Exported for unit tests + reused
// via the module.exports self-mocking seam (same pattern as
// fetchLogoBuffer) so vitest can spy on application.
function applyViewerWatermark(doc, viewer = {}) {
  // Re-entrancy guard: this helper is wired to the document's pageAdded
  // hook, and doc.text() can itself trigger pdfkit auto-pagination.
  // Auto-paging is suppressed below (maxY shadow) but belt-and-braces:
  // never let a nested pageAdded re-enter the draw loop.
  if (doc._viewerWatermarkActive) return;

  const name = viewer.viewerName != null ? String(viewer.viewerName).trim() : "";
  const email = viewer.viewerEmail != null ? String(viewer.viewerEmail).trim() : "";
  const ts = viewer.timestamp != null && String(viewer.timestamp).trim() !== ""
    ? String(viewer.timestamp).trim()
    : new Date().toISOString();
  const label = [name, email, ts].filter(Boolean).join(" · ");
  if (!label) return;

  const w = doc.page.width;
  const h = doc.page.height;
  const prevX = doc.x;
  const prevY = doc.y;
  const page = doc.page;
  // pdfkit auto-adds a page when a text line lands past page.maxY() —
  // for a watermark that intentionally tiles beyond the page bounds
  // (rotation coverage), that would addPage → fire pageAdded → recurse.
  // Shadow maxY() with an own-property no-limit stub for the duration of
  // the draw; rows past the physical page are simply clipped, which is
  // exactly what a watermark wants.
  const hadOwnMaxY = Object.prototype.hasOwnProperty.call(page, "maxY");
  const prevMaxY = page.maxY;
  page.maxY = () => Number.MAX_SAFE_INTEGER;
  doc._viewerWatermarkActive = true;
  doc.save();
  try {
    // Diagonal repeat: rotate the canvas around the page centre, then lay
    // the label out in evenly spaced rows spanning beyond the page bounds
    // so the rotation leaves no unwatermarked corners.
    doc.rotate(-35, { origin: [w / 2, h / 2] });
    doc.font("Helvetica").fontSize(11).fillColor("#000").fillOpacity(0.08);
    const stepY = 90;
    for (let y = -h; y < h * 2; y += stepY) {
      doc.text(label, -w / 2, y, { width: w * 2, align: "center", lineBreak: false });
    }
  } finally {
    doc.restore();
    if (hadOwnMaxY) page.maxY = prevMaxY;
    else delete page.maxY; // fall back to the PDFPage prototype method
    doc._viewerWatermarkActive = false;
    // pdfkit's q/Q save/restore covers the PDF graphics state, but the
    // JS-side opacity/cursor trackers are ours to put back.
    doc.fillOpacity(1);
    doc.x = prevX;
    doc.y = prevY;
  }
}

// ── Travel CRM — branded itinerary PDF (PRD §6.1) ────────────────────
// Ported from the canonical implementation; the routes
// (travel_itineraries.js / travel_travelstall.js) reference these two
// renderers but they were missing from this worktree's pdfRenderer.js,
// so every /itineraries/:id/pdf + personalised-pdf call 500'd.
//
// S52 — `opts.tenant` (optional) threads `tenant.subBrandConfigJson` into
// the shared brand-kit selector so an admin POST to that column cascades
// into this PDF too. `opts.branding` (optional) per-render override is the
// highest-precedence layer. When `opts` is omitted (legacy caller), the
// renderer falls back to INVOICE_BRAND_KIT_FALLBACKS per sub-brand — same
// palette the invoice renderer uses, so the four travel sub-brands now
// share one curated color set. Pre-S52, the header color came from the
// legacy SUB_BRAND_ACCENT constant; that constant is retained for any
// non-travel call site but no longer consulted here.
async function renderTravelItineraryPdf(itinerary, contact, opts = {}) {
  // G115 — template underprint path. If the caller passed a PDF template
  // buffer, delegate to the pdf-lib renderer that preserves the uploaded
  // brand background and overlays dynamic data on top.
  if (opts.pdfTemplateBuffer) {
    return renderTravelItineraryPdfWithTemplate(itinerary, contact, opts);
  }

  const sub = itinerary.subBrand;
  const brandLabel = SUB_BRAND_LABEL[sub] || "Travel CRM";
  const { branding } = resolveTravelHeaderBrandKit(sub, opts);
  const accent = "#0B5345";
  const currency = itinerary.currency || "INR";
  const items = Array.isArray(itinerary.items) ? itinerary.items : [];
  const showPricing = itinerary.moneyEnabled !== false;
  const skipHeader = opts.skipHeader === true;
  const skipFooter = opts.skipFooter === true;

  const pageSize = opts.pageSize && typeof opts.pageSize === "object" && typeof opts.pageSize.width === "number"
    ? [opts.pageSize.width, opts.pageSize.height]
    : "A4";
  const margin = typeof opts.margin === "number" ? opts.margin : 50;

  // S65 — fetch the per-sub-brand logo (if any) BEFORE we start drawing.
  // pdfkit's doc.image() needs the buffer synchronously, so we resolve the
  // remote URL up front. Goes through module.exports.fetchLogoBuffer so
  // unit tests can vi.spyOn(...) the seam without reaching into axios.
  // Fail-soft: on any error, the helper returns null and we render a
  // logo-less header band (back-compat with pre-S65 output).
  const logoBuffer = !skipHeader && branding.thumbnailUrl
    ? await module.exports.fetchLogoBuffer(branding.thumbnailUrl)
    : null;

  const doc = new PDFDocument({ size: pageSize, margin });
  applyRupeeCapableFonts(doc); // ₹ glyph fix — built-in Helvetica renders ₹ as "¹"
  const bufPromise = streamToBuffer(doc);

  // Layout tunables: callers can override the default margins / top padding.
  // The PDF-template overlay uses a tight inset so the content sits inside the
  // blank content box rather than floating 90 pt below the template header.
  const topOffset = typeof opts.topOffset === "number" ? opts.topOffset : 90;
  const leftOffset = typeof opts.leftOffset === "number" ? opts.leftOffset : 50;
  const rightOffset = typeof opts.rightOffset === "number" ? opts.rightOffset : 50;
  const bottomReserve = typeof opts.bottomReserve === "number" ? opts.bottomReserve : 60;
  const leftX = leftOffset;
  const rightX = Math.max(leftX + 100, doc.page.width - rightOffset);
  const contentWidth = Math.max(100, rightX - leftX);
  doc.x = leftX;

  // PRD §4.7 (gap A3) — per-viewer watermark, opt-in via
  // opts.viewerWatermark ({ viewerName, viewerEmail, timestamp }).
  // Default OFF so existing callers/tests are unaffected. Re-applied on
  // every page the items table spills onto via the pageAdded hook.
  if (opts.viewerWatermark) {
    module.exports.applyViewerWatermark(doc, opts.viewerWatermark);
    doc.on("pageAdded", () => module.exports.applyViewerWatermark(doc, opts.viewerWatermark));
  }

  if (!skipHeader) {
    // Brand header band
    doc.rect(0, 0, doc.page.width, 60).fill(accent);
    doc.font("Helvetica-Bold").fontSize(18).fillColor("#fff")
      .text(brandLabel, 50, 22, { align: "left" });
    doc.fillColor("#fff").fontSize(10).text(
      `Itinerary v${itinerary.version || 1}`,
      50, 42, { align: "left" },
    );

    // S65 — embed brand logo into the header band's top-right (80×40 fit box
    // at right edge). doc.image() throws on invalid buffers; wrap in try/catch
    // so a malformed logo can't 500 the download. The brand color band still
    // renders behind the logo regardless.
    if (logoBuffer) {
      try {
        const LOGO_W = 80;
        const LOGO_H = 40;
        const LOGO_X = doc.page.width - LOGO_W - 50;
        const LOGO_Y = 10;
        doc.image(logoBuffer, LOGO_X, LOGO_Y, { fit: [LOGO_W, LOGO_H] });
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn(
          `[pdfRenderer/S65] doc.image() rejected logo buffer (itinerary): ${err && err.message ? err.message : err}`,
        );
      }
    }

    doc.fillColor("#111").moveDown(2);
  }

  // Customer block
  doc.font("Helvetica-Bold").fontSize(13).fillColor("#111").text(contact?.name || "Customer", leftX, topOffset);
  const metaLine = [contact?.email, contact?.phone].filter(Boolean).join("  •  ");
  if (metaLine) doc.font("Helvetica").fontSize(10).fillColor("#555").text(metaLine);
  doc.moveDown(0.5);

  // Trip-summary block
  doc.font("Helvetica-Bold").fontSize(12).fillColor("#111").text(itinerary.destination || "Destination TBD");
  const dateLine = [
    itinerary.startDate && `From ${formatDate(itinerary.startDate)}`,
    itinerary.endDate && `to ${formatDate(itinerary.endDate)}`,
  ].filter(Boolean).join(" ");
  if (dateLine) doc.font("Helvetica").fontSize(10).fillColor("#555").text(dateLine);
  doc.fillColor("#111").moveDown(0.8);

  // Destination hero banner — a real photo of the destination (resolved by the
  // route via lib/destinationImage and passed in as opts.heroBuffer; null on a
  // restricted/offline server, in which case we simply skip it). Banner-cropped
  // upstream, so fit:[W,150] renders it full-width. doc.image throws on a bad
  // buffer, so wrap it — a bad photo must never 500 the download.
  if (opts.heroBuffer) {
    try {
      const BANNER_W = contentWidth;
      const BANNER_H = 150;
      const by = doc.y;
      doc.image(opts.heroBuffer, leftX, by, { fit: [BANNER_W, BANNER_H], align: "center", valign: "center" });
      doc.y = by + BANNER_H + 12;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(`[pdfRenderer] hero image rejected (itinerary): ${err && err.message ? err.message : err}`);
    }
  }

  // Items table
  if (items.length === 0) {
    doc.font("Helvetica").fontSize(10).fillColor("#777").text("(No items on this itinerary yet — quote pending.)");
  } else {
    // Table header — column widths are relative to the available content width
    // so the overlay works when the template leaves a narrower blank area.
    const colW = {
      type: contentWidth * 0.12,
      desc: showPricing ? contentWidth * 0.46 : contentWidth * 0.88,
      markup: showPricing ? contentWidth * 0.12 : 0,
      unit: showPricing ? contentWidth * 0.15 : 0,
      total: showPricing ? contentWidth * 0.15 : 0,
    };
    const colX = {
      type: leftX,
      desc: leftX + colW.type,
      markup: leftX + colW.type + colW.desc,
      unit: leftX + colW.type + colW.desc + colW.markup,
      total: leftX + colW.type + colW.desc + colW.markup + colW.unit,
    };
    const tableTop = doc.y;
    doc.font("Helvetica-Bold").fontSize(9).fillColor("#555");
    doc.text("Type", colX.type, tableTop, { width: colW.type });
    doc.text("Description", colX.desc, tableTop, { width: colW.desc });
    if (showPricing) {
      doc.text("Markup", colX.markup, tableTop, { width: colW.markup, align: "right" });
      doc.text("Unit cost", colX.unit, tableTop, { width: colW.unit, align: "right" });
      doc.text("Total", colX.total, tableTop, { width: colW.total, align: "right" });
    }
    doc.moveTo(leftX, tableTop + 14)
      .lineTo(rightX, tableTop + 14)
      .lineWidth(0.5).strokeColor(accent).stroke();
    doc.font("Helvetica").fontSize(10).fillColor("#111");

    let y = tableTop + 22;
    const rowGap = 4;
    const pageBreakBottom = doc.page.height - doc.page.margins.bottom - bottomReserve;
    const sorted = [...items].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    for (const it of sorted) {
      const typeStr = String(it.itemType || "—");
      const descStr = String(it.description || "");
      const markupStr = showPricing && it.markup != null ? formatMoney(Number(it.markup), currency) : "";
      const unitStr = showPricing && it.unitCost != null ? formatMoney(Number(it.unitCost), currency) : "";
      const totalStr = showPricing && it.totalPrice != null ? formatMoney(Number(it.totalPrice), currency) : "";

      // Measure wrapped text so rows grow to fit multi-line descriptions
      // and long item-type labels instead of colliding with the next row.
      const typeH = doc.heightOfString(typeStr, { width: colW.type });
      const descH = doc.heightOfString(descStr, { width: colW.desc });
      const markupH = doc.heightOfString(markupStr, { width: colW.qty, align: "right" });
      const unitH = doc.heightOfString(unitStr, { width: colW.unit, align: "right" });
      const totalH = doc.heightOfString(totalStr, { width: colW.total, align: "right" });
      const rowH = Math.max(18, typeH, descH, markupH, unitH, totalH) + 6;

      // Page-break headroom — use the actual row height so a tall row
      // starts on a new page instead of overflowing the footer.
      if (y + rowH > pageBreakBottom) {
        doc.addPage();
        y = doc.page.margins.top;
      }
      doc.text(typeStr, colX.type, y, { width: colW.type });
      doc.text(descStr, colX.desc, y, { width: colW.desc });
      if (showPricing) {
        doc.text(markupStr, colX.markup, y, { width: colW.markup, align: "right" });
        doc.text(unitStr, colX.unit, y, { width: colW.unit, align: "right" });
        doc.text(totalStr, colX.total, y, { width: colW.total, align: "right" });
      }
      y += rowH + rowGap;
    }
    doc.y = y + 6;
  }

  // Grand total band
  if (showPricing && itinerary.totalAmount != null) {
    doc.moveDown(0.8);
    const totalY = doc.y;
    doc.rect(leftX, totalY, contentWidth, 40).fillAndStroke("#f4f6f8", accent);
    doc.font("Helvetica-Bold").fontSize(11).fillColor("#555")
      .text("Grand Total", leftX + 10, totalY + 10);
    doc.font("Helvetica-Bold").fontSize(16).fillColor(accent)
      .text(formatMoney(Number(itinerary.totalAmount), currency), leftX + 10, totalY + 8, {
        width: contentWidth - 20, align: "right",
      });
    doc.fillColor("#111").y = totalY + 50;
  }

  if (!skipFooter) {
    // Footer
    // G091 — when the caller passes `opts.branding.footerText` (per-render
    // override, precedence layer 1), append it on a second line BELOW the
    // standard "Itinerary #N — Pricing subject to availability …" line so
    // each sub-brand can carry its own legal disclaimer / hotline note
    // without rewriting the itinerary's chrome. Empty / null `footerText`
    // leaves the byte-shape pre-G091 (single-line footer preserved).
    const footerY = doc.page.height - doc.page.margins.bottom - 32;
    doc.moveTo(leftX, footerY).lineTo(rightX, footerY).lineWidth(0.5).strokeColor("#bbb").stroke();
    doc.font("Helvetica").fontSize(8).fillColor("#777")
      .text(
        `${brandLabel} — Itinerary #${itinerary.id || "?"} v${itinerary.version || 1}. ` +
          (showPricing ? "Pricing subject to availability at the time of booking." : "Planning itinerary — pricing not included."),
        leftX, footerY + 8, { width: contentWidth, align: "center" },
      );
    const brandFooterText = (opts && opts.branding && typeof opts.branding.footerText === "string")
      ? opts.branding.footerText.trim()
      : "";
    if (brandFooterText) {
      doc.font("Helvetica").fontSize(8).fillColor("#999")
        .text(brandFooterText, leftX, footerY + 20, { width: contentWidth, align: "center" });
    }
  }

  doc.end();
  return bufPromise;
}

// G115 — Render an itinerary PDF using a designer-uploaded PDF as the underprint.
// The uploaded PDF is converted into a blank brand template by
// `analyzePdfTemplate()` so the header / footer / side chrome survives and the
// variable content area is white. This renderer then generates the same itinerary
// content layout the standard renderer uses, but without the synthetic header or
// footer, and stamps that content page onto the blanked content box of the
// template. The result has the uploaded template's branding and the same data
// layout as a regular itinerary PDF.
//
// Multi-page support: if the generated content needs more pages than the
// template has, the last template page is duplicated for overflow pages. Only
// pages that actually contain content are kept; unused template pages are dropped.
async function renderTravelItineraryPdfWithTemplate(itinerary, contact, opts = {}) {
  const templateBuf = Buffer.isBuffer(opts.pdfTemplateBuffer)
    ? opts.pdfTemplateBuffer
    : Buffer.from(opts.pdfTemplateBuffer || []);
  if (!templateBuf || !templateBuf.length) {
    throw new Error("pdfTemplateBuffer is required for template-based itinerary PDF");
  }

  const srcPdf = await PdfLibDocument.load(templateBuf);
  srcPdf.registerFontkit(fontkit);
  const srcPages = srcPdf.getPages();
  if (srcPages.length === 0) {
    throw new Error("Uploaded PDF template has no pages");
  }

  const { width: pageW, height: pageH } = srcPages[0].getSize();

  // Resolve the blanked content box. The stored regions were produced by
  // `analyzePdfTemplate()` and may have been captured at a different page size,
  // so scale the box to the actual rendered page size.
  const storedRegions = opts.regions && typeof opts.regions === "object" && !Array.isArray(opts.regions)
    ? opts.regions
    : null;
  const storedPageSize = storedRegions && storedRegions.pageSize
    ? storedRegions.pageSize
    : { width: pageW, height: pageH };
  const rawContentBox = storedRegions && storedRegions.contentBox
    ? { ...storedRegions.contentBox }
    : { x: 30, y: 80, width: pageW - 30, height: pageH - 160 };
  const scaleX = storedPageSize.width ? pageW / storedPageSize.width : 1;
  const scaleY = storedPageSize.height ? pageH / storedPageSize.height : 1;
  const contentBox = {
    x: rawContentBox.x * scaleX,
    y: rawContentBox.y * scaleY,
    width: rawContentBox.width * scaleX,
    height: rawContentBox.height * scaleY,
  };
  // Clamp inside the page and keep it large enough to be usable.
  contentBox.x = Math.max(0, Math.min(contentBox.x, pageW - 10));
  contentBox.y = Math.max(0, Math.min(contentBox.y, pageH - 10));
  contentBox.width = Math.max(50, Math.min(contentBox.width, pageW - contentBox.x));
  contentBox.height = Math.max(50, Math.min(contentBox.height, pageH - contentBox.y));

  // Generate the itinerary content using the standard renderer, but with the
  // synthetic header and footer stripped, sized to the blanked content box so it
  // can be laid on top of the template without distortion. Small offsets keep the
  // dynamic text from touching the template's header / footer / side chrome.
  const contentOpts = {
    ...opts,
    pdfTemplateBuffer: null,
    skipHeader: true,
    skipFooter: true,
    pageSize: { width: contentBox.width, height: contentBox.height },
    margin: 0,
    topOffset: 10,
    leftOffset: 10,
    rightOffset: 10,
    bottomReserve: 60,
  };
  const contentBuf = await renderTravelItineraryPdf(itinerary, contact, contentOpts);
  const contentPdf = await PdfLibDocument.load(contentBuf);
  const contentPages = contentPdf.getPages();
  if (contentPages.length === 0) {
    throw new Error("Template content PDF has no pages");
  }

  const outputPdf = await PdfLibDocument.create();
  for (let i = 0; i < contentPages.length; i++) {
    const srcIdx = Math.min(i, srcPages.length - 1);
    const [copied] = await outputPdf.copyPages(srcPdf, [srcIdx]);
    outputPdf.addPage(copied);
  }
  const outPages = outputPdf.getPages();

  const embeddedContentPages = await outputPdf.embedPdf(
    contentPdf,
    contentPages.map((_, i) => i),
  );

  for (let i = 0; i < contentPages.length; i++) {
    outPages[i].drawPage(embeddedContentPages[i], {
      x: contentBox.x,
      y: contentBox.y,
      width: contentBox.width,
      height: contentBox.height,
    });
  }

  return Buffer.from(await outputPdf.save());
}

// ── Travel CRM — Travel Stall personalised 3-5 destination PDF (PRD §4.5)
// Downstream artefact of the llmRouter bulk-text consumer.
//
// S52 — header band sources from the shared brand-kit selector. `payload.tenant`
// (optional) threads `tenant.subBrandConfigJson` into the resolver so an admin
// POST to that column cascades into this PDF. `payload.branding` (optional)
// per-render override wins (precedence layer 1). When neither is supplied
// (legacy caller), the renderer falls back to INVOICE_BRAND_KIT_FALLBACKS.
// travelstall — the S13-aligned palette (headerColor #922B21). Pre-S52 this
// was the legacy SUB_BRAND_ACCENT.travelstall (#122647 navy). The new color
// is what S34's invoice renderer ships today; we adopt the same so the four
// travel sub-brands share one curated palette. Logo embedding remains pending
// Q22 brand assets — the `branding.thumbnailUrl` field is plumbed end-to-end
// but the Travel Stall personalised template doesn't yet doc.image() the
// logo (only the invoice renderer does that today via S51's fetchLogoBuffer).
async function renderTravelStallPersonalisedPdf(payload) {
  const sub = "travelstall";
  const brandLabel = SUB_BRAND_LABEL[sub] || "Travel Stall";
  // S52 — resolve via the shared brand-kit selector. The payload object may
  // carry `tenant` and `branding` keys; treat the whole payload as the opts
  // bag so route handlers can pass tenant alongside contact/destinations.
  const { branding } = resolveTravelHeaderBrandKit(sub, {
    tenant: payload && payload.tenant,
    branding: payload && payload.branding,
  });
  const accent = branding.headerColor || INVOICE_BRAND_KIT_FALLBACKS.travelstall.headerColor;
  const contact = payload?.contact || {};
  const destinations = Array.isArray(payload?.destinations) ? payload.destinations.slice(0, 5) : [];
  const budget = payload?.budget != null ? Number(payload.budget) : null;
  const durationDays = payload?.durationDays != null ? Number(payload.durationDays) : null;
  const diagnostic = payload?.diagnostic || null;
  const proseText = String(payload?.proseText || "");
  const generatedAt = payload?.generatedAt || new Date().toISOString();

  // S65 — fetch the per-sub-brand logo (if any) BEFORE we start drawing.
  // Same pattern as renderTravelInvoicePdf — module.exports indirection
  // keeps the CJS self-mocking seam intact for vitest spies.
  const logoBuffer = branding.thumbnailUrl
    ? await module.exports.fetchLogoBuffer(branding.thumbnailUrl)
    : null;

  const doc = new PDFDocument({ size: "A4", margin: 50 });
  applyRupeeCapableFonts(doc); // ₹ glyph fix — built-in Helvetica renders ₹ as "¹"
  const bufPromise = streamToBuffer(doc);

  // Brand header band — STUB: placeholder until Q22 brand assets land.
  doc.rect(0, 0, doc.page.width, 60).fill(accent);
  doc.font("Helvetica-Bold").fontSize(18).fillColor("#fff")
    .text(brandLabel, 50, 22, { align: "left" });
  doc.fillColor("#fff").fontSize(10).text("Personalised Recommendations", 50, 42, { align: "left" });

  // S65 — embed brand logo into the header band's top-right (80×40 fit box).
  // Fail-soft try/catch matches the invoice renderer.
  if (logoBuffer) {
    try {
      const LOGO_W = 80;
      const LOGO_H = 40;
      const LOGO_X = doc.page.width - LOGO_W - 50;
      const LOGO_Y = 10;
      doc.image(logoBuffer, LOGO_X, LOGO_Y, { fit: [LOGO_W, LOGO_H] });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(
        `[pdfRenderer/S65] doc.image() rejected logo buffer (travelstall): ${err && err.message ? err.message : err}`,
      );
    }
  }

  doc.fillColor("#111").moveDown(2);

  // Customer block
  doc.font("Helvetica-Bold").fontSize(13).fillColor("#111").text(contact?.name || "Customer", 50, 90);
  const metaLine = [contact?.email, contact?.phone].filter(Boolean).join("  •  ");
  if (metaLine) doc.font("Helvetica").fontSize(10).fillColor("#555").text(metaLine);
  doc.moveDown(0.4);

  // Trip parameters band
  const params = [];
  if (durationDays) params.push(`${durationDays} day${durationDays === 1 ? "" : "s"}`);
  if (budget != null) params.push(`Budget: ${formatMoney(budget, "INR")}`);
  if (diagnostic?.recommendedTier) params.push(`Tier: ${diagnostic.recommendedTier}`);
  if (params.length > 0) {
    doc.font("Helvetica").fontSize(10).fillColor("#555").text(params.join("  •  "));
  }
  doc.moveDown(0.6);

  // Personalised prose (LLM output)
  doc.font("Helvetica-Bold").fontSize(12).fillColor("#111").text("Why these destinations");
  doc.moveDown(0.2);
  doc.font("Helvetica").fontSize(10).fillColor("#222").text(
    proseText || "(personalised summary unavailable)",
    { width: doc.page.width - 100, align: "justify" },
  );
  doc.moveDown(0.8);

  // Destination cards
  doc.font("Helvetica-Bold").fontSize(12).fillColor("#111").text("Suggested destinations");
  doc.moveDown(0.4);

  if (destinations.length === 0) {
    doc.font("Helvetica-Oblique").fontSize(10).fillColor("#777")
      .text("(Advisor will populate destinations from your preferences during the next call.)");
  } else {
    const cardWidth = (doc.page.width - 100 - 20) / 2; // 2 cards per row, 20px gutter
    const cardHeight = 110;
    let col = 0;
    let cardY = doc.y;
    for (let i = 0; i < destinations.length; i++) {
      const dest = destinations[i];
      const cardX = 50 + col * (cardWidth + 20);
      // Card border
      doc.rect(cardX, cardY, cardWidth, cardHeight)
        .lineWidth(0.7).strokeColor(accent).stroke();
      // STUB: placeholder image slot — Q22 brand pack supplies real photos
      doc.rect(cardX + 8, cardY + 8, 60, 60).fillAndStroke("#eef1f5", "#cdd3da");
      doc.font("Helvetica").fontSize(7).fillColor("#888")
        .text("photo", cardX + 8, cardY + 32, { width: 60, align: "center" });
      doc.fillColor("#111");
      // Destination name + short prose
      doc.font("Helvetica-Bold").fontSize(11).fillColor("#111")
        .text(dest, cardX + 78, cardY + 12, {
          width: cardWidth - 86,
          lineBreak: false,
          ellipsis: true,
        });
      doc.font("Helvetica").fontSize(9).fillColor("#444")
        .text(
          `Suggested for your ${diagnostic?.classificationLabel || diagnostic?.classification || "family"} profile.`,
          cardX + 78, cardY + 30, { width: cardWidth - 86 },
        );
      // Advance column
      col++;
      if (col >= 2) {
        col = 0;
        cardY += cardHeight + 14;
      }
    }
    doc.y = (col === 0 ? cardY : cardY + cardHeight + 14);
  }

  // Footer — brand strip + generated-at timestamp + STUB marker.
  const footerY = doc.page.height - doc.page.margins.bottom - 32;
  doc.moveTo(50, footerY).lineTo(doc.page.width - 50, footerY).lineWidth(0.5).strokeColor("#bbb").stroke();
  doc.font("Helvetica").fontSize(8).fillColor("#777")
    .text(
      `${brandLabel} — Personalised Recommendations. Generated ${formatDate(generatedAt)}. ` +
        `Branding placeholder — final assets pending.`,
      50, footerY + 8, { width: doc.page.width - 100, align: "center" },
    );

  doc.end();
  return bufPromise;
}

// Brand logo for travel report headers. Drop a PNG at
// backend/assets/brand-logo.png and it is embedded automatically; until then
// the header falls back to a drawn emblem badge (see renderTravelDiagnosticPdf).
// Cached after first read. (Travel Stall's own brand pack is pending Q22.)
let _travelHeaderLogo;
function loadTravelHeaderLogo() {
  if (_travelHeaderLogo !== undefined) return _travelHeaderLogo;
  try {
    const fsMod = require("fs");
    const pathMod = require("path");
    const p = pathMod.join(__dirname, "..", "assets", "brand-logo.png");
    _travelHeaderLogo = fsMod.existsSync(p) ? fsMod.readFileSync(p) : null;
  } catch {
    _travelHeaderLogo = null;
  }
  return _travelHeaderLogo;
}

// S52 — `opts.tenant` (optional) threads `tenant.subBrandConfigJson` into
// the shared brand-kit selector; `opts.branding` (optional) per-render
// override wins. `opts.logoBuffer` (pre-S52) is retained — that path is
// route-resolved from S3 / tenant assets and still drawn into the header.
// When neither tenant nor branding is supplied (legacy caller), the
// header color falls back to INVOICE_BRAND_KIT_FALLBACKS[subBrand]. Pre-S52
// the color came from SUB_BRAND_ACCENT[sub]; the four travel sub-brands
// now share the S13-aligned palette.
async function renderTravelDiagnosticPdf(diagnostic, contact, bank, opts = {}) {
  const sub = diagnostic.subBrand;
  const brandLabel = SUB_BRAND_LABEL[sub] || "Travel CRM";
  const { branding } = resolveTravelHeaderBrandKit(sub, opts);
  const accent = branding.headerColor || INVOICE_BRAND_KIT_FALLBACKS._generic.headerColor;
  const ragResult = opts?.ragResult || null;

  let questions = [];
  try {
    const parsed = JSON.parse(bank?.questionsJson || "{}");
    questions = Array.isArray(parsed.questions) ? parsed.questions : [];
  } catch { /* fall through with empty questions */ }
  let answers = {};
  try {
    answers = JSON.parse(diagnostic.answersJson || "{}");
  } catch { /* leave empty */ }

  // S65 — when the brand-kit selector surfaces a thumbnailUrl AND the route
  // didn't already pass an explicit opts.logoBuffer, fetch the remote logo
  // through the shared LRU cache. Explicit logoBuffer (route-resolved from
  // S3 / tenant) stays as the highest-precedence layer (pre-S65 contract).
  // Fail-soft: null buffer falls back to the bundled asset → emblem badge.
  let brandKitLogoBuf = null;
  if (!opts.logoBuffer && branding.thumbnailUrl) {
    brandKitLogoBuf = await module.exports.fetchLogoBuffer(branding.thumbnailUrl);
  }

  // bufferPages: true — needed so the footer loop below (drawn once per
  // page via doc.switchToPage) can revisit earlier pages after all content
  // has flowed. Without it, only the LAST page ever got a footer line
  // (verified via a rendered-PDF measurement pass) even on multi-page
  // reports.
  const doc = new PDFDocument({ size: "A4", margin: 50, bufferPages: true });
  const bufPromise = streamToBuffer(doc);
  const rupeeAnswerFont = registerTravelRupeeFont(doc) ? "TravelRupee" : "Helvetica";

  // PRD §4.7 (gap A3) — per-viewer watermark, opt-in via
  // opts.viewerWatermark. Default OFF (existing diagnostic callers and
  // pinned tests are unaffected). Re-applied on overflow pages.
  if (opts.viewerWatermark) {
    module.exports.applyViewerWatermark(doc, opts.viewerWatermark);
    doc.on("pageAdded", () => module.exports.applyViewerWatermark(doc, opts.viewerWatermark));
  }

  // ── Header band: brand logo (left) + label ──────────────────────────
  const pageMargin = 50;
  const contentW = doc.page.width - pageMargin * 2;
  const softBg = "#F7F9FC";
  const borderSoft = "#D9E2EC";
  const textDark = "#14213D";
  const textMuted = "#6B7280";
  const answerBg = "#FCFDFE";
  const accentSoft = "#E8F4F1";
  const accentDeeper = "#0E5B50";
  const metricShadow = "#EEF3F8";
  const headerH = 96;

  function drawMetricCard({ x, y, w, label, value, note, tone = accent, soft = "#FFFFFF", valueColor = textDark }) {
    const valueText = String(value || "N/A");
    const valueFontSize = valueText.length > 24 ? 10.5 : valueText.length > 16 ? 12.5 : 15;
    const hasNote = note && String(note).trim().length > 0;
    const cardH = hasNote ? 68 : 54;
    doc.roundedRect(x + 2, y + 4, w, cardH, 14).fill(metricShadow);
    doc.roundedRect(x, y, w, cardH, 14).fillAndStroke(soft, borderSoft);
    doc.roundedRect(x + 1, y + 1, w - 2, 7, 12).fill(tone);
    doc.font("Helvetica-Bold").fontSize(8).fillColor(textMuted)
      .text(label, x + 14, y + 15, { width: w - 28, lineBreak: false });
    doc.font("Helvetica-Bold").fontSize(valueFontSize).fillColor(valueColor)
      .text(valueText, x + 14, y + 28, { width: w - 28 });
    if (hasNote) {
      doc.font("Helvetica").fontSize(8).fillColor(textMuted)
        .text(String(note).trim(), x + 14, y + 46, { width: w - 28 });
    }
  }

  const footerReserve = 58;
  const contentBottom = () => doc.page.height - doc.page.margins.bottom - footerReserve;

  function ensureAnswerSpace(requiredHeight = 96) {
    if (doc.y + requiredHeight <= contentBottom()) return;
    doc.addPage();
    doc.y = pageMargin;
  }

  function drawNumberBadge(x, y, value) {
    const text = String(value);
    const w = text.length > 1 ? 26 : 20;
    const h = 20;
    doc.roundedRect(x, y, w, h, 10).fill(accent);
    doc.font("Helvetica-Bold").fontSize(text.length > 1 ? 8.2 : 9.5).fillColor("#FFFFFF")
      .text(text, x, y + 5.5, { width: w, align: "center", lineBreak: false });
    return w;
  }

  doc.rect(0, 0, doc.page.width, headerH).fill(accent);
  doc.save();
  doc.rect(0, headerH - 10, doc.page.width, 10).fillOpacity(0.10).fill("#000000");
  doc.restore();
  let headerTextX = 50;
  // Logo priority: opts.logoBuffer (route-resolved S3 / tenant) ->
  // branding.thumbnailUrl fetched via S65 cache -> bundled asset -> emblem
  // badge. The diagnostic renderer keeps its left-aligned emblem slot,
  // which is distinct from the top-right placement used by sibling PDFs.
  const logoBuf = opts.logoBuffer || brandKitLogoBuf || loadTravelHeaderLogo();
  let logoDrawn = false;
  if (logoBuf) {
    try {
      doc.image(logoBuf, 50, 18, { fit: [42, 42] });
      logoDrawn = true;
      headerTextX = 106;
    } catch {
      logoDrawn = false;
    }
  }
  if (!logoDrawn) {
    const bx = 50, by = 18, bs = 42;
    doc.roundedRect(bx, by, bs, bs, 10).fill("#ffffff");
    const initial = (brandLabel || "T").trim().charAt(0).toUpperCase();
    doc.font("Helvetica-Bold").fontSize(22).fillColor(accent)
      .text(initial, bx, by + 10, { width: bs, align: "center" });
    headerTextX = 106;
  }
  doc.font("Helvetica-Bold").fontSize(25).fillColor("#FFFFFF")
    .text(brandLabel, headerTextX, 22, { width: 350 });
  doc.font("Helvetica-Bold").fontSize(11).fillColor("#D6F0EA")
    .text("Diagnostic Report", headerTextX, 54, { width: 220, characterSpacing: 0.4 });

  doc.x = pageMargin;
  doc.y = headerH + 20;
  const profileTop = doc.y;
  const profileH = 80;
  const infoCardW = 96;
  const infoCardH = 40;
  const infoGap = 10;
  const infoStartX = pageMargin + contentW - infoCardW - 18;
  const profileMetaWidth = Math.max(190, infoStartX - pageMargin - 34);
  const metaLine = [contact?.email, contact?.phone].filter(Boolean).join("  |  ");
  const infoCardY = profileTop + Math.round((profileH - infoCardH) / 2);
  doc.roundedRect(pageMargin + 2, profileTop + 4, contentW, profileH, 18).fill(metricShadow);
  doc.roundedRect(pageMargin, profileTop, contentW, profileH, 18).fillAndStroke("#FFFFFF", borderSoft);
  doc.roundedRect(pageMargin, profileTop, 6, profileH, 3).fill(accent);
  doc.font("Helvetica-Bold").fontSize(9).fillColor(textMuted)
    .text("CLIENT PROFILE", pageMargin + 22, profileTop + 14, { characterSpacing: 1.1 });
  doc.font("Helvetica-Bold").fontSize(19).fillColor(textDark)
    .text(contact?.name || "Customer", pageMargin + 22, profileTop + 30, { width: profileMetaWidth });
  if (metaLine) {
    doc.font("Helvetica").fontSize(10.5).fillColor(textMuted)
      .text(metaLine, pageMargin + 22, profileTop + 54, { width: profileMetaWidth, lineGap: 2 });
  }

  doc.roundedRect(infoStartX, infoCardY, infoCardW, infoCardH, 12).fillAndStroke(accentSoft, borderSoft);
  doc.font("Helvetica-Bold").fontSize(7.5).fillColor(textMuted)
    .text("SUBMITTED", infoStartX + 12, infoCardY + 8, { width: infoCardW - 24, align: "center" });
  doc.font("Helvetica-Bold").fontSize(10).fillColor(textDark)
    .text(formatDate(diagnostic.createdAt || new Date()), infoStartX + 12, infoCardY + 20, { width: infoCardW - 24, align: "center" });
  doc.y = profileTop + profileH + 14;

  doc.font("Helvetica-Bold").fontSize(10).fillColor(accent)
    .text("AT A GLANCE", pageMargin, doc.y, { characterSpacing: 1.4 });
  doc.y += 12;
  const metricGap = 14;
  const metricW = (contentW - metricGap * 2) / 3;
  const metricsTop = doc.y;
  drawMetricCard({
    x: pageMargin,
    y: metricsTop,
    w: metricW,
    label: "Classification",
    value: diagnostic.classificationLabel || diagnostic.classification || "N/A",
    tone: accentDeeper,
    soft: accentSoft,
    valueColor: accentDeeper,
  });
  drawMetricCard({
    x: pageMargin + metricW + metricGap,
    y: metricsTop,
    w: metricW,
    label: "Score",
    value: diagnostic.score != null ? Number(diagnostic.score).toFixed(2) : "N/A",
    tone: accent,
  });
  drawMetricCard({
    x: pageMargin + (metricW + metricGap) * 2,
    y: metricsTop,
    w: metricW,
    label: "Recommended tier",
    value: diagnostic.recommendedTier || "Advisor review",
    tone: accent,
  });
  doc.y = metricsTop + 66;

  let curriculumFit = null;
  try {
    curriculumFit = diagnostic.curriculumFitJson ? JSON.parse(diagnostic.curriculumFitJson) : null;
  } catch { /* ignore a malformed cache; omit the section */ }
  const unifiedRecommendations = Array.isArray(opts.recommendations) ? opts.recommendations : null;

  function renderCurriculumRecommendationCard(rec, recIdx) {
    const destination = rec.destination || "Destination";
    const reasons = (rec.reasons || [])
      .filter((reason) => reason?.learningOutcome || reason?.rationale)
      .slice(0, 4);
    const titleText = `${recIdx + 1}. ${destination}`;
    const fit = rec.fitScore != null ? `Fit ${rec.fitScore}/100` : "";
    // Measure with the SAME x-offset/width the actual draw call below uses
    // (pageMargin + 22 + badgeW), not a flat guess — a narrower measurement
    // width than the real draw width over-estimates wrapped line count and
    // inflates cardH, leaving dead space inside every card (verified via a
    // rendered-PDF measurement pass; see PR notes).
    const badgeW = String(recIdx + 1).length > 1 ? 26 : 20;
    const textOffset = 22 + badgeW;
    doc.font("Helvetica-Bold").fontSize(10.5);
    const titleH = doc.heightOfString(titleText, { width: contentW - 130, lineGap: 2 });
    const reasonsH = reasons.reduce((acc, reason) => {
      const lead = reason.subject ? `${reason.subject}: ` : "";
      const body = reason.learningOutcome || reason.rationale || "";
      const line = `- ${lead}${body}`;
      doc.font("Helvetica").fontSize(9.2);
      return acc + doc.heightOfString(line, { width: contentW - textOffset - 18, lineGap: 2 }) + 2;
    }, 0);
    const hasBrochure = Boolean(rec.brochurePdfUrl);
    const cardH = Math.max(58, 22 + titleH + (hasBrochure ? 14 : 0) + (reasons.length ? 12 + reasonsH : 0) + 12);
    ensureAnswerSpace(cardH + 10);
    const cardTop = doc.y;
    doc.roundedRect(pageMargin, cardTop, contentW, cardH, 14).fillAndStroke("#FFFFFF", borderSoft);
    drawNumberBadge(pageMargin + 12, cardTop + 12, recIdx + 1);
    const textX = pageMargin + textOffset;
    doc.font("Helvetica-Bold").fontSize(10.5).fillColor(textDark)
      .text(titleText, textX, cardTop + 13, { width: contentW - (textX - pageMargin) - 110, lineGap: 2 });
    if (fit) {
      doc.font("Helvetica-Bold").fontSize(8.5).fillColor(accent)
        .text(fit, pageMargin + contentW - 94, cardTop + 15, { width: 76, align: "right", lineBreak: false });
    }
    let cursorY = cardTop + 18 + titleH + 8;
    if (hasBrochure) {
      doc.font("Helvetica-Bold").fontSize(8).fillColor(accent)
        .text("DOWNLOAD BROCHURE", textX, cursorY, {
          width: 120,
          lineBreak: false,
          link: rec.brochurePdfUrl,
        });
      cursorY += 14;
    }
    reasons.forEach((reason) => {
      const lead = reason.subject ? `${reason.subject}: ` : "";
      const body = reason.learningOutcome || reason.rationale || "";
      const line = `- ${lead}${body}`;
      const lineH = doc.heightOfString(line, { width: contentW - (textX - pageMargin) - 18, lineGap: 2 });
      doc.font("Helvetica").fontSize(9.2).fillColor("#333")
        .text(line, textX, cursorY, { width: contentW - (textX - pageMargin) - 18, lineGap: 2 });
      cursorY += lineH + 2;
    });
    doc.y = cardTop + cardH + 10;
  }

  if (
    curriculumFit &&
    Array.isArray(curriculumFit.recommendations) &&
    curriculumFit.recommendations.length &&
    !unifiedRecommendations
  ) {
    // Reserve only what the section header itself needs (~90pt), not a
    // guess sized for header+first-card together — over-reserving here
    // forces an early page break that strands whatever legitimately fits
    // in the remainder (verified via a rendered-PDF measurement pass).
    ensureAnswerSpace(90);
    doc.moveDown(0.3);
    doc.font("Helvetica-Bold").fontSize(10).fillColor(accent)
      .text("CURRICULUM FIT", pageMargin, doc.y, { characterSpacing: 1.4 });
    doc.y += 8;
    doc.font("Helvetica-Bold").fontSize(14).fillColor(textDark)
      .text("Why these destinations fit your curriculum", pageMargin, doc.y);
    doc.y += 5;
    const ctxBits = [curriculumFit.curriculum, curriculumFit.grade, curriculumFit.subject]
      .filter(Boolean)
      .join(" | ");
    if (ctxBits) {
      doc.font("Helvetica").fontSize(9.5).fillColor(textMuted)
        .text(ctxBits, pageMargin, doc.y, { width: contentW });
      doc.y += 6;
    }
    curriculumFit.recommendations.forEach((rec, recIdx) => {
      renderCurriculumRecommendationCard(rec, recIdx);
    });
    doc.moveDown(0.4);
  }

  ensureAnswerSpace(40);
  doc.font("Helvetica-Bold").fontSize(14).fillColor(textDark)
    .text("Submitted answers", pageMargin, doc.y, { width: contentW });
  doc.y += 8;
  if (questions.length === 0) {
    doc.roundedRect(pageMargin, doc.y, contentW, 48, 14).fillAndStroke(answerBg, borderSoft);
    doc.font("Helvetica-Bold").fontSize(11).fillColor(textDark)
      .text("No question snapshot available", pageMargin + 18, doc.y + 12);
    doc.font("Helvetica").fontSize(10).fillColor(textMuted)
      .text("Only the summary classification is available in this PDF version.", pageMargin + 18, doc.y + 28, { width: contentW - 36 });
    doc.y += 60;
  } else {
    questions.forEach((q, idx) => {
      const num = idx + 1;
      const qText = q?.text || `Question ${num}`;
      const ans = resolveAnswerLabel(q, answers[q?.id]);
      doc.font("Helvetica-Bold").fontSize(10.5);
      const qHeight = doc.heightOfString(qText, { width: contentW - 70, lineGap: 2 });
      doc.font(rupeeAnswerFont).fontSize(10.5);
      const aHeight = doc.heightOfString(String(ans || "N/A"), { width: contentW - 70, lineGap: 2 });
      const cardH = Math.max(68, 24 + qHeight + aHeight + 18);
      ensureAnswerSpace(cardH + 10);
      const cardTop = doc.y;
      doc.roundedRect(pageMargin, cardTop, contentW, cardH, 14).fillAndStroke("#FFFFFF", borderSoft);
      const badgeW = drawNumberBadge(pageMargin + 12, cardTop + 10, num);
      const textX = pageMargin + 22 + badgeW;
      doc.font("Helvetica-Bold").fontSize(10.5).fillColor(textDark)
        .text(qText, textX, cardTop + 12, { width: contentW - (textX - pageMargin) - 18, lineGap: 2 });
      doc.font("Helvetica-Bold").fontSize(8).fillColor(textMuted)
        .text("RESPONSE", textX, cardTop + 16 + qHeight, { characterSpacing: 1.1 });
      doc.font(rupeeAnswerFont).fontSize(10.5).fillColor("#23303F")
        .text(String(ans || "N/A"), textX, cardTop + 29 + qHeight, { width: contentW - (textX - pageMargin) - 18, lineGap: 2 });
      doc.y = cardTop + cardH + 10;
    });
  }
  // RAG knowledge-base recommendations — rendered for any travel sub-brand that
  // has a persisted RAG result. Shows a readiness score gauge, a consistent
  // 2-line summary and up to 4 learnings per recommended option, plus a clickable
  // Google Drive brochure link.
  function drawReadinessScore(score) {
    const barW = 160;
    const barH = 10;
    const radius = barH / 2;
    const safeScore = Math.min(10, Math.max(0, Math.round(Number(score) || 0)));
    const pct = safeScore / 10;
    const color = safeScore <= 4 ? '#ef4444' : safeScore <= 7 ? '#eab308' : '#22c55e';

    const startX = 50;
    const startY = doc.y;
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#111')
      .text(`Readiness score: ${safeScore} / 10`, startX, startY);
    const barY = startY + 16;
    doc.roundedRect(startX, barY, barW, barH, radius).fill('#e5e7eb');
    if (pct > 0) {
      const fillW = Math.max(barW * pct, barH);
      doc.roundedRect(startX, barY, fillW, barH, radius).fill(color);
    }
    doc.y = barY + barH + 10;
  }

  if ((ragResult && ragResult.recommendations) || unifiedRecommendations?.length) {
    const recs = ragResult?.recommendations || {};
    // Fixed safety ceiling (not the live admin-configured topK — see
    // diagnosticRecommendationSettings.js) at render time too, not just at
    // generation time in travelRag.js: a diagnostic scored before that cap
    // existed can still have an already-persisted TravelDiagnosticRagResult
    // row with more entries than any sane topK, and re-rendering its PDF
    // must not surface them all. A legitimately larger admin-chosen topK
    // (up to MAX_TOP_K) must NOT be re-capped down to a hardcoded 10 here.
    const trips = (unifiedRecommendations || (Array.isArray(recs.recommendedTrips) ? recs.recommendedTrips : []))
      .slice(0, MAX_RECOMMENDATIONS_SAFETY_CAP);

    // Resolve the customer-facing 1-4 readiness level + name. Prefer the
    // explicit RAG fields; fall back to the diagnostic classification or
    // legacy 0-10 score.
    let readinessLevel = null;
    let readinessName = null;
    if (Number.isFinite(recs.readinessLevel) && recs.readinessLevel >= 1 && recs.readinessLevel <= 4) {
      readinessLevel = Math.round(recs.readinessLevel);
      readinessName = READINESS_LEVELS[readinessLevel];
    } else if (diagnostic?.classification) {
      const derived = getReadinessLevel(diagnostic.classification);
      if (derived) {
        readinessLevel = derived.level;
        readinessName = derived.name;
      }
    }
    if (!readinessLevel && Number.isFinite(recs.readinessScore)) {
      if (recs.readinessScore >= 7.5) { readinessLevel = 1; readinessName = READINESS_LEVELS[1]; }
      else if (recs.readinessScore >= 5.5) { readinessLevel = 2; readinessName = READINESS_LEVELS[2]; }
      else if (recs.readinessScore >= 3.5) { readinessLevel = 3; readinessName = READINESS_LEVELS[3]; }
      else { readinessLevel = 4; readinessName = READINESS_LEVELS[4]; }
    }

    if (trips.length || readinessLevel) {
      // Reserve only the header (+ optional readiness card) height so a
      // near-bottom cursor doesn't let this block overflow past the footer
      // reserve uncontrolled — mirrors the curriculum-fit section's guard.
      ensureAnswerSpace(readinessLevel ? 150 : 90);
      doc.moveDown(0.6);
      doc.font("Helvetica-Bold").fontSize(10).fillColor(accent)
        .text(unifiedRecommendations ? "RECOMMENDED TRIPS" : "CURRICULUM ALIGNMENT RECOMMENDATIONS", pageMargin, doc.y, { characterSpacing: 1.4 });
      doc.y += 10;
      doc.font("Helvetica-Bold").fontSize(14).fillColor(textDark)
        .text(unifiedRecommendations ? "Recommended trips for your school" : "Curriculum alignment recommendations", pageMargin, doc.y);
      doc.y += 8;

      if (readinessLevel) {
        drawMetricCard({
          x: pageMargin,
          y: doc.y,
          w: Math.min(260, contentW),
          label: "Readiness level",
          value: `${readinessLevel} / 4`,
          note: readinessName,
          tone: accent,
          soft: accentSoft,
          valueColor: accentDeeper,
        });
        doc.y += 60;
      } else {
        doc.moveDown(0.3);
      }

      function isPolicyHighlight(text) {
        const t = String(text || "").toLowerCase();
        return /\b(cancellation|cancel|refund|non-refundable|payment|policy|policies|disclaimer|insurance|booking conditions?)\b/.test(t);
      }

      function measureTripCard(trip, tIdx) {
        const tripTitle = `${tIdx + 1}. ${trip.name || "Trip"}`;
        const summaryText = trip.summary || "";
        const cleanLearnings = (trip.learnings || [])
          .filter((learning) => !isPolicyHighlight(learning))
          .slice(0, 4);

        // Offset MUST match drawTripCard's actual textX formula below
        // (x + 20 + badgeW) — a mismatched measurement width over- or
        // under-estimates wrapped line count and skews cardH (verified via
        // a rendered-PDF measurement pass).
        const estimatedBadgeW = String(tIdx + 1).length > 1 ? 26 : 20;
        const estimatedTextOffset = 20 + estimatedBadgeW;
        const bodyW = contentW - estimatedTextOffset - 18;
        const titleW = contentW - estimatedTextOffset - 110;
        doc.font("Helvetica-Bold").fontSize(10);
        const titleH = doc.heightOfString(tripTitle, { width: titleW, lineGap: 2 });
        doc.font("Helvetica").fontSize(9);
        const summaryH = summaryText
          ? doc.heightOfString(summaryText, { width: bodyW, lineGap: 2 })
          : 0;
        doc.font("Helvetica").fontSize(8.6);
        const safeHighlightsH = cleanLearnings.length
          ? cleanLearnings.reduce((acc, learning) => {
              const line = `- ${learning}`;
              return acc + doc.heightOfString(line, { width: bodyW - 10, lineGap: 2 }) + 2;
            }, 0)
          : 0;
        const cardH =
          14 +
          titleH +
          (summaryText ? 11 + summaryH + 8 : 0) +
          (cleanLearnings.length ? 11 + safeHighlightsH + 8 : 0) +
          10;
        return { tripTitle, summaryText, cleanLearnings, titleH, summaryH, cardH };
      }

      function drawTripCard(trip, tIdx, x, y, cardW, cardH, measured) {
        const { tripTitle, summaryText, cleanLearnings, titleH, summaryH } = measured;
        doc.roundedRect(x, y, cardW, cardH, 14).fillAndStroke("#FFFFFF", borderSoft);
        const badgeW = drawNumberBadge(x + 10, y + 8, tIdx + 1);
        const textX = x + 20 + badgeW;
        const bodyW = cardW - (textX - x) - 18;

        doc.font("Helvetica-Bold").fontSize(10).fillColor(textDark)
          .text(tripTitle, textX, y + 10, { width: cardW - (textX - x) - 110, lineGap: 2 });

        if (trip.driveLink) {
          doc.font("Helvetica-Bold").fontSize(8).fillColor(accent)
            .text("VIEW BROCHURE", x + cardW - 88, y + 13, { width: 74, align: "right", lineBreak: false, link: trip.driveLink });
        }

        let cursorY = y + 14 + titleH + 4;

        if (summaryText) {
          doc.font("Helvetica-Bold").fontSize(7.5).fillColor(textMuted)
            .text("SUMMARY", textX, cursorY, { characterSpacing: 1.1, lineBreak: false });
          cursorY += 11;
          doc.font("Helvetica").fontSize(9).fillColor(textDark)
            .text(summaryText, textX, cursorY, { width: bodyW, lineGap: 2 });
          cursorY += summaryH + 8;
        }

        if (cleanLearnings.length) {
          doc.font("Helvetica-Bold").fontSize(7.5).fillColor(textMuted)
            .text("TRIP HIGHLIGHTS", textX, cursorY, { characterSpacing: 1.1, lineBreak: false });
          cursorY += 11;
          cleanLearnings.forEach((learning) => {
            const line = `- ${learning}`;
            const lineH = doc.heightOfString(line, { width: bodyW - 10, lineGap: 2 });
            doc.font("Helvetica").fontSize(8.6).fillColor(textDark)
              .text(line, textX + 10, cursorY, { width: bodyW - 10, lineGap: 2 });
            cursorY += lineH + 2;
          });
        }
      }

      let lastCategory = null;
      trips.forEach((trip, tIdx) => {
        const category = String(trip.category || 'Other').trim() || 'Other';
        const measured = measureTripCard(trip, tIdx);
        if (category !== lastCategory) {
          // Keep a category heading with its first card. Measuring them as
          // one block prevents an orphaned heading at the foot of a page.
          ensureAnswerSpace(16 + measured.cardH + 8);
          doc.font("Helvetica-Bold").fontSize(10).fillColor(accent)
            .text(category, pageMargin, doc.y, { characterSpacing: 0.4, lineBreak: false });
          doc.y += 16;
          lastCategory = category;
        }
        ensureAnswerSpace(measured.cardH + 8);
        const rowTop = doc.y;
        drawTripCard(trip, tIdx, pageMargin, rowTop, contentW, measured.cardH, measured);
        doc.y = rowTop + measured.cardH + 8;
      });
      doc.moveDown(0.3);
    }
  }

  // Cancellation policy (additive, 2026-08-24) — admin-controlled show/hide
  // toggle + policy choice, resolved by the route layer from
  // TravelDiagnosticPublicForm.stylingConfigJson (see travel_diagnostics_public.js
  // resolveCancellationPolicyForForm). opts.cancellationPolicy is null
  // whenever the toggle is off or no policy is selected, so this section is
  // fully opt-in and invisible by default.
  const cancellationPolicy = opts?.cancellationPolicy || null;
  if (cancellationPolicy && Array.isArray(cancellationPolicy.tiers) && cancellationPolicy.tiers.length) {
    const headerH2 = 22 + (cancellationPolicy.description ? 16 : 0);
    ensureAnswerSpace(headerH2 + 40);
    doc.moveDown(0.4);
    doc.font("Helvetica-Bold").fontSize(10).fillColor(accent)
      .text("CANCELLATION POLICY", pageMargin, doc.y, { characterSpacing: 1.4 });
    doc.y += 8;
    doc.font("Helvetica-Bold").fontSize(14).fillColor(textDark)
      .text(cancellationPolicy.name || "Cancellation policy", pageMargin, doc.y, { width: contentW });
    doc.y += 5;
    if (cancellationPolicy.description) {
      doc.font("Helvetica").fontSize(9.5).fillColor(textMuted)
        .text(cancellationPolicy.description, pageMargin, doc.y, { width: contentW, lineGap: 2 });
      doc.y += doc.heightOfString(cancellationPolicy.description, { width: contentW, lineGap: 2 }) + 6;
    } else {
      doc.y += 4;
    }

    // Tier shape is { daysBeforeServiceStart: int, refundPercent: 0-100 },
    // canonically sorted largest daysBeforeServiceStart first (see
    // travel_cancellation_policies.js assertValidTiers) — render each as a
    // plain "N+ days before departure -> refund%" row rather than guessing
    // at a richer shape that doesn't exist on the model.
    cancellationPolicy.tiers.forEach((tier) => {
      const days = Number(tier?.daysBeforeServiceStart);
      const refund = Number(tier?.refundPercent);
      const label = Number.isFinite(days)
        ? `${days}+ days before departure`
        : "Cancellation window";
      const refundText = Number.isFinite(refund) ? `${refund}% refund` : "";
      doc.font("Helvetica-Bold").fontSize(9.5);
      const labelH = doc.heightOfString(label, { width: contentW - 130, lineGap: 2 });
      const rowH = Math.max(30, 14 + labelH + 10);
      ensureAnswerSpace(rowH + 6);
      const rowTop = doc.y;
      doc.roundedRect(pageMargin, rowTop, contentW, rowH, 10).fillAndStroke(answerBg, borderSoft);
      doc.font("Helvetica-Bold").fontSize(9.5).fillColor(textDark)
        .text(label, pageMargin + 12, rowTop + 10, { width: contentW - 130, lineGap: 2 });
      if (refundText) {
        doc.font("Helvetica-Bold").fontSize(9).fillColor(accent)
          .text(refundText, pageMargin + contentW - 106, rowTop + 11, { width: 94, align: "right", lineBreak: false });
      }
      doc.y = rowTop + rowH + 6;
    });
  }

  // Draw the footer on EVERY page, not just the last one — previously this
  // ran once after all content, which only ever touched the final buffered
  // page (pages 1..N-1 shipped with no footer at all on a multi-page
  // report). bufferPages + switchToPage lets us revisit each page now that
  // the full page count is known.
  const pageRange = doc.bufferedPageRange();
  for (let i = pageRange.start; i < pageRange.start + pageRange.count; i += 1) {
    doc.switchToPage(i);
    const footerY = doc.page.height - doc.page.margins.bottom - 32;
    doc.moveTo(50, footerY).lineTo(doc.page.width - 50, footerY).lineWidth(0.5).strokeColor("#bbb").stroke();
    doc.font("Helvetica").fontSize(8).fillColor("#777")
      .text(
        `Generated by ${brandLabel}. This report is informational; pricing and tier recommendations follow on consultation.`,
        50, footerY + 8, { width: doc.page.width - 100, align: "center" },
      );
  }

  doc.end();
  return bufPromise;
}

// ── TMC School-Readiness Report PDF (T8 — PRD §3.5) ──────────────────
//
// Renders the school-facing readiness report per PRD §3.5: a 10-section
// document built from:
//   - engineOutput        (state + icpTier + flags from T2 engine)
//   - narrative           (guarded LLM Job A output OR Layer-3 fallback
//                          from T7 — 6 string fields)
//   - standingFacts       (§3.5.5 config: trust / runway / academic_calendar
//                          / board_policy_hooks / assurance — literally
//                          injected by the renderer, never by the LLM)
//   - boardHook           (resolved §3.5.1 board policy hook string —
//                          empty when school's curriculum isn't on the
//                          map; renderer omits the line in that case)
//   - runwayDisplay       (resolved §3.5.2 runway display string for the
//                          school's geo_preference — used in §5 cost-of-
//                          waiting AND §8 assurance framing)
//   - schoolAnswers       (Q1-Q12 — used for cover page school name +
//                          contact name/role + ambition restatement)
//   - bookingUrl          (DD-5.4 — Google Meet slot picker URL OR config
//                          fallback URL; placeholder text if not provided)
//   - catalogueMatched    (NOT used for trip names — only present so a
//                          future "summary card" layout can pull aggregate
//                          metadata. Per PRD §3.5: never name a trip or
//                          destination in the school-facing report.)
//
// HARD CONTRACT (PRD §3.5):
//   - NEVER writes a trip name, destination, or price.
//   - Peer-proof numbers come from standingFacts.trust LITERALLY:
//       "over 50" schools / "more than 100,000" students since 2015 /
//       14018 last year / 12055 day / 1658 overnight / 305 international.
//     Numbers are NEVER inflated, NEVER blended into all-time totals
//     (§11.4 international stays honest at 305).
//   - Runway display + lead_days come from standingFacts.runway, never
//     hardcoded in the renderer.
//   - Board hook is rendered ONLY when boardHook is a non-empty string.
//
// Returns Promise<Buffer> (matches sibling renderers' contract).
// S52 — accepts `tenant` (optional) for the shared brand-kit selector
// (reads `tenant.subBrandConfigJson` → tmc block → headerColor) and
// `branding` (optional) for per-render explicit override (precedence
// layer 1). Pre-S52 the report used `SUB_BRAND_ACCENT.tmc` (#0B4F6C).
// The TMC report is always sub-brand "tmc" so the resolver always reads
// the tmc block; when neither tenant nor branding is supplied (legacy
// caller), the renderer falls back to INVOICE_BRAND_KIT_FALLBACKS.tmc
// (#1F4E79, the S13-aligned palette).
async function renderTmcReadinessReport({
  engineOutput = null,
  narrative = null,
  standingFacts = null,
  boardHook = "",
  runwayDisplay = "",
  schoolAnswers = null,
  bookingUrl = "",
  catalogueMatched = [], // kept on the API for forward-compat; not rendered as named trips per §3.5
  tenant = null,
  branding: brandingOverride = null,
} = {}) {
  // Defensively coerce — the route handler passes structured JSON but
  // a malformed call shouldn't bomb the PDF generation.
  const n = (narrative && typeof narrative === "object") ? narrative : {};
  const sa = (schoolAnswers && typeof schoolAnswers === "object") ? schoolAnswers : {};
  const sf = (standingFacts && typeof standingFacts === "object") ? standingFacts : {};
  const trust = (sf.trust && typeof sf.trust === "object") ? sf.trust : {};
  const assurance = (sf.assurance && typeof sf.assurance === "object") ? sf.assurance : {};
  const profile = (sa.school_profile && typeof sa.school_profile === "object") ? sa.school_profile : {};
  const contact = (sa.contact && typeof sa.contact === "object") ? sa.contact : {};

  const schoolName = String(profile.school_name || sa.school_name || "Your school").trim();
  const contactName = String(contact.contact_name || sa.contact_name || "").trim();
  const contactRole = String(contact.contact_role || sa.contact_role || "").trim();
  const eState = engineOutput && engineOutput.state ? String(engineOutput.state) : "";
  // engineOutput is allowed but never surfaces destinations / trip names.

  // PRD §3.5.3 verified peer-proof numbers. Pull from config when present;
  // fall back to PRD §11.4 verbatim. We render the figures literally — the
  // §11.4 honesty rule is "305 stays 305, never inflated, never blended."
  const schoolsSince2015 = String(trust.schools_served_since_2015 || "over 50");
  const studentsSince2015 = String(trust.students_moved_since_2015 || "more than 100,000");
  const studentsLastYear = Number.isFinite(Number(trust.students_moved_last_year))
    ? Number(trust.students_moved_last_year)
    : 14018;
  const dayStudents = Number.isFinite(Number(trust.day_students_last_year))
    ? Number(trust.day_students_last_year)
    : 12055;
  const overnightStudents = Number.isFinite(Number(trust.overnight_students_last_year))
    ? Number(trust.overnight_students_last_year)
    : 1658;
  const internationalStudents = Number.isFinite(Number(trust.international_students_last_year))
    ? Number(trust.international_students_last_year)
    : 305; // PRD §11.4 — honest at 305

  // The §3.6 assurance block reads from the config; empty fields are
  // OMITTED per PRD §3.5.5 — never filled with placeholder text.
  const supervisionRatio = String(assurance.supervision_ratio || "").trim();
  const tourDirectors = String(assurance.tour_directors || "").trim();
  const safetyRecord = String(assurance.safety_record_line || trust.safety_record_line || "").trim();
  const medicalProtocol = String(assurance.medical_emergency_protocol || "").trim();
  const vendorVetting = String(assurance.vendor_transport_vetting || "").trim();
  const governancePack = Array.isArray(assurance.governance_pack) ? assurance.governance_pack : [];

  // S52 — TMC readiness report is fixed sub-brand "tmc"; pull the header
  // color from the shared brand-kit selector so admin-curated palettes
  // cascade in via `tenant.subBrandConfigJson`. Per-render override via
  // `branding` is precedence layer 1.
  const { branding: tmcBranding } = resolveTravelHeaderBrandKit("tmc", {
    tenant,
    branding: brandingOverride,
  });
  const accent = tmcBranding.headerColor || INVOICE_BRAND_KIT_FALLBACKS.tmc.headerColor;

  // G105 — booking URL resolver. Precedence:
  //   1. Explicit `bookingUrl` arg from caller (e.g. env override).
  //   2. tenant.subBrandConfigJson.tmc.bookingLinkUrl (admin-curated).
  //   3. Empty string → renderer surfaces the "executive will reach out" fallback.
  let resolvedBookingUrl = String(bookingUrl || "").trim();
  if (!resolvedBookingUrl && tenant && typeof tenant.subBrandConfigJson === "string") {
    try {
      const parsedCfg = JSON.parse(tenant.subBrandConfigJson);
      const tmcCfg = parsedCfg && typeof parsedCfg === "object" ? parsedCfg.tmc : null;
      if (tmcCfg && typeof tmcCfg.bookingLinkUrl === "string" && tmcCfg.bookingLinkUrl) {
        resolvedBookingUrl = tmcCfg.bookingLinkUrl;
      }
    } catch (_e) { /* malformed cfg — keep empty */ }
  }

  // S65 — fetch the TMC sub-brand logo (if any) BEFORE drawing the cover.
  // pdfkit's doc.image() needs the buffer synchronously; resolve up front.
  const tmcLogoBuffer = tmcBranding.thumbnailUrl
    ? await module.exports.fetchLogoBuffer(tmcBranding.thumbnailUrl)
    : null;

  // Document scaffold.
  const doc = new PDFDocument({ size: "A4", margin: 44, bufferPages: true });
  const bufPromise = streamToBuffer(doc);
  const pageW = doc.page.width;
  const pageMargin = 44;
  const contentW = pageW - pageMargin * 2;
  const contentBottom = doc.page.height - 78;
  const summaryGap = 14;
  const summaryCardW = (contentW - summaryGap * 2) / 3;
  const insightBg = "#F7F9FC";
  const accentSoft = "#EAF2F8";
  const coverBandH = 132;
  const pageLabels = ["Overview"];
  let currentPageLabel = "Report";

  doc.on("pageAdded", () => {
    pageLabels.push(currentPageLabel);
  });

  function fitReadinessText(value, max = 110) {
    const s = String(value || "").trim();
    if (!s) return "—";
    return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
  }

  function drawTopMetricCard({ x, y, label, value, tone = accent, note = "" }) {
    doc.roundedRect(x, y, summaryCardW, 66, 8).fillAndStroke("#FFFFFF", BRAND.border);
    doc.rect(x, y, summaryCardW, 5).fill(tone);
    doc.font("Helvetica-Bold").fontSize(8).fillColor(BRAND.textMuted)
      .text(label, x + 12, y + 15, { width: summaryCardW - 24, lineBreak: false });
    doc.font("Helvetica-Bold").fontSize(13).fillColor(BRAND.textDark)
      .text(fitReadinessText(value, 42), x + 12, y + 30, { width: summaryCardW - 24, height: 17, ellipsis: true });
    if (note) {
      doc.font("Helvetica").fontSize(8.5).fillColor(BRAND.textMuted)
        .text(fitReadinessText(note, 70), x + 12, y + 49, { width: summaryCardW - 24, height: 11, ellipsis: true });
    }
  }

  function drawInsightPanel({ x, y, w, title, body, h = 82, maxChars = 220 }) {
    const panelBody = String(body || "").trim() || "—";
    const clippedPanelBody = fitReadinessText(String(panelBody || "").replace(/\s+/g, " ").trim(), maxChars);
    doc.roundedRect(x, y, w, h, 8).fillAndStroke(insightBg, BRAND.borderSoft);
    doc.rect(x, y, 5, h).fill(accent);
    doc.font("Helvetica-Bold").fontSize(10).fillColor(accent)
      .text(title, x + 18, y + 14, { width: w - 30, height: 14, ellipsis: true });
    doc.font("Helvetica").fontSize(10).fillColor(BRAND.textBody)
      .text(clippedPanelBody, x + 18, y + 31, { width: w - 30, height: h - 42, lineGap: 2, ellipsis: true });
  }

  function drawReadinessFooters() {
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const footerY = doc.page.height - 54;
      doc.rect(0, footerY - 20, doc.page.width, 74).fill("#FFFFFF");
      doc.moveTo(pageMargin, footerY).lineTo(pageW - pageMargin, footerY)
        .lineWidth(0.4).strokeColor(BRAND.border).stroke();
      doc.font("Helvetica").fontSize(7.5).fillColor(BRAND.textMuted)
        .text("TMC School Readiness Report", pageMargin, footerY + 9, {
          width: contentW / 2,
          lineBreak: false,
          height: 10,
        });
      doc.font("Helvetica").fontSize(7.5).fillColor(BRAND.textMuted)
        .text(`${pageLabels[i] || "Report"} | Page ${i + 1} of ${range.count}`, pageMargin, footerY + 9, {
          width: contentW,
          align: "right",
          lineBreak: false,
          height: 10,
        });
    }
  }

  // ── Section 1: Cover ────────────────────────────────────────────────
  doc.rect(0, 0, pageW, coverBandH).fill(accent);
  doc.save();
  doc.rect(0, coverBandH - 10, pageW, 10).fillOpacity(0.16).fill("#000");
  doc.restore();
  doc.fillColor("#fff").font("Helvetica-Bold").fontSize(13)
    .text("TMC", pageMargin, 28, { align: "left", characterSpacing: 1.8 });
  doc.font("Helvetica-Bold").fontSize(24)
    .text("Student Readiness Report", pageMargin, 48, { width: contentW - 120, lineBreak: false });
  doc.fillColor("#fff").font("Helvetica").fontSize(11)
    .text("A diagnostic-led summary for school leadership teams.", pageMargin, 82, { width: contentW - 120, lineBreak: false });
  doc.fillColor("#fff").font("Helvetica").fontSize(9)
    .text("Built for one-shot reading: what this means, why it matters, and what to do next.", pageMargin, 101, { width: contentW - 80, lineBreak: false });

  // S65 — embed brand logo in the cover band's top-right (80×40 fit box at
  // right edge). The 110px-tall cover band gives more vertical room than
  // the sibling renderers' 60px header, so we keep the same 80×40 fit slot
  // for visual consistency across all 5 travel PDFs. Fail-soft try/catch.
  if (tmcLogoBuffer) {
    try {
      const LOGO_W = 80;
      const LOGO_H = 40;
      const LOGO_X = pageW - LOGO_W - pageMargin;
      const LOGO_Y = 36;
      doc.image(tmcLogoBuffer, LOGO_X, LOGO_Y, { fit: [LOGO_W, LOGO_H] });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(
        `[pdfRenderer/S65] doc.image() rejected logo buffer (tmc-readiness): ${err && err.message ? err.message : err}`,
      );
    }
  }

  const profileTop = 156;
  const profileH = 112;
  const profileInnerX = pageMargin + 18;
  const profileInnerW = contentW - 36;
  const stateLabel = eState === "strong_match"
    ? "Strong readiness fit identified"
    : eState === "partial_match"
      ? "Partial readiness fit — see report"
      : "Custom concept recommended";
  const stateBadgeW = 166;
  const stateBadgeX = pageMargin + contentW - 18 - stateBadgeW;
  const schoolNameW = eState
    ? Math.max(140, stateBadgeX - profileInnerX - 12)
    : profileInnerW;

  doc.roundedRect(pageMargin, profileTop, contentW, profileH, 18).fillAndStroke("#FFFFFF", BRAND.border);
  doc.fillColor(BRAND.textDark).font("Helvetica-Bold").fontSize(18)
    .text(schoolName, profileInnerX, 176, {
      width: schoolNameW,
      lineBreak: false,
      ellipsis: true,
    });
  if (eState) {
    doc.roundedRect(stateBadgeX, 170, stateBadgeW, 22, 8)
      .fillAndStroke(accentSoft, BRAND.borderSoft);
    doc.fillColor(accent).font("Helvetica-Bold").fontSize(8.5)
      .text(stateLabel, stateBadgeX + 8, 176, {
        width: stateBadgeW - 16,
        height: 11,
        align: "center",
        lineBreak: false,
        ellipsis: true,
      });
  }
  doc.font("Helvetica").fontSize(10).fillColor(BRAND.textMuted)
    .text(`Prepared for ${contactName || "the leadership team"}${contactRole ? `, ${contactRole}` : ""}`, profileInnerX, 202, { width: profileInnerW, lineBreak: false, ellipsis: true });
  doc.roundedRect(pageMargin + 18, 222, 150, 42, 10).fillAndStroke("#FFFFFF", BRAND.borderSoft);
  doc.font("Helvetica-Bold").fontSize(7.5).fillColor(BRAND.textMuted)
    .text("REPORT DATE", pageMargin + 30, 232, { width: 126, lineBreak: false });
  doc.font("Helvetica-Bold").fontSize(10.5).fillColor(BRAND.textDark)
    .text(formatDate(new Date()), pageMargin + 30, 243, { width: 126 });
  doc.roundedRect(pageMargin + 178, 222, 160, 42, 10).fillAndStroke("#FFFFFF", BRAND.borderSoft);
  doc.font("Helvetica-Bold").fontSize(7.5).fillColor(BRAND.textMuted)
    .text("READINESS STATE", pageMargin + 190, 232, { width: 136, lineBreak: false });
  doc.font("Helvetica-Bold").fontSize(10.5).fillColor(BRAND.textDark)
    .text(eState ? eState.replace(/_/g, " ") : "profile generated", pageMargin + 190, 243, { width: 136 });
  doc.roundedRect(pageMargin + 348, 222, 148, 42, 10).fillAndStroke("#FFFFFF", BRAND.borderSoft);
  doc.font("Helvetica-Bold").fontSize(7.5).fillColor(BRAND.textMuted)
    .text("AUDIENCE", pageMargin + 360, 232, { width: 124, lineBreak: false });
  doc.font("Helvetica-Bold").fontSize(10.5).fillColor(BRAND.textDark)
    .text("School leadership", pageMargin + 360, 243, { width: 124 });
  doc.moveDown(2);
  doc.y = Math.max(doc.y, profileTop + profileH + 14);

  doc.font("Helvetica-Bold").fontSize(10).fillColor(accent)
    .text("AT A GLANCE", pageMargin, doc.y, { characterSpacing: 1.2 });
  doc.y += 18;
  const metricTop = doc.y;
  drawTopMetricCard({
    x: pageMargin,
    y: metricTop,
    label: "Readiness state",
    value: eState
      ? eState.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
      : "Profile generated",
    note: readinessStateNote(eState),
  });
  drawTopMetricCard({
    x: pageMargin + summaryCardW + summaryGap,
    y: metricTop,
    label: "Recommended tier",
    value: sa.recommended_tier || sa.recommendedTier || n.recommended_tier || "Advisor review",
    note: "Use this as the planning lane, not a destination pitch.",
  });
  drawTopMetricCard({
    x: pageMargin + (summaryCardW + summaryGap) * 2,
    y: metricTop,
    label: "Next conversation",
    value: resolvedBookingUrl ? "Book the walkthrough" : "Advisor follow-up",
    note: resolvedBookingUrl ? "PDF + call should move together." : "Executive shares the calendar next.",
  });
  doc.y = metricTop + 84;

  const reportPurposeTop = doc.y;
  drawInsightPanel({
    x: pageMargin,
    y: reportPurposeTop,
    w: contentW,
    h: 78,
    maxChars: 230,
    title: "What this report is for",
    body: "This is a readiness summary for the leadership team. It helps you decide whether to move now, what kind of programme your students are ready for, and what governance conversations need to happen next.",
  });
  doc.y = reportPurposeTop + 94;

  const ambitionPreview = String(n.ambition_restatement || "").trim();
  const waitingPreview = String(n.cost_of_waiting || "").trim();
  const halfInsightW = (contentW - 14) / 2;
  const previewTop = doc.y;
  drawInsightPanel({
    x: pageMargin,
    y: previewTop,
    w: halfInsightW,
    h: 80,
    maxChars: 150,
    title: "Core ambition",
    body: fitReadinessText(
      ambitionPreview || "The ambition summary appears here once the narrative is generated.",
      150,
    ),
  });
  drawInsightPanel({
    x: pageMargin + halfInsightW + 14,
    y: previewTop,
    w: halfInsightW,
    h: 80,
    maxChars: 150,
    title: "Why timing matters",
    body: fitReadinessText(
      waitingPreview || "The report explains the calendar and growth cost of waiting.",
      150,
    ),
  });
  doc.y = previewTop + 96;

  // ── Section 2: Your ambition, in your words ─────────────────────────
  renderTmcReportSection(doc, {
    num: 2,
    title: "Your ambition, in your words",
    body: n.ambition_restatement || "",
    accent,
  });

  // ── Section 3: Your students' readiness profile ─────────────────────
  renderTmcReportSection(doc, {
    num: 3,
    title: "Your students' readiness profile",
    body: n.readiness_profile || "",
    accent,
  });

  // ── Section 4: What becomes possible ────────────────────────────────
  renderTmcReportSection(doc, {
    num: 4,
    title: "What becomes possible",
    body: n.what_becomes_possible || "",
    accent,
  });

  // ── Section 5: The cost of waiting (+ runway append per PRD §3.5.2) ──
  let costBody = n.cost_of_waiting || "";
  if (runwayDisplay) {
    costBody = costBody
      ? `${costBody}\n\nPlanning runway for the trip you're considering: ${runwayDisplay}.`
      : `Planning runway for the trip you're considering: ${runwayDisplay}.`;
  }
  renderTmcReportSection(doc, {
    num: 5,
    title: "The cost of waiting",
    body: costBody,
    accent,
  });

  // ── Section 6: Schools already moving (peer-proof block §3.5.3) ─────
  // Literal injection from standingFacts. NEVER inflated. NEVER blended.
  // PRD §11.4 — international stays honest at 305.
  const peerBody = [
    `Since 2015, TMC has served ${schoolsSince2015} schools across India, moving ${studentsSince2015} students.`,
    `Last year alone, we moved ${studentsLastYear.toLocaleString("en-IN")} students — ${dayStudents.toLocaleString("en-IN")} on day programmes, ${overnightStudents.toLocaleString("en-IN")} on overnight domestic programmes, and ${internationalStudents} on international programmes.`,
    `International is our emerging tier — a smaller, more committed set of schools choosing it deliberately.`,
  ].join(" ");
  renderTmcReportSection(doc, {
    num: 6,
    title: "Schools already moving",
    body: peerBody,
    accent,
  });

  // ── Section 7: How this benefits your institution (+ board hook) ────
  let benefitBody = n.institutional_benefit || "";
  if (boardHook) {
    benefitBody = benefitBody
      ? `${benefitBody}\n\nCurriculum alignment: ${boardHook}`
      : `Curriculum alignment: ${boardHook}`;
  }
  renderTmcReportSection(doc, {
    num: 7,
    title: "How this benefits your institution",
    body: benefitBody,
    accent,
  });

  // ── Section 8: Your decision, de-risked (assurance §3.5.4) ──────────
  let assuranceBody = n.assurance_framing || "";
  const assuranceLines = [];
  if (supervisionRatio) assuranceLines.push(`Supervision: ${supervisionRatio}.`);
  if (tourDirectors) assuranceLines.push(`Tour directors: ${tourDirectors}.`);
  if (safetyRecord) assuranceLines.push(`Safety record: ${safetyRecord}.`);
  if (medicalProtocol) assuranceLines.push(`Medical/emergency: ${medicalProtocol}.`);
  if (vendorVetting) assuranceLines.push(`Vendor + transport: ${vendorVetting}.`);
  if (governancePack.length > 0) {
    assuranceLines.push(`Governance pack provided: ${governancePack.join("; ")}.`);
  }
  const assuranceCombined = assuranceBody
    ? [assuranceBody, ...assuranceLines].filter(Boolean).join("\n\n")
    : assuranceLines.join("\n");
  renderTmcReportSection(doc, {
    num: 8,
    title: "Your decision, de-risked",
    body: assuranceCombined,
    accent,
  });

  // ── Section 9: How TMC works ────────────────────────────────────────
  const howWeWorkBody = [
    `Every TMC trip starts with a diagnostic like the one you just completed. We never pick a destination first.`,
    `${schoolsSince2015} schools and ${studentsSince2015} students since 2015 is the operating record this model produced.`,
  ].join(" ");
  renderTmcReportSection(doc, {
    num: 9,
    title: "How TMC works",
    body: howWeWorkBody,
    accent,
  });

  // -- Section 10: Single CTA --------------------------------------------
  if (doc.y > doc.page.height - doc.page.margins.bottom - 120) {
    doc.addPage();
    doc.y = pageMargin;
  } else {
    doc.y += 12;
  }
  doc.roundedRect(pageMargin, doc.y, contentW, resolvedBookingUrl ? 106 : 92, 16)
    .fillAndStroke(accentSoft, BRAND.borderSoft);
  doc.font("Helvetica-Bold").fontSize(15).fillColor(accent)
    .text("Your next step", pageMargin + 18, doc.y + 16, { width: contentW - 36 });
  doc.font("Helvetica-Bold").fontSize(13).fillColor(BRAND.textDark)
    .text("Your students are ready.", pageMargin + 18, doc.y + 38, { width: contentW - 36 });
  doc.font("Helvetica").fontSize(10).fillColor(BRAND.textBody)
    .text(
      "The calendar is the only thing between this profile and a programme that runs next year. " +
      "Book a 30-minute conversation with the TMC team to walk through this report together.",
      pageMargin + 18,
      doc.y + 56,
      { width: contentW - 36 },
    );
  if (resolvedBookingUrl) {
    doc.font("Helvetica-Bold").fontSize(10).fillColor(accent)
      .text(`Book your slot: ${resolvedBookingUrl}`, pageMargin + 18, doc.y + 78, { width: contentW - 36 });
  } else {
    doc.font("Helvetica").fontSize(9).fillColor(BRAND.textMuted)
      .text(
        "Your TMC executive will reach out within one working day to share their calendar.",
        pageMargin + 18,
        doc.y + 78,
        { width: contentW - 36 },
      );
  }
  doc.y += resolvedBookingUrl ? 118 : 104;

  // Footer with attribution.
  const footerY = doc.page.height - doc.page.margins.bottom - 28;
  doc.moveTo(pageMargin, footerY).lineTo(pageW - pageMargin, footerY)
    .lineWidth(0.5).strokeColor(BRAND.border).stroke();
  doc.font("Helvetica").fontSize(8).fillColor(BRAND.textMuted)
    .text(
      "TMC — School Trips. Diagnostic-led, never destination-led. " +
      "Trust + runway + assurance figures verified by TMC; renderer-injected per readiness-report standing-facts policy.",
      pageMargin, footerY + 8, { width: contentW, align: "center" },
    );

  drawReadinessFooters();
  doc.end();
  return bufPromise;
}

/**
 * Helper for the TMC readiness report — renders one numbered section
 * with title + body, paginating when needed. Pure layout helper; never
 * touches engineOutput or names a trip. Body is plain text (no HTML).
 */
function renderTmcReportSection(doc, { num, title, body, accent }) {
  const pageMargin = 44;
  const pageW = doc.page.width;
  const contentW = pageW - pageMargin * 2;
  const contentBottom = doc.page.height - 78;
  const sectionSoft = "#F7FAFD";
  const text = String(body || "").trim() || "—";
  const textHeight = doc.heightOfString(text, {
    width: contentW - 66,
    align: "left",
    lineGap: 2.5,
  });
  const sectionHeight = Math.max(76, 32 + textHeight + 20);

  // Soft page-break guard — drop to next page if the section header
  // would otherwise sit at the very bottom.
  if (doc.y + sectionHeight > contentBottom) {
    doc.addPage();
    doc.y = pageMargin;
  }

  doc.y += 8;
  const startY = doc.y;
  doc.roundedRect(pageMargin, startY, contentW, sectionHeight, 8).fillAndStroke("#FFFFFF", BRAND.borderSoft);
  doc.rect(pageMargin, startY, 6, sectionHeight).fill(accent);
  doc.roundedRect(pageMargin + 18, startY + 12, 22, 22, 11).fill(accent);
  doc.font("Helvetica-Bold").fontSize(9).fillColor("#FFFFFF")
    .text(String(num), pageMargin + 26, startY + 18, { width: 7, align: "center", lineBreak: false, height: 10 });
  doc.font("Helvetica-Bold").fontSize(11.5).fillColor(accent)
    .text(title, pageMargin + 52, startY + 15, { width: contentW - 70, lineBreak: false, height: 15, ellipsis: true });
  doc.y = startY + 39;

  doc.font("Helvetica").fontSize(10).fillColor(BRAND.textBody)
    .text(text, pageMargin + 52, doc.y, {
      width: contentW - 66,
      align: "left",
      lineGap: 2.5,
    });
  doc.y = startY + sectionHeight + 8;
}

function readinessStateNote(state) {
  if (state === "strong_match") return "Clear signal to move to planning.";
  if (state === "partial_match") return "Good fit, with a few points to resolve.";
  if (state === "custom_concept") return "Needs a more tailored concept discussion.";
  return "Use the summary below to guide the next conversation.";
}

// ── Travel CRM — quote PDF (DD-5.6) ─────────────────────────────────
// S52 — optional second `opts` arg (back-compat with single-arg legacy
// callers) threads `opts.tenant` + `opts.branding` into the shared
// brand-kit selector. Precedence chain (highest first):
//   1. `quote.brandKit.accent` (pre-S52 inline override — preserved
//      so the existing quote-template callers keep working)
//   2. `opts.branding.*`        (S52 per-render explicit override)
//   3. `opts.tenant.subBrandConfigJson[subBrand]` (S52 admin config)
//   4. `opts.tenant.subBrandConfigJson` top-level (S52 admin config)
//   5. INVOICE_BRAND_KIT_FALLBACKS[subBrand]      (S52 hard-coded)
// Pre-S52 fallback was SUB_BRAND_ACCENT[sub]; the four travel sub-brands
// now share the S13-aligned palette through #5.
async function renderTravelQuotePdf(quote, opts = {}) {
  const q = quote || {};
  const sub = q.subBrand;
  const brandLabel = SUB_BRAND_LABEL[sub] || "Travel CRM";
  const { branding } = resolveTravelHeaderBrandKit(sub, opts);
  // Layer 1 — legacy `q.brandKit.accent` inline override still wins (back-
  // compat with pre-S52 quote-template callers). Layer 2 — branding.headerColor
  // from the shared selector. Layer 3 — hard-coded fallback (defensive — every
  // sub-brand has a fallback entry so this fires only on unknown sub-brand).
  const accent = (q.brandKit && q.brandKit.accent)
    || branding.headerColor
    || INVOICE_BRAND_KIT_FALLBACKS._generic.headerColor;
  const currency = q.currency || "INR";
  const rawItems = Array.isArray(q.items)
    ? q.items
    : Array.isArray(q.lines)
      ? q.lines
      : [];
  const items = rawItems;
  const taxTreatment = q.taxTreatment === "inclusive" ? "inclusive" : "exclusive";

  function fmt(n) {
    const v = Number(n) || 0;
    if (currency === "INR") return `₹${v.toFixed(2)}`;
    if (currency === "USD") return `$${v.toFixed(2)}`;
    if (currency === "GBP") return `£${v.toFixed(2)}`;
    return `${currency} ${v.toFixed(2)}`;
  }

  // S65 — resolve logo URL BEFORE drawing. Precedence:
  //   1. q.brandKit.logoUrl  — pre-S65 inline override (the quote-template
  //      caller could carry an explicit logo URL alongside the accent
  //      override). Honored if present to preserve back-compat with any
  //      template that supplied logoUrl.
  //   2. branding.thumbnailUrl — admin-curated via tenant.subBrandConfigJson.
  // Either way, the buffer is fetched through module.exports.fetchLogoBuffer
  // so vitest spies catch it. Fail-soft on any network / parse error.
  const quoteLogoUrl = (q.brandKit && q.brandKit.logoUrl) || branding.thumbnailUrl || null;
  const logoBuffer = quoteLogoUrl
    ? await module.exports.fetchLogoBuffer(quoteLogoUrl)
    : null;

  const doc = new PDFDocument({ size: "A4", margin: 50 });
  const bufPromise = streamToBuffer(doc);

  // Embed Poppins under the standard font names so every existing
  // doc.font("Helvetica"/-Bold) call uses it — fixes the ₹/→ glyph gaps and
  // modernises the type. `displayFont` (Poppins-Bold) is the "innovative" face
  // for the trip name. Best-effort: missing files → built-in Helvetica.
  // NODE_ENV==='test' keeps the built-in Helvetica so the unit tests' naive PDF
  // text extractor can read the content (an embedded TrueType subset encodes
  // glyph-ids, not readable text). Production/dev embed Poppins for the ₹ glyph.
  let displayFont = "Helvetica-Bold";
  try {
    const fsMod = require("fs");
    if (process.env.NODE_ENV !== "test"
      && fsMod.existsSync(QUOTE_FONTS.regular) && fsMod.existsSync(QUOTE_FONTS.semibold)) {
      doc.registerFont("Helvetica", QUOTE_FONTS.regular);
      doc.registerFont("Helvetica-Bold", QUOTE_FONTS.semibold);
      doc.registerFont("Helvetica-Oblique", QUOTE_FONTS.regular);
      // PDFKit pre-caches the default "Helvetica" at construction, which would
      // SHADOW the registration above — the regular weight kept rendering the
      // built-in WinAnsi font, so ₹ stayed "¹" in the unit/subtotal/HSN cells
      // (only the bold totals, never pre-cached, switched). Drop the cached
      // standard families so the next doc.font(...) loads the registered Poppins.
      if (doc._fontFamilies) {
        delete doc._fontFamilies["Helvetica"];
        delete doc._fontFamilies["Helvetica-Bold"];
        delete doc._fontFamilies["Helvetica-Oblique"];
      }
      if (fsMod.existsSync(QUOTE_FONTS.bold)) {
        doc.registerFont("QuoteDisplay", QUOTE_FONTS.bold);
        displayFont = "QuoteDisplay";
      } else {
        displayFont = "Helvetica-Bold";
      }
    }
  } catch (err) {
    console.warn(`[pdfRenderer] quote font embed failed (using built-in): ${err && err.message ? err.message : err}`);
  }

  // ── small private styling helpers (used by this renderer only) ───────
  // Mix a hex colour toward white by `amount` (0..1) to derive soft tints
  // for zebra rows / panels from the resolved brand accent. Fail-soft to
  // the source colour on any unparsable input.
  function tint(hex, amount) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
    if (!m) return hex;
    const int = parseInt(m[1], 16);
    const r = (int >> 16) & 255;
    const g = (int >> 8) & 255;
    const b = int & 255;
    const mix = (c) => Math.round(c + (255 - c) * amount);
    const to2 = (c) => mix(c).toString(16).padStart(2, "0");
    return `#${to2(r)}${to2(g)}${to2(b)}`;
  }

  const PAGE_W = doc.page.width;          // 595.28 on A4
  const ML = 50;                          // left margin
  const MR = PAGE_W - 50;                 // right edge (545.28)
  const INK = "#1A1F2B";                  // primary value text
  const MUTED = "#7B8290";                // muted labels / captions
  const HAIRLINE = "#E7E9EE";             // thin separators
  const ZEBRA = tint(accent, 0.92);       // very-light accent for striped rows
  const PANEL = "#F6F8FA";                // soft panel background

  // ── Branded header band ─────────────────────────────────────────────
  const HEADER_H = 92;
  doc.rect(0, 0, PAGE_W, HEADER_H).fill(accent);
  // a slim translucent-black base stripe gives the band a touch of depth
  doc.save();
  doc.rect(0, HEADER_H - 6, PAGE_W, 6).fillOpacity(0.18).fill("#000");
  doc.restore();
  doc.fillOpacity(1);

  doc.font("Helvetica-Bold").fontSize(22).fillColor("#FFFFFF")
    .text(brandLabel, ML, 24, { characterSpacing: 0.4, lineBreak: false });
  doc.font("Helvetica").fontSize(10).fillColor("#FFFFFF").fillOpacity(0.88)
    .text("TRAVEL PROPOSAL", ML, 54, { characterSpacing: 2.2, lineBreak: false });
  doc.fillOpacity(1);

  // S65 — embed brand logo into the header band's top-right (80×40 fit box).
  // Replaces the pre-S65 `[Logo: <url>]` text-placeholder that the quote
  // renderer used to emit when q.brandKit.logoUrl was set. Fail-soft: a
  // malformed buffer falls through to a logo-less header band.
  if (logoBuffer) {
    try {
      const LOGO_W = 96;
      const LOGO_H = 50;
      const LOGO_X = MR - LOGO_W;
      const LOGO_Y = (HEADER_H - 6 - LOGO_H) / 2;
      doc.image(logoBuffer, LOGO_X, LOGO_Y, { fit: [LOGO_W, LOGO_H], align: "right" });
    } catch (err) {
      console.warn(
        `[pdfRenderer/S65] doc.image() rejected logo buffer (quote): ${err && err.message ? err.message : err}`,
      );
    }
  } else if (opts.heroCaption) {
    // No logo → put the TRIP NAME (not a generic "QUOTE") top-right in the
    // display face, right-aligned, wrapping within the band's right third.
    doc.font(displayFont).fontSize(17).fillColor("#FFFFFF").fillOpacity(0.96)
      .text(sanitizePdfText(opts.heroCaption), MR - 250, 22, {
        width: 250, align: "right", height: 56, ellipsis: true,
      });
    doc.fillOpacity(1);
  }

  // ── Destination hero banner (keyless Wikipedia photo, best-effort) ───
  // Drawn only when the caller resolves a buffer via lib/destinationImage and
  // passes it as opts.heroBuffer (the quote route derives the destination from
  // the line items). Cover-fit inside a rounded rect + a soft bottom gradient
  // with the destination caption — gives the proposal a branded, visual feel
  // instead of a bare spreadsheet. Fail-soft: a bad buffer is skipped silently.
  let contentTop = HEADER_H + 24;
  if (opts.heroBuffer) {
    try {
      const BANNER_Y = HEADER_H + 8;
      const BANNER_H = 72;
      const BANNER_W = MR - ML;
      const RADIUS = 10;
      // Cover-fit: scale the source to fill the band, center, clip to the rect.
      const img = doc.openImage(opts.heroBuffer);
      const scale = Math.max(BANNER_W / img.width, BANNER_H / img.height);
      const drawW = img.width * scale;
      const drawH = img.height * scale;
      const dx = ML + (BANNER_W - drawW) / 2;
      const dy = BANNER_Y + (BANNER_H - drawH) / 2;
      doc.save();
      doc.roundedRect(ML, BANNER_Y, BANNER_W, BANNER_H, RADIUS).clip();
      doc.image(opts.heroBuffer, dx, dy, { width: drawW, height: drawH });
      // Bottom-up dark gradient for caption legibility.
      const grad = doc.linearGradient(ML, BANNER_Y + BANNER_H - 52, ML, BANNER_Y + BANNER_H);
      grad.stop(0, "#000000", 0).stop(1, "#000000", 0.66);
      doc.rect(ML, BANNER_Y + BANNER_H - 52, BANNER_W, 52).fill(grad);
      doc.restore();
      // Trip name caption (bottom-left) in the display font.
      if (opts.heroCaption) {
        doc.font(displayFont).fontSize(19).fillColor("#FFFFFF")
          .text(sanitizePdfText(opts.heroCaption), ML + 16, BANNER_Y + BANNER_H - 30, {
            width: BANNER_W - 32, align: "left", lineBreak: false, ellipsis: true,
          });
      }
      doc.fillColor(INK).fillOpacity(1);
      contentTop = BANNER_Y + BANNER_H + 12;
    } catch (err) {
      console.warn(
        `[pdfRenderer] quote hero image rejected (rendering without banner): ${err && err.message ? err.message : err}`,
      );
    }
  }

  // Faint full-page destination watermark (a SECOND city photo when available)
  // — fills the lower page with subtle visuals without consuming layout space;
  // the opaque table/zebra fills sit on top, so it only shows through the gaps
  // (notably behind the closing note). Best-effort.
  if (opts.watermarkBuffer) {
    try {
      const wmImg = doc.openImage(opts.watermarkBuffer);
      const wmW = PAGE_W * 0.84;
      const wmScale = wmW / wmImg.width;
      const wmH = wmImg.height * wmScale;
      const wmX = (PAGE_W - wmW) / 2;
      const wmY = doc.page.height - wmH - 110;
      doc.save();
      doc.opacity(0.05);
      doc.image(opts.watermarkBuffer, wmX, wmY, { width: wmW, height: wmH });
      doc.restore();
      doc.opacity(1);
    } catch (err) {
      console.warn(`[pdfRenderer] quote watermark image rejected: ${err && err.message ? err.message : err}`);
    }
  }

  // ── Customer block + quote-meta block ───────────────────────────────
  const metaTop = contentTop;
  const labelOpts = (w) => ({ width: w, align: "left" });

  // Left: "QUOTE FOR" customer card
  doc.font("Helvetica-Bold").fontSize(8).fillColor(MUTED)
    .text("QUOTE FOR", ML, metaTop, { characterSpacing: 1.6, ...labelOpts(240) });
  doc.font("Helvetica-Bold").fontSize(13).fillColor(INK)
    .text(q.customerName || "—", ML, metaTop + 13, labelOpts(260));
  doc.font("Helvetica").fontSize(9.5).fillColor(MUTED);
  if (q.customerEmail) doc.text(q.customerEmail, ML, doc.y + 1, labelOpts(260));
  if (q.customerPhone) doc.text(q.customerPhone, ML, doc.y + 1, labelOpts(260));
  const leftBottom = doc.y;

  // Right: quote-meta key/value rows, right-aligned with muted labels.
  const metaX = 330;
  const metaValW = MR - metaX;
  let mY = metaTop;
  const metaRow = (label, value, opts = {}) => {
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED)
      .text(String(label).toUpperCase(), metaX, mY, { width: 120, align: "left", characterSpacing: 1 });
    doc.font(opts.bold ? "Helvetica-Bold" : "Helvetica").fontSize(10).fillColor(opts.color || INK)
      .text(String(value), metaX + 120, mY - 1, { width: metaValW - 120, align: "right" });
    mY += 14;
  };
  metaRow("Quote #", q.quoteNumber || q.id || "—", { bold: true });
  metaRow("Issued", formatDate(q.issuedDate || new Date()));
  metaRow("Valid until", formatDate(q.validUntil));
  metaRow("Status", q.status || "Draft", { bold: true, color: accent });

  // Settle below whichever column is taller, then draw an accent rule.
  doc.y = Math.max(leftBottom, mY) + 14;
  const divY = doc.y;
  doc.moveTo(ML, divY).lineTo(MR, divY).lineWidth(2).strokeColor(accent).stroke();
  doc.moveDown(1);

  const isInterstate = !!q.placeOfSupplyInterstate;
  const isGstAware = items.some(
    (it) =>
      (typeof it.lineType === "string" && it.lineType.length > 0) ||
      Number(it.gstPercent) > 0,
  );

  // Section heading for the line items.
  doc.font("Helvetica-Bold").fontSize(11).fillColor(INK)
    .text("Proposal Details", ML, doc.y, { characterSpacing: 0.3 });
  doc.moveDown(0.5);

  const tableTop = doc.y;
  const colX = isGstAware
    ? {
      desc: 50,
      sac: 270,
      gst: 315,
      qty: 380,
      unit: 415,
      total: 475,
    }
    : {
      desc: 50,
      qty: 340,
      unit: 400,
      total: 470,
    };
  // Coloured/sectioned header row — filled accent band with white labels.
  const HEAD_H = 22;
  doc.rect(ML, tableTop, MR - ML, HEAD_H).fill(accent);
  const headTextY = tableTop + 7;
  doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#FFFFFF");
  doc.text("DESCRIPTION", colX.desc + 6, headTextY, { characterSpacing: 0.6 });
  if (isGstAware) {
    doc.text("SAC", colX.sac, headTextY, { width: 40, align: "left", characterSpacing: 0.6 });
    doc.text("TAX", colX.gst, headTextY, { width: 60, align: "right", characterSpacing: 0.6 });
    doc.text("QTY", colX.qty, headTextY, { width: 30, align: "right", characterSpacing: 0.6 });
    doc.text("UNIT", colX.unit, headTextY, { width: 55, align: "right", characterSpacing: 0.6 });
    doc.text("TOTAL", colX.total, headTextY, { width: 64, align: "right", characterSpacing: 0.6 });
  } else {
    doc.text("QTY", colX.qty, headTextY, { width: 50, align: "right", characterSpacing: 0.6 });
    doc.text("UNIT", colX.unit, headTextY, { width: 60, align: "right", characterSpacing: 0.6 });
    doc.text("TOTAL", colX.total, headTextY, { width: 69, align: "right", characterSpacing: 0.6 });
  }

  let rowY = tableTop + HEAD_H + 8;
  doc.font("Helvetica").fontSize(10).fillColor(INK);
  let computedSubtotal = 0;
  let rowIndex = 0;
  const ROW_H = 22;
  const normalisedLines = [];
  // G020 (PRD §3.2 FR-3.2.3) — render the quantity column with a dimension
  // suffix when the line carries dimension metadata. e.g. "4 pax" instead
  // of bare "4" when dimension="perPax". Falls through to bare qty when
  // dimension is null/unknown (back-compat with pre-G020 lines).
  function fmtQty(qty, dimension) {
    if (qty === 0) return "—";
    const n = String(qty);
    switch (dimension) {
      case "perPax": return `${n} pax`;
      case "perRoomPerNight": return `${n} rm-night`;
      case "perTrip": return `${n} trip`;
      case "flatRate": return n;
      default: return n;
    }
  }
  // Human-friendly label for a line's type, shown as a small caption under
  // the description. Falls through to nothing for unknown / absent types.
  function lineTypeLabel(lineType) {
    if (typeof lineType !== "string" || lineType.length === 0) return "";
    const map = {
      flight: "Flight",
      hotel: "Accommodation",
      transport: "Transport",
      activity: "Activity",
      meal: "Meals",
      visa: "Visa",
      insurance: "Insurance",
      guide: "Guide",
      package: "Package",
      service: "Service",
      fee: "Fee",
    };
    return map[lineType.toLowerCase()]
      || (lineType.charAt(0).toUpperCase() + lineType.slice(1));
  }
  // Draw the alternating-row background fill behind a row, then return.
  function zebra(y, h) {
    if (rowIndex % 2 === 1) {
      doc.save();
      doc.rect(ML, y - 4, MR - ML, h).fill(ZEBRA);
      doc.restore();
    }
    rowIndex += 1;
  }

  if (items.length === 0) {
    doc.save();
    doc.rect(ML, rowY - 4, MR - ML, ROW_H).fill(PANEL);
    doc.restore();
    doc.font("Helvetica-Oblique").fontSize(10).fillColor(MUTED)
      .text("No line items on this quote yet.", colX.desc + 6, rowY, { width: 480 });
    doc.font("Helvetica").fontSize(10);
    rowY += ROW_H;
  } else {
    for (const it of items) {
      if (rowY > 720) { doc.addPage(); rowY = 60; }
      const qty = Number(it.qty != null ? it.qty : it.quantity) || 0;
      const unit = Number(it.unitPrice) || 0;
      const total = it.totalPrice != null
        ? Number(it.totalPrice)
        : it.amount != null
          ? Number(it.amount)
          : qty * unit;
      computedSubtotal += total;
      const typeLabel = lineTypeLabel(it.lineType);
      // Measure the wrapped description up front so the row GROWS to fit it (+
      // the small type caption) — fixes the overlap where a 2-line description
      // collided with the caption and the next row.
      const descWidth = isGstAware ? 206 : 276;
      const descStr = sanitizePdfText(it.description || "—");
      doc.font("Helvetica").fontSize(9.5);
      const descH = doc.heightOfString(descStr, { width: descWidth });
      const captionH = typeLabel ? 10 : 0;
      const thisRowH = Math.max(ROW_H, descH + captionH + 7);
      zebra(rowY, thisRowH);
      if (isGstAware) {
        const sacCode = hsnSacMapper.sacForLineType(it.lineType);
        const gstPct = Number(it.gstPercent) || 0;
        const taxable = it.taxableValue != null
          ? Number(it.taxableValue)
          : total;
        const split = gstCalculation.computeGstSplit({
          taxableAmount: taxable,
          gstPercent: gstPct,
          isInterstate,
        });
        let gstCell = "—";
        if (gstPct > 0) {
          if (isInterstate) {
            gstCell = `${gstPct}% IGST ${fmt(split.igst)}`;
          } else {
            const half = gstPct / 2;
            const halfStr = Number.isInteger(half) ? String(half) : half.toFixed(1);
            gstCell = `${halfStr}+${halfStr}% CGST/SGST ${fmt(split.cgst + split.sgst)}`;
          }
        }
        normalisedLines.push({
          lineType: it.lineType,
          taxableValue: taxable,
          gstPercent: gstPct,
        });
        doc.font("Helvetica").fontSize(9.5).fillColor(INK);
        doc.text(descStr, colX.desc + 6, rowY, { width: descWidth });
        doc.fillColor(MUTED).fontSize(9);
        doc.text(sacCode == null ? "—" : sacCode, colX.sac, rowY, { width: 40, align: "left" });
        doc.fontSize(7.5);
        doc.text(gstCell, colX.gst, rowY, { width: 60, align: "right" });
        doc.fontSize(10).fillColor(INK);
        doc.text(fmtQty(qty, it.dimension), colX.qty, rowY, { width: 30, align: "right" });
        doc.fillColor(MUTED).text(unit === 0 ? "—" : fmt(unit), colX.unit, rowY, { width: 55, align: "right" });
        doc.font("Helvetica-Bold").fillColor(INK).text(fmt(total), colX.total, rowY, { width: 64, align: "right" });
        doc.font("Helvetica");
      } else {
        doc.font("Helvetica").fontSize(9.5).fillColor(INK);
        doc.text(descStr, colX.desc + 6, rowY, { width: descWidth });
        doc.fontSize(10);
        doc.text(fmtQty(qty, it.dimension), colX.qty, rowY, { width: 50, align: "right" });
        doc.fillColor(MUTED).text(unit === 0 ? "—" : fmt(unit), colX.unit, rowY, { width: 60, align: "right" });
        doc.font("Helvetica-Bold").fillColor(INK).text(fmt(total), colX.total, rowY, { width: 69, align: "right" });
        doc.font("Helvetica");
      }
      // Type caption directly BELOW the measured description — never overlaps.
      if (typeLabel) {
        doc.font("Helvetica").fontSize(7.5).fillColor(accent)
          .text(typeLabel.toUpperCase(), colX.desc + 6, rowY + descH + 1, { characterSpacing: 0.8, width: descWidth });
      }
      rowY += thisRowH;
      // thin separator between rows
      doc.moveTo(ML, rowY - 5).lineTo(MR, rowY - 5).lineWidth(0.4).strokeColor(HAIRLINE).stroke();
    }
  }
  doc.y = rowY + 6;

  const subtotal = q.subtotal != null ? Number(q.subtotal) : computedSubtotal;
  const gstAmount = q.gstAmount != null ? Number(q.gstAmount) : 0;
  const grandTotal = q.totalAmount != null
    ? Number(q.totalAmount)
    : (taxTreatment === "exclusive" ? subtotal + gstAmount : subtotal);

  // ── Totals: subtotal + tax lines above a prominent accent TOTAL box ──
  doc.moveDown(0.4);
  const TOT_X = 320;                       // left edge of the totals column
  const TOT_W = MR - TOT_X;               // width of the totals column
  const labelW = TOT_W - 110;
  let ty = doc.y;

  const totLine = (label, value) => {
    doc.font("Helvetica").fontSize(10).fillColor(MUTED)
      .text(label, TOT_X, ty, { width: labelW, align: "left" });
    doc.font("Helvetica").fontSize(10).fillColor(INK)
      .text(value, TOT_X + labelW, ty, { width: TOT_W - labelW, align: "right" });
    ty += 16;
  };
  totLine("Subtotal", fmt(subtotal));
  if (taxTreatment === "exclusive") {
    totLine("GST", fmt(gstAmount));
  }
  ty += 4;

  // Prominent filled accent box with the grand total in large bold white.
  const BOX_H = 38;
  doc.save();
  doc.rect(TOT_X, ty, TOT_W, BOX_H).fill(accent);
  doc.restore();
  doc.font("Helvetica").fontSize(9).fillColor("#FFFFFF").fillOpacity(0.9)
    .text("TOTAL", TOT_X + 12, ty + 8, { characterSpacing: 1.5, lineBreak: false });
  if (taxTreatment === "inclusive") {
    doc.fontSize(7).fillColor("#FFFFFF").fillOpacity(0.85)
      .text("INCLUDES GST", TOT_X + 12, ty + 22, { characterSpacing: 0.8, lineBreak: false });
  }
  doc.fillOpacity(1);
  doc.font("Helvetica-Bold").fontSize(17).fillColor("#FFFFFF")
    .text(fmt(grandTotal), TOT_X, ty + 10, { width: TOT_W - 12, align: "right", lineBreak: false });
  ty += BOX_H + 8;
  doc.y = ty;

  const hsnSummary = hsnSacMapper.groupLinesBySac(normalisedLines);
  if (hsnSummary.length > 0) {
    if (doc.y > 740) { doc.addPage(); }
    doc.moveDown(0.5);
    const summaryTop = doc.y;
    doc.font("Helvetica-Bold").fontSize(10).fillColor(INK)
      .text("HSN / SAC Summary", ML, summaryTop, { characterSpacing: 0.3 });
    let sy = summaryTop + 16;
    doc.font("Helvetica-Bold").fontSize(8).fillColor(MUTED);
    doc.text("SAC", 50, sy, { width: 50, align: "left", characterSpacing: 0.5 });
    doc.text("DESCRIPTION", 105, sy, { width: 230, align: "left", characterSpacing: 0.5 });
    doc.text("RATE", 340, sy, { width: 55, align: "right", characterSpacing: 0.5 });
    doc.text("TAXABLE VALUE", 400, sy, { width: 95, align: "right", characterSpacing: 0.5 });
    doc.text("LINES", 500, sy, { width: 45, align: "right", characterSpacing: 0.5 });
    sy += 12;
    doc.moveTo(50, sy).lineTo(545, sy).lineWidth(0.5).strokeColor(accent).stroke();
    sy += 6;
    doc.font("Helvetica").fontSize(9).fillColor(INK);
    for (const row of hsnSummary) {
      if (sy > 760) { doc.addPage(); sy = 60; }
      doc.fillColor(INK).fontSize(9);
      doc.text(row.sacCode, 50, sy, { width: 50, align: "left" });
      doc.text(row.description, 105, sy, { width: 230, align: "left" });
      doc.text(
        `${row.gstPercent}%`,
        340, sy, { width: 55, align: "right" },
      );
      doc.text(fmt(row.taxableValue), 400, sy, { width: 95, align: "right" });
      doc.text(String(row.count), 500, sy, { width: 45, align: "right" });
      sy += 15;
    }
    doc.y = sy + 2;
  }

  // ── Thank-you note + validity + signature ───────────────────────────
  // Flow inline (no forced y=690 anchor — that was the main 1-page→3-page
  // culprit). Only break to a new page if genuinely near the bottom.
  doc.moveDown(0.3);
  if (doc.y > 740) { doc.addPage(); }
  const noteTop = doc.y;
  doc.font("Helvetica-Bold").fontSize(11).fillColor(INK)
    .text("Thank you for considering us for your journey.", ML, noteTop, { width: MR - ML });
  doc.font("Helvetica").fontSize(9.5).fillColor(MUTED)
    .text(
      `This proposal is valid until ${formatDate(q.validUntil)}. `
        + "We would be delighted to tailor any detail to suit you.",
      ML, doc.y + 3, { width: MR - ML, lineGap: 1.5 },
    );

  doc.moveDown(0.3);
  // Footer rule is absolute-positioned at the page bottom; clamp the signature
  // so its label never crosses that rule (they were touching at ~750).
  const footerY = doc.page.height - doc.page.margins.bottom - 34;
  const sigY = Math.min(doc.y, footerY - 26);
  doc.moveTo(ML, sigY).lineTo(ML + 200, sigY).lineWidth(0.6).strokeColor(MUTED).stroke();
  doc.font("Helvetica").fontSize(8.5).fillColor(MUTED)
    .text("Authorised signature", ML, sigY + 5, { characterSpacing: 0.3, lineBreak: false });

  // ── Calm footer ─────────────────────────────────────────────────────
  // Anchored clear of the bottom margin so its two lines never overflow and
  // silently trigger a phantom extra page (the prior 3-page cause).
  doc.moveTo(ML, footerY).lineTo(MR, footerY).lineWidth(0.5).strokeColor(accent).stroke();
  doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(
    `Generated by ${brandLabel}  ·  Quote #${q.quoteNumber || q.id || "?"}  ·  Valid until ${formatDate(q.validUntil)}`,
    ML, footerY + 7, { width: MR - ML, align: "center", characterSpacing: 0.3, lineBreak: false },
  );
  doc.fontSize(7.5).fillColor(MUTED).text(
    "Pricing is subject to availability at the time of booking.",
    ML, footerY + 18, { width: MR - ML, align: "center", lineBreak: false },
  );

  doc.end();
  return bufPromise;
}

const generateTravelQuotePdf = renderTravelQuotePdf;

// ── Travel CRM — invoice PDF (Arc 2 #901 slice 2) ───────────────────

function docTypeHeader(docType) {
  switch (docType) {
    case "Proforma": return "PROFORMA INVOICE";
    case "CreditNote": return "CREDIT NOTE";
    case "DebitNote": return "DEBIT NOTE";
    case "TravelVoucher": return "TRAVEL VOUCHER";
    case "TaxInvoice":
    default:
      return "TAX INVOICE";
  }
}

function docTypeFooter(docType) {
  switch (docType) {
    case "Proforma":
      return "This is a Proforma Invoice — not a tax invoice. No GST credit allowed.";
    case "CreditNote":
      return "Credit Note — reduces customer payable";
    case "DebitNote":
      return "Debit Note — increases customer payable";
    case "TravelVoucher":
      return "Voucher — non-billable; document of service entitlement";
    case "TaxInvoice":
    default:
      return "This is a Tax Invoice as per GST Rules";
  }
}

const VOUCHER_FULFILLMENT_TYPES = new Set([
  "per_pax",
  "per_room",
  "per_night",
  "per_trip",
  "addon",
  "other",
]);

function voucherSubtypeForLine(lineType) {
  switch (lineType) {
    case "per_night":
    case "per_room":
      return "Hotel";
    case "per_pax":
      return "Activity";
    case "per_trip":
      return "Transfer";
    case "addon":
      return "Add-on";
    case "other":
      return "Service";
    default:
      return String(lineType || "Service");
  }
}

function formatVoucherServiceRange(startDate, endDate) {
  const start = startDate ? formatDate(startDate) : null;
  const end = endDate ? formatDate(endDate) : null;
  if (start && end) {
    if (start === end) return start;
    return `${start} → ${end}`;
  }
  return start || end || "—";
}

function extractTravellerListFromInvoice(invoice, lines) {
  if (invoice && invoice.travellerList) {
    if (Array.isArray(invoice.travellerList)) {
      const cleaned = invoice.travellerList
        .map((n) => String(n).trim())
        .filter(Boolean);
      if (cleaned.length > 0) return cleaned.join(", ");
    } else if (typeof invoice.travellerList === "string") {
      const s = invoice.travellerList.trim();
      if (s) return s;
    }
  }
  if (Array.isArray(lines)) {
    for (const line of lines) {
      if (!line || !line.notes) continue;
      const m = String(line.notes).match(/Travellers?:\s*(.+)/i);
      if (m && m[1].trim()) return m[1].trim();
    }
  }
  return "—";
}

async function renderTravelInvoicePdf(opts) {
  const { renderTravelInvoiceLayout } = require("./travelInvoicePdf");
  const o = opts || {};
  const invoice = o.invoice || {};
  const lines = Array.isArray(o.lines)
    ? o.lines
    : Array.isArray(invoice.lines)
      ? invoice.lines
      : [];
  const tenant = o.tenant || null;

  const sub = invoice.subBrand;
  const brandLabel = SUB_BRAND_LABEL[sub] || "Travel CRM";

  // S34 — resolve brand-kit colors from tenant.subBrandConfigJson with
  // per-sub-brand fallbacks. Caller can override per-render via opts.branding
  // (highest precedence, layer 1). When tenant or subBrandConfigJson is null,
  // we fall through to INVOICE_BRAND_KIT_FALLBACKS (sensible WCAG-AA per
  // sub-brand defaults, replicated from S13's itinerary-template selector
  // so colors are consistent across both surfaces).
  const cfg = parseInvoiceSubBrandConfig(tenant && tenant.subBrandConfigJson);
  const { fields: brandKit, source: brandSource } = resolveInvoiceBrandKit(cfg, sub);
  // Per-render explicit overrides win (precedence layer 1). Callers can pass
  // { branding: { headerColor: "#000", ... } } to opts to bypass the kit.
  const callerBranding = (o.branding && typeof o.branding === "object") ? o.branding : {};
  const subBrandConfig = cfg && cfg[sub] && typeof cfg[sub] === "object" && !Array.isArray(cfg[sub])
    ? cfg[sub]
    : {};
  const configuredLogo = subBrandConfig.logoUrl || subBrandConfig.wordmarkUrl ||
    subBrandConfig.logoDarkUrl || cfg.logoUrl || cfg.wordmarkUrl || cfg.logoDarkUrl;
  const configuredPrimaryColor = callerBranding.primaryColor || callerBranding.headerColor ||
    subBrandConfig.primaryColor || subBrandConfig.headerColor || cfg.primaryColor || cfg.headerColor || null;
  const configuredAccentColor = callerBranding.accentColor ||
    subBrandConfig.accentColor || cfg.accentColor || null;
  const configuredColors = Boolean(configuredPrimaryColor || configuredAccentColor);
  const branding = {
    ...brandKit,
    ...callerBranding,
    thumbnailUrl: callerBranding.thumbnailUrl || brandKit.thumbnailUrl ||
      configuredLogo || (tenant && tenant.logoUrl) || null,
  };

  // S51 — fetch the per-sub-brand logo (if any) BEFORE we start drawing.
  // pdfkit's doc.image() needs the buffer synchronously, so we resolve the
  // remote URL up front. Goes through module.exports.fetchLogoBuffer so
  // unit tests can vi.spyOn(...) the seam without reaching into axios.
  // Fail-soft: on any error, the helper returns null and we render a
  // logo-less header band (back-compat with pre-S51 output).
  let logoBuffer = null;
  // Try the active sub-brand's preferred asset first, then its alternate logo
  // variants, configured fallback, and finally this tenant's legacy logo. A
  // stale BrandKit URL must not hide another usable logo for the same tenant.
  const logoCandidates = [
    ...(Array.isArray(callerBranding.logoCandidates) ? callerBranding.logoCandidates : []),
    branding.thumbnailUrl,
    configuredLogo,
    tenant && tenant.logoUrl,
  ].filter((url, index, urls) => typeof url === "string" && url.trim() && urls.indexOf(url) === index);
  for (const logoUrl of logoCandidates) {
    const local = /^\/uploads\/brand-kits\/([0-9]+)\/([a-z0-9_-]+)\/([a-zA-Z0-9._-]+)$/.exec(logoUrl);
    if (local) {
      if (!tenant || Number(local[1]) !== Number(tenant.id)) continue;
      try {
        const fs = require("fs/promises");
        logoBuffer = await fs.readFile(nodePath.join(__dirname, "..", "uploads", "brand-kits", ...local.slice(1)));
      } catch (_) { /* try the next tenant-scoped logo */ }
    } else if (/^https?:\/\//i.test(logoUrl)) {
      logoBuffer = await module.exports.fetchLogoBuffer(logoUrl);
    } else {
      // Older tenant logos use /api/uploads/branding/tenant-<id>/... paths,
      // which need the shared local-upload resolver rather than an HTTP fetch.
      logoBuffer = await resolveProfessionalInvoiceLogo(logoUrl);
    }
    if (logoBuffer) break;
  }
  return renderTravelInvoiceLayout({
    invoice, lines, tenant, logoBuffer, brandLabel,
    voucher: invoice.docType === "TravelVoucher" ? {
      travellers: extractTravellerListFromInvoice(invoice, lines),
      lines: lines.filter((line) => line && VOUCHER_FULFILLMENT_TYPES.has(line.lineType || "other"))
        .map((line) => ({
          subtype: voucherSubtypeForLine(line.lineType),
          description: line.description || "—",
          confirmation: line.bookingRef || line.pnr || "—",
          serviceDate: formatVoucherServiceRange(line.serviceStartDate, line.serviceEndDate),
        })),
    } : null,
    title: invoice.subBrand === "tmc" && (!invoice.docType || invoice.docType === "TaxInvoice")
      ? "INVOICE" : docTypeHeader(invoice.docType || "TaxInvoice"),
    footerText: invoice.subBrand === "tmc" && (!invoice.docType || invoice.docType === "TaxInvoice")
      ? "" : docTypeFooter(invoice.docType || "TaxInvoice"),
    branding: { ...branding, source: brandSource, configuredColors,
      primaryColor: configuredPrimaryColor, accentColor: configuredAccentColor,
      identity: { ...cfg, ...subBrandConfig, ...(o.identity || {}) } },
    applyFonts: applyRupeeCapableFonts, streamToBuffer, formatDate,
  });
}

const generateTravelInvoicePdf = renderTravelInvoicePdf;

// ─── G036 — Supplier PO PDF renderer ─────────────────────────────────
//
// Renders a TravelPurchaseOrder for printing / supplier dispatch. Mirrors
// the structure of renderTravelInvoicePdf: brand-coloured header band,
// supplier "Ship To" block, line items table, totals panel, payment terms
// footer.
//
// Inputs:
//   purchaseOrder: { id, poNumber, status, currency, subtotal, taxAmount,
//                    totalAmount, notes, sentAt, acknowledgedAt,
//                    fulfilledAt, createdAt, bookingId, supplier? }
//   supplier:      { id, name, subBrand, supplierCategory, contactPerson,
//                    phone, email, gstin, addressLine, paymentTermsDays }
//   lines:         [{ lineType, description, quantity, unitPrice,
//                     lineTotal, pnr, bookingRef, sortOrder }]
//   tenant:        { id, name, subBrandConfigJson } (subBrandConfig drives
//                    header colour via the existing brand-kit selector)
//   tenantSubBrand: explicit sub-brand override (passed by route — equals
//                    supplier.subBrand). Falls back to "_generic".
//
// Returns: Promise<Buffer> of the rendered PDF.
async function renderSupplierPo(opts) {
  const o = opts || {};
  const po = o.purchaseOrder || {};
  const supplier = o.supplier || {};
  const lines = Array.isArray(o.lines) ? o.lines : [];
  const tenant = o.tenant || null;
  const sub = o.tenantSubBrand || supplier.subBrand || null;

  // Re-use the same brand-kit selector the invoice renderer uses. Falls
  // back to INVOICE_BRAND_KIT_FALLBACKS._generic when no sub-brand match.
  const cfg = parseInvoiceSubBrandConfig(tenant && tenant.subBrandConfigJson);
  const { fields: brandKit } = resolveInvoiceBrandKit(cfg, sub);
  const accent = brandKit.headerColor || INVOICE_BRAND_KIT_FALLBACKS._generic.headerColor;
  const primaryColor = brandKit.primaryColor || INVOICE_BRAND_KIT_FALLBACKS._generic.primaryColor;
  const brandLabel = SUB_BRAND_LABEL[sub] || (tenant && tenant.name) || "Travel CRM";

  const currency = po.currency || "INR";
  function fmt(n) {
    const v = Number(n) || 0;
    if (currency === "INR") return `₹${v.toFixed(2)}`;
    if (currency === "USD") return `$${v.toFixed(2)}`;
    if (currency === "GBP") return `£${v.toFixed(2)}`;
    return `${currency} ${v.toFixed(2)}`;
  }

  const doc = new PDFDocument({
    size: "A4",
    margin: 50,
    info: { Producer: "Globussoft CRM (supplier-po)" },
  });
  applyRupeeCapableFonts(doc); // ₹ glyph fix — built-in Helvetica renders ₹ as "¹"
  const bufPromise = streamToBuffer(doc);

  // ── Header band ──
  doc.rect(0, 0, doc.page.width, 60).fill(accent);
  doc.font("Helvetica-Bold").fontSize(18).fillColor("#fff")
    .text(brandLabel, 50, 22, { align: "left" });
  doc.fillColor("#fff").fontSize(10).text("Purchase Order", 50, 42, { align: "left" });

  // ── Meta block (top-right) ──
  const metaTop = 80;
  doc.font("Helvetica-Bold").fontSize(18).fillColor("#111")
    .text("Purchase Order", 380, metaTop, { width: 165, align: "right" });
  doc.font("Helvetica").fontSize(10).fillColor("#333");
  doc.text(`PO #: ${po.poNumber || po.id || "—"}`, 380, metaTop + 26, { width: 165, align: "right" });
  doc.text(
    `Issued: ${formatDate(po.createdAt || new Date())}`,
    380, metaTop + 40, { width: 165, align: "right" },
  );
  doc.text(`Status: ${po.status || "draft"}`, 380, metaTop + 54, { width: 165, align: "right" });
  if (po.sentAt) {
    doc.text(`Sent: ${formatDate(po.sentAt)}`, 380, metaTop + 68, { width: 165, align: "right" });
  }

  // ── "Ship To" supplier block (top-left) ──
  doc.font("Helvetica-Bold").fontSize(11).fillColor("#111").text("Supplier", 50, metaTop);
  doc.font("Helvetica").fontSize(10).fillColor("#222");
  doc.text(supplier.name || "—", 50, metaTop + 18);
  if (supplier.contactPerson) doc.text(supplier.contactPerson, 50, doc.y);
  if (supplier.email) doc.text(supplier.email, 50, doc.y);
  if (supplier.phone) doc.text(supplier.phone, 50, doc.y);
  if (supplier.addressLine) doc.text(supplier.addressLine, 50, doc.y, { width: 320 });
  if (supplier.gstin) doc.text(`GSTIN: ${supplier.gstin}`, 50, doc.y);

  doc.y = Math.max(doc.y, metaTop + 110);
  doc.moveDown(0.6);
  const divY = doc.y;
  doc.moveTo(50, divY).lineTo(545, divY).lineWidth(0.7).strokeColor(accent).stroke();
  doc.moveDown(0.8);

  // ── Line items table ──
  const tableTop = doc.y;
  const colX = { desc: 50, type: 280, qty: 360, unit: 410, total: 475 };
  doc.font("Helvetica-Bold").fontSize(10).fillColor("#333");
  doc.text("Description", colX.desc, tableTop, { width: 225 });
  doc.text("Type", colX.type, tableTop, { width: 75, align: "left" });
  doc.text("Qty", colX.qty, tableTop, { width: 40, align: "right" });
  doc.text("Unit", colX.unit, tableTop, { width: 60, align: "right" });
  doc.text("Amount", colX.total, tableTop, { width: 70, align: "right" });
  doc.moveTo(50, tableTop + 14).lineTo(545, tableTop + 14).lineWidth(0.5).strokeColor("#bbb").stroke();

  let rowY = tableTop + 22;
  doc.font("Helvetica").fontSize(10).fillColor("#222");
  let computedSubtotal = 0;
  let computedTax = 0;
  let computedTotal = 0;
  if (lines.length === 0) {
    doc.fillColor("#777").text("(No lines on this PO yet.)", colX.desc, rowY, { width: 480 });
    rowY += 18;
  } else {
    for (const line of lines) {
      if (rowY > 700) { doc.addPage(); rowY = 60; }
      const qty = Number(line.quantity) || 0;
      const unit = Number(line.unitPrice) || 0;
      const total = line.lineTotal != null ? Number(line.lineTotal) : qty * unit;
      computedTotal += total;
      if (line.lineType === "service") computedSubtotal += total;
      if (line.lineType === "tax") computedTax += total;
      doc.fillColor("#222");
      const descMain = String(line.description || "—");
      doc.text(descMain, colX.desc, rowY, { width: 225 });
      // Render PNR/bookingRef as a secondary line under the description
      // when present (supplier-reconciliation cue).
      const reconParts = [];
      if (line.pnr) reconParts.push(`PNR ${line.pnr}`);
      if (line.bookingRef) reconParts.push(`Ref ${line.bookingRef}`);
      if (reconParts.length > 0) {
        doc.fillColor("#666").fontSize(8);
        doc.text(reconParts.join(" • "), colX.desc, doc.y, { width: 225 });
        doc.fontSize(10).fillColor("#222");
      }
      doc.text(String(line.lineType || "service"), colX.type, rowY, { width: 75 });
      doc.text(qty === 0 ? "—" : String(qty), colX.qty, rowY, { width: 40, align: "right" });
      doc.text(unit === 0 ? "—" : fmt(unit), colX.unit, rowY, { width: 60, align: "right" });
      doc.text(fmt(total), colX.total, rowY, { width: 70, align: "right" });
      rowY = Math.max(rowY + 20, doc.y + 4);
    }
  }
  doc.y = rowY + 4;

  // ── Totals panel (bottom-right) ──
  const subtotalShown = po.subtotal != null ? Number(po.subtotal) : computedSubtotal;
  const taxShown = po.taxAmount != null ? Number(po.taxAmount) : computedTax;
  const totalShown = po.totalAmount != null ? Number(po.totalAmount) : computedTotal;

  doc.moveDown(0.5);
  const totalsY = doc.y;
  doc.moveTo(350, totalsY).lineTo(545, totalsY).lineWidth(0.5).strokeColor("#bbb").stroke();
  let ty = totalsY + 8;
  doc.font("Helvetica").fontSize(10).fillColor("#333");
  doc.text("Subtotal", 350, ty, { width: 95, align: "right" });
  doc.text(fmt(subtotalShown), 450, ty, { width: 95, align: "right" });
  ty += 16;
  if (taxShown !== 0) {
    doc.text("Tax", 350, ty, { width: 95, align: "right" });
    doc.text(fmt(taxShown), 450, ty, { width: 95, align: "right" });
    ty += 16;
  }
  doc.moveTo(350, ty).lineTo(545, ty).lineWidth(0.5).strokeColor("#bbb").stroke();
  ty += 6;
  doc.font("Helvetica-Bold").fontSize(11).fillColor(primaryColor);
  doc.text("PO Total", 350, ty, { width: 95, align: "right" });
  doc.fillColor("#111");
  doc.text(fmt(totalShown), 450, ty, { width: 95, align: "right" });
  ty += 18;
  doc.y = ty + 8;

  // ── Payment terms footer ──
  doc.moveDown(1);
  const termsY = doc.y;
  doc.font("Helvetica-Bold").fontSize(10).fillColor("#333").text("Payment Terms", 50, termsY);
  const termsText = supplier.paymentTermsDays
    ? `Net ${supplier.paymentTermsDays} days from PO issue date.`
    : "As agreed with supplier.";
  doc.font("Helvetica").fontSize(9).fillColor("#555").text(termsText, 50, termsY + 14, { width: 495 });

  if (po.notes) {
    doc.moveDown(1);
    doc.font("Helvetica-Bold").fontSize(10).fillColor("#333").text("Notes", 50, doc.y);
    doc.font("Helvetica").fontSize(9).fillColor("#555").text(String(po.notes), 50, doc.y, { width: 495 });
  }

  doc.moveDown(1);
  doc.font("Helvetica-Oblique").fontSize(9).fillColor("#444").text(
    "This purchase order is issued pursuant to the supplier agreement. Please acknowledge by quoting the PO number on any correspondence.",
    50, doc.y, { width: 495 },
  );

  const footerY = doc.page.height - doc.page.margins.bottom - 24;
  doc.moveTo(50, footerY).lineTo(doc.page.width - 50, footerY).lineWidth(0.4).strokeColor("#bbb").stroke();
  const tenantLine = tenant && tenant.name ? `${tenant.name} — ` : "";
  doc.font("Helvetica").fontSize(8).fillColor("#777").text(
    `${tenantLine}${brandLabel} — Purchase Order #${po.poNumber || po.id || "?"}.`,
    50, footerY + 6, { width: doc.page.width - 100, align: "center" },
  );

  doc.end();
  return bufPromise;
}

async function resolveProfessionalInvoiceLogo(logoUrl) {
  const fs = require("fs");
  const { localLogoDiskPath, isLogoTooLarge } = require("../lib/tenantLogo");
  let logo = null;
  const inlineImage = typeof logoUrl === "string"
    ? /^data:image\/(?:png|jpe?g|webp|gif|svg\+xml);base64,([a-z0-9+/=\s]+)$/i.exec(logoUrl)
    : null;
  if (inlineImage) {
    const inlineBuffer = Buffer.from(inlineImage[1].replace(/\s/g, ""), "base64");
    if (inlineBuffer.length <= LOGO_FETCH_MAX_BYTES) logo = inlineBuffer;
  } else if (typeof logoUrl === "string" && /^https?:\/\//i.test(logoUrl)) {
    // Uploaded logos may be stored in private OCI/S3 buckets. Fetch those
    // through the configured object-storage credentials first; a plain HTTP
    // request cannot read a private object even though the tenant's URL is
    // valid. Keep the public-URL fetch as a fallback for externally hosted
    // tenant logos.
    try {
      const storage = require("./s3Service");
      // Ignore cache-busting query parameters when matching a configured
      // OCI/S3 object URL to its storage key.
      let storageUrl = logoUrl;
      try {
        const parsedUrl = new URL(logoUrl);
        storageUrl = `${parsedUrl.origin}${parsedUrl.pathname}`;
      } catch (_e) {
        // Keep the original URL; extractKeyFromUrl will reject malformed input.
      }
      const objectKey = storage.extractKeyFromUrl(storageUrl);
      if (objectKey) {
        const object = await storage.getObjectStream(objectKey);
        const stream = object?.stream;
        if (stream && typeof stream[Symbol.asyncIterator] === "function") {
          const chunks = [];
          let totalBytes = 0;
          for await (const chunk of stream) {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += bytes.length;
            if (totalBytes > LOGO_FETCH_MAX_BYTES) {
              stream.destroy?.();
              chunks.length = 0;
              break;
            }
            chunks.push(bytes);
          }
          if (totalBytes > 0 && totalBytes <= LOGO_FETCH_MAX_BYTES) {
            logo = Buffer.concat(chunks, totalBytes);
          }
        }
      }
    } catch (_e) {
      // Fall through to the public URL fetch below.
    }
    if (!logo) logo = await module.exports.fetchLogoBuffer(logoUrl);
  } else {
    const diskPath = localLogoDiskPath(logoUrl, nodePath.join(__dirname, ".."));
    if (diskPath) {
      try {
        if (fs.existsSync(diskPath)) logo = fs.readFileSync(diskPath);
      } catch (_e) {
        logo = null;
      }
    }
  }
  if (logo && !isLogoTooLarge(logo)) {
    const isPng = logo[0] === 0x89 && logo[1] === 0x50 && logo[2] === 0x4e && logo[3] === 0x47;
    const isJpeg = logo[0] === 0xff && logo[1] === 0xd8;
    try {
      // Trim empty canvas around the artwork before embedding it. Tenant logos
      // often include generous transparent or white padding, making a nominal
      // 48 pt logo look tiny. Normalize every upload to a compact PNG so PDFKit
      // handles PNG, JPEG, WebP, GIF, and SVG consistently.
      const sharp = require("sharp");
      const image = sharp(logo, { limitInputPixels: 5_000_000 });
      const normalizedLogo = await image
        .trim({ threshold: 12 })
        .resize({ width: 512, height: 512, fit: "inside", withoutEnlargement: true })
        .png()
        .toBuffer();
      if (normalizedLogo.length <= LOGO_FETCH_MAX_BYTES && !isLogoTooLarge(normalizedLogo)) {
        return normalizedLogo;
      }
    } catch (_e) {
      // Some PDFKit-valid PNG/JPEG files use uncommon encoding details Sharp
      // cannot decode. Keep those supported source bytes as a fallback.
    }
    if (isPng || isJpeg) return logo;
  }
  // Invoice PDFs must never substitute a shared/default logo. A missing or
  // invalid tenant logo should produce a text-only brand header instead of
  // leaking another tenant/product identity into this invoice.
  return null;
}

// Reference-matched Wellness invoice renderer. This is deliberately separate from
// the legacy renderer so Generic and Travel invoice documents remain stable.
function professionalInvoiceSetting(settings, keys) {
  const source = Array.isArray(settings)
    ? settings.reduce((result, row) => {
      if (row?.key) result[row.key] = row.value;
      return result;
    }, {})
    : (settings || {});
  for (const key of keys) {
    const value = source[key];
    if (value != null && String(value).trim()) return String(value).trim();
  }
  return "";
}

function professionalInvoiceColor(value, fallback = "#265855") {
  const color = String(value || "").trim();
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  if (/^#[0-9a-f]{3}$/i.test(color)) {
    return `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`;
  }
  return fallback;
}

function professionalInvoiceDate(value, locale) {
  if (!value) return "-";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleDateString(locale || "en-IN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function professionalInvoiceLines(invoice) {
  let lines = Array.isArray(invoice?.lineItems) ? invoice.lineItems : null;
  if (!lines && typeof invoice?.lineItemsJson === "string") {
    try {
      const parsed = JSON.parse(invoice.lineItemsJson);
      lines = Array.isArray(parsed) ? parsed : [];
    } catch (_e) {
      lines = [];
    }
  }
  if (lines?.length) return lines.filter(Boolean);
  const amount = Number(invoice?.amount) || 0;
  return [{
    type: "service",
    name: invoice?.description || invoice?.notes || "",
    description: "",
    quantity: 1,
    unitPrice: amount,
    amount,
  }];
}

function professionalInvoiceLineAmount(line) {
  const amount = Number(line?.amount);
  if (Number.isFinite(amount)) return amount;
  return (Number(line?.quantity) || 1) * (Number(line?.unitPrice) || 0);
}

function fitReferenceInvoiceMetadataFont(doc, value, maxWidth, initialSize = 9.2, minimumSize = 7.2) {
  let fontSize = initialSize;
  doc.fontSize(fontSize);
  while (fontSize > minimumSize && doc.widthOfString(value) > maxWidth) {
    fontSize = Math.max(minimumSize, Number((fontSize - 0.2).toFixed(2)));
    doc.fontSize(fontSize);
  }
  return fontSize;
}

async function renderProfessionalWellnessInvoicePdf(invoice, contact, clinic, options = {}) {
  const opts = options || {};
  const doc = new PDFDocument({ size: "A4", margin: 50, bufferPages: true });
  applyRupeeCapableFonts(doc);
  const bufPromise = streamToBuffer(doc);
  const c = safeClinic(clinic);
  const tenant = opts.tenant || {};
  const settings = opts.settings || {};
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const width = right - left;
  const currency = opts.currency || tenant.defaultCurrency || "INR";
  const locale = opts.locale || tenant.locale || "en-IN";
  const accent = professionalInvoiceColor(
    tenant.brandColor
      || professionalInvoiceSetting(settings, ["invoice.brandColor", "branding.color", "branding.primaryColor"])
      || tenant.themeColor
      || professionalInvoiceSetting(settings, ["invoice.themeColor", "branding.themeColor"]),
  );
  const border = "#D6E3E0";
  const pale = "#F2F8F6";
  const brandName = professionalInvoiceSetting(settings, ["invoice.brandName", "branding.name", "company.name"])
    || tenant.name
    || c.name;
  const tagline = professionalInvoiceSetting(settings, ["invoice.tagline", "branding.tagline", "company.tagline"]);
  const companyAddress = professionalInvoiceSetting(settings, [
    "invoice.companyAddress", "invoice.address", "branding.address", "company.address", "businessAddress",
  ]) || [c.addressLine, [c.city, c.state, c.pincode].filter(Boolean).join(", "), c.country]
    .filter(Boolean).join("\n");
  const companyPhone = professionalInvoiceSetting(settings, ["invoice.companyPhone", "branding.phone", "company.phone"]) || c.phone;
  const companyEmail = professionalInvoiceSetting(settings, ["invoice.companyEmail", "branding.email", "company.email"])
    || c.email || tenant.ownerEmail;
  const companyWebsite = professionalInvoiceSetting(settings, ["invoice.companyWebsite", "branding.website", "company.website"]);
  const invoiceNumber = invoice?.invoiceNum || invoice?.id || "-";
  const status = String(invoice?.status || "UNPAID").replace(/_/g, " ").toUpperCase();
  const issueDate = professionalInvoiceDate(invoice?.issuedDate || invoice?.createdAt, locale);
  const dueDate = professionalInvoiceDate(invoice?.dueDate, locale);
  const patientName = invoice?.customerName || contact?.name || "";
  const patientPhone = invoice?.customerPhone || contact?.phone || "";
  const patientEmail = invoice?.customerEmail || contact?.email || "";
  const patientAddress = invoice?.customerAddress || "";
  const billingAddress = invoice?.billingAddress || patientAddress || "-";
  const shippingAddress = invoice?.shippingAddress || "";
  const lines = professionalInvoiceLines(invoice);
  const taxLineTypes = new Set(["tax", "invoice_tax"]);
  const discountLineTypes = new Set(["coupon", "discount"]);
  const taxLines = lines.filter((line) => taxLineTypes.has(String(line?.type || "").toLowerCase()));
  const discountLines = lines.filter((line) => discountLineTypes.has(String(line?.type || "").toLowerCase()));
  const subtotal = lines
    .filter((line) => !taxLineTypes.has(String(line?.type || "").toLowerCase()) && !discountLineTypes.has(String(line?.type || "").toLowerCase()))
    .reduce((sum, line) => sum + professionalInvoiceLineAmount(line), 0);
  const discountTotal = discountLines.reduce((sum, line) => {
    const recordedDiscount = Number(line?.discount);
    return sum + (Number.isFinite(recordedDiscount)
      ? Math.abs(recordedDiscount)
      : Math.abs(professionalInvoiceLineAmount(line)));
  }, 0);
  const taxTotal = taxLines.reduce((sum, line) => sum + Math.abs(professionalInvoiceLineAmount(line)), 0);
  const taxRate = Number(taxLines.find((line) => Number.isFinite(Number(line?.taxPercent)))?.taxPercent) || 0;
  const total = Number.isFinite(Number(invoice?.amount)) ? Number(invoice.amount) : subtotal;
  const isPaid = /^(PAID|COMPLETED)$/i.test(status);
  const recordedPaid = invoice?.amountPaid == null || invoice.amountPaid === ""
    ? NaN
    : Number(invoice.amountPaid);
  const paid = isPaid
    ? total
    : Number.isFinite(recordedPaid)
      ? Math.max(0, Math.min(total, recordedPaid))
      : 0;
  const balance = Math.max(0, total - paid);
  const paymentStatusLabel = paid >= total
    ? "Payment received"
    : paid > 0
      ? "Payment partially received"
      : "Payment pending";
  const money = (value) => formatMoney(value, currency, locale);
  const drawCard = (x, y, cardWidth, cardHeight, fill = pale) => {
    doc.save().roundedRect(x, y, cardWidth, cardHeight, 6).fillAndStroke(fill, border).restore();
  };
  const drawTableHeader = (y) => {
    const columns = [
      ["#", 24, "center"], ["SERVICE / PRODUCT", 100, "left"], ["DESCRIPTION", 108, "left"],
      ["QTY", 44, "right"], ["UNIT PRICE", 72, "right"], ["TAX / DISCOUNT", 76, "right"], ["AMOUNT", 71, "right"],
    ];
    doc.rect(left, y, width, 30).fill(accent);
    let x = left;
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#FFFFFF");
    for (const [label, colWidth, align] of columns) {
      doc.text(label, x + 5, y + 11, { width: colWidth - 10, align });
      x += colWidth;
    }
    return { columns, y: y + 30 };
  };

  // Header: tenant logo and brand on the left, invoice metadata on the right.
  const brandX = opts.logoBuffer ? left + 62 : left;
  if (opts.logoBuffer) {
    try {
      doc.image(opts.logoBuffer, left, 42, { fit: [48, 48] });
    } catch (_e) {
      // A stale or malformed tenant upload must not block PDF generation.
    }
  }
  doc.font("Helvetica-Bold").fontSize(19).fillColor(accent).text(brandName, brandX, 43, { width: 245 });
  doc.font("Helvetica").fontSize(9).fillColor("#607572").text(tagline, brandX, 68, { width: 245 });
  let companyY = 86;
  doc.font("Helvetica").fontSize(8.5).fillColor("#536966");
  if (companyAddress) {
    doc.text(companyAddress, brandX, companyY, { width: 245, lineGap: 1 });
    companyY = doc.y + 3;
  }
  const companyContact = [companyPhone, companyEmail, companyWebsite].filter(Boolean).join("  |  ");
  if (companyContact) doc.text(companyContact, brandX, companyY, { width: 245 });

  const metaPanelX = left + 300;
  const metaPanelWidth = width - 300;
  drawCard(metaPanelX, 32, metaPanelWidth, 166, "#FFFDF4");
  doc.font("Helvetica-Bold").fontSize(15).fillColor(accent).text("ENTERPRISE INVOICE", metaPanelX + 12, 47, {
    width: metaPanelWidth - 24,
    align: "center",
  });
  const metaLine = (label, value, y) => {
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#55716E").text(label.toUpperCase(), metaPanelX + 14, y, {
      width: 90,
      align: "left",
    });
    doc.font("Helvetica").fontSize(9.5).fillColor("#203331").text(value || "-", metaPanelX + 104, y, {
      width: metaPanelWidth - 118,
      align: "right",
    });
  };
  metaLine("Invoice Number", invoiceNumber, 82);
  metaLine("Issue Date", issueDate, 105);
  metaLine("Due Date", dueDate, 128);
  doc.font("Helvetica-Bold").fontSize(8).fillColor("#55716E").text("STATUS", metaPanelX + 14, 151, {
    width: 90,
    align: "left",
  });
  const statusWidth = 82;
  const statusX = metaPanelX + metaPanelWidth - statusWidth - 14;
  doc.font("Helvetica-Bold").fontSize(9).fillColor(isPaid ? "#19764B" : accent).text(status, statusX, 152, { width: statusWidth, align: "center" });
  doc.moveTo(left, 198).lineTo(right, 198).lineWidth(0.8).strokeColor(accent).stroke();

  // Customer snapshot card with billing and service addresses.
  const customerTop = 216;
  const hasVisit = Boolean(invoice?.visit?.visitDate || invoice?.visit?.service?.name);
  const customerHeight = (shippingAddress ? 154 : 136) + (hasVisit ? 40 : 0);
  drawCard(left, customerTop, width, customerHeight);
  const cardPadding = 20;
  const columnGap = 26;
  const columnWidth = (width - (cardPadding * 2) - columnGap) / 2;
  const customerX = left + cardPadding;
  const addressX = customerX + columnWidth + columnGap;
  doc.font("Helvetica-Bold").fontSize(11).fillColor(accent).text("Bill To", customerX, customerTop + 18);
  doc.font("Helvetica-Bold").fontSize(12).fillColor("#1D302E").text(patientName, customerX, customerTop + 38, { width: columnWidth });
  let patientY = customerTop + 58;
  doc.font("Helvetica").fontSize(9.5).fillColor("#334B48");
  for (const value of [patientPhone, patientEmail]) {
    if (value) {
      doc.text(value, customerX, patientY, { width: columnWidth });
      patientY = doc.y + 2;
    }
  }
  if (patientAddress) {
    doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#55716E").text("ADDRESS", customerX, patientY + 1);
    doc.font("Helvetica").fontSize(9.5).fillColor("#334B48").text(patientAddress, customerX, patientY + 13, { width: columnWidth, height: 36, ellipsis: true });
  }
  if (invoice?.gstin) {
    doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#55716E").text("GSTIN", customerX, customerTop + customerHeight - 27);
    doc.font("Helvetica").fontSize(9.5).fillColor("#334B48").text(String(invoice.gstin), customerX + 38, customerTop + customerHeight - 27, { width: columnWidth - 38 });
  }
  doc.font("Helvetica-Bold").fontSize(11).fillColor(accent).text("Billing Address", addressX, customerTop + 18);
  doc.font("Helvetica").fontSize(9.5).fillColor("#334B48").text(billingAddress, addressX, customerTop + 39, { width: columnWidth, height: shippingAddress ? 40 : 67, ellipsis: true });
  if (shippingAddress) {
    doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#55716E").text("SHIPPING / SERVICE ADDRESS", addressX, customerTop + 91, { width: columnWidth });
    doc.font("Helvetica").fontSize(9.5).fillColor("#334B48").text(shippingAddress, addressX, customerTop + 104, { width: columnWidth, height: 35, ellipsis: true });
  }
  if (hasVisit) {
    const visitLabel = [invoice.visit.service?.name, invoice.visit.visitDate ? professionalInvoiceDate(invoice.visit.visitDate, locale) : ""].filter(Boolean).join(" - ");
    const visitLabelY = customerTop + customerHeight - 45;
    doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#55716E").text("VISIT / SERVICE", addressX, visitLabelY, { width: columnWidth });
    doc.font("Helvetica").fontSize(9.5).fillColor("#334B48").text(visitLabel, addressX, visitLabelY + 12, {
      width: columnWidth,
      height: 26,
      ellipsis: true,
    });
  }

  let table = drawTableHeader(customerTop + customerHeight + 24);
  const contentBottom = doc.page.height - 74;
  let tableY = table.y;
  lines.forEach((line, index) => {
    const name = String(line?.name || line?.productName || line?.serviceName || "Item");
    const lineType = String(line?.type || "service").toLowerCase();
    const description = String(
      line?.description
        || (taxLineTypes.has(lineType)
          ? "Invoice tax"
          : lineType === "drug"
            ? "Drug"
            : lineType === "product"
              ? "Product"
              : "Service"),
    );
    const quantity = Number.isFinite(Number(line?.quantity)) ? String(line.quantity) : "1";
    const amount = professionalInvoiceLineAmount(line);
    const unitPrice = Number.isFinite(Number(line?.unitPrice)) ? Number(line.unitPrice) : (Number(quantity) ? amount / Number(quantity) : amount);
    const tax = Number(line?.tax);
    const discount = Number(line?.discount);
    const taxDiscount = Number.isFinite(tax) && tax !== 0 ? `Tax ${money(tax)}` : (Number.isFinite(discount) && discount !== 0 ? `Discount ${money(discount)}` : "-");
    const values = [String(index + 1), name, description, quantity, money(unitPrice), taxDiscount, money(amount)];
    const nameHeight = doc.heightOfString(name, { width: 92, font: "Helvetica", fontSize: 9 });
    const descriptionHeight = doc.heightOfString(description, { width: 102, font: "Helvetica", fontSize: 9 });
    const rowHeight = Math.max(34, nameHeight, descriptionHeight) + 12;
    if (tableY + rowHeight > contentBottom) {
      doc.addPage();
      doc.font("Helvetica-Bold").fontSize(10).fillColor(accent).text(`${brandName} - Invoice ${invoiceNumber} (continued)`, left, 35, { width });
      table = drawTableHeader(58);
      tableY = table.y;
    }
    if (index % 2 === 0) doc.rect(left, tableY, width, rowHeight).fill("#FAFCFB");
    doc.rect(left, tableY, width, rowHeight).lineWidth(0.4).strokeColor(border).stroke();
    let x = left;
    doc.font("Helvetica").fontSize(9).fillColor("#263D3A");
    table.columns.forEach(([, colWidth, align], columnIndex) => {
      const textOptions = {
        width: colWidth - 10,
        height: rowHeight - 18,
        align,
      };
      if (columnIndex > 2) textOptions.ellipsis = true;
      doc.text(values[columnIndex], x + 5, tableY + 12, textOptions);
      x += colWidth;
    });
    tableY += rowHeight;
  });

  // Reserve the entire payment summary + notes block before placing it. This
  // keeps the notes card and footer from colliding on invoices with several
  // line items.
  if (tableY + 270 > contentBottom) {
    doc.addPage();
    doc.font("Helvetica-Bold").fontSize(10).fillColor(accent).text(`${brandName} - Invoice ${invoiceNumber} (continued)`, left, 35, { width });
    tableY = 70;
  }
  const summaryTop = tableY + 18;
  const paymentWidth = 235;
  const summaryX = left + 270;
  const summaryWidth = width - 270;
  drawCard(left, summaryTop, paymentWidth, 106);
  doc.font("Helvetica-Bold").fontSize(10.5).fillColor(accent).text("Payment Information", left + 16, summaryTop + 16);
  doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#55716E").text("PAYMENT MODE", left + 16, summaryTop + 42);
  doc.font("Helvetica-Bold").fontSize(12).fillColor("#203331").text(String(invoice?.paymentMode || "Payment not received").replace(/_/g, " ").toUpperCase(), left + 16, summaryTop + 56, { width: paymentWidth - 32 });
  doc.font("Helvetica").fontSize(8.5).fillColor("#607572").text(paymentStatusLabel, left + 16, summaryTop + 81);
  const summaryRows = [
    ["Subtotal", money(subtotal)], ["Discount", money(discountTotal)], [`Tax (${taxRate}%)`, money(taxTotal)],
    ["Grand Total", money(total)], ["Amount Paid", money(paid)], ["Balance Due", money(balance)],
  ];
  let summaryY = summaryTop;
  summaryRows.forEach(([label, value], index) => {
    const rowHeight = index === 3 ? 28 : 22;
    if (index === 3) doc.rect(summaryX, summaryY, summaryWidth, rowHeight).fill(pale);
    doc.moveTo(summaryX, summaryY + rowHeight).lineTo(right, summaryY + rowHeight).lineWidth(0.35).strokeColor(border).stroke();
    doc.font(index === 3 ? "Helvetica-Bold" : "Helvetica").fontSize(index === 3 ? 10.5 : 9).fillColor(index === 3 ? accent : "#334B48").text(label, summaryX + 8, summaryY + (index === 3 ? 8 : 6), { width: summaryWidth - 90 });
    doc.font("Helvetica-Bold").fontSize(index === 3 ? 10.5 : 9).fillColor(index === 5 ? "#19764B" : "#203331").text(value, summaryX + summaryWidth - 82, summaryY + (index === 3 ? 8 : 6), { width: 74, align: "right" });
    summaryY += rowHeight;
  });

  const noteTop = Math.max(summaryTop + 120, summaryY + 18);
  drawCard(left, noteTop, width, 83, "#F7FAFC");
  doc.font("Helvetica-Bold").fontSize(9.5).fillColor(accent).text("Notes", left + 16, noteTop + 15);
  const note = professionalInvoiceSetting(settings, ["invoice.notes", "branding.invoiceNotes"])
    || "This is a system-generated invoice and does not require a signature.";
  doc.font("Helvetica").fontSize(8.5).fillColor("#526865").text(note, left + 16, noteTop + 32, { width: width - 32, height: 22, ellipsis: true });
  const queryContact = [companyPhone, companyEmail].filter(Boolean).join("  |  ");
  if (queryContact) doc.text(`For any queries, contact ${queryContact}.`, left + 16, noteTop + 55, { width: width - 32, height: 14, ellipsis: true });

  const pageRange = doc.bufferedPageRange();
  for (let pageIndex = 0; pageIndex < pageRange.count; pageIndex += 1) {
    doc.switchToPage(pageRange.start + pageIndex);
    const footerY = doc.page.height - 45;
    doc.moveTo(left, footerY - 9).lineTo(right, footerY - 9).lineWidth(0.45).strokeColor(border).stroke();
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor(accent).text("Thank you for choosing us", left, footerY, { width, align: "center" });
    doc.font("Helvetica").fontSize(8).fillColor("#607572").text(`${brandName}  |  Page ${pageIndex + 1} of ${pageRange.count}`, left, footerY + 14, { width, align: "center" });
  }
  doc.end();
  return bufPromise;
}

// Generic CRM property-sale invoice used by the Plot & Site customer payment
// receipt. This renderer is deliberately opt-in so ordinary CRM invoices,
// Wellness documents, and Travel documents keep their existing layouts.
async function renderGenericPlotInvoicePdf(invoice, contact, clinic, options = {}) {
  const opts = options || {};
  const doc = new PDFDocument({ size: "A4", margin: 36, bufferPages: true });
  applyRupeeCapableFonts(doc);
  const bufPromise = streamToBuffer(doc);
  const tenant = opts.tenant || {};
  const settings = opts.settings || {};
  const c = safeClinic(clinic);
  const plot = invoice?.plotDetails || {};
  const payment = invoice?.paymentDetails || {};
  const taxDetails = invoice?.taxDetails || {};
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const width = right - left;
  const currency = opts.currency || invoice?.currency || tenant.defaultCurrency || "INR";
  const locale = opts.locale || tenant.locale || "en-IN";
  const navy = "#112A59";
  const accent = professionalInvoiceColor(
    tenant.brandColor
      || professionalInvoiceSetting(settings, ["invoice.brandColor", "branding.color", "branding.primaryColor"])
      || tenant.themeColor,
    "#2856D6",
  );
  const pale = "#EEF4FF";
  const border = "#C9D7EC";
  const muted = "#5E6D88";
  const success = "#14945E";
  const danger = "#C83D4B";
  const brandName = professionalInvoiceSetting(settings, ["invoice.brandName", "branding.name", "company.name"])
    || tenant.name || c.name || "Organization";
  const tagline = professionalInvoiceSetting(settings, ["invoice.tagline", "branding.tagline", "company.tagline"]);
  const companyAddress = professionalInvoiceSetting(settings, [
    "invoice.companyAddress", "invoice.address", "branding.address", "company.address", "businessAddress",
  ]) || [c.addressLine, [c.city, c.state, c.pincode].filter(Boolean).join(", "), c.country]
    .filter(Boolean).join("\n");
  const companyPhone = professionalInvoiceSetting(settings, ["invoice.companyPhone", "branding.phone", "company.phone"]) || c.phone;
  const companyEmail = professionalInvoiceSetting(settings, ["invoice.companyEmail", "branding.email", "company.email"])
    || c.email || tenant.ownerEmail;
  const companyWebsite = professionalInvoiceSetting(settings, ["invoice.companyWebsite", "branding.website", "company.website"]);
  const invoiceNumber = invoice?.invoiceNum || `INV-${invoice?.id || "-"}`;
  const issueDate = professionalInvoiceDate(invoice?.issuedDate || invoice?.createdAt, locale);
  const purchaseDate = professionalInvoiceDate(invoice?.purchaseDate || plot.purchaseDate || invoice?.issuedDate, locale);
  const dueDate = professionalInvoiceDate(invoice?.dueDate, locale);
  const paymentDate = professionalInvoiceDate(payment.paymentDate || invoice?.paidAt, locale);
  const total = Number(invoice?.amount || plot.totalPrice || 0);
  const quantity = Number(plot.quantity || 1);
  const unitPrice = Number(plot.unitPrice || (quantity ? total / quantity : total));
  const discount = Number(invoice?.discountAmount || 0);
  const explicitTax = Number(taxDetails.totalTax ?? invoice?.taxAmount);
  const subtotal = Number(plot.subtotal ?? (quantity * unitPrice));
  const taxTotal = Number.isFinite(explicitTax) ? explicitTax : Math.max(0, total - subtotal + discount);
  const taxRate = Number(taxDetails.taxRate ?? invoice?.taxRate ?? 0);
  const cgst = Number(taxDetails.cgst || 0);
  const sgst = Number(taxDetails.sgst || 0);
  const igst = Number(taxDetails.igst || 0);
  const amountPaid = Number(payment.amountPaid ?? invoice?.amountPaid ?? 0);
  const balanceDue = Number(payment.balanceDue ?? invoice?.balance ?? Math.max(0, total - amountPaid));
  const paymentStatus = String(payment.status || invoice?.paymentStatus || invoice?.status || "Pending")
    .replace(/_/g, " ");
  const statusUpper = paymentStatus.toUpperCase();
  const isPaid = statusUpper === "PAID" || balanceDue <= 0;
  const money = (value) => formatMoney(Number(value || 0), currency, locale);
  const text = (value, fallback = "-") => value == null || String(value).trim() === "" ? fallback : String(value);
  const drawCard = (x, y, cardWidth, cardHeight, title) => {
    doc.roundedRect(x, y, cardWidth, cardHeight, 6).fillAndStroke("#FFFFFF", border);
    doc.rect(x + 1, y + 1, cardWidth - 2, 29).fill(accent);
    doc.font("Helvetica-Bold").fontSize(10).fillColor("#FFFFFF").text(title, x + 12, y + 10, { width: cardWidth - 24 });
  };
  const pair = (x, y, label, value, cardWidth, options = {}) => {
    const labelWidth = options.labelWidth || 82;
    doc.font("Helvetica").fontSize(8.2).fillColor(muted).text(label, x, y, { width: labelWidth });
    doc.font(options.bold === false ? "Helvetica" : "Helvetica-Bold").fontSize(options.fontSize || 8.4).fillColor(options.color || navy)
      .text(text(value), x + labelWidth, y, {
        width: cardWidth - labelWidth,
        align: options.align || "left",
        height: options.height || 20,
        ellipsis: options.ellipsis !== false,
      });
  };

  // Company header.
  const logoWidth = opts.logoBuffer ? 64 : 0;
  if (opts.logoBuffer) {
    try { doc.image(opts.logoBuffer, left, 27, { fit: [55, 55] }); } catch (_e) {}
  }
  const brandNameWidth = 220;
  doc.font("Helvetica-Bold");
  const brandNameFontSize = fitReferenceInvoiceMetadataFont(doc, brandName, brandNameWidth, 18, 9.5);
  const brandNameFitsSingleLine = doc.widthOfString(brandName) <= brandNameWidth;
  doc.fontSize(brandNameFontSize).fillColor(navy).text(brandName, left + logoWidth, 30, {
    width: brandNameWidth,
    height: 38,
    lineBreak: !brandNameFitsSingleLine,
  });
  if (tagline) doc.font("Helvetica").fontSize(8.5).fillColor(muted).text(tagline, left + logoWidth, 70, { width: 220, height: 14, ellipsis: true });
  let companyY = 30;
  doc.font("Helvetica-Bold").fontSize(10).fillColor(navy).text(brandName, right - 235, companyY, { width: 235, align: "right" });
  companyY += 16;
  doc.font("Helvetica").fontSize(8).fillColor(muted);
  for (const line of [companyAddress, companyEmail, companyPhone, companyWebsite].filter(Boolean)) {
    doc.text(String(line), right - 235, companyY, { width: 235, align: "right", height: 28, ellipsis: true });
    companyY = doc.y + 2;
  }
  doc.moveTo(left, 112).lineTo(right, 112).lineWidth(1).strokeColor(accent).stroke();

  // Invoice information and buyer details.
  doc.font("Helvetica-Bold").fontSize(23).fillColor(navy).text("Invoice", left, 128);
  doc.roundedRect(left, 158, 150, 24, 5).fill(pale);
  doc.font("Helvetica-Bold").fontSize(10.5).fillColor(navy).text(`# ${invoiceNumber}`, left + 10, 165, { width: 130 });
  pair(left, 198, "Status", paymentStatus, 235, { color: isPaid ? success : (statusUpper === "OVERDUE" ? danger : navy) });
  pair(left, 217, "Issue date", issueDate, 235);
  pair(left, 236, "Purchase date", purchaseDate, 235);
  pair(left, 255, "Due date", dueDate, 235);

  const billX = left + 280;
  doc.moveTo(billX - 22, 143).lineTo(billX - 22, 276).lineWidth(0.6).strokeColor(border).stroke();
  doc.font("Helvetica-Bold").fontSize(13).fillColor(navy).text("Bill To", billX, 145);
  doc.font("Helvetica-Bold").fontSize(12).fillColor(navy).text(text(invoice?.customerName || contact?.name, "Customer"), billX, 169, { width: right - billX });
  let buyerY = 190;
  doc.font("Helvetica").fontSize(8.8).fillColor(muted);
  for (const line of [invoice?.customerEmail || contact?.email, invoice?.customerPhone || contact?.phone, invoice?.billingAddress || invoice?.customerAddress || contact?.address].filter(Boolean)) {
    doc.text(String(line), billX, buyerY, { width: right - billX, height: 31, ellipsis: true });
    buyerY = doc.y + 4;
  }

  // Actual property line item (replaces the old generic "Invoice Charge").
  const tableTop = 294;
  const columns = [
    ["#", 22], ["PRODUCT / PLOT", 92], ["DETAILS", 126], ["UNIT", 48],
    ["QTY", 30], ["UNIT PRICE", 74], ["TAX", 42], ["AMOUNT", 89],
  ];
  doc.roundedRect(left, tableTop, width, 32, 6).fill(accent);
  let columnX = left;
  doc.font("Helvetica-Bold").fontSize(7.2).fillColor("#FFFFFF");
  for (const [label, columnWidth] of columns) {
    doc.text(label, columnX + 4, tableTop + 12, { width: columnWidth - 8, align: ["QTY", "UNIT PRICE", "TAX", "AMOUNT"].includes(label) ? "right" : "left" });
    columnX += columnWidth;
  }
  const details = [
    plot.plotNumber ? `Plot No. ${plot.plotNumber}` : "",
    plot.siteName || plot.projectName || "",
    plot.size ? `${plot.size} ${plot.unit || ""}`.trim() : "",
  ].filter(Boolean).join("\n");
  const rowValues = [
    "1", text(plot.productName || plot.name || "Property"), text(details), text(plot.unit),
    String(quantity), money(unitPrice), `${taxRate || 0}%`, money(subtotal),
  ];
  const rowTop = tableTop + 32;
  doc.rect(left, rowTop, width, 66).fillAndStroke("#FFFFFF", border);
  columnX = left;
  doc.font("Helvetica").fontSize(8.2).fillColor(navy);
  columns.forEach(([label, columnWidth], index) => {
    doc.text(rowValues[index], columnX + 4, rowTop + 12, {
      width: columnWidth - 8,
      height: 46,
      ellipsis: true,
      align: ["QTY", "UNIT PRICE", "TAX", "AMOUNT"].includes(label) ? "right" : "left",
    });
    columnX += columnWidth;
  });

  const gap = 14;
  const cardWidth = (width - gap) / 2;
  const leftCardX = left;
  const rightCardX = left + cardWidth + gap;
  const cardsTop = rowTop + 82;
  drawCard(leftCardX, cardsTop, cardWidth, 184, "Product / Property Details");
  const propertyRows = [
    ["Plot name", plot.productName || plot.name],
    ["Plot number", plot.plotNumber],
    ["Site / Project", plot.siteName || plot.projectName],
    ["Property address", plot.propertyAddress || plot.address],
    ["Size / Unit", [plot.size, plot.unit].filter(Boolean).join(" ")],
    ["Total price", money(plot.totalPrice || total)],
    ["Booking ref.", plot.bookingNumber || plot.referenceCode],
  ];
  const propertyRowOffsets = [37, 53, 69, 85, 121, 139, 157];
  propertyRows.forEach(([label, value], index) => pair(
    leftCardX + 12,
    cardsTop + propertyRowOffsets[index],
    label,
    value,
    cardWidth - 24,
    {
      labelWidth: 82,
      height: label === "Property address" ? 36 : 16,
      fontSize: label === "Property address" ? 7.6 : 8.4,
      ellipsis: label !== "Property address",
    },
  ));

  drawCard(rightCardX, cardsTop, cardWidth, 184, "Amount Summary");
  const amountRows = [
    ["Subtotal", money(subtotal)],
    ["Discount", money(discount)],
    ["Tax", money(taxTotal)],
    ["Total amount", money(total)],
    ["Amount paid", money(amountPaid)],
    ["Balance due", money(balanceDue)],
  ];
  amountRows.forEach(([label, value], index) => pair(rightCardX + 12, cardsTop + 39 + (index * 21), label, value, cardWidth - 24, {
    labelWidth: 92,
    align: "right",
    color: label === "Balance due" && balanceDue > 0 ? danger : navy,
  }));

  const lowerTop = cardsTop + 198;
  drawCard(leftCardX, lowerTop, cardWidth, 154, "Payment Details");
  const paymentRows = [
    ["Payment status", paymentStatus],
    ["Payment method", payment.method],
    ["Amount paid", money(amountPaid)],
    ["Transaction ID", payment.transactionId],
    ["Payment date", paymentDate],
  ];
  paymentRows.forEach(([label, value], index) => pair(leftCardX + 12, lowerTop + 39 + (index * 21), label, value, cardWidth - 24, { labelWidth: 88 }));

  drawCard(rightCardX, lowerTop, cardWidth, 154, "Tax Information");
  const taxRows = [
    ["Tax type", taxDetails.taxType || "GST"],
    ["Tax rate", `${taxRate || 0}%`],
    ["CGST", money(cgst)],
    ["SGST", money(sgst)],
    ["IGST", money(igst)],
    ["Total tax", money(taxTotal)],
  ];
  taxRows.forEach(([label, value], index) => pair(rightCardX + 12, lowerTop + 35 + (index * 18), label, value, cardWidth - 24, { labelWidth: 82, align: "right" }));

  // Stay comfortably above PDFKit's bottom-margin auto-pagination threshold;
  // the property invoice is intentionally a single A4 page.
  const footerY = doc.page.height - doc.page.margins.bottom - 22;
  doc.moveTo(left, footerY - 10).lineTo(right, footerY - 10).lineWidth(0.7).strokeColor(accent).stroke();
  doc.font("Helvetica-Bold").fontSize(8.5).fillColor(navy).text(brandName, left, footerY, { width: 190 });
  doc.font("Helvetica").fontSize(7.5).fillColor(muted).text(
    "This is a system-generated invoice and does not require a signature.",
    left + 175,
    footerY,
    { width: width - 175, align: "right" },
  );
  doc.end();
  return bufPromise;
}

// Small, monochrome vector glyphs for the Wellness invoice. These stay inside
// a 12pt footprint so they clarify the adjacent value without competing with
// the content or changing the table geometry.
function drawWellnessInvoiceIcon(doc, type, x, y, color) {
  doc.save().strokeColor(color).lineWidth(0.85);
  if (type === "pin") {
    doc.moveTo(x + 6, y + 12)
      .bezierCurveTo(x + 5.4, y + 10.6, x + 1.5, y + 7.1, x + 1.5, y + 4.7)
      .bezierCurveTo(x + 1.5, y + 2.1, x + 3.5, y + 0.5, x + 6, y + 0.5)
      .bezierCurveTo(x + 8.5, y + 0.5, x + 10.5, y + 2.1, x + 10.5, y + 4.7)
      .bezierCurveTo(x + 10.5, y + 7.1, x + 6.6, y + 10.6, x + 6, y + 12)
      .closePath().stroke();
    doc.circle(x + 6, y + 4.5, 1.4).stroke();
  } else if (type === "phone") {
    doc.moveTo(x + 2.2, y + 1.4)
      .lineTo(x + 4.3, y + 3.5)
      .lineTo(x + 3.1, y + 4.8)
      .bezierCurveTo(x + 4.2, y + 7.1, x + 5.8, y + 8.7, x + 8.1, y + 9.8)
      .lineTo(x + 9.4, y + 8.6)
      .lineTo(x + 11.1, y + 10.3)
      .lineTo(x + 9.5, y + 11.9)
      .bezierCurveTo(x + 4.8, y + 11.2, x + 1.2, y + 7.6, x + 0.5, y + 2.9)
      .closePath().stroke();
  } else if (type === "mail") {
    doc.roundedRect(x, y + 2, 12, 8.5, 1).stroke();
    doc.moveTo(x + 0.7, y + 2.8).lineTo(x + 6, y + 6.7).lineTo(x + 11.3, y + 2.8).stroke();
  } else if (type === "calendar") {
    doc.roundedRect(x + 0.5, y + 2, 11, 9.5, 1).stroke();
    doc.moveTo(x + 0.5, y + 5).lineTo(x + 11.5, y + 5).stroke();
    doc.moveTo(x + 3.2, y + 0.8).lineTo(x + 3.2, y + 3.6).stroke();
    doc.moveTo(x + 8.8, y + 0.8).lineTo(x + 8.8, y + 3.6).stroke();
  } else if (type === "tag") {
    doc.moveTo(x + 0.5, y + 2.2)
      .lineTo(x + 7.2, y + 2.2)
      .lineTo(x + 11.5, y + 6.2)
      .lineTo(x + 7.2, y + 10.2)
      .lineTo(x + 0.5, y + 10.2)
      .closePath().stroke();
    doc.circle(x + 3, y + 5.3, 0.8).stroke();
  } else if (type === "card") {
    doc.roundedRect(x, y + 2, 13, 9, 1.3).stroke();
    doc.moveTo(x + 1, y + 5).lineTo(x + 12, y + 5).stroke();
  } else if (type === "file") {
    doc.moveTo(x + 2, y + 0.5).lineTo(x + 8, y + 0.5).lineTo(x + 11, y + 3.5).lineTo(x + 11, y + 12).lineTo(x + 2, y + 12).closePath().stroke();
    doc.moveTo(x + 8, y + 0.8).lineTo(x + 8, y + 3.5).lineTo(x + 10.5, y + 3.5).stroke();
    doc.moveTo(x + 4, y + 6).lineTo(x + 9, y + 6).stroke();
    doc.moveTo(x + 4, y + 8.5).lineTo(x + 9, y + 8.5).stroke();
  } else if (type === "user") {
    doc.circle(x + 6, y + 3.5, 2.3).stroke();
    doc.moveTo(x + 1, y + 12).bezierCurveTo(x + 1.5, y + 7.5, x + 10.5, y + 7.5, x + 11, y + 12).stroke();
  }
  doc.restore();
}

async function _renderReferenceWellnessInvoicePdf(invoice, contact, clinic, options = {}) {
  const opts = options || {};
  const doc = new PDFDocument({ size: "A4", margin: 28, bufferPages: true });
  applyRupeeCapableFonts(doc);
  const bufPromise = streamToBuffer(doc);
  const c = safeClinic(clinic);
  const tenant = opts.tenant || {};
  const settings = opts.settings || {};
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const width = right - left;
  const currency = opts.currency || tenant.defaultCurrency || "INR";
  const locale = opts.locale || tenant.locale || "en-IN";
  const accent = professionalInvoiceColor(
    tenant.brandColor
      || professionalInvoiceSetting(settings, ["invoice.brandColor", "branding.color", "branding.primaryColor"])
      || tenant.themeColor
      || professionalInvoiceSetting(settings, ["invoice.themeColor", "branding.themeColor"]),
    "#D4A300",
  );
  const navy = "#304258";
  const border = "#E9DFC3";
  const pale = "#FFFDF5";
  const brandName = professionalInvoiceSetting(settings, ["invoice.brandName", "branding.name", "company.name"])
    || tenant.name || c.name || "";
  const tagline = professionalInvoiceSetting(settings, ["invoice.tagline", "branding.tagline", "company.tagline"]);
  const companyAddress = professionalInvoiceSetting(settings, [
    "invoice.companyAddress", "invoice.address", "branding.address", "company.address", "businessAddress",
  ]) || [c.addressLine, [c.city, c.state, c.pincode].filter(Boolean).join(", "), c.country]
    .filter(Boolean).join("\n");
  const companyPhone = professionalInvoiceSetting(settings, ["invoice.companyPhone", "branding.phone", "company.phone"]) || c.phone;
  const companyEmail = professionalInvoiceSetting(settings, ["invoice.companyEmail", "branding.email", "company.email"])
    || c.email || tenant.ownerEmail;
  const companyWebsite = professionalInvoiceSetting(settings, ["invoice.companyWebsite", "branding.website", "company.website"]);
  const invoiceNumber = invoice?.invoiceNum || invoice?.id || "-";
  const status = String(invoice?.status || "-").replace(/_/g, " ").toUpperCase();
  const issueDate = professionalInvoiceDate(invoice?.issuedDate || invoice?.createdAt, locale);
  const dueDate = professionalInvoiceDate(invoice?.dueDate, locale);
  const patientName = invoice?.customerName || contact?.name || "";
  const patientPhone = invoice?.customerPhone || contact?.phone || "";
  const patientEmail = invoice?.customerEmail || contact?.email || "";
  const patientAddress = invoice?.customerAddress || "";
  const billingAddress = invoice?.billingAddress || patientAddress || "-";
  const shippingAddress = invoice?.shippingAddress || "";
  const hasVisit = Boolean(invoice?.visit?.visitDate || invoice?.visit?.service?.name);
  const lines = professionalInvoiceLines(invoice);
  const symbol = { INR: "₹", USD: "$", GBP: "£", EUR: "€" }[currency] || currency;
  const money = (value) => {
    const amount = Number(value) || 0;
    try {
      return new Intl.NumberFormat(locale || "en-IN", {
        style: "currency",
        currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(amount);
    } catch (_e) {
      return `${symbol}${amount.toFixed(2)}`;
    }
  };
  const lineAmount = (line) => professionalInvoiceLineAmount(line);
  const subtotal = lines.reduce((sum, line) => sum + lineAmount(line), 0);
  const total = Number.isFinite(Number(invoice?.amount)) ? Number(invoice.amount) : subtotal;
  const isPaid = /^(PAID|COMPLETED)$/i.test(status);
  const paid = isPaid ? total : 0;
  const balance = Math.max(0, total - paid);
  const drawCard = (x, y, cardWidth, cardHeight, fill = pale) => {
    doc.save().roundedRect(x, y, cardWidth, cardHeight, 5).fillAndStroke(fill, border).restore();
  };
  const drawMetadataRow = (label, value, y, panelX, panelWidth) => {
    doc.font("Helvetica-Bold").fontSize(7.8).fillColor(navy).text(label.toUpperCase(), panelX + 14, y, { width: 88 });
    const metadataValue = String(value || "-");
    const valueWidth = panelWidth - 114;
    const valueFontSize = fitReferenceInvoiceMetadataFont(doc, metadataValue, valueWidth);
    doc.font("Helvetica-Bold").fontSize(valueFontSize).fillColor("#1E2C3D").text(metadataValue, panelX + 100, y, {
      width: valueWidth,
      align: "right",
      lineBreak: false,
    });
  };

  // Soft gold curve from the reference artwork behind the invoice metadata.
  doc.save().moveTo(left + 325, 0)
    .bezierCurveTo(left + 330, 58, left + 362, 112, right - 82, 132)
    .bezierCurveTo(right - 40, 140, right - 12, 141, right, 141)
    .lineTo(right, 0).closePath().fill("#FFF9E9").restore();

  const metadataX = left + 325;
  const metadataWidth = width - 325;
  const brandX = opts.logoBuffer ? left + 92 : left;
  const brandMaxWidth = Math.max(120, metadataX - brandX - 18);
  if (opts.logoBuffer) {
    try {
      doc.image(opts.logoBuffer, left + 2, 34, { fit: [78, 78] });
    } catch (_e) {
      // Tenant logo loading is fail-soft.
    }
  }
  // The title must stay inside the left header column. Fit long, settings-
  // driven brand names to the available width before rendering so they never
  // overlap the invoice metadata panel on the right.
  let brandFontSize = 21;
  doc.font("Helvetica-Bold").fontSize(brandFontSize);
  const measuredBrandWidth = doc.widthOfString(brandName);
  if (measuredBrandWidth > brandMaxWidth) {
    brandFontSize = Math.max(13, brandFontSize * brandMaxWidth / measuredBrandWidth);
  }
  doc.font("Helvetica-Bold").fontSize(brandFontSize).fillColor(accent).text(brandName, brandX, 30, {
    width: brandMaxWidth,
    lineBreak: false,
  });
  const taglineY = 30 + brandFontSize + 6;
  if (tagline) doc.font("Helvetica").fontSize(10.5).fillColor(navy).text(tagline, brandX, taglineY, { width: brandMaxWidth });
  let companyY = tagline ? taglineY + 19 : taglineY;
  const companyInfoX = brandX + 17;
  const companyInfoWidth = Math.max(100, brandMaxWidth - 17);
  doc.font("Helvetica").fontSize(8.8).fillColor(navy);
  if (companyAddress) {
    drawWellnessInvoiceIcon(doc, "pin", brandX, companyY + 1, navy);
    doc.text(companyAddress, companyInfoX, companyY, { width: companyInfoWidth, lineGap: 1 });
    companyY = doc.y + 3;
  }
  if (companyPhone) {
    drawWellnessInvoiceIcon(doc, "phone", brandX, companyY + 1, navy);
    doc.text(companyPhone, companyInfoX, companyY, { width: companyInfoWidth });
    companyY = doc.y + 3;
  }
  if (companyEmail) {
    drawWellnessInvoiceIcon(doc, "mail", brandX, companyY + 1, navy);
    doc.text(companyEmail, companyInfoX, companyY, { width: companyInfoWidth });
  }

  drawCard(metadataX, 18, metadataWidth, 123, "#FFF9E9");
  doc.rect(metadataX, 18, metadataWidth, 4).fill(accent);
  doc.font("Helvetica-Bold").fontSize(11.5).fillColor(accent).text("ENTERPRISE INVOICE", metadataX + 12, 30, {
    width: metadataWidth - 20,
    align: "center",
  });
  doc.moveTo(metadataX + 12, 50).lineTo(right - 12, 50).lineWidth(0.45).strokeColor(border).stroke();
  drawMetadataRow("Invoice Number", invoiceNumber, 58, metadataX, metadataWidth);
  drawMetadataRow("Issue Date", issueDate, 78, metadataX, metadataWidth);
  drawMetadataRow("Due Date", dueDate, 98, metadataX, metadataWidth);
  doc.font("Helvetica-Bold").fontSize(7.8).fillColor(navy).text("STATUS", metadataX + 14, 118, { width: 88 });
  const statusWidth = 62;
  const statusX = metadataX + metadataWidth - statusWidth - 14;
  // Keep status as a clean metadata value. The rounded red/pink shape made
  // the header look like a form control and was especially distracting for
  // unpaid invoices.
  doc.font("Helvetica-Bold").fontSize(8.5).fillColor(isPaid ? "#19764B" : "#D64545").text(status, statusX, 119, {
    width: statusWidth,
    align: "center",
  });
  doc.moveTo(left, 149).lineTo(right, 149).lineWidth(0.8).strokeColor(accent).stroke();

  // Customer card: the visit block gets reserved space instead of overflowing
  // over the card or the item table.
  const customerTop = 159;
  const separatorX = left + 253;
  const customerX = left + 16;
  const addressX = separatorX + 25;
  const customerColumnWidth = separatorX - customerX - 22;
  const addressColumnWidth = right - addressX - 14;
  const visitService = invoice?.visit?.service?.name || "";
  const visitServiceLabelWidth = 18;
  doc.font("Helvetica").fontSize(9.2);
  const visitServiceHeight = visitService
    ? doc.heightOfString(visitService, { width: addressColumnWidth - visitServiceLabelWidth })
    : 0;
  const baseCustomerHeight = hasVisit ? (shippingAddress ? 190 : 150) : (shippingAddress ? 145 : 112);
  const serviceStartOffset = shippingAddress ? 134 : 74;
  const serviceTextOffset = serviceStartOffset + 42;
  const serviceBottom = serviceTextOffset + Math.max(visitServiceHeight, 12);
  const customerHeight = Math.max(
    baseCustomerHeight,
    hasVisit && visitService ? serviceBottom + 14 : baseCustomerHeight,
  );
  drawCard(left, customerTop, width, customerHeight);
  doc.moveTo(separatorX, customerTop + 14).lineTo(separatorX, customerTop + customerHeight - 14).lineWidth(0.5).strokeColor(border).stroke();
  doc.font("Helvetica-Bold").fontSize(12).fillColor(accent).text("Bill To", customerX, customerTop + 18);
  doc.font("Helvetica-Bold").fontSize(13.5).fillColor("#172536").text(patientName, customerX, customerTop + 40, { width: customerColumnWidth });
  let patientY = customerTop + 64;
  const customerRows = [
    ["phone", patientPhone],
    ["mail", patientEmail],
    ["pin", patientAddress],
  ];
  for (const [iconType, value] of customerRows) {
    if (!value) continue;
    drawWellnessInvoiceIcon(doc, iconType, customerX, patientY + 1, navy);
    doc.font("Helvetica").fontSize(9.5).fillColor(navy).text(value, customerX + 18, patientY, {
      width: customerColumnWidth - 18,
      height: 18,
      ellipsis: true,
    });
    patientY += 22;
  }
  if (invoice?.gstin) {
    doc.font("Helvetica-Bold").fontSize(8).fillColor(navy).text("GSTIN", customerX, customerTop + customerHeight - 24);
    doc.font("Helvetica").fontSize(9).fillColor(navy).text(String(invoice.gstin), customerX + 35, customerTop + customerHeight - 24, { width: customerColumnWidth - 35 });
  }

  doc.font("Helvetica-Bold").fontSize(12).fillColor(accent).text("Billing Address", addressX, customerTop + 18);
  drawWellnessInvoiceIcon(doc, "pin", addressX, customerTop + 40, navy);
  doc.font("Helvetica").fontSize(9.5).fillColor(navy).text(billingAddress, addressX + 18, customerTop + 40, {
    width: addressColumnWidth - 18,
    height: 28,
    ellipsis: true,
  });
  let serviceY = customerTop + 74;
  if (shippingAddress) {
    doc.moveTo(addressX, customerTop + 68).lineTo(right - 14, customerTop + 68).lineWidth(0.45).strokeColor(border).stroke();
    doc.font("Helvetica-Bold").fontSize(10.5).fillColor(accent).text("Shipping / Service Address", addressX, customerTop + 77, { width: addressColumnWidth });
    doc.font("Helvetica").fontSize(9.2).fillColor(navy).text(shippingAddress, addressX, customerTop + 96, { width: addressColumnWidth, height: 25, ellipsis: true });
    serviceY = customerTop + 134;
  } else if (hasVisit) {
    doc.moveTo(addressX, customerTop + 61).lineTo(right - 14, customerTop + 61).lineWidth(0.45).strokeColor(border).stroke();
  }
  if (hasVisit) {
    doc.font("Helvetica-Bold").fontSize(10.5).fillColor(accent).text("Visit / Service Details", addressX, serviceY, { width: addressColumnWidth });
    if (invoice.visit.visitDate) {
      drawWellnessInvoiceIcon(doc, "calendar", addressX, serviceY + 20, navy);
      doc.font("Helvetica").fontSize(9.5).fillColor(navy).text(professionalInvoiceDate(invoice.visit.visitDate, locale), addressX + 18, serviceY + 20, { width: addressColumnWidth - 18 });
    }
    if (visitService) {
      drawWellnessInvoiceIcon(doc, "tag", addressX, serviceY + 42, navy);
      doc.font("Helvetica").fontSize(9.2).fillColor(navy).text(visitService, addressX + visitServiceLabelWidth, serviceY + 42, {
        width: addressColumnWidth - visitServiceLabelWidth,
        height: visitServiceHeight,
      });
    }
  }

  // Structured item table. Column widths total the available content width.
  const tableTop = customerTop + customerHeight + 18;
  const tableHeaderHeight = 34;
  const columns = [
    ["#", 30, "left"],
    ["SERVICE / PRODUCT", 122, "left"],
    ["DESCRIPTION", 117, "left"],
    ["QTY", 44, "left"],
    [`UNIT PRICE (${symbol})`, 82, "left"],
    [`TAX /\nDISCOUNT (${symbol})`, 76, "left"],
    [`AMOUNT (${symbol})`, 68, "left"],
  ];
  const drawTableHeader = (y) => {
    doc.rect(left, y, width, tableHeaderHeight).fill(accent);
    let x = left;
    doc.font("Helvetica-Bold").fontSize(7.3).fillColor("#FFFFFF");
    for (const [label, colWidth, align] of columns) {
      doc.text(label, x + 5, y + (label.includes("\n") ? 6 : 12), { width: colWidth - 10, height: tableHeaderHeight - 6, align });
      x += colWidth;
    }
    return y + tableHeaderHeight;
  };
  let tableY = drawTableHeader(tableTop);
  const contentBottom = doc.page.height - 170;
  lines.forEach((line, index) => {
    const name = String(line?.name || line?.productName || line?.serviceName || invoice?.description || "");
    const visitService = invoice?.visit?.service?.name || "";
    let description = String(line?.description || line?.notes || "");
    if (!description && visitService && name && visitService !== name && visitService.startsWith(name)) {
      description = visitService.slice(name.length).replace(/^\s*[-–]\s*/, "");
    }
    if (!description && line?.type) description = String(line.type).replace(/^./, (character) => character.toUpperCase());
    const quantity = Number.isFinite(Number(line?.quantity)) ? String(line.quantity) : "";
    const amount = lineAmount(line);
    const unitPrice = Number.isFinite(Number(line?.unitPrice)) ? Number(line.unitPrice) : (Number(quantity) ? amount / Number(quantity) : amount);
    const tax = Number(line?.tax);
    const discount = Number(line?.discount);
    const taxDiscount = Number.isFinite(tax) && tax !== 0 ? money(tax) : (Number.isFinite(discount) && discount !== 0 ? money(discount) : "-");
    const values = [String(index + 1), name, description, quantity, money(unitPrice), taxDiscount, money(amount)];
    const nameHeight = doc.heightOfString(name || "-", { width: 112, font: "Helvetica", fontSize: 9.5 });
    const descriptionHeight = doc.heightOfString(description || "-", { width: 107, font: "Helvetica", fontSize: 9.5 });
    const rowHeight = Math.max(45, nameHeight, descriptionHeight) + 10;
    if (tableY + rowHeight > contentBottom) {
      doc.addPage();
      doc.font("Helvetica-Bold").fontSize(10).fillColor(accent).text(`${brandName} - Invoice ${invoiceNumber}`, left, 30, { width });
      tableY = drawTableHeader(55);
    }
    if (index % 2 === 0) doc.rect(left, tableY, width, rowHeight).fill("#FFFDFC");
    doc.rect(left, tableY, width, rowHeight).lineWidth(0.4).strokeColor(border).stroke();
    let x = left;
    doc.font("Helvetica").fontSize(9.5).fillColor(navy);
    columns.forEach(([, colWidth, align], columnIndex) => {
      const textOptions = { width: colWidth - 10, align };
      if (columnIndex !== 1 && columnIndex !== 2) {
        textOptions.height = rowHeight - 15;
        textOptions.ellipsis = true;
      }
      doc.text(values[columnIndex] || "-", x + 5, tableY + 12, textOptions);
      x += colWidth;
    });
    tableY += rowHeight;
  });

  // Keep the summary and notes on the first page whenever the available
  // space is sufficient. The old fixed 300pt reservation pushed short
  // invoices to a mostly empty second page.
  const configuredNote = professionalInvoiceSetting(settings, ["invoice.notes", "branding.invoiceNotes"]);
  const noteRows = configuredNote ? configuredNote.split(/\r?\n/).map((value) => value.trim()).filter(Boolean) : [];
  if (!noteRows.length) {
    noteRows.push(
      "This is a computer generated invoice and does not require a signature.",
      "Please make the payment before the due date to avoid any inconvenience.",
    );
  }
  const noteContact = [companyEmail, companyPhone].filter(Boolean).join(" or ");
  if (noteContact && !noteRows.some((note) => /for any queries/i.test(note))) {
    noteRows.push(`For any queries, contact ${noteContact}.`);
  }
  if (brandName && !noteRows.some((note) => /thank you for choosing/i.test(note))) {
    noteRows.push(`Thank you for choosing ${brandName}.`);
  }
  const noteHeight = Math.max(76, 45 + (noteRows.length * 14));
  const footerY = doc.page.height - doc.page.margins.bottom - 40;
  const footerSafeBottom = footerY - 20;
  const summaryAndNotesBottom = tableY + 185 + noteHeight;
  if (summaryAndNotesBottom > footerSafeBottom) {
    doc.addPage();
    doc.font("Helvetica-Bold").fontSize(10).fillColor(accent).text(`${brandName} - Invoice ${invoiceNumber}`, left, 30, { width });
    tableY = 65;
  }
  const summaryTop = tableY + 18;
  const paymentWidth = 258;
  const summaryX = left + 282;
  const summaryWidth = width - 282;
  drawCard(left, summaryTop, paymentWidth, 145);
  drawWellnessInvoiceIcon(doc, "card", left + 16, summaryTop + 19, accent);
  doc.font("Helvetica-Bold").fontSize(11).fillColor(accent).text("Payment Information", left + 34, summaryTop + 21, { width: paymentWidth - 50 });
  doc.font("Helvetica-Bold").fontSize(8.5).fillColor(navy).text("PAYMENT MODE", left + 16, summaryTop + 49);
  doc.font("Helvetica-Bold").fontSize(12).fillColor("#172536").text(String(invoice?.paymentMode || "-").replace(/_/g, " ").toUpperCase(), left + 16, summaryTop + 63, { width: paymentWidth - 32 });
  doc.moveTo(left + 16, summaryTop + 91).lineTo(left + paymentWidth - 16, summaryTop + 91).lineWidth(0.45).strokeColor(border).stroke();
  doc.font("Helvetica").fontSize(9).fillColor(navy).text(isPaid ? "Payment received" : "Payment pending", left + 16, summaryTop + 101, { width: paymentWidth - 32 });

  const summaryRows = [
    ["Subtotal", money(subtotal)],
    ["Discount", money(0)],
    ["Tax (GST 0%)", money(0)],
    ["Grand Total", money(total)],
    ["Amount Paid", money(paid)],
    ["Balance Due", money(balance)],
  ];
  const summaryHeight = 140;
  drawCard(summaryX, summaryTop, summaryWidth, summaryHeight, "#FFFFFF");
  let summaryY = summaryTop;
  summaryRows.forEach(([label, value], index) => {
    const rowHeight = index === 3 ? 30 : 22;
    if (index === 3) doc.rect(summaryX + 1, summaryY, summaryWidth - 2, rowHeight).fill("#FFF7DF");
    doc.moveTo(summaryX, summaryY + rowHeight).lineTo(right, summaryY + rowHeight).lineWidth(0.4).strokeColor(border).stroke();
    doc.font(index === 3 ? "Helvetica-Bold" : "Helvetica").fontSize(index === 3 ? 11 : 9.5).fillColor(index === 3 ? accent : navy).text(label, summaryX + 14, summaryY + (index === 3 ? 8 : 6), { width: summaryWidth - 110 });
    doc.font("Helvetica-Bold").fontSize(index === 3 ? 10.5 : 9.5).fillColor(index === 5 && balance > 0 ? "#D64545" : (index === 5 ? "#19764B" : navy)).text(value, right - 92, summaryY + (index === 3 ? 8 : 6), { width: 78, align: "right" });
    summaryY += rowHeight;
  });

  const noteTop = Math.max(summaryTop + 167, summaryY + 18);
  drawCard(left, noteTop, width, noteHeight, "#FFFDF5");
  drawWellnessInvoiceIcon(doc, "file", left + 16, noteTop + 21, accent);
  doc.font("Helvetica-Bold").fontSize(11).fillColor(accent).text("Notes", left + 34, noteTop + 22);
  let noteY = noteTop + 43;
  doc.font("Helvetica").fontSize(8.8).fillColor(navy);
  noteRows.forEach((note, index) => {
    doc.text(`${index + 1}.`, left + 16, noteY, { width: 14 });
    doc.text(note, left + 38, noteY, { width: width - 54, height: 13, ellipsis: true });
    noteY += 14;
  });

  const pageRange = doc.bufferedPageRange();
  for (let pageIndex = 0; pageIndex < pageRange.count; pageIndex += 1) {
    doc.switchToPage(pageRange.start + pageIndex);
    // Keep footer text above PDFKit's bottom auto-pagination threshold.
    doc.moveTo(left, footerY - 10).lineTo(right, footerY - 10).lineWidth(0.7).strokeColor(accent).stroke();
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor(accent).text(brandName, left + 6, footerY, { width: 220 });
    if (tagline) doc.font("Helvetica").fontSize(8.5).fillColor(navy).text(tagline, left + 6, footerY + 15, { width: 260 });
    if (companyWebsite) {
      doc.font("Helvetica").fontSize(8.5).fillColor(navy).text(companyWebsite, right - 112, footerY + 4, { width: 112, align: "right" });
    }
    if (pageRange.count > 1) doc.font("Helvetica").fontSize(7.5).fillColor(navy).text(`Page ${pageIndex + 1} of ${pageRange.count}`, left, footerY + 15, { width, align: "center" });
  }
  doc.end();
  return bufPromise;
}

// Full-width wellness invoice renderer. Every section flows vertically so
// tenant branding, long customer details, mixed payments, and imported line
// items can grow without colliding with neighbouring cards.
async function _renderDetailedWellnessInvoicePdf(invoice, contact, clinic, options = {}) {
  const opts = options || {};
  const doc = new PDFDocument({ size: "A4", margin: 36, bufferPages: true });
  applyRupeeCapableFonts(doc);
  const bufPromise = streamToBuffer(doc);
  const c = safeClinic(clinic);
  const tenant = opts.tenant || {};
  const settings = opts.settings || {};
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const width = right - left;
  const currency = opts.currency || tenant.defaultCurrency || "INR";
  const locale = opts.locale || tenant.locale || "en-IN";
  const accent = professionalInvoiceColor(
    tenant.brandColor
      || professionalInvoiceSetting(settings, ["invoice.brandColor", "branding.color", "branding.primaryColor"])
      || tenant.themeColor
      || professionalInvoiceSetting(settings, ["invoice.themeColor", "branding.themeColor"]),
    "#D4A300",
  );
  const ink = "#304258";
  const muted = "#667085";
  const border = "#E6DFC9";
  const pale = "#FFF9E9";
  const brandName = professionalInvoiceSetting(settings, ["invoice.brandName", "branding.name", "company.name"])
    || tenant.name || c.name || "Organization";
  const tagline = professionalInvoiceSetting(settings, ["invoice.tagline", "branding.tagline", "company.tagline"]);
  const companyAddress = professionalInvoiceSetting(settings, [
    "invoice.companyAddress", "invoice.address", "branding.address", "company.address", "businessAddress",
  ]) || [c.addressLine, [c.city, c.state, c.pincode].filter(Boolean).join(", "), c.country]
    .filter(Boolean).join("\n");
  const companyPhone = professionalInvoiceSetting(settings, ["invoice.companyPhone", "branding.phone", "company.phone"]) || c.phone;
  const companyEmail = professionalInvoiceSetting(settings, ["invoice.companyEmail", "branding.email", "company.email"])
    || c.email || tenant.ownerEmail;
  const companyWebsite = professionalInvoiceSetting(settings, ["invoice.companyWebsite", "branding.website", "company.website"]);
  const invoiceNumber = invoice?.invoiceNum || invoice?.id || "-";
  const status = String(invoice?.status || "UNPAID").replace(/_/g, " ").toUpperCase();
  const issueDate = professionalInvoiceDate(invoice?.issuedDate || invoice?.createdAt, locale);
  const dueDate = professionalInvoiceDate(invoice?.dueDate, locale);
  const paidDate = professionalInvoiceDate(invoice?.paidAt, locale);
  const customerName = invoice?.customerName || contact?.name || "Customer";
  const customerPhone = invoice?.customerPhone || contact?.phone || "";
  const customerEmail = invoice?.customerEmail || contact?.email || "";
  const customerAddress = invoice?.customerAddress || "";
  const billingAddress = invoice?.billingAddress || customerAddress || "";
  const shippingAddress = invoice?.shippingAddress || "";
  const lines = professionalInvoiceLines(invoice);
  const readAmount = (value) => {
    if (value == null || (typeof value === "string" && !value.trim())) return null;
    const amount = Number(String(value).replace(/[,₹$£€\s]/g, ""));
    return Number.isFinite(amount) ? amount : null;
  };
  const money = (value) => {
    if (value == null) return "—";
    try {
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(value);
    } catch (_error) {
      return `${currency} ${Number(value).toFixed(2)}`;
    }
  };
  const quantityOf = (line) => readAmount(line?.quantity);
  const lineRows = lines.map((line) => {
    const quantity = quantityOf(line);
    let amount = readAmount(line?.amount);
    const unitPrice = readAmount(line?.unitPrice);
    if (amount == null && unitPrice != null) amount = unitPrice * (quantity || 1);
    return { line, quantity, amount, unitPrice };
  });
  const invoiceTotal = readAmount(invoice?.amount);
  // A single unpriced imported item can safely inherit the invoice's persisted
  // total. With multiple unpriced items there is no reliable allocation.
  const unpricedRows = lineRows.filter((row) => row.amount == null && row.unitPrice == null);
  if (lineRows.length === 1 && unpricedRows.length === 1 && invoiceTotal != null) {
    unpricedRows[0].amount = invoiceTotal;
    unpricedRows[0].amountIsInvoiceTotalFallback = true;
  }
  const hasUnpricedItems = lineRows.some((row) => row.amount == null);
  const computedTotal = hasUnpricedItems
    ? null
    : lineRows.reduce((sum, row) => sum + row.amount, 0);
  const total = invoiceTotal ?? computedTotal;
  const positiveSubtotal = lineRows.reduce((sum, row) => sum + Math.max(0, row.amount || 0), 0);
  const couponDiscount = lineRows.reduce((sum, row) => sum + Math.max(0, -(row.amount || 0)), 0);
  const lineDiscount = lineRows.reduce((sum, row) => sum + Math.max(0, readAmount(row.line?.discount) || 0), 0);
  const explicitDiscount = readAmount(invoice?.discountAmount);
  const discount = explicitDiscount ?? (couponDiscount + lineDiscount);
  const invoiceTaxDetails = invoice?.taxDetails && typeof invoice.taxDetails === "object"
    ? invoice.taxDetails
    : {};
  const explicitTax = readAmount(invoice?.taxAmount) ?? readAmount(invoiceTaxDetails.totalTax);
  const lineTaxValues = lineRows.map((row) => readAmount(row.line?.tax)).filter((value) => value != null);
  const tax = explicitTax ?? (lineTaxValues.length
    ? lineTaxValues.reduce((sum, value) => sum + value, 0)
    : null);

  const paymentDetails = Array.isArray(invoice?.paymentDetails)
    ? invoice.paymentDetails.filter(Boolean)
    : invoice?.paymentDetails && typeof invoice.paymentDetails === "object"
      ? [invoice.paymentDetails]
      : [];
  const successfulPayments = paymentDetails.filter((payment) =>
    String(payment.status || "").toUpperCase() === "SUCCESS",
  );
  const breakdownByMode = new Map();
  for (const payment of successfulPayments) {
    const mode = String(payment.paymentMode || payment.method || payment.gateway || "").trim();
    const amount = readAmount(payment.amount ?? payment.amountPaid);
    if (!mode || amount == null) continue;
    const key = mode.toLowerCase();
    const current = breakdownByMode.get(key) || { mode, amount: 0 };
    current.amount += amount;
    breakdownByMode.set(key, current);
  }
  let paymentBreakdown = Array.isArray(invoice?.paymentBreakdown) && invoice.paymentBreakdown.length
    ? invoice.paymentBreakdown
    : [...breakdownByMode.values()];
  const importedPaymentSplit = invoice?.importedPaymentSplit && typeof invoice.importedPaymentSplit === "object"
    ? invoice.importedPaymentSplit
    : {};
  const importedModes = Object.entries(importedPaymentSplit)
    .map(([mode, amount]) => ({ mode, amount: readAmount(amount) }))
    .filter((row) => row.amount != null);
  if (!paymentBreakdown.length && importedModes.length) paymentBreakdown = importedModes;
  const paymentMode = String(invoice?.paymentMode || "").trim();
  const recordedPaid = readAmount(invoice?.amountPaid);
  const paymentTotal = successfulPayments.reduce((sum, payment) => sum + (readAmount(payment.amount) || 0), 0);
  const importedReceived = importedModes
    .filter((row) => !/pay\s*later/i.test(row.mode))
    .reduce((sum, row) => sum + row.amount, 0);
  const recordedBalance = readAmount(invoice?.balance);
  const recordedPaidIsStaleZero = recordedPaid === 0 && (paymentTotal > 0 || importedReceived > 0);
  const paid = recordedPaid != null && !recordedPaidIsStaleZero
    ? recordedPaid
    : paymentTotal > 0
      ? paymentTotal
      : importedReceived > 0
        ? importedReceived
        : recordedBalance != null && total != null
          ? Math.max(0, total - recordedBalance)
          : /^(PAID|COMPLETED)$/i.test(status) ? total : 0;
  const recordedBalanceIsStaleZero = recordedBalance === 0 && total != null && paid < total && !/^(PAID|COMPLETED)$/i.test(status);
  const balance = recordedBalance != null && !recordedBalanceIsStaleZero
    ? recordedBalance
    : total == null ? null : Math.max(0, total - paid);

  const pageBottom = doc.page.height - 66;
  let y = 30;
  const line = (x1, y1, x2, y2, color = border, lineWidth = 0.6) => {
    doc.moveTo(x1, y1).lineTo(x2, y2).lineWidth(lineWidth).strokeColor(color).stroke();
  };
  const measuredHeight = (text, widthValue, fontName = "Helvetica", fontSize = 9) => {
    doc.font(fontName).fontSize(fontSize);
    return doc.heightOfString(String(text || ""), { width: widthValue, lineGap: 1.5 });
  };
  const drawContinuationHeader = () => {
    const logoWidth = opts.logoBuffer ? 38 : 0;
    if (opts.logoBuffer) {
      try { doc.image(opts.logoBuffer, left, 25, { fit: [34, 34] }); } catch (_error) { /* use text branding */ }
    }
    const brandX = left + logoWidth + 8;
    doc.font("Helvetica-Bold").fontSize(12).fillColor(accent).text(brandName, brandX, 26, { width: width - logoWidth - 8 });
    doc.font("Helvetica").fontSize(8.5).fillColor(ink).text(`Invoice ${invoiceNumber} · continued`, brandX, 43, {
      width: width - logoWidth - 8,
    });
    line(left, 68, right, 68, accent, 0.8);
    return 82;
  };
  const addPage = () => {
    doc.addPage();
    y = drawContinuationHeader();
  };
  const ensureSpace = (height) => {
    if (y + height > pageBottom) addPage();
  };
  const drawSection = (title) => {
    ensureSpace(34);
    doc.font("Helvetica-Bold").fontSize(11).fillColor(accent).text(title, left, y, { width });
    y += 18;
    line(left, y, right, y, border, 0.55);
    y += 9;
  };
  const drawField = (label, value) => {
    if (value == null || String(value).trim() === "") return;
    const labelWidth = 104;
    const valueX = left + labelWidth;
    const valueWidth = width - labelWidth;
    const valueHeight = measuredHeight(value, valueWidth, "Helvetica", 9);
    const rowHeight = Math.max(13, valueHeight) + 6;
    ensureSpace(rowHeight);
    doc.font("Helvetica-Bold").fontSize(8.8).fillColor(muted).text(label, left, y, { width: labelWidth - 8 });
    doc.font("Helvetica").fontSize(9).fillColor(ink).text(String(value), valueX, y, { width: valueWidth, lineGap: 1.5 });
    y += rowHeight;
  };

  // The first-page brand header grows with real settings and address content.
  const logoX = left;
  const brandTextX = opts.logoBuffer ? left + 64 : left;
  const brandTextWidth = width - (brandTextX - left);
  if (opts.logoBuffer) {
    try { doc.image(opts.logoBuffer, logoX, y, { fit: [52, 52] }); } catch (_error) { /* text brand remains */ }
  }
  const brandNameHeight = measuredHeight(brandName, brandTextWidth, "Helvetica-Bold", 18);
  doc.font("Helvetica-Bold").fontSize(18).fillColor(accent).text(brandName, brandTextX, y, {
    width: brandTextWidth,
    lineGap: 1,
  });
  let brandContentY = y + brandNameHeight + 3;
  if (tagline) {
    const taglineHeight = measuredHeight(tagline, brandTextWidth, "Helvetica", 9);
    doc.font("Helvetica").fontSize(9).fillColor(ink).text(tagline, brandTextX, brandContentY, { width: brandTextWidth });
    brandContentY += taglineHeight + 3;
  }
  const companyLines = [companyAddress, companyPhone, companyEmail, companyWebsite].filter(Boolean);
  for (const companyLine of companyLines) {
    const height = measuredHeight(companyLine, brandTextWidth, "Helvetica", 8.3);
    doc.font("Helvetica").fontSize(8.3).fillColor(ink).text(companyLine, brandTextX, brandContentY, { width: brandTextWidth });
    brandContentY += height + 2;
  }
  y = Math.max(brandContentY, opts.logoBuffer ? 88 : 35) + 8;
  line(left, y, right, y, accent, 1.1);
  y += 14;

  // Invoice identity and dates use a single full-width block, with one value
  // per line so unusually long identifiers never collide with other fields.
  doc.font("Helvetica-Bold").fontSize(15).fillColor(ink).text("INVOICE", left, y, { width: width * 0.55 });
  doc.font("Helvetica-Bold").fontSize(9).fillColor(/^(PAID|COMPLETED)$/i.test(status) ? "#19764B" : "#B54708")
    .text(status, left + width * 0.58, y + 3, { width: width * 0.42, align: "right" });
  y += 24;
  drawField("Invoice Number", invoiceNumber);
  drawField("Issue Date", issueDate);
  drawField("Due Date", dueDate);
  if (invoice?.paidAt) drawField("Paid Date", paidDate);
  y += 4;

  drawSection("Bill To");
  drawField("Customer", customerName);
  drawField("Phone", customerPhone);
  drawField("Email", customerEmail);
  drawField("Customer Address", customerAddress);
  drawField("Billing Address", billingAddress);
  drawField("Shipping Address", shippingAddress);
  drawField("GSTIN", invoice?.gstin);
  drawField("Patient ID", invoice?.patientId);
  if (invoice?.visit?.visitDate || invoice?.visit?.service?.name) {
    y += 3;
    drawSection("Visit / Service Details");
    drawField("Visit Date", professionalInvoiceDate(invoice.visit.visitDate, locale));
    drawField("Service", invoice.visit.service?.name);
    drawField("Visit ID", invoice.visitId);
  }

  drawSection("Invoice Items");
  const itemKind = (type) => ({
    service: "Service",
    product: "Product",
    drug: "Medicine",
    package: "Package",
    membership: "Membership",
    giftcard: "Gift Card",
    gift_card: "Gift Card",
    coupon: "Coupon / Discount",
  }[String(type || "").toLowerCase()] || (type ? String(type).replace(/[_-]/g, " ") : "Item"));
  const standardLineKeys = new Set([
    "type", "name", "productName", "serviceName", "itemId", "quantity", "unitPrice", "amount",
    "description", "notes", "tax", "taxAmount", "taxPercent", "taxRate", "discount", "code",
  ]);
  lineRows.forEach(({ line: item, quantity, amount, unitPrice, amountIsInvoiceTotalFallback }, index) => {
    const name = String(item?.name || item?.productName || item?.serviceName || invoice?.description || itemKind(item?.type));
    const detailParts = [];
    const description = item?.description || item?.notes;
    if (description) detailParts.push(String(description));
    if (item?.itemId != null) detailParts.push(`Item ID: ${item.itemId}`);
    if (item?.code) detailParts.push(`Code: ${item.code}`);
    if (item?.taxPercent != null || item?.taxRate != null) {
      detailParts.push(`Tax rate: ${item.taxPercent ?? item.taxRate}%`);
    }
    if (item?.taxAmount != null) detailParts.push(`Tax amount: ${money(readAmount(item.taxAmount))}`);
    for (const [key, value] of Object.entries(item || {})) {
      if (standardLineKeys.has(key) || value == null || value === "") continue;
      if (typeof value === "object") {
        try { detailParts.push(`${key.replace(/([A-Z])/g, " $1")}: ${JSON.stringify(value)}`); } catch (_error) { /* skip unserializable metadata */ }
      } else {
        detailParts.push(`${key.replace(/([A-Z])/g, " $1")}: ${String(value)}`);
      }
    }
    if (amountIsInvoiceTotalFallback) {
      detailParts.push("Original item price was not recorded; amount shown is the persisted invoice total.");
    }
    const detailText = detailParts.join(" · ");
    const nameWidth = width - 130;
    const nameHeight = measuredHeight(name, nameWidth, "Helvetica-Bold", 10);
    const detailHeight = detailText ? measuredHeight(detailText, width - 22, "Helvetica", 8.5) : 0;
    const blockHeight = 16 + Math.max(12, nameHeight) + 15 + (detailText ? detailHeight + 5 : 0) + 35;
    ensureSpace(blockHeight);
    const top = y;
    doc.roundedRect(left, top, width, blockHeight - 4, 4).fillAndStroke(index % 2 ? "#FFFFFF" : "#FFFDF7", border);
    doc.rect(left, top, 3, blockHeight - 4).fill(accent);
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor(muted).text(`${index + 1}. ${itemKind(item?.type).toUpperCase()}`, left + 12, top + 9, {
      width: width - 24,
    });
    const titleY = top + 22;
    doc.font("Helvetica-Bold").fontSize(10).fillColor(ink).text(name, left + 12, titleY, { width: nameWidth, lineGap: 1 });
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor(ink).text(money(amount), right - 112, titleY, {
      width: 100,
      align: "right",
    });
    let detailY = titleY + nameHeight + 3;
    if (detailText) {
      doc.font("Helvetica").fontSize(8.5).fillColor(ink).text(detailText, left + 12, detailY, {
        width: width - 24,
        lineGap: 1.5,
      });
      detailY += detailHeight + 5;
    }
    const cellWidth = (width - 24) / 4;
    const cells = [
      ["Quantity", quantity == null ? "—" : String(quantity)],
      ["Unit Price", money(unitPrice ?? (!amountIsInvoiceTotalFallback && quantity && amount != null ? amount / quantity : null))],
      ["Tax", readAmount(item?.tax) == null ? (item?.taxPercent != null || item?.taxRate != null ? `${item.taxPercent ?? item.taxRate}%` : "—") : money(readAmount(item.tax))],
      ["Discount", readAmount(item?.discount) == null ? (item?.type === "coupon" && amount != null ? money(Math.abs(amount)) : "—") : money(readAmount(item.discount))],
    ];
    cells.forEach(([label, value], cellIndex) => {
      const cellX = left + 12 + cellIndex * cellWidth;
      doc.font("Helvetica").fontSize(7.2).fillColor(muted).text(label.toUpperCase(), cellX, detailY, { width: cellWidth - 8 });
      doc.font("Helvetica-Bold").fontSize(8.3).fillColor(ink).text(value, cellX, detailY + 10, { width: cellWidth - 8 });
    });
    y = top + blockHeight + 7;
  });

  if (hasUnpricedItems && lineRows.length > 1) {
    ensureSpace(28);
    doc.font("Helvetica").fontSize(8).fillColor(muted).text(
      "Some imported item prices were not stored. Those item amounts are shown as unavailable; the invoice total below is the persisted total.",
      left,
      y,
      { width, lineGap: 1.5 },
    );
    y += 30;
  }

  const summaryRows = [
    ["Items Subtotal", hasUnpricedItems ? null : positiveSubtotal],
    ["Discount", discount],
    ["Tax", tax],
    ["Invoice Total", total],
    ["Amount Paid", paid],
    ["Balance Due", balance],
  ];
  const taxComponentRows = [
    ["Tax Rate", invoiceTaxDetails.taxRate == null ? null : `${invoiceTaxDetails.taxRate}%`],
    ["CGST", invoiceTaxDetails.cgst == null ? null : readAmount(invoiceTaxDetails.cgst)],
    ["SGST", invoiceTaxDetails.sgst == null ? null : readAmount(invoiceTaxDetails.sgst)],
    ["IGST", invoiceTaxDetails.igst == null ? null : readAmount(invoiceTaxDetails.igst)],
  ].filter(([, value]) => value != null);
  summaryRows.splice(3, 0, ...taxComponentRows);
  const summaryRowHeight = 21;
  // Keep the total, amount received, and balance together as one accounting
  // summary instead of splitting the final rows across pages.
  ensureSpace(summaryRows.length * summaryRowHeight + 90);
  drawSection("Payment Summary");
  summaryRows.forEach(([label, amount]) => {
    ensureSpace(summaryRowHeight + 2);
    const isInvoiceTotal = label === "Invoice Total";
    if (isInvoiceTotal) doc.rect(left, y - 2, width, summaryRowHeight).fill(pale);
    doc.font(isInvoiceTotal ? "Helvetica-Bold" : "Helvetica").fontSize(isInvoiceTotal ? 10 : 9).fillColor(isInvoiceTotal ? accent : ink)
      .text(label, left + 8, y + 3, { width: width - 145 });
    const displayAmount = typeof amount === "number" ? money(amount) : amount == null ? "—" : String(amount);
    doc.font("Helvetica-Bold").fontSize(isInvoiceTotal ? 10 : 9).fillColor(label === "Balance Due" && balance > 0 ? "#B42318" : ink)
      .text(displayAmount, right - 128, y + 3, { width: 120, align: "right" });
    line(left, y + summaryRowHeight, right, y + summaryRowHeight, border, 0.4);
    y += summaryRowHeight;
  });
  const modeLabel = paymentMode.toLowerCase() === "combined" ? "Mixed payment" : paymentMode
    ? paymentMode.replace(/[_-]/g, " ").replace(/\b\w/g, (character) => character.toUpperCase())
    : "Not recorded";
  drawField("Payment Mode", modeLabel);
  if (invoice?.proofScreenshotFilename) drawField("Payment Proof", invoice.proofScreenshotFilename);
  else if (invoice?.proofScreenshotUrl) drawField("Payment Proof", "Proof attached");

  if (paymentBreakdown.length) {
    y += 8;
    drawSection("Payment Modes");
    for (const payment of paymentBreakdown) {
      const mode = String(payment.mode || payment.paymentMode || payment.method || "Payment");
      const amount = readAmount(payment.amount ?? payment.amountPaid);
      ensureSpace(22);
      doc.font("Helvetica").fontSize(9).fillColor(ink).text(mode.replace(/[_-]/g, " "), left + 8, y + 4, { width: width - 150 });
      doc.font("Helvetica-Bold").fontSize(9).fillColor(ink).text(money(amount), right - 128, y + 4, { width: 120, align: "right" });
      line(left, y + 21, right, y + 21, border, 0.4);
      y += 21;
    }
  } else if (paymentMode || paymentDetails.length) {
    ensureSpace(24);
    doc.font("Helvetica").fontSize(8.5).fillColor(muted).text("No successful payment-mode amounts were recorded.", left, y, { width });
    y += 17;
  }

  if (paymentDetails.length) {
    y += 8;
    drawSection("Payment Transactions");
    paymentDetails.forEach((payment, index) => {
      const mode = String(payment.paymentMode || payment.method || payment.gateway || "Payment")
        .replace(/[_-]/g, " ").replace(/\b\w/g, (character) => character.toUpperCase());
      const amount = readAmount(payment.amount ?? payment.amountPaid);
      const detailParts = [
        payment.id != null ? `Payment ID: ${payment.id}` : "",
        payment.gateway ? `Gateway: ${payment.gateway}` : "",
        payment.gatewayId ? `Transaction reference: ${payment.gatewayId}` : payment.transactionId ? `Transaction reference: ${payment.transactionId}` : "",
        payment.status ? `Status: ${String(payment.status).replace(/_/g, " ").toUpperCase()}` : "",
        payment.paidAt || payment.paymentDate ? `Paid: ${professionalInvoiceDate(payment.paidAt || payment.paymentDate, locale)}` : "",
        payment.createdAt ? `Recorded: ${professionalInvoiceDate(payment.createdAt, locale)}` : "",
        payment.currency && payment.currency !== currency ? `Currency: ${payment.currency}` : "",
      ].filter(Boolean).join(" · ");
      const detailsHeight = detailParts ? measuredHeight(detailParts, width - 24, "Helvetica", 8.2) : 0;
      const blockHeight = Math.max(41, detailsHeight + 34);
      ensureSpace(blockHeight);
      doc.roundedRect(left, y, width, blockHeight - 4, 4).fillAndStroke(index % 2 ? "#FFFFFF" : "#FFFDF7", border);
      doc.font("Helvetica-Bold").fontSize(9.5).fillColor(ink).text(mode, left + 10, y + 8, { width: width - 155 });
      doc.font("Helvetica-Bold").fontSize(9.5).fillColor(ink).text(money(amount), right - 136, y + 8, { width: 126, align: "right" });
      if (detailParts) {
        doc.font("Helvetica").fontSize(8.2).fillColor(muted).text(detailParts, left + 10, y + 23, {
          width: width - 20,
          lineGap: 1.5,
        });
      }
      y += blockHeight + 6;
    });
  } else if (paymentBreakdown.length) {
    ensureSpace(28);
    doc.font("Helvetica").fontSize(8.2).fillColor(muted).text(
      importedModes.length ? "Mode amounts are from the imported invoice record; no individual transaction records are available." : "No individual transaction references were recorded for these payments.",
      left,
      y,
      { width, lineGap: 1.5 },
    );
    y += 24;
  } else {
    ensureSpace(18);
    doc.font("Helvetica").fontSize(8.5).fillColor(muted).text("No individual payment transactions are recorded.", left, y, { width });
    y += 16;
  }

  const configuredNotes = professionalInvoiceSetting(settings, ["invoice.notes", "branding.invoiceNotes"]);
  const invoiceNotes = invoice?.notes == null ? "" : Array.isArray(invoice.notes) ? invoice.notes.join("\n") : String(invoice.notes);
  const contactNote = [companyEmail, companyPhone].filter(Boolean).join(" or ");
  const defaultNotes = [
    "This is a computer generated invoice and does not require a signature.",
    "Please make the payment before the due date to avoid any inconvenience.",
  ];
  const termsRows = String(configuredNotes || "").split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
  const noteRows = termsRows.length ? termsRows : defaultNotes;
  if (contactNote && !noteRows.some((note) => /for any queries/i.test(note))) {
    noteRows.push(`For any queries, contact ${contactNote}.`);
  }
  if (brandName && !noteRows.some((note) => /thank you for choosing/i.test(note))) {
    noteRows.push(`Thank you for choosing ${brandName}.`);
  }
  const noteSections = [
    ["Invoice Notes", invoiceNotes],
    ["Terms and Notes", noteRows.join("\n")],
  ].filter(([, value]) => String(value || "").trim());
  for (const [heading, noteText] of noteSections) {
    y += 7;
    drawSection(heading);
    const noteLines = String(noteText).split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
    for (const note of noteLines) {
      const noteHeight = measuredHeight(note, width - 14, "Helvetica", 8.5);
      ensureSpace(noteHeight + 8);
      doc.font("Helvetica").fontSize(8.5).fillColor(ink).text(note, left + 8, y, { width: width - 14, lineGap: 1.5 });
      y += noteHeight + 6;
    }
  }

  const pages = doc.bufferedPageRange();
  const footerY = doc.page.height - 54;
  for (let pageIndex = 0; pageIndex < pages.count; pageIndex += 1) {
    doc.switchToPage(pages.start + pageIndex);
    line(left, footerY - 8, right, footerY - 8, accent, 0.7);
    const footerLeft = [brandName, tagline].filter(Boolean).join(" · ");
    doc.font("Helvetica").fontSize(7.5).fillColor(muted).text(footerLeft, left, footerY, {
      width: width - 90,
      lineBreak: false,
      ellipsis: true,
    });
    doc.font("Helvetica").fontSize(7.5).fillColor(muted).text(`Page ${pageIndex + 1} of ${pages.count}`, right - 85, footerY, {
      width: 85,
      align: "right",
    });
  }
  doc.end();
  return bufPromise;
}

// Branded wellness invoice: compact information panels, a true line-item
// table, and side-by-side payment and totals cards. Each card measures its
// content before drawing, so long names and addresses wrap without overlap.
async function renderWellnessInvoicePdfLayout(invoice, contact, clinic, options = {}) {
  const opts = options || {};
  const doc = new PDFDocument({ size: "A4", margin: 36, bufferPages: true });
  applyRupeeCapableFonts(doc);
  const bufPromise = streamToBuffer(doc);
  const c = safeClinic(clinic);
  const tenant = opts.tenant || {};
  const settings = opts.settings || {};
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const width = right - left;
  const currency = opts.currency || tenant.defaultCurrency || "INR";
  const locale = opts.locale || tenant.locale || "en-IN";
  const accent = professionalInvoiceColor(
    tenant.brandColor
      || professionalInvoiceSetting(settings, ["invoice.brandColor", "branding.color", "branding.primaryColor"])
      || tenant.themeColor
      || professionalInvoiceSetting(settings, ["invoice.themeColor", "branding.themeColor"]),
    "#D4A300",
  );
  const navy = "#253B50";
  const muted = "#64748B";
  const border = "#E4DED1";
  const pale = "#F8F4EB";
  const soft = "#FFFEFB";
  const brandName = professionalInvoiceSetting(settings, ["invoice.brandName", "branding.name", "company.name"])
    || tenant.name || c.name || "Organization";
  const tagline = professionalInvoiceSetting(settings, ["invoice.tagline", "branding.tagline", "company.tagline"]);
  const companyAddress = professionalInvoiceSetting(settings, [
    "invoice.companyAddress", "invoice.address", "branding.address", "company.address", "businessAddress",
  ]) || [c.addressLine, [c.city, c.state, c.pincode].filter(Boolean).join(", "), c.country]
    .filter(Boolean).join("\n");
  const companyPhone = professionalInvoiceSetting(settings, ["invoice.companyPhone", "branding.phone", "company.phone"]) || c.phone;
  const companyEmail = professionalInvoiceSetting(settings, ["invoice.companyEmail", "branding.email", "company.email"])
    || c.email || tenant.ownerEmail;
  const companyWebsite = professionalInvoiceSetting(settings, ["invoice.companyWebsite", "branding.website", "company.website"]);
  const documentTitle = professionalInvoiceSetting(settings, ["invoice.documentTitle", "company.invoiceTitle"]) || "INVOICE";
  const invoiceNumber = invoice?.invoiceNum || invoice?.id || "-";
  const status = String(invoice?.status || "UNPAID").replace(/_/g, " ").toUpperCase();
  const isPaid = /^(PAID|COMPLETED)$/i.test(status);
  const issueDate = professionalInvoiceDate(invoice?.issuedDate || invoice?.createdAt, locale);
  const dueDate = professionalInvoiceDate(invoice?.dueDate, locale);
  const paidDate = professionalInvoiceDate(invoice?.paidAt, locale);
  const customerName = invoice?.customerName || contact?.name || "";
  const customerPhone = invoice?.customerPhone || contact?.phone || "";
  const customerEmail = invoice?.customerEmail || contact?.email || "";
  const customerAddress = invoice?.customerAddress || "";
  const billingAddress = invoice?.billingAddress || customerAddress || "";
  const shippingAddress = invoice?.shippingAddress || "";
  const lines = professionalInvoiceLines(invoice);
  const readAmount = (value) => {
    if (value == null || (typeof value === "string" && !value.trim())) return null;
    const valueNumber = Number(String(value).replace(/[,₹$£€\s]/g, ""));
    return Number.isFinite(valueNumber) ? valueNumber : null;
  };
  const money = (value) => {
    if (value == null) return "";
    try {
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(value);
    } catch (_error) {
      return `${currency} ${Number(value).toFixed(2)}`;
    }
  };
  const visitCouponBreakdown = (() => {
    const source = invoice?.visit?.couponBreakdown;
    if (source && typeof source === "object" && !Array.isArray(source)) return source;
    if (typeof source === "string") {
      try {
        const parsed = JSON.parse(source);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      } catch (_error) { return {}; }
    }
    return {};
  })();
  const taxDetails = invoice?.taxDetails && typeof invoice.taxDetails === "object" ? invoice.taxDetails : {};
  const lineRows = lines.map((item) => {
    const quantity = readAmount(item?.quantity);
    const unitPrice = readAmount(item?.unitPrice);
    let amount = readAmount(item?.amount);
    if (amount == null && unitPrice != null) amount = unitPrice * (quantity || 1);
    return { item, quantity, unitPrice, amount, amountIsInvoiceTotalFallback: false };
  });
  const invoiceTotal = readAmount(invoice?.amount);
  const unpricedRows = lineRows.filter((row) => row.amount == null && row.unitPrice == null);
  if (lineRows.length === 1 && unpricedRows.length === 1 && invoiceTotal != null) {
    unpricedRows[0].amount = invoiceTotal;
    unpricedRows[0].amountIsInvoiceTotalFallback = true;
  }
  const hasUnpricedItems = lineRows.some((row) => row.amount == null);
  const positiveSubtotal = lineRows.reduce((sum, row) => {
    if (String(row.item?.type || '').toLowerCase() === 'tax') return sum;
    return sum + Math.max(0, row.amount || 0);
  }, 0);
  const subtotal = readAmount(invoice?.subtotal)
    ?? readAmount(visitCouponBreakdown.baseAmount)
    ?? (hasUnpricedItems ? null : positiveSubtotal);
  const couponLineDiscount = lineRows.reduce((sum, row) => sum + Math.max(0, -(row.amount || 0)), 0);
  const lineDiscount = lineRows.reduce((sum, row) => {
    if (String(row.item?.type || '').toLowerCase() === 'coupon') return sum;
    return sum + Math.max(0, readAmount(row.item?.discount) || 0);
  }, 0);
  const discount = [readAmount(invoice?.discountAmount), readAmount(visitCouponBreakdown.discount), couponLineDiscount + lineDiscount]
    .find((value) => value != null && value > 0) || null;
  const couponCode = visitCouponBreakdown.couponCode?.code || visitCouponBreakdown.couponCode || "";
  const lockingFee = readAmount(visitCouponBreakdown.lockingFee);
  const taxCandidates = [
    readAmount(invoice?.taxAmount),
    readAmount(taxDetails.totalTax),
    lineRows.reduce((sum, row) => sum + (readAmount(row.item?.tax) || readAmount(row.item?.taxAmount) || 0), 0),
  ];
  const tax = taxCandidates.find((value) => value != null && value > 0) || null;
  const taxRate = readAmount(taxDetails.taxRate)
    ?? readAmount(invoice?.taxPercent)
    ?? readAmount(lineRows.find((row) => String(row.item?.type || '').toLowerCase() === 'tax')?.item?.taxPercent)
    ?? readAmount(lineRows.find((row) => String(row.item?.type || '').toLowerCase() === 'tax')?.item?.taxRate)
    ?? 0;
  const total = invoiceTotal
    ?? readAmount(invoice?.visit?.amountCharged)
    ?? (subtotal == null ? null : subtotal - (discount || 0) - (lockingFee || 0) + (tax || 0));

  const paymentDetails = Array.isArray(invoice?.paymentDetails)
    ? invoice.paymentDetails.filter(Boolean)
    : invoice?.paymentDetails && typeof invoice.paymentDetails === "object"
      ? [invoice.paymentDetails]
      : [];
  const successfulPayments = paymentDetails.filter((payment) => String(payment.status || "").toUpperCase() === "SUCCESS");
  const transactionModes = new Map();
  successfulPayments.forEach((payment) => {
    const mode = String(payment.paymentMode || payment.method || payment.gateway || "").trim();
    const amount = readAmount(payment.amount ?? payment.amountPaid);
    if (!mode || amount == null || amount <= 0) return;
    const current = transactionModes.get(mode.toLowerCase()) || { mode, amount: 0 };
    current.amount += amount;
    transactionModes.set(mode.toLowerCase(), current);
  });
  const importedPaymentSplit = invoice?.importedPaymentSplit && typeof invoice.importedPaymentSplit === "object"
    ? invoice.importedPaymentSplit
    : {};
  const importedModes = Object.entries(importedPaymentSplit)
    .map(([mode, value]) => ({ mode, amount: readAmount(value) }))
    .filter((row) => row.amount != null && row.amount > 0);
  const normalizeModeRows = (rows) => rows
    .map((row) => ({ mode: String(row.mode || row.paymentMode || row.method || "").trim(), amount: readAmount(row.amount ?? row.amountPaid) }))
    .filter((row) => row.mode && row.amount != null && row.amount > 0);
  let paymentModes = normalizeModeRows(invoice?.paymentBreakdown || []);
  if (!paymentModes.length) paymentModes = [...transactionModes.values()];
  if (!paymentModes.length) paymentModes = importedModes;
  const storedPaymentMode = String(invoice?.paymentMode || "").trim();
  const modeName = (value) => String(value || "").replace(/[_-]/g, " ").replace(/\b\w/g, (character) => character.toUpperCase());
  const paymentModeLabel = paymentModes.length > 1
    ? "Mixed payment"
    : paymentModes.length === 1
      ? modeName(paymentModes[0].mode)
      : storedPaymentMode.toLowerCase() === "combined"
        ? "Mixed payment"
        : modeName(storedPaymentMode);
  const recordedPaid = readAmount(invoice?.amountPaid);
  const paymentTotal = successfulPayments.reduce((sum, payment) => sum + (readAmount(payment.amount) || 0), 0);
  const importedReceived = importedModes.filter((row) => !/pay\s*later/i.test(row.mode)).reduce((sum, row) => sum + row.amount, 0);
  const recordedBalance = readAmount(invoice?.balance);
  const paid = recordedPaid != null && !(recordedPaid === 0 && (paymentTotal > 0 || importedReceived > 0))
    ? recordedPaid
    : paymentTotal > 0
      ? paymentTotal
      : importedReceived > 0
        ? importedReceived
        : recordedBalance != null && total != null
          ? Math.max(0, total - recordedBalance)
          : isPaid ? total : 0;
  const balance = recordedBalance != null && !(recordedBalance === 0 && total != null && paid < total && !isPaid)
    ? recordedBalance
    : total == null ? null : Math.max(0, total - paid);

  const pageBottom = doc.page.height - 72;
  let y = 26;
  const measure = (value, textWidth, font = "Helvetica", size = 9) => {
    doc.font(font).fontSize(size);
    return doc.heightOfString(String(value || ""), { width: Math.max(1, textWidth), lineGap: 1 });
  };
  const rule = (x1, y1, x2, y2, color = border, weight = 0.5) => {
    doc.moveTo(x1, y1).lineTo(x2, y2).lineWidth(weight).strokeColor(color).stroke();
  };
  const nextPage = () => {
    doc.addPage();
    const continuationY = 25;
    const logoWidth = opts.logoBuffer ? 40 : 0;
    if (opts.logoBuffer) {
      try { doc.image(opts.logoBuffer, left, continuationY, { fit: [34, 34] }); } catch (_error) { /* continue with text branding */ }
    }
    const brandX = left + logoWidth + 8;
    doc.font("Helvetica-Bold").fontSize(11).fillColor(accent).text(brandName, brandX, continuationY + 2, { width: width * 0.56 });
    doc.font("Helvetica").fontSize(8.5).fillColor(navy).text(`Invoice ${invoiceNumber} · continued`, right - 210, continuationY + 5, {
      width: 210,
      align: "right",
    });
    rule(left, 66, right, 66, accent, 0.8);
    y = 78;
  };
  const ensureSpace = (height) => {
    if (y + height > pageBottom) nextPage();
  };
  const drawLabeledValue = (label, value, x, top, rowWidth, labelWidth, options = {}) => {
    const valueWidth = rowWidth - labelWidth - 8;
    const fontSize = options.fontSize || 8.7;
    const valueHeight = measure(value, valueWidth, options.valueFont || "Helvetica", fontSize);
    doc.font("Helvetica").fontSize(7.4).fillColor(muted).text(String(label).toUpperCase(), x, top, { width: labelWidth - 4 });
    doc.font(options.valueFont || "Helvetica").fontSize(fontSize).fillColor(navy).text(String(value), x + labelWidth, top - 1, {
      width: valueWidth,
      lineGap: 1,
    });
    return Math.max(12, valueHeight) + 6;
  };
  const drawRoundedPanel = (x, top, panelWidth, panelHeight, fill = soft) => {
    doc.roundedRect(x, top, panelWidth, panelHeight, 5).fillAndStroke(fill, border);
  };

  // Dynamic brand block: the configured logo, name, contacts, and theme color
  // remain tenant-controlled. Contact details occupy their own measured area.
  const logoSlotWidth = opts.logoBuffer ? 74 : 0;
  const logoDisplayHeight = opts.logoBuffer ? 64 : 0;
  const brandX = left + (logoSlotWidth ? logoSlotWidth + 12 : 0);
  const contactX = left + width * 0.57;
  const brandWidth = contactX - brandX - 15;
  const contactWidth = right - contactX;
  if (opts.logoBuffer) {
    doc.roundedRect(left, y + 1, logoSlotWidth, logoDisplayHeight, 6)
      .fillAndStroke("#FFFFFF", border);
    try {
      doc.image(opts.logoBuffer, left + 5, y + 5, {
        fit: [logoSlotWidth - 10, logoDisplayHeight - 10],
        align: "center",
        valign: "center",
      });
    } catch (_error) { /* keep text-only branding */ }
  }
  doc.font("Helvetica-Bold");
  const brandNameFontSize = fitReferenceInvoiceMetadataFont(
    doc,
    brandName,
    brandWidth,
    18.5,
    13,
  );
  const brandNameHeight = measure(brandName, brandWidth, "Helvetica-Bold", brandNameFontSize);
  const brandNameY = y + (logoDisplayHeight > brandNameHeight
    ? (logoDisplayHeight - brandNameHeight) / 2
    : 2);
  doc.font("Helvetica-Bold").fontSize(brandNameFontSize).fillColor(navy).text(brandName, brandX, brandNameY, {
    width: brandWidth,
    lineGap: 1,
  });
  let brandY = brandNameY + brandNameHeight + 2;
  if (tagline) {
    const taglineHeight = measure(tagline, brandWidth, "Helvetica", 8.5);
    doc.font("Helvetica").fontSize(8.5).fillColor(muted).text(tagline, brandX, brandY, { width: brandWidth });
    brandY += taglineHeight + 2;
  }
  const contactLines = [
    ["pin", companyAddress],
    ["phone", companyPhone],
    ["mail", companyEmail],
    ["tag", companyWebsite],
  ].filter(([, value]) => value);
  let contactY = y + 2;
  for (const [icon, contactLine] of contactLines) {
    const textWidth = contactWidth - 18;
    const contactHeight = measure(contactLine, textWidth, "Helvetica", 8.5);
    drawWellnessInvoiceIcon(doc, icon, contactX, contactY + 1, muted);
    doc.font("Helvetica").fontSize(8.5).fillColor(navy).text(contactLine, contactX + 18, contactY, { width: textWidth, lineGap: 1 });
    contactY += contactHeight + 2;
  }
  const brandBlockBottom = Math.max(brandY, contactY, y + (logoDisplayHeight || 48));
  rule(contactX - 9, y + 1, contactX - 9, brandBlockBottom, border, 0.7);
  y += brandBlockBottom - y + 12;
  rule(left, y, right, y, accent, 1.1);
  y += 12;

  // Invoice title and status establish the same hierarchy as the reference.
  const titleSize = 22;
  doc.font("Helvetica-Bold").fontSize(titleSize).fillColor(navy).text(documentTitle.toUpperCase(), left, y, { width: width * 0.65 });
  const statusColor = isPaid ? "#347547" : /OVERDUE|UNPAID|PARTIAL/i.test(status) ? "#A65A24" : muted;
  const statusWidth = Math.max(72, measure(status, 120, "Helvetica-Bold", 9.5) + 22);
  doc.roundedRect(right - statusWidth, y + 2, statusWidth, 25, 12).fill(isPaid ? "#E8F2DE" : "#F8EBDD");
  doc.font("Helvetica-Bold").fontSize(9.5).fillColor(statusColor).text(status, right - statusWidth + 8, y + 9, {
    width: statusWidth - 16,
    align: "center",
  });
  y += 35;

  // Bill-to and invoice metadata share a flexible card row. Heights come from
  // the actual wrapped values; missing customer fields are not rendered.
  const customerRows = [];
  if (customerPhone) customerRows.push(["Phone", customerPhone]);
  if (customerEmail) customerRows.push(["Email", customerEmail]);
  if (billingAddress) customerRows.push(["Billing Address", billingAddress]);
  if (customerAddress && customerAddress !== billingAddress) customerRows.push(["Address", customerAddress]);
  if (shippingAddress) customerRows.push(["Shipping Address", shippingAddress]);
  if (invoice?.gstin) customerRows.push(["GSTIN", invoice.gstin]);
  if (invoice?.patientId != null) customerRows.push(["Patient ID", invoice.patientId]);
  const gap = 12;
  const customerWidth = Math.round(width * 0.55);
  const metadataX = left + customerWidth + gap;
  const metadataWidth = right - metadataX;
  const customerLabelWidth = 76;
  const customerNameHeight = customerName
    ? measure(customerName, customerWidth - 28, "Helvetica-Bold", 12)
    : 0;
  const customerRowsTopOffset = 34 + (customerName ? customerNameHeight + 6 : 0);
  let customerContentHeight = customerRowsTopOffset + 10;
  customerRows.forEach(([, value]) => {
    customerContentHeight += Math.max(12, measure(value, customerWidth - customerLabelWidth - 38, "Helvetica", 8.7)) + 7;
  });
  const metadataRows = [
    ["Invoice Number", invoiceNumber],
    ["Issue Date", issueDate !== "-" ? issueDate : ""],
    ["Due Date", dueDate !== "-" ? dueDate : ""],
    ...(invoice?.paidAt ? [["Paid Date", paidDate]] : []),
  ].filter(([, value]) => value != null && String(value).trim());
  const metadataRowHeight = 21;
  const metadataHeight = 39 + metadataRows.length * metadataRowHeight;
  const customerHeight = customerContentHeight + 10;
  const customerCardHeight = Math.max(88, customerHeight, metadataHeight);
  ensureSpace(customerCardHeight + 12);
  const cardTop = y;
  drawRoundedPanel(left, cardTop, customerWidth, customerCardHeight, "#FBF8F0");
  drawRoundedPanel(metadataX, cardTop, metadataWidth, customerCardHeight, "#FBF8F0");
  drawWellnessInvoiceIcon(doc, "user", left + 12, cardTop + 13, accent);
  doc.font("Helvetica-Bold").fontSize(11).fillColor(accent).text("Bill To", left + 30, cardTop + 12, { width: customerWidth - 42 });
  if (customerName) {
    doc.font("Helvetica-Bold").fontSize(12).fillColor(navy).text(customerName, left + 14, cardTop + 32, {
      width: customerWidth - 28,
    });
  }
  let customerY = cardTop + customerRowsTopOffset;
  for (const [label, value] of customerRows) {
    customerY += drawLabeledValue(label, value, left + 14, customerY, customerWidth - 28, customerLabelWidth - 14);
  }
  doc.font("Helvetica-Bold").fontSize(10.5).fillColor(accent).text("Invoice Details", metadataX + 14, cardTop + 12, {
    width: metadataWidth - 28,
  });
  let metadataY = cardTop + 33;
  metadataRows.forEach(([label, value], index) => {
    if (index > 0) rule(metadataX + 14, metadataY - 3, right - 14, metadataY - 3, border, 0.4);
    const labelWidth = Math.min(83, metadataWidth * 0.43);
    const valueWidth = metadataWidth - labelWidth - 28;
    const fontSize = fitReferenceInvoiceMetadataFont(doc, String(value), valueWidth, 9, 7.4);
    doc.font("Helvetica").fontSize(8.8).fillColor(navy).text(label, metadataX + 14, metadataY, { width: labelWidth - 5 });
    doc.font("Helvetica-Bold").fontSize(fontSize).fillColor(navy).text(String(value), metadataX + 14 + labelWidth, metadataY, {
      width: valueWidth,
      align: "right",
      lineBreak: false,
    });
    metadataY += metadataRowHeight;
  });
  y = cardTop + customerCardHeight + 13;

  const visitFields = [
    ["Visit Date", invoice?.visit?.visitDate ? professionalInvoiceDate(invoice.visit.visitDate, locale) : ""],
    ["Service", invoice?.visit?.service?.name || ""],
    ["Visit ID", invoice?.visitId != null ? String(invoice.visitId) : ""],
  ].filter(([, value]) => value);
  if (visitFields.length) {
    const columnWidth = width / visitFields.length;
    const contentHeights = visitFields.map(([, value]) => measure(value, columnWidth - 54, "Helvetica-Bold", 9.5));
    const visitHeight = 37 + Math.max(...contentHeights) + 24;
    ensureSpace(visitHeight + 10);
    const visitTop = y;
    drawRoundedPanel(left, visitTop, width, visitHeight, soft);
    doc.rect(left + 1, visitTop + 1, width - 2, 25).fill(pale);
    drawWellnessInvoiceIcon(doc, "calendar", left + 11, visitTop + 8, accent);
    doc.font("Helvetica-Bold").fontSize(10).fillColor(navy).text("Visit / Service Details", left + 30, visitTop + 7, { width: width - 42 });
    visitFields.forEach(([label, value], index) => {
      const cellX = left + index * columnWidth + 14;
      if (index > 0) rule(left + index * columnWidth, visitTop + 34, left + index * columnWidth, visitTop + visitHeight - 11, border, 0.6);
      doc.font("Helvetica").fontSize(7.5).fillColor(muted).text(label.toUpperCase(), cellX, visitTop + 35, { width: columnWidth - 28 });
      doc.font("Helvetica-Bold").fontSize(9.5).fillColor(navy).text(String(value), cellX, visitTop + 48, {
        width: columnWidth - 28,
        lineGap: 1,
      });
    });
    y = visitTop + visitHeight + 13;
  }

  const sectionLabel = (title, icon) => {
    ensureSpace(30);
    drawWellnessInvoiceIcon(doc, icon, left, y + 1, accent);
    doc.font("Helvetica-Bold").fontSize(12).fillColor(navy).text(title, left + 21, y, { width: width - 21 });
    y += 23;
  };
  const columns = [
    ["#", 22, "left"],
    ["DESCRIPTION", 150, "left"],
    ["ITEM ID", 45, "left"],
    ["QTY", 38, "right"],
    ["UNIT PRICE", 70, "right"],
    ["TAX", 50, "right"],
    ["DISCOUNT", 75, "right"],
    ["AMOUNT", width - 22 - 150 - 45 - 38 - 70 - 50 - 75, "right"],
  ];
  const tableHeaderHeight = 26;
  const drawTableHeader = () => {
    doc.rect(left, y, width, tableHeaderHeight).fill(accent);
    let x = left;
    doc.font("Helvetica-Bold").fontSize(7.2).fillColor("#FFFFFF");
    for (const [label, columnWidth, align] of columns) {
      doc.text(label, x + 4, y + 9, { width: columnWidth - 8, align, lineBreak: false });
      x += columnWidth;
    }
    y += tableHeaderHeight;
  };
  sectionLabel("Invoice Items", "file");
  ensureSpace(tableHeaderHeight + 36);
  drawTableHeader();
  const itemKind = (type) => ({
    service: "Service",
    product: "Product",
    drug: "Medicine",
    package: "Package",
    membership: "Membership",
    giftcard: "Gift Card",
    gift_card: "Gift Card",
    coupon: "Coupon / Discount",
  }[String(type || "").toLowerCase()] || (type ? String(type).replace(/[_-]/g, " ") : "Item"));
  const ignoredLineKeys = new Set([
    "type", "name", "productName", "serviceName", "itemId", "quantity", "unitPrice", "amount",
    "description", "notes", "tax", "taxAmount", "taxPercent", "taxRate", "discount", "code",
  ]);
  lineRows.forEach(({ item, quantity, unitPrice, amount, amountIsInvoiceTotalFallback }, index) => {
    const name = String(item?.name || item?.productName || item?.serviceName || invoice?.description || itemKind(item?.type));
    const detailParts = [];
    if (item?.description || item?.notes) detailParts.push(String(item.description || item.notes));
    if (item?.code) detailParts.push(`Code: ${item.code}`);
    if (item?.taxPercent > 0 || item?.taxRate > 0) detailParts.push(`Tax rate: ${item.taxPercent ?? item.taxRate}%`);
    if (item?.taxAmount != null && readAmount(item.taxAmount) > 0) detailParts.push(`Tax: ${money(readAmount(item.taxAmount))}`);
    for (const [key, value] of Object.entries(item || {})) {
      if (ignoredLineKeys.has(key) || value == null || value === "") continue;
      const label = key.replace(/([A-Z])/g, " $1").replace(/[_-]/g, " ");
      if (typeof value === "object") {
        try { detailParts.push(`${label}: ${JSON.stringify(value)}`); } catch (_error) { /* omit unserializable details */ }
      } else detailParts.push(`${label}: ${String(value)}`);
    }
    if (amountIsInvoiceTotalFallback) detailParts.push("Original item price unavailable; amount shown is the saved invoice total.");
    const descriptionWidth = columns[1][1] - 10;
    const titleHeight = measure(name, descriptionWidth, "Helvetica-Bold", 9.2);
    const detailText = [itemKind(item?.type), ...detailParts].filter(Boolean).join(" · ");
    const detailHeight = measure(detailText, descriptionWidth, "Helvetica", 7.7);
    const rowHeight = Math.max(31, titleHeight + detailHeight + 11);
    if (y + rowHeight > pageBottom) {
      nextPage();
      sectionLabel("Invoice Items · continued", "file");
      drawTableHeader();
    }
    const rowTop = y;
    if (index % 2 === 0) doc.rect(left, rowTop, width, rowHeight).fill("#FBF9F4");
    doc.rect(left, rowTop, width, rowHeight).lineWidth(0.45).strokeColor(border).stroke();
    let x = left;
    const values = [
      String(index + 1),
      "",
      item?.itemId == null ? "" : String(item.itemId),
      quantity == null ? "" : String(quantity),
      unitPrice != null ? money(unitPrice) : amountIsInvoiceTotalFallback ? "" : quantity && amount != null ? money(amount / quantity) : "",
      readAmount(item?.tax) > 0 ? money(readAmount(item.tax)) : readAmount(item?.taxAmount) > 0 ? money(readAmount(item.taxAmount)) : readAmount(item?.taxPercent) > 0 ? `${item.taxPercent}%` : readAmount(item?.taxRate) > 0 ? `${item.taxRate}%` : "",
      readAmount(item?.discount) > 0 ? money(readAmount(item.discount)) : String(item?.type || "").toLowerCase() === "coupon" && amount != null ? money(Math.abs(amount)) : "",
      amount == null ? "" : money(amount),
    ];
    doc.font("Helvetica").fontSize(8.2).fillColor(navy);
    columns.forEach(([, columnWidth, align], columnIndex) => {
      if (columnIndex === 1) {
        doc.font("Helvetica-Bold").fontSize(9.2).fillColor(navy).text(name, x + 5, rowTop + 6, {
          width: columnWidth - 10,
          lineGap: 1,
        });
        doc.font("Helvetica").fontSize(7.7).fillColor(muted).text(detailText, x + 5, rowTop + 7 + titleHeight, {
          width: columnWidth - 10,
          lineGap: 1,
        });
      } else if (values[columnIndex]) {
        const textWidth = columnWidth - 8;
        const fontSize = fitReferenceInvoiceMetadataFont(doc, values[columnIndex], textWidth, 8.2, 6.7);
        doc.font("Helvetica").fontSize(fontSize).fillColor(navy).text(values[columnIndex], x + 4, rowTop + 8, {
          width: textWidth,
          align,
          lineBreak: false,
        });
      }
      x += columnWidth;
    });
    y += rowHeight;
  });
  if (hasUnpricedItems && lineRows.length > 1) {
    const note = "Some imported item prices were not recorded; the invoice total remains the saved total.";
    const noteHeight = measure(note, width - 8, "Helvetica", 7.8) + 6;
    ensureSpace(noteHeight);
    doc.font("Helvetica").fontSize(7.8).fillColor(muted).text(note, left + 4, y + 3, { width: width - 8 });
    y += noteHeight;
  }
  y += 12;

  const summaryRows = [];
  if (subtotal != null && !hasUnpricedItems) summaryRows.push(["Items Subtotal", money(subtotal)]);
  if (discount != null) summaryRows.push(["Discount", money(discount)]);
  if (couponCode && !lineRows.some((row) => row.item?.code === couponCode)) summaryRows.push(["Coupon Code", String(couponCode)]);
  if (lockingFee != null && lockingFee > 0) summaryRows.push(["Locking Fee Applied", money(lockingFee)]);
  if (tax != null) summaryRows.push([taxRate > 0 ? `Tax (${taxRate}%)` : "Tax", money(tax)]);
  for (const label of ["cgst", "sgst", "igst"]) {
    const amount = readAmount(taxDetails[label]);
    if (amount != null && amount > 0) summaryRows.push([label.toUpperCase(), money(amount)]);
  }
  if (total != null) summaryRows.push(["Invoice Total", money(total)]);
  if (paid != null && paid > 0) summaryRows.push(["Amount Paid", money(paid)]);
  if (balance != null && balance > 0) summaryRows.push(["Balance Due", money(balance)]);
  if (paymentModeLabel) summaryRows.push(["Payment Mode", paymentModeLabel]);

  const modeRows = paymentModes.length > 1 ? paymentModes : [];
  const summaryRowHeight = 20;
  const cardTitleHeight = 34;
  const summaryCardHeight = Math.max(65, cardTitleHeight + summaryRows.length * summaryRowHeight + 12);
  const modesCardHeight = Math.max(65, cardTitleHeight + modeRows.length * summaryRowHeight + 12);
  const paymentCardGap = 12;
  const modesCardWidth = modeRows.length ? Math.round(width * 0.46) : width;
  const summaryCardWidth = modeRows.length ? width - modesCardWidth - paymentCardGap : width;
  const paymentCardHeight = Math.max(summaryCardHeight, modeRows.length ? modesCardHeight : 0);
  ensureSpace(paymentCardHeight + 10);
  if (modeRows.length) {
    const modesX = left;
    const summaryX = left + modesCardWidth + paymentCardGap;
    drawRoundedPanel(modesX, y, modesCardWidth, paymentCardHeight, soft);
    drawRoundedPanel(summaryX, y, summaryCardWidth, paymentCardHeight, soft);
    drawWellnessInvoiceIcon(doc, "card", modesX + 12, y + 12, accent);
    doc.font("Helvetica-Bold").fontSize(10.2).fillColor(navy).text("Payment Modes Breakdown", modesX + 31, y + 11, { width: modesCardWidth - 42 });
    let modeY = y + cardTitleHeight;
    modeRows.forEach((row, index) => {
      if (index > 0) rule(modesX + 10, modeY, modesX + modesCardWidth - 10, modeY, border, 0.4);
      doc.font("Helvetica").fontSize(8.4).fillColor(navy).text(modeName(row.mode), modesX + 12, modeY + 5, { width: modesCardWidth - 112 });
      if (row.amount != null) doc.font("Helvetica-Bold").fontSize(8.4).fillColor(navy).text(money(row.amount), modesX + modesCardWidth - 96, modeY + 5, {
        width: 84,
        align: "right",
      });
      modeY += summaryRowHeight;
    });
    drawWellnessInvoiceIcon(doc, "card", summaryX + 12, y + 12, accent);
    doc.font("Helvetica-Bold").fontSize(10.2).fillColor(navy).text("Payment Summary", summaryX + 31, y + 11, { width: summaryCardWidth - 42 });
    let totalY = y + cardTitleHeight;
    summaryRows.forEach(([label, value]) => {
      const isTotal = label === "Invoice Total";
      if (isTotal) doc.rect(summaryX + 1, totalY, summaryCardWidth - 2, summaryRowHeight).fill(pale);
      else if (totalY > y + cardTitleHeight) rule(summaryX + 10, totalY, summaryX + summaryCardWidth - 10, totalY, border, 0.4);
      doc.font(isTotal ? "Helvetica-Bold" : "Helvetica").fontSize(isTotal ? 9.3 : 8.3).fillColor(isTotal ? accent : navy).text(label, summaryX + 12, totalY + 5, {
        width: summaryCardWidth - 112,
      });
      const valueWidth = summaryCardWidth - 125;
      const valueFont = fitReferenceInvoiceMetadataFont(doc, String(value), valueWidth, isTotal ? 9.3 : 8.3, 6.8);
      doc.font("Helvetica-Bold").fontSize(valueFont).fillColor(label === "Balance Due" ? "#A23D31" : navy).text(String(value), summaryX + summaryCardWidth - valueWidth - 12, totalY + 5, {
        width: valueWidth,
        align: "right",
        lineBreak: false,
      });
      totalY += summaryRowHeight;
    });
    y += paymentCardHeight + 14;
  } else if (summaryRows.length) {
    drawRoundedPanel(left, y, width, paymentCardHeight, soft);
    drawWellnessInvoiceIcon(doc, "card", left + 12, y + 12, accent);
    doc.font("Helvetica-Bold").fontSize(10.2).fillColor(navy).text("Payment Summary", left + 31, y + 11, { width: width - 42 });
    let totalY = y + cardTitleHeight;
    summaryRows.forEach(([label, value]) => {
      const isTotal = label === "Invoice Total";
      if (isTotal) doc.rect(left + 1, totalY, width - 2, summaryRowHeight).fill(pale);
      else if (totalY > y + cardTitleHeight) rule(left + 10, totalY, right - 10, totalY, border, 0.4);
      doc.font(isTotal ? "Helvetica-Bold" : "Helvetica").fontSize(isTotal ? 9.3 : 8.3).fillColor(isTotal ? accent : navy).text(label, left + 12, totalY + 5, {
        width: width - 150,
      });
      doc.font("Helvetica-Bold").fontSize(isTotal ? 9.3 : 8.3).fillColor(label === "Balance Due" ? "#A23D31" : navy).text(String(value), right - 128, totalY + 5, {
        width: 116,
        align: "right",
      });
      totalY += summaryRowHeight;
    });
    y += paymentCardHeight + 14;
  }

  const transactions = paymentDetails.filter((payment) => {
    const amount = readAmount(payment.amount ?? payment.amountPaid);
    return (amount != null && amount > 0) || payment.id != null || payment.gatewayId || payment.transactionId;
  });
  if (transactions.length) {
    sectionLabel("Payment Transactions", "card");
    const transactionColumns = [
      ["METHOD", 100], ["AMOUNT", 82], ["STATUS", 72], ["DATE", 75], ["TRANSACTION REFERENCE", width - 329],
    ];
    const txHeaderHeight = 24;
    const drawTxHeader = () => {
      doc.rect(left, y, width, txHeaderHeight).fill(pale);
      let txX = left;
      doc.font("Helvetica-Bold").fontSize(7).fillColor(navy);
      transactionColumns.forEach(([label, colWidth]) => {
        doc.text(label, txX + 4, y + 8, { width: colWidth - 8, lineBreak: false });
        txX += colWidth;
      });
      y += txHeaderHeight;
    };
    drawTxHeader();
    transactions.forEach((payment, index) => {
      const mode = payment.paymentMode || payment.method || payment.gateway || "";
      const amount = readAmount(payment.amount ?? payment.amountPaid);
      const txRef = payment.gatewayId || payment.transactionId || payment.reference || "";
      const paidAt = payment.paidAt || payment.paymentDate || payment.createdAt;
      const dateLabel = paidAt ? professionalInvoiceDate(paidAt, locale) : "";
      const statusLabel = payment.status ? String(payment.status).replace(/_/g, " ").toUpperCase() : "";
      const rowHeight = 23;
      if (y + rowHeight > pageBottom) {
        nextPage();
        sectionLabel("Payment Transactions · continued", "card");
        drawTxHeader();
      }
      if (index % 2 === 0) doc.rect(left, y, width, rowHeight).fill("#FBF9F4");
      doc.rect(left, y, width, rowHeight).lineWidth(0.4).strokeColor(border).stroke();
      const values = [modeName(mode), amount == null || amount === 0 ? "" : money(amount), statusLabel, dateLabel, txRef];
      let txX = left;
      transactionColumns.forEach(([, colWidth], columnIndex) => {
        if (values[columnIndex]) {
          const fsize = fitReferenceInvoiceMetadataFont(doc, values[columnIndex], colWidth - 8, 7.8, 6.4);
          doc.font("Helvetica").fontSize(fsize).fillColor(navy).text(values[columnIndex], txX + 4, y + 7, {
            width: colWidth - 8,
            lineBreak: false,
          });
        }
        txX += colWidth;
      });
      y += rowHeight;
    });
    y += 12;
  }

  if (hasUnpricedItems && lineRows.length > 1) {
    const note = "Some imported line item amounts are unavailable because the original prices were not saved.";
    ensureSpace(measure(note, width - 20, "Helvetica", 8.2) + 28);
    doc.font("Helvetica").fontSize(8.2).fillColor(muted).text(note, left, y, { width, lineGap: 1 });
    y += 20;
  }
  const configuredNotes = professionalInvoiceSetting(settings, ["invoice.notes", "branding.invoiceNotes"]);
  const invoiceNotes = invoice?.notes == null ? "" : Array.isArray(invoice.notes) ? invoice.notes.join("\n") : String(invoice.notes);
  const notes = [
    ...String(invoiceNotes).split(/\r?\n/).map((value) => value.trim()).filter(Boolean),
    ...String(configuredNotes || "").split(/\r?\n/).map((value) => value.trim()).filter(Boolean),
  ];
  if (!notes.length) {
    notes.push("This is a computer-generated invoice.");
    if (balance != null && balance > 0) notes.push("Please make payment by the due date.");
  }
  const contactDetails = [companyEmail, companyPhone].filter(Boolean).join(" or ");
  if (contactDetails && !notes.some((note) => /for any queries/i.test(note))) notes.push(`For any queries, contact ${contactDetails}.`);
  if (brandName && !notes.some((note) => /thank you for choosing/i.test(note))) notes.push(`Thank you for choosing ${brandName}.`);
  if (notes.length) {
    const notePadding = 12;
    const noteHeights = notes.map((note) => measure(note, width - notePadding * 2 - 15, "Helvetica", 8.2));
    const notesHeight = 17 + noteHeights.reduce((sum, height) => sum + Math.max(11, height) + 5, 0);
    ensureSpace(notesHeight + 30);
    sectionLabel("Terms and Notes", "file");
    drawRoundedPanel(left, y, width, notesHeight, "#FBF8F0");
    let noteY = y + 10;
    notes.forEach((note, index) => {
      doc.circle(left + 14, noteY + 4, 1.5).fill(accent);
      doc.font("Helvetica").fontSize(8.2).fillColor(navy).text(note, left + 24, noteY, { width: width - 36, lineGap: 1 });
      noteY += Math.max(11, noteHeights[index]) + 5;
    });
    y += notesHeight + 8;
  }

  const pages = doc.bufferedPageRange();
  const footerY = doc.page.height - 58;
  for (let pageIndex = 0; pageIndex < pages.count; pageIndex += 1) {
    doc.switchToPage(pages.start + pageIndex);
    doc.rect(left, footerY, width, 22).fill(accent);
    doc.font("Helvetica-Bold").fontSize(7.7).fillColor("#FFFFFF").text(brandName, left + 10, footerY + 7, {
      width: width - 110,
      lineBreak: false,
      ellipsis: true,
    });
    doc.font("Helvetica").fontSize(7.5).fillColor("#FFFFFF").text(`Page ${pageIndex + 1} of ${pages.count}`, right - 86, footerY + 7, {
      width: 76,
      align: "right",
    });
  }
  doc.end();
  return bufPromise;
}

// Corporate invoice renderer. Generic CRM invoices intentionally have their
// own layout instead of borrowing the wellness document: the source data is
// shared, but the document language and information hierarchy are different.
async function renderProfessionalInvoicePdf(invoice, contact, clinic, options = {}) {
  const opts = options || {};
  const doc = new PDFDocument({ size: "A4", margin: 42, bufferPages: true });
  applyRupeeCapableFonts(doc);
  const bufPromise = streamToBuffer(doc);
  const c = safeClinic(clinic);
  const tenant = opts.tenant || {};
  const genericGstEnabled = tenant.vertical === "generic" && invoice?.includeGstInPdf === true;
  const settings = opts.settings || {};
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const width = right - left;
  const currency = opts.currency || tenant.defaultCurrency || "USD";
  const locale = opts.locale || tenant.locale || "en-US";
  const accent = professionalInvoiceColor(
    tenant.brandColor
      || professionalInvoiceSetting(settings, ["invoice.brandColor", "branding.color", "branding.primaryColor"])
      || tenant.themeColor
      || professionalInvoiceSetting(settings, ["invoice.themeColor", "branding.themeColor"]),
    "#2856D6",
  );
  const navy = "#172A55";
  const muted = "#61708E";
  const pale = "#EDF4FF";
  const border = "#CAD8EE";
  const brandName = professionalInvoiceSetting(settings, ["invoice.brandName", "branding.name", "company.name"])
    || tenant.name || c.name || "Organization";
  const tagline = professionalInvoiceSetting(settings, ["invoice.tagline", "branding.tagline", "company.tagline"]);
  const companyAddress = professionalInvoiceSetting(settings, [
    "invoice.companyAddress", "invoice.address", "branding.address", "company.address", "businessAddress",
  ]) || [c.addressLine, [c.city, c.state, c.pincode].filter(Boolean).join(", "), c.country]
    .filter(Boolean).join("\n");
  const companyPhone = professionalInvoiceSetting(settings, ["invoice.companyPhone", "branding.phone", "company.phone"]) || c.phone;
  const companyEmail = professionalInvoiceSetting(settings, ["invoice.companyEmail", "branding.email", "company.email"])
    || c.email || tenant.ownerEmail;
  const companyWebsite = professionalInvoiceSetting(settings, ["invoice.companyWebsite", "branding.website", "company.website"]);
  const documentTitle = professionalInvoiceSetting(settings, ["invoice.documentTitle", "company.invoiceTitle"]) || "CRM Invoice";
  const invoiceNumber = invoice?.invoiceNum || invoice?.id || "-";
  const status = String(invoice?.status || "UNPAID").replace(/_/g, " ").toUpperCase();
  const issueDate = professionalInvoiceDate(invoice?.issuedDate || invoice?.createdAt, locale);
  const dueDate = professionalInvoiceDate(invoice?.dueDate, locale);
  const customerName = invoice?.customerName || contact?.name || "Customer";
  const customerCompany = contact?.company || invoice?.customerCompany || "";
  const dealTitle = invoice?.deal?.title || invoice?.deal?.name || "";
  const customerEmail = invoice?.customerEmail || contact?.email || "";
  const customerPhone = invoice?.customerPhone || contact?.phone || "";
  const customerAddress = invoice?.billingAddress || invoice?.customerAddress || contact?.address || "";
  const lines = professionalInvoiceLines(invoice);
  const symbol = { INR: "₹", USD: "$", GBP: "£", EUR: "€" }[currency] || currency;
  const money = (value) => {
    const amount = Number(value) || 0;
    try {
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(amount);
    } catch (_e) {
      return `${symbol}${amount.toFixed(2)}`;
    }
  };
  const lineAmount = (line) => professionalInvoiceLineAmount(line);
  const subtotal = lines.reduce((sum, line) => sum + lineAmount(line), 0);
  const lineDiscount = lines.reduce((sum, line) => sum + (Number(line?.discount) || 0), 0);
  const lineTax = lines.reduce((sum, line) => sum + (Number(line?.tax) || 0), 0);
  const explicitDiscount = Number(invoice?.discountAmount);
  const explicitTax = Number(invoice?.taxAmount);
  const discount = Number.isFinite(explicitDiscount) ? explicitDiscount : lineDiscount;
  const configuredTaxRate = Number(professionalInvoiceSetting(settings, ["invoice.taxRate", "tax.rate"]));
  const taxRate = Number.isFinite(Number(invoice?.taxRate))
    ? Number(invoice.taxRate)
    : Number.isFinite(Number(invoice?.gstRate))
      ? Number(invoice.gstRate)
      : (Number.isFinite(configuredTaxRate) ? configuredTaxRate : 0);
  const hasPersistedTax = Number.isFinite(explicitTax) && explicitTax > 0;
  const tax = hasPersistedTax
    ? explicitTax
    : (genericGstEnabled && taxRate > 0
      ? Math.round((subtotal * taxRate / 100) * 100) / 100
      : lineTax);
  const baseTotal = Number.isFinite(Number(invoice?.amount))
    ? Number(invoice.amount)
    : subtotal - discount;
  const total = genericGstEnabled && taxRate > 0
    ? Math.round((baseTotal + tax) * 100) / 100
    : baseTotal;
  // Prefer recorded financial values over status: an UNPAID invoice may
  // already have partial payments. Legacy records without these fields
  // retain the original paid/unpaid status fallback.
  const recordedPaid = invoice?.amountPaid == null || invoice.amountPaid === ''
    ? NaN : Number(invoice.amountPaid);
  const recordedBalance = invoice?.balance == null || invoice.balance === ''
    ? NaN : Number(invoice.balance);
  const paid = Number.isFinite(recordedPaid)
    ? Math.max(0, recordedPaid)
    : Number.isFinite(recordedBalance)
      ? Math.max(0, total - recordedBalance)
      : /^(PAID|COMPLETED)$/i.test(status) ? total : 0;
  const balance = Number.isFinite(recordedBalance)
    ? Math.max(0, recordedBalance)
    : Math.max(0, total - paid);

  const metadataDividerX = left + 300;
  const metadataContentLeft = metadataDividerX + 18;
  const metadataContentRight = right - 18;
  const metadataLabelWidth = 82;
  const metadataValueX = metadataContentLeft + metadataLabelWidth;
  const metadataValueWidth = Math.max(72, metadataContentRight - metadataValueX);
  const drawMetadataRow = (label, value, y) => {
    doc.font("Helvetica").fontSize(9.5).fillColor(navy).text(label, metadataContentLeft, y, {
      width: metadataLabelWidth,
      lineBreak: false,
    });
    const metadataValue = String(value || "-");
    const valueFontSize = fitReferenceInvoiceMetadataFont(doc, metadataValue, metadataValueWidth, 9.5, 7.5);
    doc.font("Helvetica-Bold").fontSize(valueFontSize).fillColor(navy).text(metadataValue, metadataValueX, y, {
      width: metadataValueWidth,
      align: "right",
      lineBreak: false,
      ellipsis: true,
    });
  };
  const drawTableHeader = (y) => {
    const columns = [
      ["#", 28, "left"],
      ["ITEM / DEAL", 255, "left"],
      ["QTY", 48, "right"],
      [`UNIT PRICE (${symbol})`, 90, "right"],
      [`AMOUNT (${symbol})`, 90, "right"],
    ];
    doc.rect(left, y, width, 30).fill(pale);
    let x = left;
    doc.font("Helvetica-Bold").fontSize(8).fillColor(navy);
    for (const [label, columnWidth, align] of columns) {
      doc.text(label, x + 6, y + 10, { width: columnWidth - 12, align });
      x += columnWidth;
    }
    return { columns, y: y + 30 };
  };

  // Brand header: the logo, organization name and tagline are all tenant data.
  const brandX = opts.logoBuffer ? left + 76 : left;
  const brandMaxWidth = tagline ? 275 : 430;
  if (opts.logoBuffer) {
    try {
      doc.image(opts.logoBuffer, left, 28, { fit: [58, 58] });
    } catch (_e) {
      // Invalid tenant logo: continue with the text-only brand header.
    }
  }
  doc.font("Helvetica-Bold").fontSize(21).fillColor(navy).text(brandName, brandX, 31, {
    width: brandMaxWidth,
    lineBreak: false,
  });
  doc.font("Helvetica").fontSize(10.5).fillColor(muted).text(documentTitle, brandX, 59, { width: brandMaxWidth });
  if (tagline) {
    doc.font("Helvetica").fontSize(9.5).fillColor(navy).text(tagline, right - 175, 38, {
      width: 175,
      align: "right",
    });
    doc.moveTo(right - 42, 73).lineTo(right, 73).lineWidth(1.2).strokeColor(accent).stroke();
  }
  doc.moveTo(left, 101).lineTo(right, 101).lineWidth(0.7).strokeColor(border).stroke();

  // Invoice metadata band.
  const metadataTop = 116;
  const metadataHeight = 94;
  doc.roundedRect(left, metadataTop, width, metadataHeight, 5).fillAndStroke(pale, border);
  doc.font("Helvetica-Bold").fontSize(9).fillColor(accent).text(documentTitle.toUpperCase(), left + 18, metadataTop + 17);
  doc.font("Helvetica-Bold").fontSize(22).fillColor(navy).text(String(invoiceNumber), left + 18, metadataTop + 31, {
    width: 240,
    lineBreak: false,
  });
  const statusColor = /^(PAID|COMPLETED)$/i.test(status) ? "#14804A" : "#D64545";
  const statusLabel = status || "UNPAID";
  doc.font("Helvetica-Bold").fontSize(8.5).fillColor(statusColor).text(statusLabel, left + 18, metadataTop + 71, {
    width: 120,
    lineBreak: false,
  });
  doc.moveTo(metadataDividerX, metadataTop + 14).lineTo(metadataDividerX, metadataTop + metadataHeight - 14).lineWidth(0.5).strokeColor(border).stroke();
  drawMetadataRow("Issue Date", issueDate, metadataTop + 25);
  drawMetadataRow("Due Date", dueDate, metadataTop + 47);
  drawMetadataRow("Status", statusLabel, metadataTop + 69);

  // From/Bill To section.
  const partiesTop = 234;
  const dividerX = left + width / 2;
  doc.font("Helvetica-Bold").fontSize(10.5).fillColor(accent).text("From", left, partiesTop);
  doc.font("Helvetica-Bold").fontSize(13).fillColor(navy).text(brandName, left, partiesTop + 20, { width: width / 2 - 20 });
  let fromY = partiesTop + 42;
  doc.font("Helvetica").fontSize(9.5).fillColor(muted);
  for (const line of [companyAddress, companyPhone, companyEmail].filter(Boolean)) {
    doc.text(String(line), left, fromY, { width: width / 2 - 22, lineGap: 1 });
    fromY = doc.y + 3;
  }
  doc.moveTo(dividerX, partiesTop - 2).lineTo(dividerX, partiesTop + 112).lineWidth(0.5).strokeColor(border).stroke();
  doc.font("Helvetica-Bold").fontSize(10.5).fillColor(accent).text("Bill To", dividerX + 24, partiesTop);
  doc.font("Helvetica-Bold").fontSize(13).fillColor(navy).text(customerName, dividerX + 24, partiesTop + 20, { width: width / 2 - 24 });
  let billY = partiesTop + 42;
  doc.font("Helvetica").fontSize(9.5).fillColor(muted);
  for (const line of [customerCompany, dealTitle ? `Deal: ${dealTitle}` : "", customerEmail, customerPhone, customerAddress].filter(Boolean)) {
    doc.text(String(line), dividerX + 24, billY, { width: width / 2 - 30, lineGap: 1 });
    billY = doc.y + 3;
  }
  doc.moveTo(left, partiesTop + 128).lineTo(right, partiesTop + 128).lineWidth(0.7).strokeColor(accent).stroke();

  // Structured line-item table.
  let tableY = drawTableHeader(partiesTop + 146).y;
  const tableBottom = doc.page.height - 190;
  lines.forEach((line, index) => {
    const name = String(line?.name || line?.productName || line?.serviceName || invoice?.description || invoice?.deal?.title || invoice?.notes || "CRM service");
    const description = String(line?.description || "");
    const quantity = Number.isFinite(Number(line?.quantity)) ? Number(line.quantity) : 1;
    const amount = lineAmount(line);
    const unitPrice = Number.isFinite(Number(line?.unitPrice)) ? Number(line.unitPrice) : amount / (quantity || 1);
    const rowHeight = Math.max(34, doc.heightOfString(`${name}${description ? `\n${description}` : ""}`, { width: 243, font: "Helvetica", fontSize: 9.5 }) + 14);
    if (tableY + rowHeight > tableBottom) {
      doc.addPage();
      doc.font("Helvetica-Bold").fontSize(10).fillColor(accent).text(`${brandName} - Invoice ${invoiceNumber}`, left, 28, { width });
      tableY = drawTableHeader(52).y;
    }
    if (index % 2 === 0) doc.rect(left, tableY, width, rowHeight).fill("#FBFDFF");
    doc.rect(left, tableY, width, rowHeight).lineWidth(0.35).strokeColor(border).stroke();
    let x = left;
    const values = [String(index + 1), `${name}${description ? `\n${description}` : ""}`, String(quantity), money(unitPrice), money(amount)];
    const columns = [["#", 28, "left"], ["ITEM / DEAL", 255, "left"], ["QTY", 48, "right"], ["UNIT PRICE", 90, "right"], ["AMOUNT", 90, "right"]];
    doc.font("Helvetica").fontSize(9.5).fillColor(navy);
    columns.forEach(([, columnWidth, align], columnIndex) => {
      doc.text(values[columnIndex], x + 6, tableY + 10, { width: columnWidth - 12, align, height: rowHeight - 12, ellipsis: true });
      x += columnWidth;
    });
    tableY += rowHeight;
  });

  // Keep footer text clear of PDFKit's automatic bottom-margin pagination
  // threshold so short invoices stay on one page.
  const footerY = doc.page.height - doc.page.margins.bottom - 62;
  if (tableY + 145 > footerY - 20) {
    doc.addPage();
    doc.font("Helvetica-Bold").fontSize(10).fillColor(accent).text(`${brandName} - Invoice ${invoiceNumber}`, left, 28, { width });
    tableY = 66;
  }
  const summaryTop = tableY + 20;
  const summaryWidth = 218;
  const summaryX = right - summaryWidth;
  const summaryRows = [
    ["Subtotal", money(subtotal)],
    ...(discount ? [["Discount", money(discount)]] : []),
    [`Tax (${taxRate}%)`, money(tax)],
    ["Total", money(total)],
  ];
  let summaryY = summaryTop;
  summaryRows.forEach(([label, value]) => {
    const rowHeight = label === "Total" ? 34 : 24;
    if (label === "Total") doc.rect(summaryX, summaryY, summaryWidth, rowHeight).fill(pale);
    doc.moveTo(summaryX, summaryY + rowHeight).lineTo(right, summaryY + rowHeight).lineWidth(0.4).strokeColor(border).stroke();
    doc.font(label === "Total" ? "Helvetica-Bold" : "Helvetica").fontSize(label === "Total" ? 13 : 9.5).fillColor(label === "Total" ? accent : navy).text(label, summaryX + 12, summaryY + (label === "Total" ? 9 : 6), { width: 105 });
    const valueWidth = summaryWidth - 117;
    const valueFontSize = label === "Total"
      ? fitReferenceInvoiceMetadataFont(doc, value, valueWidth, 12, 7.5)
      : 9.5;
    doc.font("Helvetica-Bold").fontSize(valueFontSize).fillColor(navy).text(
      value,
      summaryX + 117,
      summaryY + (label === "Total" ? 9 : 6),
      {
        width: valueWidth,
        align: "right",
        ...(label === "Total" ? { lineBreak: false, height: rowHeight - 9 } : {}),
      },
    );
    summaryY += rowHeight;
  });
  doc.font("Helvetica").fontSize(8.5).fillColor(muted).text(`Paid ${money(paid)}  •  Balance ${money(balance)}`, summaryX, summaryY + 10, { width: summaryWidth, align: "right" });

  const footerNote = professionalInvoiceSetting(settings, ["invoice.notes", "branding.invoiceNotes"]);
  doc.moveTo(left, footerY - 10).lineTo(right, footerY - 10).lineWidth(0.7).strokeColor(border).stroke();
  doc.font("Helvetica").fontSize(9).fillColor(navy).text(footerNote || "This is a system-generated CRM invoice.", left, footerY + 5, { width: 300 });
  doc.font("Helvetica").fontSize(9).fillColor(navy).text("Thank you for your business.", left, footerY + 20, { width: 300 });
  if (companyWebsite) doc.text(companyWebsite, right - 150, footerY + 5, { width: 150, align: "right" });
  const pageRange = doc.bufferedPageRange();
  for (let pageIndex = 0; pageIndex < pageRange.count; pageIndex += 1) {
    doc.switchToPage(pageRange.start + pageIndex);
    if (pageRange.count > 1) {
      doc.font("Helvetica").fontSize(8).fillColor(muted).text(`Page ${pageIndex + 1} of ${pageRange.count}`, right - 150, footerY + 20, { width: 150, align: "right" });
    }
  }
  doc.end();
  return bufPromise;
}

module.exports = {
  renderPrescriptionPdf,
  renderConsentPdf,
  renderBrandedInvoicePdf,
  renderProfessionalInvoicePdf,
  renderGenericPlotInvoicePdf,
  renderProfessionalWellnessInvoicePdf: renderWellnessInvoicePdfLayout,
  renderLegacyWellnessInvoicePdf: renderProfessionalWellnessInvoicePdf,
  fitReferenceInvoiceMetadataFont,
  resolveProfessionalInvoiceLogo,
  renderPatientSummaryPdf,
  generatePosReceiptPdf,
  // Shared ₹-glyph fix — register the embedded Poppins family under the
  // Helvetica names so route-level PDFs (billing / estimates / reports /
  // wellness) that build their own PDFDocument can fix the "¹" rupee too.
  applyRupeeCapableFonts,
  // Exported for vitest coverage of the customer-facing zylu mask.
  scrubZyluText,
  scrubZyluSource,
  // Exported so route + tests can share the same visit-photo URL parser.
  parsePhotoUrls,
  // Travel CRM exports — ported from main worktree to satisfy
  // travel_invoices / travel_quotes route handlers and the
  // slice-2/8/13/18 gate specs (#900/#901/#902).
  renderTravelDiagnosticPdf,
  renderTmcReadinessReport,
  renderTravelItineraryPdf,
  // PRD §4.7 (gap A3) — per-viewer diagonal watermark for travel docs.
  // Exported for unit tests AND consumed internally via the
  // module.exports self-mocking seam so vitest can spy on application.
  applyViewerWatermark,
  renderTravelStallPersonalisedPdf,
  renderTravelQuotePdf,
  generateTravelQuotePdf,
  renderTravelInvoicePdf,
  generateTravelInvoicePdf,
  // PRD_TRAVEL_SUPPLIER_MASTER G036 — supplier PO PDF.
  renderSupplierPo,
  voucherSubtypeForLine,
  formatVoucherServiceRange,
  extractTravellerListFromInvoice,
  // S34 — brand-kit selector helpers exported so unit tests (and any
  // future routes that need to preview brand-kit resolution before
  // rendering the PDF) can exercise the same code path the renderer uses.
  INVOICE_BRAND_KIT_FIELDS,
  INVOICE_BRAND_KIT_FALLBACKS,
  parseInvoiceSubBrandConfig,
  resolveInvoiceBrandKit,
  // S52 — generic-named aliases so sibling travel PDF helpers + their
  // tests can read the selector under a name that doesn't carry an
  // "Invoice" suffix (the same helper body powers itinerary / quote /
  // diagnostic / tmc-readiness / travelstall-personalised PDFs after
  // the brand-kit adoption sweep). + shared header-brand-kit resolver
  // for one-call use inside the renderers.
  parseTravelSubBrandConfig,
  resolveTravelBrandKit,
  resolveTravelHeaderBrandKit,
  // S51 — logo-image fetch + LRU cache. Exported via module.exports so the
  // renderer can call `module.exports.fetchLogoBuffer(...)` (the CJS self-
  // mocking seam pattern) and vitest cases can vi.spyOn(...) the surface
  // without touching axios. `_resetLogoCache` is a test-only nuker so the
  // module-level cache doesn't bleed between cases.
  fetchLogoBuffer,
  _resetLogoCache,
};
