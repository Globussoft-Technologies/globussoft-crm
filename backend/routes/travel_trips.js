// Travel CRM — TMC trip CRUD routes (Phase 1 MVP).
//
// Endpoints:
//   GET    /api/travel/trips                                   — list trips
//   POST   /api/travel/trips                                   — create trip
//   GET    /api/travel/trips/by-month                          — tenant-wide monthly rollup
//   GET    /api/travel/trips/by-quarter                        — tenant-wide quarterly rollup
//   GET    /api/travel/trips/:id                               — fetch with children
//   PATCH  /api/travel/trips/:id                               — amend trip
//   DELETE /api/travel/trips/:id                               — ADMIN only (cascades)
//   GET    /api/travel/trips/:id/ops-dashboard                 — PRD §4.9 operational rollup (ADMIN/MANAGER)
//
//   GET    /api/travel/trips/:id/participants                  — list participants
//   POST   /api/travel/trips/:id/participants                  — add participant
//   GET    /api/travel/trips/:id/participants/import-template  — CSV/XLSX starter file
//   PATCH  /api/travel/trips/:id/participants/:pid             — amend participant
//   DELETE /api/travel/trips/:id/participants/:pid             — remove participant
//
//   POST   /api/travel/trips/:tripId/participants/:participantId/digilocker/initiate
//                                                              — start DigiLocker OAuth (stub-mode, PRD §4.5)
//   POST   /api/travel/trips/:tripId/participants/:participantId/digilocker/callback
//                                                              — exchange state+code, persist Aadhaar last-4 + token
//
//   GET    /api/travel/trips/:id/documents                     — list required docs
//   POST   /api/travel/trips/:id/documents                     — add required doc
//   DELETE /api/travel/trips/:id/documents/:docId              — remove required doc
//
// DEFERRED to Phase 1.5 (schema is in place; routes pending):
//   - RoomingAssignment (depends on participant assignment UX)
//   - TripPaymentPlan + TripInstalmentPayment (billing flow + reminder cron)
//
// All trips are subBrand="tmc" implicitly (the model only exists for TMC).
// Sub-brand access for ADMINs is full; non-admins need "tmc" in
// User.subBrandAccess[].
//
// tripCode is unique per-tenant via the @unique constraint. Duplicate
// codes return 409 DUPLICATE_TRIP_CODE.
//
// PII: TripParticipant carries passport + Aadhaar token (encrypted). The
// route stores aadhaarTokenId as-is (encrypted at the application layer
// before submit, never by this route); raw Aadhaar numbers MUST NOT be
// stored (Q14 + Aadhaar Act §29 — see TRAVEL_CRM_RISKS.md R8).

const express = require("express");
const multer = require("multer");
const router = express.Router();
const { verifyToken, verifyRole } = require("../middleware/auth");
const { requirePermission } = require("../middleware/requirePermission");
const prisma = require("../lib/prisma");
const {
  requireTravelTenant,
  getSubBrandAccessSet,
} = require("../middleware/travelGuards");
const digilockerClient = require("../services/digilockerClient");
const googleDriveClient = require("../services/googleDriveClient");
const visaDocStore = require("../lib/visaDocStore");
const {
  normalizeTripType,
  tripRequiresPassport,
  normalizeAcceptedFileTypes,
  normalizeCaptureMode,
  projectTripDocumentRequirement,
} = require("../lib/travelDocumentPolicy");
const { parseConsentAnswers } = require("../lib/tmcDigitalConsent");
const { loadBundledTmcConsentTerms } = require("../lib/tmcConsentTerms");
const { sanitizeText } = require("../lib/sanitizeJson");
const passportOcrClient = require("../services/passportOcrClient");
const listProjection = require("../lib/listProjection");
const { syncTmcTripStatuses } = require("../cron/tripPostTripFeedback");
const { toE164 } = require("../utils/deduplication");
const { sendEmail } = require("../lib/emailSender");
const { mintPaymentPortalToken } = require("../lib/travelPaymentPortalToken");
const { ensureCostCentre } = require("../lib/travelTallyMasters");
const {
  materializeTripInstalmentsFromPlan,
} = require("../lib/travelTripInstalments");
const {
  createDraftInvoiceForParticipant,
} = require("../lib/tmcParticipantInvoice");
const travelPortalNotifications = require("../lib/travelPortalNotificationService");
const {
  buildParticipantImportTemplate,
  missingParticipantImportHeaders,
  parseSpreadsheetBuffer,
  parseParticipantImportRow,
} = require("../lib/travelTmcImport");

function paymentPortalBaseUrl() {
  return (
    process.env.FRONTEND_URL ||
    process.env.PUBLIC_BASE_URL ||
    "http://localhost:5173"
  );
}

function escapeHtml(value) {
  return String(value || "").replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char],
  );
}

function localDateKey(value = new Date()) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}

function sendApprovalPaymentPortalEmail({ tenantId, trip, participant }) {
  const parentEmail = String(participant?.parentEmail || "")
    .trim()
    .toLowerCase();
  if (!parentEmail) return;
  setImmediate(async () => {
    try {
      const token = mintPaymentPortalToken({
        tenantId,
        tripId: trip.id,
        participantId: participant.id,
        email: parentEmail,
      });
      const paymentUrl = `${paymentPortalBaseUrl()}/pay/${token}`;
      const subject = `Registration approved for ${trip.tripCode || "your trip"}`;
      const greeting =
        participant.parentName || participant.fullName || "there";
      const paymentLinkText = "Click here to proceed for payment";
      const text = [
        `Hello ${greeting},`,
        "",
        "Your trip registration has been approved.",
        "You can now proceed with the next step and pay your instalments through the secure CRM payment portal.",
        "",
        `${paymentLinkText}:`,
        "",
        "This portal link is unique to the transaction and should not be shared publicly.",
      ].join("\n");
      const html = `
        <p>Hello ${escapeHtml(greeting)},</p>
        <p>Your trip registration has been approved.</p>
        <p>You can now proceed with the next step and pay your instalments through the secure CRM payment portal.</p>
        <p><a href="${escapeHtml(paymentUrl)}" target="_blank" rel="noopener noreferrer">${paymentLinkText}</a></p>
        <p>This portal link is unique to the transaction and should not be shared publicly.</p>
      `;
      await sendEmail({
        tenantId,
        to: parentEmail,
        subject,
        text,
        html,
      });
    } catch (e) {
      console.error(
        "[travel-trips] approval payment portal email error:",
        e.message,
      );
    }
  });
}
const VALID_TRIP_STATUSES = ["confirmed", "in-trip", "completed", "cancelled"];
const VALID_TRIP_TYPES = ["international", "domestic", "day_trip"];
const VALID_TRIP_FAMILIES = ["primary", "variant", "standalone"];
const LONG_TRIP_DAYS = 15;

function getTripDateWarnings({ tripCode, departDate, returnDate } = {}) {
  const warnings = [];
  const codeMatch = String(tripCode || "").match(/(?:^|[-_\s])((?:19|20)\d{2})(?=$|[-_\s])/);
  const codeYear = codeMatch ? Number(codeMatch[1]) : null;
  const depart = departDate instanceof Date ? departDate : new Date(departDate);
  const returned = returnDate instanceof Date ? returnDate : new Date(returnDate);
  const departYear = Number.isFinite(depart.getTime()) ? depart.getUTCFullYear() : null;
  let durationDays = null;
  if (Number.isFinite(depart.getTime()) && Number.isFinite(returned.getTime())) {
    const departDay = Date.UTC(depart.getUTCFullYear(), depart.getUTCMonth(), depart.getUTCDate());
    const returnDay = Date.UTC(returned.getUTCFullYear(), returned.getUTCMonth(), returned.getUTCDate());
    if (returnDay >= departDay) durationDays = Math.floor((returnDay - departDay) / 86400000) + 1;
  }
  if (codeYear && departYear && codeYear !== departYear) {
    warnings.push(`Trip code year ${codeYear} does not match departure year ${departYear}.`);
  }
  if (durationDays > LONG_TRIP_DAYS) {
    warnings.push(`Trip runs for ${durationDays} days, which is over the ${LONG_TRIP_DAYS}-day review threshold.`);
  }
  return { codeYear, departYear, durationDays, warnings };
}

function getTripListQueryText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function getTripListQueryValues(value) {
  const values = Array.isArray(value) ? value : [value];
  return values
    .filter((item) => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseTripListDate(value) {
  const text = getTripListQueryText(value);
  if (!text) return { value: null, valid: true };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return { value: null, valid: false };
  const date = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    return { value: null, valid: false };
  }
  return { value: date, valid: true };
}

function parseTripListRange(minimumValue, maximumValue, integer = false) {
  const parseBound = (value) => {
    if (value === undefined || value === "") return { value: null, valid: true };
    if (typeof value !== "string" || !value.trim()) return { value: null, valid: false };
    const number = Number(value);
    return {
      value: number,
      valid: Number.isFinite(number)
        && number >= 0
        && (!integer || Number.isSafeInteger(number)),
    };
  };
  const minimum = parseBound(minimumValue);
  const maximum = parseBound(maximumValue);
  return {
    minimum: minimum.value,
    maximum: maximum.value,
    valid: minimum.valid
      && maximum.valid
      && !(minimum.value !== null && maximum.value !== null && minimum.value > maximum.value),
    active: minimum.value !== null || maximum.value !== null,
  };
}

function getTripPerStudentAmount(paymentPlan) {
  try {
    const installments = JSON.parse(paymentPlan?.instalmentsJson || "[]");
    return Array.isArray(installments)
      ? installments.reduce((sum, installment) => sum + (Number(installment.amount) || 0), 0)
      : 0;
  } catch (_err) {
    return 0;
  }
}

const tripImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

// TMC-only access guard. Trips ARE tmc-only, so we just check that "tmc"
// is in the allowed set (or that the user has full access).
async function requireTmcAccess(req, res, next) {
  try {
    const allowed = await getSubBrandAccessSet(req.user.userId);
    if (allowed && !allowed.has("tmc")) {
      return res
        .status(403)
        .json({
          error: "TMC sub-brand access required",
          code: "SUB_BRAND_DENIED",
        });
    }
    next();
  } catch (e) {
    console.error("[travel-trips] tmc-access error:", e.message);
    res.status(500).json({ error: "Access check failed" });
  }
}

// Resolve a supplied school-variant parent to the family's root trip. The
// relationship is administrative only; every trip keeps its own teacher,
// landing page, participants, payments, and parent-registration scope.
async function resolveFamilyParentId({ tenantId, candidateId, currentTripId = null }) {
  if (candidateId === undefined || candidateId === null || candidateId === "") return null;
  const parsed = Number(candidateId);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    const error = new Error("familyParentId must be a positive integer");
    error.status = 400;
    error.code = "INVALID_FAMILY_PARENT_ID";
    throw error;
  }

  const visited = new Set();
  let cursor = parsed;
  let rootId = null;
  while (cursor) {
    if (cursor === Number(currentTripId)) {
      const error = new Error("A trip cannot be grouped with itself or one of its variants");
      error.status = 400;
      error.code = "INVALID_FAMILY_PARENT_ID";
      throw error;
    }
    if (visited.has(cursor)) {
      const error = new Error("Trip family relationship contains a cycle");
      error.status = 400;
      error.code = "INVALID_FAMILY_PARENT_ID";
      throw error;
    }
    visited.add(cursor);
    const parent = await prisma.tmcTrip.findFirst({
      where: { id: cursor, tenantId },
      select: { id: true, familyParentId: true },
    });
    if (!parent) {
      const error = new Error("Family parent trip not found in this tenant");
      error.status = 400;
      error.code = "INVALID_FAMILY_PARENT_ID";
      throw error;
    }
    rootId = parent.id;
    cursor = parent.familyParentId;
  }
  return rootId;
}

// ─── Trip CRUD ────────────────────────────────────────────────────────

// GET /api/travel/trips
//
// Slim-shape opt-in (#920 slice S3 — FR-3.5 PII payload reduction). Default
// shape unchanged (full TmcTrip row + _count include) — every existing
// caller (frontend Trips.jsx + TripDetail.jsx + e2e specs) keeps working.
// Callers can opt into the slim summary projection (id + tripCode +
// destination + status + dates + createdAt; NO legacy microsite URL, drive
// folder id, or pricePerStudent) by passing `?fields=summary`. The slim
// path also skips the `_count` include — slim-shape pickers don't need
// per-trip child counts. The projection lookup is centralized in
// backend/lib/listProjection.js so future routes adopt the same shape
// via a single require() instead of cargo-culting the literal `select`.
router.get(
  "/trips",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      // Quote Builder trips are operationally owned by the quote and should
      // not appear in the standalone TMC Trips register.
      const where = {
        tenantId: req.travelTenant.id,
        NOT: { tripCode: { startsWith: "QUOTE-" } },
      };
      const searchRaw = req.query.search ?? req.query.q;
      const search = typeof searchRaw === "string" ? searchRaw.trim() : "";
      const orFilters = [];
      const departFrom = parseTripListDate(req.query.departFrom);
      const departTo = parseTripListDate(req.query.departTo);
      const participantRange = parseTripListRange(
        req.query.minParticipants,
        req.query.maxParticipants,
        true,
      );
      const perStudentRange = parseTripListRange(
        req.query.minPerStudent,
        req.query.maxPerStudent,
      );
      const schoolName = req.query.schoolName === undefined
        ? ""
        : getTripListQueryText(req.query.schoolName);

      if (!departFrom.valid || !departTo.valid) {
        return res.status(400).json({ error: "date filters must use YYYY-MM-DD", code: "INVALID_DATE_FILTER" });
      }
      if (departFrom.value && departTo.value && departFrom.value > departTo.value) {
        return res.status(400).json({ error: "start date cannot be after end date", code: "INVERTED_DATE_FILTER" });
      }
      if (!participantRange.valid || !perStudentRange.valid) {
        return res.status(400).json({ error: "numeric filters must use valid non-negative ranges", code: "INVALID_TRIP_RANGE" });
      }
      if ((req.query.schoolName !== undefined && typeof req.query.schoolName !== "string") || schoolName.length > 200) {
        return res.status(400).json({ error: "school name filter must be 200 characters or fewer", code: "INVALID_SCHOOL_NAME_FILTER" });
      }
      const andFilters = [];
      if (schoolName) {
        const matchingSchools = await prisma.contact.findMany({
          where: {
            tenantId: req.travelTenant.id,
            name: { contains: schoolName },
          },
          select: { id: true },
        });
        andFilters.push({
          schoolContactId: { in: (matchingSchools || []).map((contact) => contact.id) },
        });
      }

      const statuses = getTripListQueryValues(req.query.status);
      if (statuses.length) {
        if (statuses.some((status) => !VALID_TRIP_STATUSES.includes(status))) {
          return res.status(400).json({ error: "invalid status", code: "INVALID_STATUS" });
        }
        where.status = statuses.length === 1 ? statuses[0] : { in: statuses };
      }
      const tripTypes = getTripListQueryValues(req.query.tripType);
      if (tripTypes.length) {
        if (tripTypes.some((tripType) => !VALID_TRIP_TYPES.includes(tripType))) {
          return res.status(400).json({ error: "invalid trip type", code: "INVALID_TRIP_TYPE" });
        }
        where.tripType = tripTypes.length === 1 ? tripTypes[0] : { in: tripTypes };
      }
      const families = getTripListQueryValues(req.query.family);
      if (families.length) {
        if (families.some((family) => !VALID_TRIP_FAMILIES.includes(family))) {
          return res.status(400).json({ error: "invalid trip family", code: "INVALID_TRIP_FAMILY" });
        }
        const familyFilters = families.map((family) => {
          if (family === "variant") return { familyParentId: { not: null } };
          return {
            familyParentId: null,
            familyVariants: family === "primary"
              ? { some: { tenantId: req.travelTenant.id } }
              : { none: { tenantId: req.travelTenant.id } },
          };
        });
        if (familyFilters.length === 1) Object.assign(where, familyFilters[0]);
        else orFilters.push(familyFilters);
      }
      const departDate = {};
      if (departFrom.value) departDate.gte = departFrom.value;
      if (departTo.value) {
        departDate.lte = new Date(departTo.value.getTime() + 24 * 60 * 60 * 1000 - 1);
      }
      if (Object.keys(departDate).length) where.departDate = departDate;

      if (req.query.schoolContactId) {
        const sid = parseInt(req.query.schoolContactId, 10);
        if (Number.isFinite(sid)) where.schoolContactId = sid;
      }
      // Contact-centric travel profile alias. TMC trips historically called
      // this relation schoolContactId; keep both query names compatible.
      if (req.query.contactId) {
        const cid = parseInt(req.query.contactId, 10);
        if (Number.isFinite(cid)) {
          const linkedContact = await prisma.contact.findFirst({
            where: { id: cid, tenantId: req.travelTenant.id },
            select: { email: true },
          });
          const email = String(linkedContact?.email || "").trim().toLowerCase();
          // Registration contacts are parents, not the school contact. They
          // are linked through TmcParentTrip.parentContactId; retain the
          // legacy schoolContactId path for school/operator contacts.
          orFilters.push([
            { schoolContactId: cid },
            { teacherContactId: cid },
            { teacherAssignments: { some: { tenantId: req.travelTenant.id, teacherContactId: cid } } },
            { parentPortalLinks: { some: { parentContactId: cid } } },
            ...(email ? [
              { participants: { some: { parentEmail: email } } },
              { pendingRegistrations: { some: { parentEmail: email } } },
            ] : []),
          ]);
        }
      }
      if (search) {
        const matchingSchools = await prisma.contact.findMany({
          where: {
            tenantId: req.travelTenant.id,
            name: { contains: search },
          },
          select: { id: true },
        });
        const searchFilters = [
          { tripCode: { contains: search } },
          { destination: { contains: search } },
        ];
        if (matchingSchools?.length) {
          searchFilters.push({
            schoolContactId: { in: matchingSchools.map((contact) => contact.id) },
          });
        }
        orFilters.push(searchFilters);
      }
      if (orFilters.length === 1) {
        where.OR = orFilters[0];
      } else if (orFilters.length > 1) {
        andFilters.push(...orFilters.map((OR) => ({ OR })));
      }
      if (andFilters.length) where.AND = [...(where.AND || []), ...andFilters];

      const take = Math.min(parseInt(req.query.limit, 10) || 50, 200);
      const skip = parseInt(req.query.offset, 10) || 0;

      // Reconcile before applying status filters, counts, and pagination.
      await syncTmcTripStatuses({ tenantId: req.travelTenant.id });

      if (participantRange.active || perStudentRange.active) {
        const matchingTrips = await prisma.tmcTrip.findMany({
          where,
          select: {
            id: true,
            ...(participantRange.active
              ? { _count: { select: { participants: true } } }
              : {}),
            ...(perStudentRange.active
              ? { paymentPlan: { select: { instalmentsJson: true } } }
              : {}),
          },
        });
        const matchingIds = (matchingTrips || []).filter((trip) => {
          const participantCount = Number(trip._count?.participants ?? 0);
          const perStudentAmount = getTripPerStudentAmount(trip.paymentPlan);
          return (!participantRange.active
              || ((participantRange.minimum === null || participantCount >= participantRange.minimum)
                && (participantRange.maximum === null || participantCount <= participantRange.maximum)))
            && (!perStudentRange.active
              || ((perStudentRange.minimum === null || perStudentAmount >= perStudentRange.minimum)
                && (perStudentRange.maximum === null || perStudentAmount <= perStudentRange.maximum)));
        }).map((trip) => trip.id);
        where.id = { in: matchingIds };
      }

      const isSummary = req.query.fields === "summary";
      const findManyArgs = {
        where,
        // New trips should surface first by default, so sort by creation
        // time newest-first and break ties on the autoincrement id.
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take,
        skip,
      };
      if (isSummary) {
        // Slim path: SQL-level field drop via Prisma `select` — keeps the
        // route handler the only enforcement layer required. The `_count`
        // include is skipped (picker callers don't need per-trip child
        // counts).
        findManyArgs.select = listProjection("TmcTrip", false);
      } else {
        findManyArgs.include = {
          teacherAssignments: {
            orderBy: { id: "asc" },
            select: { teacherContactId: true },
          },
          _count: {
            select: { participants: true, documentRequirements: true, familyVariants: true, rooming: true },
          },
          paymentPlan: { select: { instalmentsJson: true } },
          familyParent: {
            select: {
              id: true,
              tripCode: true,
              destination: true,
              departDate: true,
              returnDate: true,
            },
          },
        };
      }
      const [trips, total] = await Promise.all([
        prisma.tmcTrip.findMany(findManyArgs),
        prisma.tmcTrip.count({ where }),
      ]);

      const schoolIds = [
        ...new Set(
          (trips || [])
            .map((trip) => Number(trip.schoolContactId))
            .filter((id) => Number.isFinite(id)),
        ),
      ];
      let schoolNameById = new Map();
      if (schoolIds.length > 0) {
        const contacts = await prisma.contact.findMany({
          where: {
            tenantId: req.travelTenant.id,
            id: { in: schoolIds },
          },
          select: { id: true, name: true },
        });
        schoolNameById = new Map(
          contacts.map((contact) => [contact.id, contact.name]),
        );
      }

      const decoratedTrips = trips.map((trip) => {
        const perStudentAmount = getTripPerStudentAmount(trip.paymentPlan);
        return {
          ...trip,
          perStudentAmount,
          ...(() => {
            const dateAudit = getTripDateWarnings(trip);
            return { dateWarnings: dateAudit.warnings, durationDays: dateAudit.durationDays };
          })(),
          // Teacher/school contacts need the whole group value. Keep the
          // existing per-student field for the trips register, and expose an
          // additive total derived from the payment plan and participant
          // count for contact-centric profiles.
          totalTripValue: perStudentAmount > 0 && trip._count?.participants
            ? perStudentAmount * Number(trip._count.participants)
            : (trip.pricePerStudent != null ? Number(trip.pricePerStudent) : null),
          schoolName: schoolNameById.get(Number(trip.schoolContactId)) || null,
        };
      });

      res.json({ trips: decoratedTrips, total, limit: take, offset: skip });
    } catch (e) {
      console.error("[travel-trips] list error:", e.message);
      res.status(500).json({ error: "Failed to list trips" });
    }
  },
);

// POST /api/travel/trips
router.post(
  "/trips",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const {
        tripCode,
        schoolContactId,
        schoolName,
        destination,
        departDate,
        returnDate,
        legalEntity,
        pricePerStudent,
        status,
        driveFolderId,
        tripType,
        familyParentId,
      } = req.body || {};

      // Either schoolContactId (existing FK — back-compat for any caller that
      // already resolved the contact) OR schoolName (free-text — what the
      // operator types in the New Trip modal). When schoolName is supplied we
      // find-or-create a Contact in this tenant tagged with subBrand="tmc" so
      // it shows up correctly in TMC analytics + lead lists.
      if (
        !tripCode ||
        (!schoolContactId && !schoolName) ||
        !destination ||
        !departDate ||
        !returnDate
      ) {
        return res.status(400).json({
          error:
            "tripCode, school (schoolContactId or schoolName), destination, departDate, returnDate required",
          code: "MISSING_FIELDS",
        });
      }
      // Validate the family target before the free-text school path can
      // create a Contact. An invalid grouping request must not leave an
      // orphan school contact behind as a side effect.
      const resolvedFamilyParentId = await resolveFamilyParentId({
        tenantId: req.travelTenant.id,
        candidateId: familyParentId,
      });
      let sid = null;
      if (schoolContactId) {
        const parsed = parseInt(schoolContactId, 10);
        if (!Number.isFinite(parsed)) {
          return res
            .status(400)
            .json({
              error: "schoolContactId must be a number",
              code: "INVALID_CONTACT_ID",
            });
        }
        sid = parsed;
      } else {
        // Free-text path: find an existing tenant Contact with this exact name
        // (case-insensitive, trimmed) or create one. Case-insensitivity avoids
        // "DPS North" + "dps north" + "DPS  North" producing 3 sibling Contacts
        // for the same school.
        const trimmedName = String(schoolName).trim();
        if (!trimmedName) {
          return res
            .status(400)
            .json({
              error: "schoolName must not be blank",
              code: "INVALID_SCHOOL_NAME",
            });
        }
        if (trimmedName.length > 200) {
          return res
            .status(400)
            .json({
              error: "schoolName too long (max 200 chars)",
              code: "INVALID_SCHOOL_NAME",
            });
        }
        const existing = await prisma.contact.findFirst({
          where: {
            tenantId: req.travelTenant.id,
            name: { equals: trimmedName },
          },
          select: { id: true },
        });
        if (existing) {
          sid = existing.id;
        } else {
          const newContact = await prisma.contact.create({
            data: {
              tenantId: req.travelTenant.id,
              name: trimmedName,
              subBrand: "tmc",
              source: "tmc-trip-create",
              status: "Customer", // school is already booked into a confirmed trip
            },
            select: { id: true },
          });
          sid = newContact.id;
        }
      }
      if (status && !VALID_TRIP_STATUSES.includes(status)) {
        return res
          .status(400)
          .json({ error: "invalid status", code: "INVALID_STATUS" });
      }
      const normalizedTripType = String(tripType || "international")
        .trim()
        .toLowerCase();
      if (
        !["domestic", "international", "day_trip"].includes(normalizedTripType)
      ) {
        return res
          .status(400)
          .json({
            error: "tripType must be domestic, international, or day_trip",
            code: "INVALID_TRIP_TYPE",
          });
      }
      const depart = new Date(departDate);
      const ret = new Date(returnDate);
      if (
        !Number.isFinite(depart.getTime()) ||
        !Number.isFinite(ret.getTime())
      ) {
        return res
          .status(400)
          .json({ error: "invalid date", code: "INVALID_DATE" });
      }
      const todayKey = localDateKey();
      const departKey = localDateKey(depart);
      const retKey = localDateKey(ret);
      if (!todayKey || !departKey || !retKey) {
        return res
          .status(400)
          .json({ error: "invalid date", code: "INVALID_DATE" });
      }
      if (departKey < todayKey || retKey < todayKey) {
        return res.status(400).json({
          error: "departDate and returnDate must be today or in the future",
          code: "DATE_IN_PAST",
        });
      }
      if (ret < depart) {
        return res
          .status(400)
          .json({
            error: "returnDate must be on or after departDate",
            code: "INVERTED_DATES",
          });
      }
      const dateAudit = getTripDateWarnings({ tripCode, departDate: depart, returnDate: ret });
      if (dateAudit.codeYear && dateAudit.departYear && dateAudit.codeYear !== dateAudit.departYear) {
        return res.status(400).json({
          error: dateAudit.warnings[0],
          code: "TRIP_YEAR_MISMATCH",
          tripCodeYear: dateAudit.codeYear,
          departureYear: dateAudit.departYear,
        });
      }

      // PRD §4.8 — Drive folder auto-create on confirmed-trip trigger.
      // If the operator explicitly supplied driveFolderId in the body,
      // HONOUR it (manual override). Otherwise, when the new row's
      // status is "confirmed", call the stub Drive client to mint a
      // folder. Best-effort: a stub failure logs but never blocks trip
      // creation — the trip's primary contract is its own row, not the
      // optional Drive linkage. Pending Q1 (Workspace admin creds).
      const finalStatus = status || "confirmed";
      let resolvedDriveFolderId = driveFolderId || null;
      if (!resolvedDriveFolderId && finalStatus === "confirmed") {
        try {
          const folder = await googleDriveClient.createTripFolder({
            tripCode: String(tripCode),
            destination: String(destination),
            departDate: depart,
          });
          resolvedDriveFolderId = folder.folderId;
        } catch (driveErr) {
          console.warn(
            `[travel-trips] drive auto-create failed for tripCode=${tripCode}: ${driveErr.message} — persisting NULL`,
          );
        }
      }

      const created = await prisma.tmcTrip.create({
        data: {
          tenantId: req.travelTenant.id,
          tripCode: String(tripCode),
          schoolContactId: sid,
          destination: String(destination),
          tripType: normalizedTripType,
          departDate: depart,
          returnDate: ret,
          legalEntity: legalEntity || "tmc_nexus",
          pricePerStudent:
            pricePerStudent != null ? Number(pricePerStudent) : null,
          status: finalStatus,
          driveFolderId: resolvedDriveFolderId,
          familyParentId: resolvedFamilyParentId,
        },
      });
      await ensureCostCentre({
        tenantId: req.travelTenant.id,
        sourceType: "TMC_TRIP",
        sourceId: created.id,
        tripCode: created.tripCode,
        destination: created.destination,
      }).catch((error) => {
        console.warn("[travel-trips] Tally cost-centre auto-create failed:", error.message);
      });
      res.status(201).json({ ...created, dateWarnings: dateAudit.warnings, durationDays: dateAudit.durationDays });
    } catch (e) {
      if (e.status) {
        return res.status(e.status).json({ error: e.message, code: e.code });
      }
      if (e.code === "P2002") {
        return res
          .status(409)
          .json({
            error: "tripCode already in use",
            code: "DUPLICATE_TRIP_CODE",
          });
      }
      console.error("[travel-trips] create error:", e.message);
      res.status(500).json({ error: "Failed to create trip" });
    }
  },
);

// ─── Tenant-wide monthly rollup ───────────────────────────────────────

// GET /api/travel/trips/by-month — TMC-only, tenant + sub-brand scoped.
//
// Mirrors the Travel arc's established by-month pattern (#900 slice 16
// /quotes/by-month, #901 slice 29 /invoices/by-month, #907 slice 16
// /itineraries/by-month, #908 slice 21 /flyer-templates/by-month) —
// same UTC YYYY-MM bucketing template, same defensive math (null/invalid
// createdAt → "unknown" bucket, excluded when ?from/?to is set), same
// orderBy semantics. One row per UTC-month present in the scoped trip
// set, summarising count + 4-status splits for that month.
//
// 4-status TMC envelope:
//   confirmed / in-trip / completed / cancelled
//
// Read-only; consumed by the operator-facing "trips trend" chart on the
// Travel dashboard and the per-month drill-down picker into the
// underlying /trips list.
//
// Scope rules:
//   - Tenant-scoped on TmcTrip.tenantId.
//   - TMC-only: requireTmcAccess guard already ensures the caller has
//     "tmc" in subBrandAccess[] (or full access via ADMIN).
//   - Any verified token; no further RBAC narrowing — operator-readable
//     read.
//
// Query string:
//   status   optional TmcTrip.status filter (one of VALID_TRIP_STATUSES);
//            invalid → 400 INVALID_STATUS.
//   from     optional inclusive lower bound on bucket (YYYY-MM); rows
//            with month < from are excluded.
//   to       optional inclusive upper bound on bucket (YYYY-MM); rows
//            with month > to are excluded.
//   orderBy  default "month:asc" (chronological); also accepts
//            "month:desc", "count:asc|desc", "completedCount:asc|desc".
//            Unknown tokens degrade silently to the default.
//   limit    default 12 (one year of months), max 60 (5 years).
//   offset   default 0
//
// Response shape:
//   {
//     months: [ {
//       month: "2026-05",
//       count,
//       confirmedCount, inTripCount, completedCount, cancelledCount,
//     } ],
//     totalMonths,
//     grandCount,
//     grandCompletedCount,
//     limit, offset
//   }
//
// Route ordering: declared BEFORE GET /trips/:id so Express doesn't try
// to parse "by-month" as a numeric :id (which would 400 INVALID_ID).
router.get(
  "/trips/by-month",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const take = Math.min(parseInt(req.query.limit, 10) || 12, 60);
      const skip = parseInt(req.query.offset, 10) || 0;
      const statusFilter = req.query.status ? String(req.query.status) : null;
      const orderByRaw = req.query.orderBy
        ? String(req.query.orderBy)
        : "month:asc";

      if (statusFilter && !VALID_TRIP_STATUSES.includes(statusFilter)) {
        return res
          .status(400)
          .json({ error: "invalid status", code: "INVALID_STATUS" });
      }

      // YYYY-MM validation — same regex slice 16 / 29 / 21 use.
      const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
      const fromRaw = req.query.from ? String(req.query.from) : null;
      const toRaw = req.query.to ? String(req.query.to) : null;
      if (fromRaw !== null && !MONTH_RE.test(fromRaw)) {
        return res.status(400).json({
          error: "from must be in YYYY-MM format",
          code: "INVALID_MONTH_FORMAT",
        });
      }
      if (toRaw !== null && !MONTH_RE.test(toRaw)) {
        return res.status(400).json({
          error: "to must be in YYYY-MM format",
          code: "INVALID_MONTH_FORMAT",
        });
      }

      const VALID_ORDER_BY = new Set([
        "month:asc",
        "month:desc",
        "count:asc",
        "count:desc",
        "completedCount:asc",
        "completedCount:desc",
      ]);
      const orderBy = VALID_ORDER_BY.has(orderByRaw) ? orderByRaw : "month:asc";

      const where = { tenantId: req.travelTenant.id };
      if (statusFilter) where.status = statusFilter;

      // No DB-level pagination — aggregation runs in-process so we can
      // bucket by UTC YYYY-MM.
      const trips = await prisma.tmcTrip.findMany({
        where,
        select: {
          id: true,
          status: true,
          createdAt: true,
        },
      });

      // Aggregate per-UTC-month. Map "YYYY-MM" → { ...row counts }.
      // Rows with null/invalid createdAt go into "unknown" so counts stay
      // accurate.
      const byMonth = new Map();
      for (const t of trips) {
        let monthKey = "unknown";
        if (t.createdAt) {
          const dt =
            t.createdAt instanceof Date ? t.createdAt : new Date(t.createdAt);
          if (!Number.isNaN(dt.getTime())) {
            const yyyy = dt.getUTCFullYear();
            const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
            monthKey = `${yyyy}-${mm}`;
          }
        }

        let row = byMonth.get(monthKey);
        if (!row) {
          row = {
            month: monthKey,
            count: 0,
            confirmedCount: 0,
            inTripCount: 0,
            completedCount: 0,
            cancelledCount: 0,
          };
          byMonth.set(monthKey, row);
        }

        row.count += 1;
        switch (t.status) {
          case "confirmed":
            row.confirmedCount += 1;
            break;
          case "in-trip":
            row.inTripCount += 1;
            break;
          case "completed":
            row.completedCount += 1;
            break;
          case "cancelled":
            row.cancelledCount += 1;
            break;
          default:
            break;
        }
      }

      let months = [...byMonth.values()];

      // Apply ?from / ?to bucket filter. "unknown" rows are excluded when
      // either bound is set (they have no comparable month token); when no
      // bounds are set, "unknown" stays so the count surface remains
      // complete.
      if (fromRaw !== null) {
        months = months.filter(
          (r) => r.month !== "unknown" && r.month >= fromRaw,
        );
      }
      if (toRaw !== null) {
        months = months.filter(
          (r) => r.month !== "unknown" && r.month <= toRaw,
        );
      }

      // Sort. "month" sorts lexicographically on YYYY-MM which is also
      // chronological. "unknown" sorts last in asc / first in desc by
      // virtue of being lexicographically > "9999-12".
      const [field, dir] = orderBy.split(":");
      const mult = dir === "asc" ? 1 : -1;
      months.sort((a, b) => {
        if (field === "month") {
          if (a.month < b.month) return -1 * mult;
          if (a.month > b.month) return 1 * mult;
          return 0;
        }
        return ((a[field] || 0) - (b[field] || 0)) * mult;
      });

      const totalMonths = months.length;
      const grandCount = months.reduce(
        (acc, r) => acc + (Number(r.count) || 0),
        0,
      );
      const grandCompletedCount = months.reduce(
        (acc, r) => acc + (Number(r.completedCount) || 0),
        0,
      );

      // Pagination applied AFTER aggregation + sort + filter.
      const paged = months.slice(skip, skip + take);

      res.json({
        months: paged,
        totalMonths,
        grandCount,
        grandCompletedCount,
        limit: take,
        offset: skip,
      });
    } catch (e) {
      console.error("[travel-trips] by-month error:", e.message);
      res.status(500).json({ error: "Failed to compute monthly rollup" });
    }
  },
);

// ─── Tenant-wide quarterly rollup ─────────────────────────────────────

// GET /api/travel/trips/by-quarter — TMC-only, tenant + sub-brand scoped.
//
// Quarter-resolution sibling of GET /trips/by-month above (commit
// 4b0f7e36). Same UTC bucketing template, same defensive math
// (null/invalid createdAt → "unknown" bucket, excluded when ?from/?to
// is set), same orderBy semantics. One row per UTC-calendar-quarter
// present in the scoped trip set, summarising count + 4-status splits
// for that quarter.
//
// Calendar-quarter derivation: Q1=Jan-Mar, Q2=Apr-Jun, Q3=Jul-Sep,
// Q4=Oct-Dec — `Math.floor(month/3)+1` over UTC months [0..11].
//
// 4-status TMC envelope:
//   confirmed / in-trip / completed / cancelled
//
// Read-only; consumed by the operator-facing "trips by quarter" chart
// on the Travel dashboard (quarterly trends, seasonality view).
//
// Scope rules:
//   - Tenant-scoped on TmcTrip.tenantId.
//   - TMC-only: requireTmcAccess guard already ensures the caller has
//     "tmc" in subBrandAccess[] (or full access via ADMIN).
//   - Any verified token; no further RBAC narrowing — operator-readable
//     read.
//
// Query string:
//   status   optional TmcTrip.status filter (one of VALID_TRIP_STATUSES);
//            invalid → 400 INVALID_STATUS.
//   from     optional inclusive lower bound on bucket (YYYY-Qn); rows
//            with quarter < from are excluded.
//   to       optional inclusive upper bound on bucket (YYYY-Qn); rows
//            with quarter > to are excluded.
//   orderBy  default "quarter:asc" (chronological); also accepts
//            "quarter:desc", "count:asc|desc", "completedCount:asc|desc".
//            Unknown tokens degrade silently to the default.
//   limit    default 12 (3 years of quarters), max 40 (10 years).
//   offset   default 0
//
// Response shape:
//   {
//     quarters: [ {
//       quarter: "2026-Q2",
//       count,
//       confirmedCount, inTripCount, completedCount, cancelledCount,
//     } ],
//     totalQuarters,
//     grandCount,
//     grandCompletedCount,
//     limit, offset
//   }
//
// Route ordering: declared BEFORE GET /trips/:id so Express doesn't try
// to parse "by-quarter" as a numeric :id (which would 400 INVALID_ID).
router.get(
  "/trips/by-quarter",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const take = Math.min(parseInt(req.query.limit, 10) || 12, 40);
      const skip = parseInt(req.query.offset, 10) || 0;
      const statusFilter = req.query.status ? String(req.query.status) : null;
      const orderByRaw = req.query.orderBy
        ? String(req.query.orderBy)
        : "quarter:asc";

      if (statusFilter && !VALID_TRIP_STATUSES.includes(statusFilter)) {
        return res
          .status(400)
          .json({ error: "invalid status", code: "INVALID_STATUS" });
      }

      // YYYY-Qn validation — n ∈ {1,2,3,4}.
      const QUARTER_RE = /^\d{4}-Q[1-4]$/;
      const fromRaw = req.query.from ? String(req.query.from) : null;
      const toRaw = req.query.to ? String(req.query.to) : null;
      if (fromRaw !== null && !QUARTER_RE.test(fromRaw)) {
        return res.status(400).json({
          error: "from must be in YYYY-Qn format",
          code: "INVALID_QUARTER_FORMAT",
        });
      }
      if (toRaw !== null && !QUARTER_RE.test(toRaw)) {
        return res.status(400).json({
          error: "to must be in YYYY-Qn format",
          code: "INVALID_QUARTER_FORMAT",
        });
      }

      const VALID_ORDER_BY = new Set([
        "quarter:asc",
        "quarter:desc",
        "count:asc",
        "count:desc",
        "completedCount:asc",
        "completedCount:desc",
      ]);
      const orderBy = VALID_ORDER_BY.has(orderByRaw)
        ? orderByRaw
        : "quarter:asc";

      const where = { tenantId: req.travelTenant.id };
      if (statusFilter) where.status = statusFilter;

      // No DB-level pagination — aggregation runs in-process so we can
      // bucket by UTC YYYY-Qn.
      const trips = await prisma.tmcTrip.findMany({
        where,
        select: {
          id: true,
          status: true,
          createdAt: true,
        },
      });

      // Aggregate per-UTC-quarter. Map "YYYY-Qn" → { ...row counts }.
      // Rows with null/invalid createdAt go into "unknown" so counts stay
      // accurate.
      const byQuarter = new Map();
      for (const t of trips) {
        let quarterKey = "unknown";
        if (t.createdAt) {
          const dt =
            t.createdAt instanceof Date ? t.createdAt : new Date(t.createdAt);
          if (!Number.isNaN(dt.getTime())) {
            const yyyy = dt.getUTCFullYear();
            const q = Math.floor(dt.getUTCMonth() / 3) + 1;
            quarterKey = `${yyyy}-Q${q}`;
          }
        }

        let row = byQuarter.get(quarterKey);
        if (!row) {
          row = {
            quarter: quarterKey,
            count: 0,
            confirmedCount: 0,
            inTripCount: 0,
            completedCount: 0,
            cancelledCount: 0,
          };
          byQuarter.set(quarterKey, row);
        }

        row.count += 1;
        switch (t.status) {
          case "confirmed":
            row.confirmedCount += 1;
            break;
          case "in-trip":
            row.inTripCount += 1;
            break;
          case "completed":
            row.completedCount += 1;
            break;
          case "cancelled":
            row.cancelledCount += 1;
            break;
          default:
            break;
        }
      }

      let quarters = [...byQuarter.values()];

      // Apply ?from / ?to bucket filter. "unknown" rows are excluded when
      // either bound is set (they have no comparable quarter token); when
      // no bounds are set, "unknown" stays so the count surface remains
      // complete. YYYY-Qn sorts lexicographically AND chronologically
      // (Q1 < Q2 < Q3 < Q4 within the same year).
      if (fromRaw !== null) {
        quarters = quarters.filter(
          (r) => r.quarter !== "unknown" && r.quarter >= fromRaw,
        );
      }
      if (toRaw !== null) {
        quarters = quarters.filter(
          (r) => r.quarter !== "unknown" && r.quarter <= toRaw,
        );
      }

      // Sort. "quarter" sorts lexicographically on YYYY-Qn which is also
      // chronological. "unknown" sorts last in asc / first in desc by
      // virtue of being lexicographically > "9999-Q4".
      const [field, dir] = orderBy.split(":");
      const mult = dir === "asc" ? 1 : -1;
      quarters.sort((a, b) => {
        if (field === "quarter") {
          if (a.quarter < b.quarter) return -1 * mult;
          if (a.quarter > b.quarter) return 1 * mult;
          return 0;
        }
        return ((a[field] || 0) - (b[field] || 0)) * mult;
      });

      const totalQuarters = quarters.length;
      const grandCount = quarters.reduce(
        (acc, r) => acc + (Number(r.count) || 0),
        0,
      );
      const grandCompletedCount = quarters.reduce(
        (acc, r) => acc + (Number(r.completedCount) || 0),
        0,
      );

      // Pagination applied AFTER aggregation + sort + filter.
      const paged = quarters.slice(skip, skip + take);

      res.json({
        quarters: paged,
        totalQuarters,
        grandCount,
        grandCompletedCount,
        limit: take,
        offset: skip,
      });
    } catch (e) {
      console.error("[travel-trips] by-quarter error:", e.message);
      res.status(500).json({ error: "Failed to compute quarterly rollup" });
    }
  },
);

// ─── Tenant-wide yearly rollup ────────────────────────────────────────

// GET /api/travel/trips/by-year — TMC-only, tenant + sub-brand scoped.
//
// Year-resolution sibling of GET /trips/by-month + /trips/by-quarter
// above. Same UTC bucketing template, same defensive math
// (null/invalid createdAt → "unknown" bucket, excluded when ?from/?to
// is set), same orderBy semantics. One row per UTC-calendar-year
// present in the scoped trip set, summarising count + 4-status splits
// for that year.
//
// Calendar-year derivation: `dt.getUTCFullYear()` over UTC instants.
//
// 4-status TMC envelope:
//   confirmed / in-trip / completed / cancelled
//
// Read-only; consumed by the operator-facing "trips by year" chart
// on the Travel dashboard (annual trends, year-on-year comparison).
//
// Scope rules:
//   - Tenant-scoped on TmcTrip.tenantId.
//   - TMC-only: requireTmcAccess guard already ensures the caller has
//     "tmc" in subBrandAccess[] (or full access via ADMIN).
//   - Any verified token; no further RBAC narrowing — operator-readable
//     read.
//
// Query string:
//   status   optional TmcTrip.status filter (one of VALID_TRIP_STATUSES);
//            invalid → 400 INVALID_STATUS.
//   from     optional inclusive lower bound on bucket (YYYY); rows
//            with year < from are excluded.
//   to       optional inclusive upper bound on bucket (YYYY); rows
//            with year > to are excluded.
//   orderBy  default "year:asc" (chronological); also accepts
//            "year:desc", "count:asc|desc", "completedCount:asc|desc".
//            Unknown tokens degrade silently to the default.
//   limit    default 10 (10 years of history), max 30.
//   offset   default 0
//
// Response shape:
//   {
//     years: [ {
//       year: "2026",
//       count,
//       confirmedCount, inTripCount, completedCount, cancelledCount,
//     } ],
//     totalYears,
//     grandCount,
//     grandCompletedCount,
//     limit, offset
//   }
//
// Route ordering: declared BEFORE GET /trips/:id so Express doesn't try
// to parse "by-year" as a numeric :id (which would 400 INVALID_ID).
router.get(
  "/trips/by-year",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const take = Math.min(parseInt(req.query.limit, 10) || 10, 30);
      const skip = parseInt(req.query.offset, 10) || 0;
      const statusFilter = req.query.status ? String(req.query.status) : null;
      const orderByRaw = req.query.orderBy
        ? String(req.query.orderBy)
        : "year:asc";

      if (statusFilter && !VALID_TRIP_STATUSES.includes(statusFilter)) {
        return res
          .status(400)
          .json({ error: "invalid status", code: "INVALID_STATUS" });
      }

      // YYYY validation — 4-digit calendar year.
      const YEAR_RE = /^\d{4}$/;
      const fromRaw = req.query.from ? String(req.query.from) : null;
      const toRaw = req.query.to ? String(req.query.to) : null;
      if (fromRaw !== null && !YEAR_RE.test(fromRaw)) {
        return res.status(400).json({
          error: "from must be in YYYY format",
          code: "INVALID_YEAR_FORMAT",
        });
      }
      if (toRaw !== null && !YEAR_RE.test(toRaw)) {
        return res.status(400).json({
          error: "to must be in YYYY format",
          code: "INVALID_YEAR_FORMAT",
        });
      }

      const VALID_ORDER_BY = new Set([
        "year:asc",
        "year:desc",
        "count:asc",
        "count:desc",
        "completedCount:asc",
        "completedCount:desc",
      ]);
      const orderBy = VALID_ORDER_BY.has(orderByRaw) ? orderByRaw : "year:asc";

      const where = { tenantId: req.travelTenant.id };
      if (statusFilter) where.status = statusFilter;

      // No DB-level pagination — aggregation runs in-process so we can
      // bucket by UTC YYYY.
      const trips = await prisma.tmcTrip.findMany({
        where,
        select: {
          id: true,
          status: true,
          createdAt: true,
        },
      });

      // Aggregate per-UTC-year. Map "YYYY" → { ...row counts }.
      // Rows with null/invalid createdAt go into "unknown" so counts stay
      // accurate.
      const byYear = new Map();
      for (const t of trips) {
        let yearKey = "unknown";
        if (t.createdAt) {
          const dt =
            t.createdAt instanceof Date ? t.createdAt : new Date(t.createdAt);
          if (!Number.isNaN(dt.getTime())) {
            yearKey = String(dt.getUTCFullYear());
          }
        }

        let row = byYear.get(yearKey);
        if (!row) {
          row = {
            year: yearKey,
            count: 0,
            confirmedCount: 0,
            inTripCount: 0,
            completedCount: 0,
            cancelledCount: 0,
          };
          byYear.set(yearKey, row);
        }

        row.count += 1;
        switch (t.status) {
          case "confirmed":
            row.confirmedCount += 1;
            break;
          case "in-trip":
            row.inTripCount += 1;
            break;
          case "completed":
            row.completedCount += 1;
            break;
          case "cancelled":
            row.cancelledCount += 1;
            break;
          default:
            break;
        }
      }

      let years = [...byYear.values()];

      // Apply ?from / ?to bucket filter. "unknown" rows are excluded when
      // either bound is set (they have no comparable year token); when
      // no bounds are set, "unknown" stays so the count surface remains
      // complete. YYYY sorts lexicographically AND chronologically.
      if (fromRaw !== null) {
        years = years.filter((r) => r.year !== "unknown" && r.year >= fromRaw);
      }
      if (toRaw !== null) {
        years = years.filter((r) => r.year !== "unknown" && r.year <= toRaw);
      }

      // Sort. "year" sorts lexicographically on YYYY which is also
      // chronological. "unknown" sorts last in asc / first in desc by
      // virtue of being lexicographically > "9999".
      const [field, dir] = orderBy.split(":");
      const mult = dir === "asc" ? 1 : -1;
      years.sort((a, b) => {
        if (field === "year") {
          if (a.year < b.year) return -1 * mult;
          if (a.year > b.year) return 1 * mult;
          return 0;
        }
        return ((a[field] || 0) - (b[field] || 0)) * mult;
      });

      const totalYears = years.length;
      const grandCount = years.reduce(
        (acc, r) => acc + (Number(r.count) || 0),
        0,
      );
      const grandCompletedCount = years.reduce(
        (acc, r) => acc + (Number(r.completedCount) || 0),
        0,
      );

      // Pagination applied AFTER aggregation + sort + filter.
      const paged = years.slice(skip, skip + take);

      res.json({
        years: paged,
        totalYears,
        grandCount,
        grandCompletedCount,
        limit: take,
        offset: skip,
      });
    } catch (e) {
      console.error("[travel-trips] by-year error:", e.message);
      res.status(500).json({ error: "Failed to compute yearly rollup" });
    }
  },
);

// GET /api/travel/trips/:id/report.csv
// This literal route must stay before /trips/:id so Express does not treat
// "report.csv" as a trip id.
router.get(
  "/trips/:id/report.csv",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isFinite(id)) return res.status(400).json({ error: "id must be a number", code: "INVALID_ID" });
      const trip = await prisma.tmcTrip.findFirst({
        where: { id, tenantId: req.travelTenant.id },
        select: {
          id: true, tripCode: true, destination: true, status: true,
          departDate: true, returnDate: true, pricePerStudent: true,
          participants: { orderBy: { id: "asc" }, select: { fullName: true, applicationStatus: true } },
        },
      });
      if (!trip) return res.status(404).json({ error: "Trip not found", code: "NOT_FOUND" });
      const csvCell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
      const date = (value) => value ? new Date(value).toISOString().slice(0, 10) : "";
      const rows = [
        ["Trip code", trip.tripCode || `Trip #${trip.id}`],
        ["Destination", trip.destination || ""],
        ["Status", trip.status || ""],
        ["Departure", date(trip.departDate)],
        ["Return", date(trip.returnDate)],
        ["Price per student", trip.pricePerStudent ?? ""],
        ["Participant count", trip.participants.length],
        [],
        ["Participant", "Application status"],
        ...trip.participants.map((participant) => [participant.fullName || "", participant.applicationStatus || ""]),
      ];
      const csv = rows.map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename=trip-${trip.id}-report.csv`);
      res.send(csv);
    } catch (e) {
      console.error("[travel-trips] report export error:", e.message);
      res.status(500).json({ error: "Failed to export trip report" });
    }
  },
);

// GET /api/travel/trips/:id
router.get(
  "/trips/:id",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isFinite(id)) {
        return res
          .status(400)
          .json({ error: "id must be a number", code: "INVALID_ID" });
      }
      await syncTmcTripStatuses({ tenantId: req.travelTenant.id });
      const trip = await prisma.tmcTrip.findFirst({
        where: { id, tenantId: req.travelTenant.id },
        include: {
          _count: { select: { rooming: true } },
          teacherAssignments: {
            orderBy: { id: "asc" },
            select: { teacherContactId: true },
          },
          // PII payload reduction (same rationale as the #920 FR-3.5
          // ?fields=summary projection on GET /:id/participants): a bare
          // include ships passportNumber / passportExtractionJson (MRZ,
          // DOB) / aadhaar / medical columns to every role with trip
          // access, bypassing the ADMIN+MANAGER gate the passport routes
          // enforce. The detail page only needs identity + parent contact
          // + the three passport status timestamps for its badges.
          participants: {
            orderBy: { id: "asc" },
            select: {
              id: true,
              fullName: true,
              parentName: true,
              parentPhone: true,
              parentEmail: true,
              passportExtractedAt: true,
              passportVerifiedAt: true,
              passportRejectedAt: true,
              applicationStatus: true,
              reviewedAt: true,
              reviewedById: true,
              reviewNotes: true,
              consentCapturedAt: true,
            },
          },
          documentRequirements: { orderBy: { id: "asc" } },
          paymentPlan: true,
          familyParent: {
            select: {
              id: true,
              tripCode: true,
              destination: true,
              departDate: true,
              returnDate: true,
            },
          },
          familyVariants: {
            orderBy: { id: "asc" },
            select: {
              id: true,
              tripCode: true,
              destination: true,
              schoolContactId: true,
              teacherContactId: true,
              familyParentId: true,
              status: true,
            },
          },
        },
      });
      if (!trip)
        return res
          .status(404)
          .json({ error: "Trip not found", code: "NOT_FOUND" });
      if (trip.schoolContactId) {
        const schoolContact = await prisma.contact.findFirst({
          where: { id: trip.schoolContactId, tenantId: req.travelTenant.id },
          select: { id: true, name: true },
        });
        trip.schoolName = schoolContact?.name || null;
      } else {
        trip.schoolName = null;
      }
      const participantPayments = await prisma.tripInstalmentPayment.findMany({
        where: { tripId: trip.id },
        select: { participantId: true, instalmentIndex: true, amount: true, paidAmount: true, status: true },
      });
      const paymentSummaryByParticipant = new Map();
      for (const payment of participantPayments) {
        const participantId = Number(payment.participantId);
        if (!Number.isFinite(participantId)) continue;
        const summary = paymentSummaryByParticipant.get(participantId) || {
          totalInstallments: 0,
          completedInstallments: 0,
          totalAmount: 0,
          paidAmount: 0,
          hasFirstPayment: false,
        };
        const amount = Number(payment.amount) || 0;
        const paidAmount = Number(payment.paidAmount) || 0;
        const isComplete = String(payment.status || "").toLowerCase() === "paid"
          || (amount > 0 && paidAmount >= amount);
        summary.totalInstallments += 1;
        summary.completedInstallments += isComplete ? 1 : 0;
        summary.totalAmount += amount;
        summary.paidAmount += paidAmount;
        if ((payment.instalmentIndex == null || Number(payment.instalmentIndex) === 0) && paidAmount > 0) {
          summary.hasFirstPayment = true;
        }
        paymentSummaryByParticipant.set(participantId, summary);
      }
      const pendingParentRows = await prisma.pendingTripRegistration.findMany({
        where: { tenantId: req.travelTenant.id, tripId: trip.id },
        select: { parentEmail: true },
      });
      const parentDocumentsByEmail = await findParentDocumentsForParticipants({
        tenantId: req.travelTenant.id,
        tripId: trip.id,
        participants: [...(trip.participants || []), ...(Array.isArray(pendingParentRows) ? pendingParentRows : [])],
      });
      const consentDocumentsByEmail = new Map(
        [...parentDocumentsByEmail.entries()]
          .map(([email, documents]) => [email, documents.find((document) => (document.documentType || "consent-form") === "consent-form")])
          .filter(([, document]) => document),
      );
      trip.participants = (trip.participants || []).map((participant) => ({
        ...participant,
        hasFirstPayment: Boolean(paymentSummaryByParticipant.get(Number(participant.id))?.hasFirstPayment),
        paymentStatus: paymentSummaryByParticipant.get(Number(participant.id))?.totalInstallments > 0
          && paymentSummaryByParticipant.get(Number(participant.id)).completedInstallments
            === paymentSummaryByParticipant.get(Number(participant.id)).totalInstallments
          ? "completed"
          : "pending",
        paymentSummary: (() => {
          const summary = paymentSummaryByParticipant.get(Number(participant.id));
          if (!summary) return { completedInstallments: 0, totalInstallments: 0, paidAmount: 0, totalAmount: 0 };
          return {
            completedInstallments: summary.completedInstallments,
            totalInstallments: summary.totalInstallments,
            paidAmount: Math.round(summary.paidAmount * 100) / 100,
            totalAmount: Math.round(summary.totalAmount * 100) / 100,
          };
        })(),
        parentDocuments: (parentDocumentsByEmail.get(String(participant.parentEmail || "").trim().toLowerCase()) || [])
          .map(projectStaffParentDocument),
        consentDocument: projectStaffConsentDocument(
          consentDocumentsByEmail.get(String(participant.parentEmail || "").trim().toLowerCase()),
        ),
      }));
      trip.parentConsentDocuments = [...consentDocumentsByEmail.entries()].map(([parentEmail, document]) => ({
        parentEmail,
        document: projectStaffConsentDocument(document),
      }));
      trip.parentDocuments = [...parentDocumentsByEmail.entries()].map(([parentEmail, documents]) => ({
        parentEmail,
        documents: documents.map(projectStaffParentDocument),
      }));
      trip.documentRequirements = (trip.documentRequirements || []).map(projectTripDocumentRequirement);
      res.json(trip);
    } catch (e) {
      console.error("[travel-trips] get error:", e.message);
      res.status(500).json({ error: "Failed to get trip" });
    }
  },
);

// GET /api/travel/trips/:id/ops-dashboard — PRD §4.9 operational rollup.
//
// Single-shot rollup endpoint that aggregates the 5 sources of truth a
// trip operator needs at-a-glance for a confirmed trip:
//   - TmcTrip                  (header)
//   - TripParticipant          (count + consent capture)
//   - TripInstalmentPayment    (expected vs received + status buckets)
//   - TripDocumentRequirement  (required-doc count)
//   - RoomingAssignment        (rooms + roomed-vs-unroomed)
//
// Computes a departureReadiness score (0–100) as a weighted average:
//   30% consent capture · 30% documents · 30% payment · 10% rooming.
// Returns score=null when a denominator is zero (zero participants OR
// zero expected payments) so the UI can show "Insufficient data"
// rather than rendering a fabricated percentage.
//
// Notes on schema realities (do NOT assume from the PRD prose):
//   - TripDocumentRequirement has { tripId, docType, required } only —
//     it has no `status` or `participantId`. The model lists what docs
//     the trip REQUIRES, not which participant has submitted. With no
//     submitted-tracking on this model we conservatively count
//     submittedCount as 0 (departure readiness should undercount
//     rather than fabricate progress per the PRD's caution).
//   - RoomingAssignment.participantIds is a JSON-stringified array;
//     parse-failures are tolerated and counted as zero for that row.
//   - TmcTrip has no targetStudentCount column, so participants.target
//     is always null today (UI surfaces "no target set" gracefully).
//
// ADMIN + MANAGER only (operational dashboard is for trip operators,
// not end-users). Sub-brand gate inherited from requireTmcAccess.
router.get(
  "/trips/:id/ops-dashboard",
  verifyToken,
  requireTravelTenant,
  requirePermission("trips", "read"),
  requireTmcAccess,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isFinite(id)) {
        return res
          .status(400)
          .json({ error: "id must be a number", code: "INVALID_ID" });
      }

      // Header fetch is sequential because the parallel children only
      // make sense if the trip exists + belongs to this tenant.
      const trip = await prisma.tmcTrip.findFirst({
        where: { id, tenantId: req.travelTenant.id },
        select: {
          id: true,
          tripCode: true,
          destination: true,
          departDate: true,
          returnDate: true,
          status: true,
          legalEntity: true,
          tripType: true,
          pricePerStudent: true,
        },
      });
      if (!trip)
        return res
          .status(404)
          .json({ error: "Trip not found", code: "NOT_FOUND" });

      // Parallel-fetch the 4 child collections. TMC trips have tens of
      // participants, not thousands — no pagination needed; aggregate
      // in JS (simpler than Prisma groupBy with parsed JSON columns).
      const [participants, payments, docs, roomings] = await Promise.all([
        prisma.tripParticipant.findMany({
          where: { tripId: trip.id },
          select: {
            id: true,
            consentCapturedAt: true,
            applicationStatus: true,
          },
        }),
        prisma.tripInstalmentPayment.findMany({
          where: { tripId: trip.id },
          select: { amount: true, paidAmount: true, status: true },
        }),
        prisma.tripDocumentRequirement.findMany({
          where: { tripId: trip.id },
          select: { docType: true, required: true },
        }),
        prisma.roomingAssignment.findMany({
          where: { tripId: trip.id },
          select: { participantIds: true },
        }),
      ]);

      // Participants
      const participantsCount = participants.length;
      const capturedConsent = participants.filter(
        (p) => p.consentCapturedAt != null,
      ).length;
      // Application-status breakdown — additive over consentCapturedAt so
      // Overview KPI can show "X registered · Y approved · Z pending".
      // Legacy rows (pre-applicationStatus) default to "pending" via schema
      // default, so the counts always sum to participantsCount.
      let approvedCount = 0;
      let rejectedCount = 0;
      let waitlistedCount = 0;
      let pendingReviewCount = 0;
      for (const p of participants) {
        switch (p.applicationStatus) {
          case "approved":
            approvedCount++;
            break;
          case "rejected":
            rejectedCount++;
            break;
          case "waitlisted":
            waitlistedCount++;
            break;
          case "pending":
          default:
            pendingReviewCount++;
            break;
        }
      }

      // Payments — Decimal columns come back as Prisma.Decimal; coerce
      // with Number(). Demo amounts are well within Number-safe range.
      let expectedTotalRupees = 0;
      let receivedRupees = 0;
      let pendingCount = 0;
      let partialCount = 0;
      let paidCount = 0;
      let overdueCount = 0;
      for (const p of payments) {
        expectedTotalRupees += Number(p.amount) || 0;
        receivedRupees += Number(p.paidAmount) || 0;
        switch (p.status) {
          case "paid":
            paidCount++;
            break;
          case "partial":
            partialCount++;
            break;
          case "overdue":
            overdueCount++;
            break;
          case "pending":
          default:
            pendingCount++;
            break;
        }
      }
      // Round to 2 dp to avoid IEEE-754 trailing noise in JSON.
      expectedTotalRupees = Math.round(expectedTotalRupees * 100) / 100;
      receivedRupees = Math.round(receivedRupees * 100) / 100;

      // Documents — only the `required: true` rows count toward the
      // denominator. No submitted-tracking exists on this model today,
      // so submittedCount = 0 / missingCount = requirementCount. When
      // a submission tracking column lands, flip this to count rows
      // whose status is the most-restrictive "actually-done" bucket.
      const requirementCount = docs.filter((d) => d.required).length;
      const submittedCount = 0;
      const missingCount = requirementCount - submittedCount;

      // Rooming — participantIds is a JSON-string array. Parse-failure
      // is tolerated (counts as 0 for that row, never throws).
      let participantsRoomed = 0;
      let assignmentCount = 0;
      for (const r of roomings) {
        assignmentCount++;
        try {
          const arr = JSON.parse(r.participantIds || "[]");
          if (Array.isArray(arr)) participantsRoomed += arr.length;
        } catch (_e) {
          // Tolerate malformed JSON — counted as 0 for this row.
        }
      }
      // Clamp roomed at participants count — an over-assigned room
      // (participant in two rooms) shouldn't push the rooming
      // percentage above 100%.
      if (participantsCount > 0 && participantsRoomed > participantsCount) {
        participantsRoomed = participantsCount;
      }
      const participantsUnroomed = Math.max(
        0,
        participantsCount - participantsRoomed,
      );

      // Departure-readiness score. Each component is a 0-1 fraction;
      // weighted average; final * 100 rounded to integer. Score is
      // null when the data is too thin to make sense of:
      //   - 0 participants (consent + rooming are degenerate)
      //   - 0 expected payments (payment % is degenerate)
      let consentPct = null;
      let docsPct = null;
      let paymentPct = null;
      let roomingPct = null;
      let score = null;
      if (participantsCount > 0 && expectedTotalRupees > 0) {
        const consentFrac = clampFrac(capturedConsent / participantsCount);
        const docsFrac =
          requirementCount > 0
            ? clampFrac(submittedCount / requirementCount)
            : 0; // No docs required → 0% (nothing to submit)
        const paymentFrac = clampFrac(receivedRupees / expectedTotalRupees);
        const roomingFrac = clampFrac(participantsRoomed / participantsCount);
        const weighted =
          consentFrac * 0.3 +
          docsFrac * 0.3 +
          paymentFrac * 0.3 +
          roomingFrac * 0.1;
        consentPct = Math.round(consentFrac * 100);
        docsPct = Math.round(docsFrac * 100);
        paymentPct = Math.round(paymentFrac * 100);
        roomingPct = Math.round(roomingFrac * 100);
        score = Math.round(weighted * 100);
      }

      res.json({
        trip: {
          id: trip.id,
          tripCode: trip.tripCode,
          destination: trip.destination,
          departDate: trip.departDate,
          returnDate: trip.returnDate,
          status: trip.status,
          legalEntity: trip.legalEntity,
          tripType: trip.tripType,
          pricePerStudent:
            trip.pricePerStudent != null ? Number(trip.pricePerStudent) : null,
        },
        participants: {
          count: participantsCount,
          target: null, // TmcTrip has no targetStudentCount column (deferred — see route header)
          capturedConsent,
          // Application-status breakdown (additive). Sums to count.
          pendingReview: pendingReviewCount,
          approved: approvedCount,
          rejected: rejectedCount,
          waitlisted: waitlistedCount,
        },
        payments: {
          expectedTotalRupees,
          receivedRupees,
          pendingCount,
          partialCount,
          paidCount,
          overdueCount,
        },
        documents: {
          requirementCount,
          submittedCount,
          missingCount,
        },
        rooming: {
          assignmentCount,
          participantsRoomed,
          participantsUnroomed,
        },
        departureReadiness: {
          score,
          components: {
            consentPct,
            docsPct,
            paymentPct,
            roomingPct,
          },
        },
        computedAt: new Date().toISOString(),
      });
    } catch (e) {
      console.error("[travel-trips] ops-dashboard error:", e.message);
      res.status(500).json({ error: "Failed to compute ops dashboard" });
    }
  },
);

// Clamp a fraction to [0, 1]. NaN / Infinity from a zero-denominator
// degenerate computation defaults to 0. Hoisted as a module-local
// helper so the ops-dashboard handler reads cleanly.
function clampFrac(x) {
  if (!Number.isFinite(x)) return 0;
  if (x < 0) return 0;
  if (x > 1) return 1;
  return x;
}

// PATCH /api/travel/trips/:id
router.patch(
  "/trips/:id",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isFinite(id)) {
        return res
          .status(400)
          .json({ error: "id must be a number", code: "INVALID_ID" });
      }
      const existing = await prisma.tmcTrip.findFirst({
        where: { id, tenantId: req.travelTenant.id },
        select: {
          id: true,
          status: true,
          teacherContactId: true,
          teacherAssignments: { select: { teacherContactId: true } },
          driveFolderId: true,
          tripCode: true,
          destination: true,
          departDate: true,
          returnDate: true,
          familyParentId: true,
        },
      });
      if (!existing)
        return res
          .status(404)
          .json({ error: "Trip not found", code: "NOT_FOUND" });

      const data = {};
      const {
        destination,
        departDate,
        returnDate,
        legalEntity,
        pricePerStudent,
        consentTerms,
        status,
        driveFolderId,
        tripType,
        teacherContactId,
        teacherContactIds,
        familyParentId,
      } = req.body || {};

      if (destination !== undefined) data.destination = String(destination);
      if (consentTerms !== undefined) {
        const normalizedConsentTerms = sanitizeText(String(consentTerms || "").trim()).slice(0, 30000);
        if (!normalizedConsentTerms) {
          return res.status(400).json({ error: "consentTerms required", code: "CONSENT_TERMS_REQUIRED" });
        }
        data.consentTerms = normalizedConsentTerms;
      }
      if (departDate !== undefined) {
        const d = new Date(departDate);
        if (!Number.isFinite(d.getTime()))
          return res
            .status(400)
            .json({ error: "invalid departDate", code: "INVALID_DATE" });
        data.departDate = d;
      }
      if (returnDate !== undefined) {
        const d = new Date(returnDate);
        if (!Number.isFinite(d.getTime()))
          return res
            .status(400)
            .json({ error: "invalid returnDate", code: "INVALID_DATE" });
        data.returnDate = d;
      }
      if (legalEntity !== undefined) data.legalEntity = String(legalEntity);
      if (pricePerStudent !== undefined)
        data.pricePerStudent =
          pricePerStudent != null ? Number(pricePerStudent) : null;
      if (tripType !== undefined) {
        const normalizedTripType = String(tripType).trim().toLowerCase();
        if (
          !["domestic", "international", "day_trip"].includes(
            normalizedTripType,
          )
        ) {
          return res
            .status(400)
            .json({
              error: "tripType must be domestic, international, or day_trip",
              code: "INVALID_TRIP_TYPE",
            });
        }
        data.tripType = normalizedTripType;
      }
      if (status !== undefined) {
        if (!VALID_TRIP_STATUSES.includes(status)) {
          return res
            .status(400)
            .json({ error: "invalid status", code: "INVALID_STATUS" });
        }
        data.status = status;
      }
      if (driveFolderId !== undefined)
        data.driveFolderId = driveFolderId || null;
      if (familyParentId !== undefined) {
        data.familyParentId = await resolveFamilyParentId({
          tenantId: req.travelTenant.id,
          candidateId: familyParentId,
          currentTripId: id,
        });
      }
      let teacherIdsToSave;
      if (teacherContactIds !== undefined) {
        if (!Array.isArray(teacherContactIds)) {
          return res.status(400).json({
            error: "teacherContactIds must be an array of positive integers",
            code: "INVALID_TEACHER_IDS",
          });
        }
        const parsedIds = teacherContactIds.map(Number);
        if (parsedIds.some((teacherId) => !Number.isInteger(teacherId) || teacherId <= 0)) {
          return res.status(400).json({
            error: "teacherContactIds must contain only positive integers",
            code: "INVALID_TEACHER_IDS",
          });
        }
        teacherIdsToSave = [...new Set(parsedIds)];
      } else if (teacherContactId !== undefined) {
        if (teacherContactId === null || teacherContactId === "") {
          teacherIdsToSave = [];
        } else {
          const teacherId = Number(teacherContactId);
          if (!Number.isInteger(teacherId) || teacherId <= 0) {
            return res.status(400).json({
              error: "teacherContactId must be a positive integer",
              code: "INVALID_TEACHER_ID",
            });
          }
          teacherIdsToSave = [teacherId];
        }
      }
      if (teacherIdsToSave !== undefined) {
        if (teacherIdsToSave.length) {
          const teachers = await prisma.contact.findMany({
            where: {
              id: { in: teacherIdsToSave },
              tenantId: req.travelTenant.id,
              subBrand: "tmc",
              portalRole: "TEACHER",
              deletedAt: null,
            },
            select: { id: true },
          });
          if (teachers.length !== teacherIdsToSave.length) {
            return res.status(400).json({
              error: "All assigned contacts must be active TMC teachers in this organization",
              code: "INVALID_TMC_TEACHER",
            });
          }
        }
        // Keep a lead teacher for older callers and parent-link attribution.
        // The join rows below grant portal access to every selected teacher.
        data.teacherContactId = teacherIdsToSave[0] ?? null;
      }

      if (Object.keys(data).length === 0) {
        return res
          .status(400)
          .json({ error: "no updatable fields provided", code: "EMPTY_BODY" });
      }

      // Cross-field check: if both dates being amended, verify ordering.
      if (
        data.departDate &&
        data.returnDate &&
        data.returnDate < data.departDate
      ) {
        return res
          .status(400)
          .json({
            error: "returnDate must be on or after departDate",
            code: "INVERTED_DATES",
          });
      }
      const dateAudit = getTripDateWarnings({
        tripCode: existing.tripCode,
        departDate: data.departDate ?? existing.departDate,
        returnDate: data.returnDate ?? existing.returnDate,
      });
      if (dateAudit.codeYear && dateAudit.departYear && dateAudit.codeYear !== dateAudit.departYear) {
        return res.status(400).json({
          error: dateAudit.warnings[0],
          code: "TRIP_YEAR_MISMATCH",
          tripCodeYear: dateAudit.codeYear,
          departureYear: dateAudit.departYear,
        });
      }

      // PRD §4.8 — Drive folder auto-create on confirmed-trip trigger.
      // Fire when the operator flips status from non-confirmed to
      // "confirmed" AND the existing row has no driveFolderId AND the
      // body did not explicitly supply one (operator override always
      // wins). Trip that already has a folder keeps it (no re-create
      // on status churn). Best-effort: a stub failure logs but does
      // NOT block the PATCH. Pending Q1 (Workspace admin creds).
      const flippingToConfirmed =
        data.status === "confirmed" && existing.status !== "confirmed";

      // PRD_TRAVEL_SUPPLIER_MASTER G042 — credit-limit hard-block.
      // When the trip flips to "confirmed" AND req.body carries a supplierId
      // + a totalAmount (the booking value being projected against the
      // supplier's outstanding A/P), call the credit-check helper. If the
      // projected total exceeds the supplier's configured creditLimit,
      // return 409 CREDIT_LIMIT_EXCEEDED. ADMIN may override via
      // req.body.overrideCreditLimit=true (operator escalation path —
      // logged at write time so the override is auditable).
      if (flippingToConfirmed) {
        const {
          supplierId: sIdRaw,
          totalAmount,
          overrideCreditLimit,
        } = req.body || {};
        const sId = sIdRaw != null ? parseInt(sIdRaw, 10) : null;
        const addAmount = totalAmount != null ? Number(totalAmount) : 0;
        if (
          Number.isFinite(sId) &&
          Number.isFinite(addAmount) &&
          addAmount > 0
        ) {
          // Look up the caller's role from the DB (verifyToken populates
          // req.user with {userId, tenantId, role}). ADMIN can override.
          const isAdmin = req.user && req.user.role === "ADMIN";
          const overrideRequested =
            overrideCreditLimit === true || overrideCreditLimit === "true";
          if (!(overrideRequested && isAdmin)) {
            const { checkCreditLimit } = require("../lib/supplierCreditCheck");
            const check = await checkCreditLimit({
              prisma,
              tenantId: req.travelTenant.id,
              supplierId: sId,
              addAmount,
            });
            if (!check.allowed) {
              return res.status(409).json({
                error: "Booking would exceed supplier credit limit",
                code: "CREDIT_LIMIT_EXCEEDED",
                supplierId: sId,
                current: check.current,
                limit: check.limit,
                projected: check.projected,
              });
            }
          }
        }
      }
      if (
        flippingToConfirmed &&
        !existing.driveFolderId &&
        driveFolderId === undefined
      ) {
        try {
          const folder = await googleDriveClient.createTripFolder({
            tripCode: existing.tripCode,
            destination: data.destination ?? existing.destination,
            departDate: data.departDate ?? existing.departDate,
          });
          data.driveFolderId = folder.folderId;
        } catch (driveErr) {
          console.warn(
            `[travel-trips] drive auto-create failed for tripCode=${existing.tripCode}: ${driveErr.message} — leaving driveFolderId unchanged`,
          );
        }
      }

      const updateTrip = (tx) => tx.tmcTrip.update({ where: { id }, data });
      const updated = teacherIdsToSave === undefined
        ? await updateTrip(prisma)
        : await prisma.$transaction(async (tx) => {
            const saved = await updateTrip(tx);
            await tx.tmcTripTeacherAssignment.deleteMany({
              where: { tenantId: req.travelTenant.id, tripId: id },
            });
            if (teacherIdsToSave.length) {
              await tx.tmcTripTeacherAssignment.createMany({
                data: teacherIdsToSave.map((teacherId) => ({
                  tenantId: req.travelTenant.id,
                  tripId: id,
                  teacherContactId: teacherId,
                })),
              });
            }
            return saved;
          });

      // Notify newly assigned teachers. Re-saving the same set does not
      // generate duplicate notifications.
      if (teacherIdsToSave !== undefined) {
        const previousTeacherIds = new Set([
          ...(existing.teacherAssignments || []).map((assignment) => Number(assignment.teacherContactId)),
          ...(existing.teacherContactId ? [Number(existing.teacherContactId)] : []),
        ]);
        for (const contactId of teacherIdsToSave.filter((id) => !previousTeacherIds.has(id))) {
          travelPortalNotifications
            .safeNotifyTravelCustomer({
              contactId,
              tenantId: req.travelTenant.id,
              title: "New trip assigned to you",
              message: `${existing.destination || existing.tripCode} has been assigned to you. Open Trips to view the details and landing page.`,
              type: "system",
              link: "trips",
            })
            .catch((notificationError) => {
              console.warn(
                `[travel-trips] teacher assignment notification failed for tripCode=${existing.tripCode}: ${notificationError.message}`,
              );
            });
        }
      }

      // PRD_TRAVEL_SUPPLIER_MASTER FR-3.2.a (G037) — auto-create draft PO on
      // booking-confirm. TmcTrip does NOT carry a supplierId column today;
      // the booking-confirm flow accepts an OPTIONAL `supplierId` body field
      // that, when present AND the trip flips to confirmed, fires the auto-PO.
      // Best-effort: any failure (missing supplier, sub-brand mismatch, PO
      // sequence collision) logs but does NOT block the PATCH — the trip's
      // status flip is the load-bearing op. Without supplierId, trip-confirm
      // just doesn't spawn a PO (operator can still manually create one via
      // POST /api/travel/purchase-orders).
      const { supplierId: autoPoSupplierId } = req.body || {};
      if (flippingToConfirmed && autoPoSupplierId) {
        const sid = parseInt(autoPoSupplierId, 10);
        if (Number.isFinite(sid)) {
          try {
            const supplier = await prisma.travelSupplier.findFirst({
              where: { id: sid, tenantId: req.travelTenant.id },
              select: { id: true },
            });
            if (supplier) {
              const poRoute = require("./travel_purchase_orders");
              const poNumber = await poRoute.nextPoNumber(req.travelTenant.id);
              await prisma.travelPurchaseOrder.create({
                data: {
                  tenantId: req.travelTenant.id,
                  supplierId: sid,
                  poNumber,
                  status: "draft",
                  currency: "INR",
                  createdBy: req.user.userId,
                  notes: `Auto-generated for trip ${existing.tripCode} on confirmation`,
                },
              });
            }
          } catch (poErr) {
            console.warn(
              `[travel-trips] auto-PO failed for tripCode=${existing.tripCode}: ${poErr.message}`,
            );
          }
        }
      }

      res.json(updated);
    } catch (e) {
      if (e.status) {
        return res.status(e.status).json({ error: e.message, code: e.code });
      }
      if (e.code === "P2002") {
        return res
          .status(409)
          .json({
            error: "tripCode already in use",
            code: "DUPLICATE_TRIP_CODE",
          });
      }
      console.error("[travel-trips] patch error:", e.message);
      res.status(500).json({ error: "Failed to update trip" });
    }
  },
);

// DELETE /api/travel/trips/:id — ADMIN only, cascades through children.
router.delete(
  "/trips/:id",
  verifyToken,
  requireTravelTenant,
  requirePermission("trips", "delete"),
  requireTmcAccess,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isFinite(id)) {
        return res
          .status(400)
          .json({ error: "id must be a number", code: "INVALID_ID" });
      }
      const existing = await prisma.tmcTrip.findFirst({
        where: { id, tenantId: req.travelTenant.id },
      });
      if (!existing)
        return res
          .status(404)
          .json({ error: "Trip not found", code: "NOT_FOUND" });
      const [paidInvoice, paidInstalment] = await Promise.all([
        prisma.travelInvoice.findFirst({
          where: {
            tenantId: req.travelTenant.id,
            tripId: id,
            OR: [{ status: { in: ["Paid", "Partial"] } }, { paidAt: { not: null } }],
          },
          select: { id: true },
        }),
        prisma.tripInstalmentPayment.findFirst({
          where: {
            tripId: id,
            OR: [{ status: { in: ["paid", "partial"] } }, { paidAmount: { gt: 0 } }],
          },
          select: { id: true },
        }),
      ]);
      if (paidInvoice || paidInstalment) {
        return res.status(409).json({
          error: "This trip cannot be deleted because a payment has been recorded for it.",
          code: "TRIP_HAS_PAYMENTS",
        });
      }
      await prisma.tmcTrip.delete({ where: { id } });
      res.json({ deleted: true, id });
    } catch (e) {
      console.error("[travel-trips] delete error:", e.message);
      res.status(500).json({ error: "Failed to delete trip" });
    }
  },
);

// ─── Trip-owned Landing Page lifecycle ────────────────────────────────
//
// Each TmcTrip owns AT MOST one LandingPage (LandingPage.tripId is
// nullable + @unique). The Trip module is the single owner of the
// public experience — operators edit/preview/publish from /trips/:id,
// not from the generic /landing-pages list. Lifecycle:
//
//   GET    /trips/:id/landing-page → 200 page | 404 NOT_LINKED
//   POST   /trips/:id/landing-page → 200 existing | 201 freshly lazy-created
//   DELETE /trips/:id/landing-page → unlinks (sets tripId=null); the
//          LandingPage row itself survives so existing analytics + slug
//          stay intact, but it becomes a generic page again
//
// Auto-create defaults seed a Wanderlux template (the multi-step
// Student/Parent/Passport wizard) in DRAFT status, with subBrand="tmc"
// and destination/title derived from the trip. Operators can then edit
// via the existing LandingPageBuilder + LandingPageWanderluxEditor.
// We do NOT touch any other Builder behaviour — only the registration
// submission flow changes (Phase 3).

async function loadTripWithLandingPage(req) {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) {
    const err = new Error("id must be a number");
    err.status = 400;
    err.code = "INVALID_ID";
    throw err;
  }
  const trip = await prisma.tmcTrip.findFirst({
    where: { id, tenantId: req.travelTenant.id },
    select: {
      id: true,
      tripCode: true,
      destination: true,
      departDate: true,
      returnDate: true,
      legalEntity: true,
      tripType: true,
      landingPage: true,
    },
  });
  if (!trip) {
    const err = new Error("Trip not found");
    err.status = 404;
    err.code = "NOT_FOUND";
    throw err;
  }
  return trip;
}

// Minimal Wanderlux templatePayload that renders cleanly through the
// existing renderer without requiring AI generation. The operator's
// first edit fills in real content; the seed just needs to be a valid
// JSON envelope so /p/:slug returns 200 immediately.
function defaultWanderluxConfig(trip) {
  const tripType = normalizeTripType(trip.tripType);
  const requiresPassport = tripRequiresPassport(tripType);
  return {
    theme: {
      primary: "#265855",
      accent: "#CD9481",
    },
    hero: {
      title: `${trip.destination} Trip`,
      subtitle: `${new Date(trip.departDate).toLocaleDateString()} — ${new Date(trip.returnDate).toLocaleDateString()}`,
      backgroundImage: null,
    },
    sections: [],
    // The registration block defaults to mode="registration-draft"
    // (Phase 3) so the wizard creates a PendingTripRegistration and
    // continues through the parent-registration flow instead of creating a
    // Contact+Deal. Step shape mirrors the existing Wanderlux template.
    register: {
      title: "Register your child for this trip",
      subtitle: "Three quick steps — Student, Parent, Passport.",
      mode: "registration-draft",
      tripType,
      submitText: "Submit registration",
      thankYouMessage: "Thank you — we'll redirect you to verify your phone.",
      steps: [
        { id: "student", title: "Student Information" },
        { id: "parent", title: "Parent Information" },
        ...(requiresPassport ? [{ id: "passport", title: "Passport Information" }] : []),
      ],
      ...(requiresPassport ? {} : { subtitle: "Two quick steps - Student and Parent." }),
    },
  };
}

// GET /api/travel/trips/:id/landing-page
router.get(
  "/trips/:id/landing-page",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTripWithLandingPage(req);
      if (!trip.landingPage) {
        return res
          .status(404)
          .json({
            error: "No landing page linked to this trip",
            code: "NOT_LINKED",
          });
      }
      res.json(trip.landingPage);
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] get landing-page error:", e.message);
      res.status(500).json({ error: "Failed to fetch trip landing page" });
    }
  },
);

// POST /api/travel/trips/:id/landing-page
// Idempotent: if a page is already linked, returns it (200). Otherwise
// lazy-creates a fresh DRAFT Wanderlux page (201). Honors slug
// collisions with a 5-attempt retry, matching the AI-generate pattern
// in routes/landing_pages.js.
router.post(
  "/trips/:id/landing-page",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTripWithLandingPage(req);
      if (trip.landingPage) {
        // Already linked — return existing. Idempotent.
        return res.json(trip.landingPage);
      }

      const baseSlug = `trip-${trip.tripCode}`
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-")
        .slice(0, 50);
      const baseData = {
        title: `${trip.destination} Trip — ${trip.tripCode}`,
        templateType: "wanderlux-v1",
        content: JSON.stringify(defaultWanderluxConfig(trip)),
        status: "DRAFT",
        destination: trip.destination,
        subBrand: "tmc",
        generatedByAi: false,
        tenantId: req.travelTenant.id,
        userId: req.user.userId,
        tripId: trip.id,
      };

      let created = null;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const trySlug =
          attempt === 0
            ? baseSlug
            : `${baseSlug.slice(0, 44)}-${Math.random().toString(36).slice(2, 6)}`;
        try {
          created = await prisma.landingPage.create({
            data: { ...baseData, slug: trySlug },
          });
          break;
        } catch (e) {
          // P2002 can fire on either @@unique([tenantId, slug]) OR on
          // tripId @unique. The latter means a concurrent POST raced us
          // to attach a page — re-read and return that page.
          if (e.code !== "P2002") throw e;
          if (
            Array.isArray(e.meta?.target) &&
            e.meta.target.includes("tripId")
          ) {
            const racePage = await prisma.landingPage.findUnique({
              where: { tripId: trip.id },
            });
            if (racePage) return res.json(racePage);
          }
          // Otherwise slug collision — try again with a fresh suffix.
        }
      }
      if (!created) {
        return res
          .status(500)
          .json({ error: "Failed to allocate a unique slug after 5 attempts" });
      }
      res.status(201).json(created);
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] create landing-page error:", e.message);
      res.status(500).json({ error: "Failed to create trip landing page" });
    }
  },
);

// DELETE /api/travel/trips/:id/landing-page
// Unlinks (sets tripId=null on the LandingPage). The page survives as
// a generic marketing page; analytics + slug are preserved. Operators
// who want to fully delete the page use the existing
// DELETE /api/landing-pages/:id route, which is admin-only.
router.delete(
  "/trips/:id/landing-page",
  verifyToken,
  requireTravelTenant,
  requirePermission("trips", "update"),
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTripWithLandingPage(req);
      if (!trip.landingPage) {
        return res
          .status(404)
          .json({
            error: "No landing page linked to this trip",
            code: "NOT_LINKED",
          });
      }
      const unlinked = await prisma.landingPage.update({
        where: { id: trip.landingPage.id },
        data: { tripId: null },
      });
      res.json({ unlinked: true, id: unlinked.id });
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] unlink landing-page error:", e.message);
      res.status(500).json({ error: "Failed to unlink trip landing page" });
    }
  },
);

// ─── Participants ─────────────────────────────────────────────────────

async function loadTrip(req) {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) {
    const err = new Error("id must be a number");
    err.status = 400;
    err.code = "INVALID_ID";
    throw err;
  }
  const trip = await prisma.tmcTrip.findFirst({
    where: { id, tenantId: req.travelTenant.id },
    select: { id: true, tripType: true, consentTerms: true },
  });
  if (!trip) {
    const err = new Error("Trip not found");
    err.status = 404;
    err.code = "NOT_FOUND";
    throw err;
  }
  return trip;
}

function projectStaffConsentDocument(document) {
  if (!document) return null;
  return {
    id: document.id,
    filename: document.filename,
    fileSize: document.fileSize,
    mimeType: document.mimeType,
    status: document.status,
    uploadedAt: document.uploadedAt,
  };
}

function projectStaffParentDocument(document) {
  if (!document) return null;
  const captureMode = normalizeCaptureMode(document.captureMode);
  return {
    id: document.id,
    documentType: document.documentType || "Travel document",
    documentRequirementId: document.documentRequirementId || null,
    captureMode,
    filename: document.filename,
    fileSize: document.fileSize,
    mimeType: document.mimeType,
    status: document.status,
    signatureName: document.signatureName || null,
    agreedAt: document.agreedAt || null,
    uploadedAt: document.uploadedAt,
    ...(captureMode === "digital_consent"
      ? {
          answers: parseConsentAnswers(document.answersJson),
          termsSnapshot: document.termsSnapshot || null,
        }
      : {}),
  };
}

async function findParentDocumentsForParticipants({ tenantId, tripId, participants, includeFileBlob = false }) {
  const emails = [...new Set(
    (participants || [])
      .map((participant) => String(participant.parentEmail || "").trim().toLowerCase())
      .filter(Boolean),
  )];
  if (!emails.length) return new Map();

  const contacts = await prisma.contact.findMany({
    where: { tenantId, email: { in: emails } },
    select: { id: true, email: true },
  });
  const contactIds = contacts.map((contact) => contact.id);
  if (!contactIds.length) return new Map();

  const documentSelect = {
    id: true,
    parentContactId: true,
    documentType: true,
    documentRequirementId: true,
    tripId: true,
    filename: true,
    fileSize: true,
    mimeType: true,
    captureMode: true,
    status: true,
    signatureName: true,
    agreedAt: true,
    answersJson: true,
    termsSnapshot: true,
    uploadedAt: true,
    createdAt: true,
    fileUrl: true,
    storage: true,
    storageKey: true,
  };
  if (includeFileBlob) documentSelect.fileBlob = true;

  const documents = await prisma.tmcParentDocument.findMany({
    where: {
      tenantId,
      tripId,
      parentContactId: { in: contactIds },
    },
    orderBy: [{ uploadedAt: "desc" }, { id: "desc" }],
    select: documentSelect,
  });
  const documentByContactId = new Map();
  for (const document of documents) {
    const byContact = documentByContactId.get(document.parentContactId) || [];
    byContact.push(document);
    documentByContactId.set(document.parentContactId, byContact);
  }

  const documentByEmail = new Map();
  for (const contact of contacts) {
    const documentsForContact = documentByContactId.get(contact.id);
    if (documentsForContact?.length) documentByEmail.set(String(contact.email || "").trim().toLowerCase(), documentsForContact);
  }
  return documentByEmail;
}

async function findParentConsentDocumentsForParticipants(args) {
  const documentsByEmail = await findParentDocumentsForParticipants(args);
  const consentByEmail = new Map();
  for (const [email, documents] of documentsByEmail.entries()) {
    const document = documents.find((row) => (
      normalizeCaptureMode(row.captureMode) === "digital_consent"
      || (row.documentType || "consent-form") === "consent-form"
    ));
    if (document) consentByEmail.set(email, document);
  }
  return consentByEmail;
}

async function readStaffConsentDocumentBuffer(document) {
  let fileBuffer = document?.fileBlob ? Buffer.from(document.fileBlob) : null;
  if (!fileBuffer && document?.fileUrl) {
    fileBuffer = await visaDocStore.readDocBuffer({
      attachmentUrl: document.fileUrl,
      attachmentKey: document.storageKey,
      attachmentStorage: document.storage,
    });
  }
  return fileBuffer;
}

function sendStaffConsentDocument(res, document, fileBuffer) {
  const filename = String(document.filename || "consent-form").replace(/[\r\n"]/g, "");
  res.setHeader("Content-Type", document.mimeType || "application/octet-stream");
  res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
  return res.send(fileBuffer);
}

function sendStaffParentDocument(res, document, fileBuffer) {
  const filename = String(document.filename || "travel-document").replace(/[\r\n"]/g, "");
  res.setHeader("Content-Type", document.mimeType || "application/octet-stream");
  res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
  return res.send(fileBuffer);
}

async function loadStaffParentDocument({ tenantId, tripId, parentEmail, documentId }) {
  const email = String(parentEmail || "").trim().toLowerCase();
  if (!email) return null;
  const contact = await prisma.contact.findFirst({
    where: { tenantId, email },
    select: { id: true },
  });
  if (!contact) return null;
  return prisma.tmcParentDocument.findFirst({
    where: { id: documentId, tenantId, tripId, parentContactId: contact.id },
    select: {
      id: true,
      filename: true,
      mimeType: true,
      fileBlob: true,
      fileUrl: true,
      storage: true,
      storageKey: true,
    },
  });
}

async function resolveStaffParentDocumentViewUrl(document) {
  return visaDocStore.resolveViewUrl({
    attachmentUrl: document?.fileUrl,
    attachmentStorage: document?.storage,
    attachmentKey: document?.storageKey,
  });
}

const PARTICIPANT_IMPORT_MAX_ROWS = 5000;

// GET /api/travel/trips/:id/participants/import-template
// Download a starter file. Keeping the template on the server
// means its columns stay aligned with the parser used by the import route.
router.get(
  "/trips/:id/participants/import-template",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      await loadTrip(req);
      const format = String(req.query.format || "csv").toLowerCase();
      if (format !== "csv" && format !== "xlsx") {
        return res.status(400).json({
          error: "format must be csv or xlsx",
          code: "INVALID_FORMAT",
        });
      }

      const template = buildParticipantImportTemplate(format);
      if (format === "xlsx") {
        res.setHeader(
          "Content-Type",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        );
        res.setHeader(
          "Content-Disposition",
          'attachment; filename="travel-participants-template.xlsx"',
        );
        return res.end(template);
      }

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="travel-participants-template.csv"',
      );
      return res.end(template);
    } catch (e) {
      if (e.status) {
        return res.status(e.status).json({ error: e.message, code: e.code });
      }
      console.error("[travel-trips] participant import template error:", e.message);
      return res.status(500).json({
        error: "Failed to build participant import template",
        code: "PARTICIPANT_TEMPLATE_FAILED",
      });
    }
  },
);

// POST /api/travel/trips/:id/participants/import
// Additive bulk import for TMC rosters / historical participant sheets.
// Rows are upserted by a conservative natural key (fullName + parentPhone
// + parentEmail) and never delete existing participants. Blank cells do not
// clear stored values on update, so a partially-filled workbook cannot lose
// data already captured in CRM.
router.post(
  "/trips/:id/participants/import",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  tripImportUpload.single("file"),
  async (req, res) => {
    try {
      const trip = await loadTrip(req);
      if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
        return res
          .status(400)
          .json({
            error: "file field required (multipart)",
            code: "FILE_REQUIRED",
          });
      }

      let parsed;
      try {
        parsed = parseSpreadsheetBuffer(req.file.buffer, req.file);
      } catch (parseErr) {
        return res
          .status(400)
          .json({ error: parseErr.message, code: "INVALID_FILE" });
      }

      const rows = Array.isArray(parsed.rows) ? parsed.rows : [];
      const missingHeaders = missingParticipantImportHeaders(parsed.headers);
      if (missingHeaders.length > 0) {
        return res.status(400).json({
          error: `Missing required columns: ${missingHeaders.join(", ")}. Download the participant import template and use its exact headers.`,
          code: "MISSING_COLUMNS",
          missingColumns: missingHeaders,
        });
      }
      if (rows.length === 0) {
        return res
          .status(400)
          .json({ error: "file is empty", code: "EMPTY_FILE" });
      }
      if (rows.length > PARTICIPANT_IMPORT_MAX_ROWS) {
        return res.status(413).json({
          error: `Too many rows. Max ${PARTICIPANT_IMPORT_MAX_ROWS}`,
          code: "TOO_MANY_ROWS",
        });
      }

      const seen = new Map();
      const errors = [];
      const importedRows = [];
      const warnings = [];
      let inserted = 0;
      let updated = 0;
      let skipped = 0;

      for (let i = 0; i < rows.length; i += 1) {
        const raw = rows[i] || {};
        const rowNumber = raw.__row || i + 2;
        const parsedRow = parseParticipantImportRow(raw, rowNumber);
        if (parsedRow.errors.length > 0) {
          errors.push(
            ...parsedRow.errors.map((err) => ({
              row: err.rowNumber || rowNumber,
              reason: err.reason,
            })),
          );
          skipped += 1;
          continue;
        }
        if (!tripRequiresPassport(trip.tripType)) {
          delete parsedRow.data.passportNumber;
          delete parsedRow.data.passportExpiry;
          delete parsedRow.data.passportDocId;
        }
        if (seen.has(parsedRow.naturalKey)) {
          errors.push({
            row: rowNumber,
            reason: `duplicate of row ${seen.get(parsedRow.naturalKey)} (same natural key)`,
          });
          skipped += 1;
          continue;
        }
        seen.set(parsedRow.naturalKey, rowNumber);

        const existing = await prisma.tripParticipant.findFirst({
          where: {
            tripId: trip.id,
            fullName: parsedRow.data.fullName,
            parentPhone: parsedRow.data.parentPhone || null,
            parentEmail: parsedRow.data.parentEmail || null,
          },
          select: { id: true },
        });

        let participantId;
        if (existing) {
          const data = {};
          for (const [key, value] of Object.entries(parsedRow.data)) {
            if (value === undefined || value === null || value === "") continue;
            data[key] = value;
          }
          if (Object.keys(data).length === 0) {
            skipped += 1;
            continue;
          }
          await prisma.tripParticipant.update({
            where: { id: existing.id },
            data,
          });
          participantId = existing.id;
          updated += 1;
          importedRows.push({ row: rowNumber, fullName: parsedRow.data.fullName, action: "updated" });
        } else {
          const createdParticipant = await prisma.tripParticipant.create({
            data: {
              tripId: trip.id,
              ...parsedRow.data,
            },
          });
          participantId = createdParticipant.id;
          inserted += 1;
          importedRows.push({ row: rowNumber, fullName: parsedRow.data.fullName, action: "imported" });
        }

        try {
          await materializeTripInstalmentsFromPlan({
            db: prisma,
            tripId: trip.id,
            participantIds: [participantId],
            allowMissingPlan: true,
          });
          await createDraftInvoiceForParticipant({
            db: prisma,
            tenantId: req.travelTenant.id,
            tripId: trip.id,
            participantId,
          });
        } catch (billingError) {
          warnings.push({
            row: rowNumber,
            reason: "Participant imported, but payment setup could not be completed: " + billingError.message,
          });
        }

      }

      res.status(200).json({
        inserted,
        updated,
        skipped,
        importedRows,
        errors,
        warnings,
        total: rows.length,
      });
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] participant import error:", e.message);
      res.status(500).json({ error: "Failed to import participants" });
    }
  },
);

// GET /api/travel/trips/:id/participants
//
// Slim-shape opt-in (#920 slice S3 — FR-3.5 PII payload reduction).
// **High-value PII target.** Default shape ships the full TripParticipant
// row including passportNumber, passportExtractionJson (raw vendor
// envelope), aadhaarLast4 + aadhaarTokenId (DigiLocker), parentName /
// parentPhone / parentEmail, and medicalNotes — every field on the
// model is regulated PII / sensitive data. Callers that just need the
// roster picker (fullName + tripId + id) can opt into the slim
// projection via `?fields=summary`; the SQL-level `select` drops every
// PII column at the Prisma layer, so the route handler is the only
// enforcement boundary needed. Detail endpoint (PATCH /participants/:pid
// reads the full row through `findFirst` separately, audited per-row.
router.get(
  "/trips/:id/participants",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTrip(req);
      const isSummary = req.query.fields === "summary";
      const findManyArgs = {
        where: { tripId: trip.id },
        orderBy: { id: "asc" },
      };
      if (isSummary) {
        findManyArgs.select = listProjection("TripParticipant", false);
      }
      const rows = await prisma.tripParticipant.findMany(findManyArgs);
      res.json({ participants: rows });
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] participants list error:", e.message);
      res.status(500).json({ error: "Failed to list participants" });
    }
  },
);

// GET /api/travel/trips/:id/participants/:pid/consent-form/file
// Staff-only view of the signed consent image uploaded from the parent portal.
// The lookup is scoped to the tenant, trip, participant and matching parent
// email; a parent document from another trip or participant can never bleed
// into this participant row.
router.get(
  "/trips/:id/participants/:pid/consent-form/file",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTrip(req);
      const participantId = parseInt(req.params.pid, 10);
      if (!Number.isFinite(participantId)) {
        return res.status(400).json({ error: "pid must be a number", code: "INVALID_PARTICIPANT_ID" });
      }
      const participant = await prisma.tripParticipant.findFirst({
        where: { id: participantId, tripId: trip.id },
        select: { id: true, parentEmail: true },
      });
      if (!participant) {
        return res.status(404).json({ error: "Participant not found", code: "PARTICIPANT_NOT_FOUND" });
      }
      const documentsByEmail = await findParentConsentDocumentsForParticipants({
        tenantId: req.travelTenant.id,
        tripId: trip.id,
        participants: [participant],
        includeFileBlob: true,
      });
      const document = documentsByEmail.get(String(participant.parentEmail || "").trim().toLowerCase());
      if (!document) {
        return res.status(404).json({ error: "Consent form not uploaded for this participant", code: "CONSENT_NOT_FOUND" });
      }

      const fileBuffer = await readStaffConsentDocumentBuffer(document);
      if (!fileBuffer) {
        return res.status(404).json({ error: "Consent form file is unavailable", code: "CONSENT_FILE_UNAVAILABLE" });
      }
      return sendStaffConsentDocument(res, document, fileBuffer);
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] participant consent view error:", e.message);
      return res.status(500).json({ error: "Failed to open participant consent form" });
    }
  },
);

// Same staff view for a registration that has not yet been converted into a
// TripParticipant. This keeps parent-portal uploads visible in the unified
// Participants tab throughout the registration lifecycle.
router.get(
  "/trips/:id/registrations/:rid/consent-form/file",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const { trip, draft } = await loadPendingRegistration(req);
      const documentsByEmail = await findParentConsentDocumentsForParticipants({
        tenantId: req.travelTenant.id,
        tripId: trip.id,
        participants: [{ parentEmail: draft.parentEmail }],
        includeFileBlob: true,
      });
      const document = documentsByEmail.get(String(draft.parentEmail || "").trim().toLowerCase());
      if (!document) {
        return res.status(404).json({ error: "Consent form not uploaded for this registration", code: "CONSENT_NOT_FOUND" });
      }
      const fileBuffer = await readStaffConsentDocumentBuffer(document);
      if (!fileBuffer) {
        return res.status(404).json({ error: "Consent form file is unavailable", code: "CONSENT_FILE_UNAVAILABLE" });
      }
      return sendStaffConsentDocument(res, document, fileBuffer);
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] registration consent view error:", e.message);
      return res.status(500).json({ error: "Failed to open registration consent form" });
    }
  },
);

// Staff-only generic view for any parent-portal document on a participant.
// The document id is still constrained by tenant, trip and matching parent
// email so an operator cannot use this route to cross participant boundaries.
router.get(
  "/trips/:id/participants/:pid/parent-documents/:documentId/view-url",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTrip(req);
      const participantId = parseInt(req.params.pid, 10);
      const documentId = parseInt(req.params.documentId, 10);
      if (!Number.isFinite(participantId) || !Number.isFinite(documentId)) {
        return res.status(400).json({ error: "Invalid participant or document id", code: "INVALID_DOCUMENT_ID" });
      }
      const participant = await prisma.tripParticipant.findFirst({
        where: { id: participantId, tripId: trip.id },
        select: { parentEmail: true },
      });
      if (!participant) return res.status(404).json({ error: "Participant not found", code: "PARTICIPANT_NOT_FOUND" });
      const document = await loadStaffParentDocument({
        tenantId: req.travelTenant.id,
        tripId: trip.id,
        parentEmail: participant.parentEmail,
        documentId,
      });
      if (!document) return res.status(404).json({ error: "Parent document not found", code: "DOCUMENT_NOT_FOUND" });
      const url = await resolveStaffParentDocumentViewUrl(document);
      if (!url) return res.status(404).json({ error: "Parent document has no direct view URL", code: "DOCUMENT_VIEW_URL_UNAVAILABLE" });
      return res.json({ url, expiresInSeconds: visaDocStore.DEFAULT_VIEW_TTL_SEC });
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] participant parent document view-url error:", e.message);
      return res.status(500).json({ error: "Failed to generate parent document URL" });
    }
  },
);

router.get(
  "/trips/:id/registrations/:rid/parent-documents/:documentId/view-url",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const { trip, draft } = await loadPendingRegistration(req);
      const documentId = parseInt(req.params.documentId, 10);
      if (!Number.isFinite(documentId)) return res.status(400).json({ error: "documentId must be a number", code: "INVALID_DOCUMENT_ID" });
      const document = await loadStaffParentDocument({
        tenantId: req.travelTenant.id,
        tripId: trip.id,
        parentEmail: draft.parentEmail,
        documentId,
      });
      if (!document) return res.status(404).json({ error: "Parent document not found", code: "DOCUMENT_NOT_FOUND" });
      const url = await resolveStaffParentDocumentViewUrl(document);
      if (!url) return res.status(404).json({ error: "Parent document has no direct view URL", code: "DOCUMENT_VIEW_URL_UNAVAILABLE" });
      return res.json({ url, expiresInSeconds: visaDocStore.DEFAULT_VIEW_TTL_SEC });
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] registration parent document view-url error:", e.message);
      return res.status(500).json({ error: "Failed to generate parent document URL" });
    }
  },
);

router.get(
  "/trips/:id/participants/:pid/parent-documents/:documentId/file",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTrip(req);
      const participantId = parseInt(req.params.pid, 10);
      const documentId = parseInt(req.params.documentId, 10);
      if (!Number.isFinite(participantId) || !Number.isFinite(documentId)) {
        return res.status(400).json({ error: "Invalid participant or document id", code: "INVALID_DOCUMENT_ID" });
      }
      const participant = await prisma.tripParticipant.findFirst({
        where: { id: participantId, tripId: trip.id },
        select: { parentEmail: true },
      });
      if (!participant) return res.status(404).json({ error: "Participant not found", code: "PARTICIPANT_NOT_FOUND" });
      const document = await loadStaffParentDocument({
        tenantId: req.travelTenant.id,
        tripId: trip.id,
        parentEmail: participant.parentEmail,
        documentId,
      });
      if (!document) return res.status(404).json({ error: "Parent document not found", code: "DOCUMENT_NOT_FOUND" });
      const fileBuffer = await readStaffConsentDocumentBuffer(document);
      if (!fileBuffer) return res.status(404).json({ error: "Parent document file is unavailable", code: "DOCUMENT_FILE_UNAVAILABLE" });
      return sendStaffParentDocument(res, document, fileBuffer);
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] participant parent document view error:", e.message);
      return res.status(500).json({ error: "Failed to open parent document" });
    }
  },
);

router.get(
  "/trips/:id/registrations/:rid/parent-documents/:documentId/file",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const { trip, draft } = await loadPendingRegistration(req);
      const documentId = parseInt(req.params.documentId, 10);
      if (!Number.isFinite(documentId)) return res.status(400).json({ error: "documentId must be a number", code: "INVALID_DOCUMENT_ID" });
      const document = await loadStaffParentDocument({
        tenantId: req.travelTenant.id,
        tripId: trip.id,
        parentEmail: draft.parentEmail,
        documentId,
      });
      if (!document) return res.status(404).json({ error: "Parent document not found", code: "DOCUMENT_NOT_FOUND" });
      const fileBuffer = await readStaffConsentDocumentBuffer(document);
      if (!fileBuffer) return res.status(404).json({ error: "Parent document file is unavailable", code: "DOCUMENT_FILE_UNAVAILABLE" });
      return sendStaffParentDocument(res, document, fileBuffer);
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] registration parent document view error:", e.message);
      return res.status(500).json({ error: "Failed to open parent document" });
    }
  },
);

router.post(
  "/trips/:id/participants",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTrip(req);
      const {
        fullName,
        passportNumber,
        passportExpiry,
        passportDocId,
        aadhaarLast4,
        aadhaarTokenId,
        parentName,
        parentPhone,
        parentEmail,
        medicalNotes,
        consentCapturedAt,
      } = req.body || {};
      if (!fullName) {
        return res
          .status(400)
          .json({ error: "fullName required", code: "MISSING_FIELDS" });
      }
      // Aadhaar Act §29 safety — refuse if caller submits a raw 12-digit
      // Aadhaar number. Only `aadhaarLast4` (display) + `aadhaarTokenId`
      // (DigiLocker token) are allowed in storage.
      if (aadhaarLast4 && !/^\d{4}$/.test(String(aadhaarLast4))) {
        return res.status(400).json({
          error:
            "aadhaarLast4 must be exactly 4 digits (don't submit full Aadhaar number)",
          code: "INVALID_AADHAAR_LAST4",
        });
      }
      // Bare 10-digit Indian mobiles get +91 auto-prepended (Travel Stall is
      // Indian-only). E.164 (`+919876543210`) and 12-digit `91XXXXXXXXXX` are
      // also accepted. Returns null on garbage like `abcde` → 400.
      let normalizedPhone = null;
      if (parentPhone) {
        normalizedPhone = toE164(parentPhone);
        if (!normalizedPhone) {
          return res.status(400).json({
            error:
              "parentPhone must be a 10-digit Indian mobile (6-9 prefix) or E.164 international number",
            code: "INVALID_PHONE",
          });
        }
      }

      const result = await prisma.$transaction(async (tx) => {
        const passportData = tripRequiresPassport(trip.tripType) ? {
          passportNumber: passportNumber || null,
          passportExpiry: passportExpiry ? new Date(passportExpiry) : null,
          passportDocId: passportDocId ? parseInt(passportDocId, 10) : null,
        } : {};
        const participant = await tx.tripParticipant.create({
          data: {
            tripId: trip.id,
            fullName: String(fullName),
            ...passportData,
            aadhaarLast4: aadhaarLast4 || null,
            aadhaarTokenId: aadhaarTokenId || null,
            parentName: parentName || null,
            parentPhone: normalizedPhone,
            parentEmail: parentEmail || null,
            medicalNotes: medicalNotes || null,
            consentCapturedAt: consentCapturedAt
              ? new Date(consentCapturedAt)
              : null,
          },
        });
        await materializeTripInstalmentsFromPlan({
          db: tx,
          tripId: trip.id,
          participantIds: [participant.id],
          allowMissingPlan: true,
        });
        const invoice = await createDraftInvoiceForParticipant({
          db: tx,
          tenantId: req.travelTenant.id,
          tripId: trip.id,
          participantId: participant.id,
        });
        return { participant, invoice };
      });
      // Preserve the established participant response at the top level. The
      // generated invoice is additive so existing callers reading `id`,
      // `fullName`, etc. do not break.
      res.status(201).json({ ...result.participant, invoice: result.invoice });
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] participant create error:", e.message);
      res.status(500).json({ error: "Failed to create participant" });
    }
  },
);

router.patch(
  "/trips/:id/participants/:pid",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTrip(req);
      const pid = parseInt(req.params.pid, 10);
      if (!Number.isFinite(pid)) {
        return res
          .status(400)
          .json({
            error: "pid must be a number",
            code: "INVALID_PARTICIPANT_ID",
          });
      }
      const existing = await prisma.tripParticipant.findFirst({
        where: { id: pid, tripId: trip.id },
      });
      if (!existing)
        return res
          .status(404)
          .json({
            error: "Participant not found",
            code: "PARTICIPANT_NOT_FOUND",
          });

      const data = {};
      const allowed = [
        "fullName",
        "passportNumber",
        "passportExpiry",
        "passportDocId",
        "aadhaarLast4",
        "aadhaarTokenId",
        "parentName",
        "parentPhone",
        "parentEmail",
        "medicalNotes",
        "consentCapturedAt",
      ].filter((key) => tripRequiresPassport(trip.tripType) || !key.startsWith("passport"));
      for (const k of allowed) {
        if (req.body && Object.prototype.hasOwnProperty.call(req.body, k)) {
          const v = req.body[k];
          if (k === "aadhaarLast4" && v && !/^\d{4}$/.test(String(v))) {
            return res.status(400).json({
              error: "aadhaarLast4 must be exactly 4 digits",
              code: "INVALID_AADHAAR_LAST4",
            });
          }
          if (k === "passportExpiry" || k === "consentCapturedAt") {
            data[k] = v ? new Date(v) : null;
          } else if (k === "passportDocId") {
            data[k] = v ? parseInt(v, 10) : null;
          } else if (k === "parentPhone") {
            if (!v) {
              data[k] = null;
            } else {
              const normalized = toE164(v);
              if (!normalized) {
                return res.status(400).json({
                  error:
                    "parentPhone must be a 10-digit Indian mobile (6-9 prefix) or E.164 international number",
                  code: "INVALID_PHONE",
                });
              }
              data[k] = normalized;
            }
          } else {
            data[k] = v ?? null;
          }
        }
      }
      if (Object.keys(data).length === 0) {
        return res
          .status(400)
          .json({ error: "no updatable fields provided", code: "EMPTY_BODY" });
      }
      const updated = await prisma.tripParticipant.update({
        where: { id: pid },
        data,
      });
      res.json(updated);
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] participant patch error:", e.message);
      res.status(500).json({ error: "Failed to update participant" });
    }
  },
);

// POST /api/travel/trips/:id/participants/:pid/approve
// POST /api/travel/trips/:id/participants/:pid/reject
//
// Operator decision on a registered participant. Additive over the existing
// PATCH route — the dedicated endpoints make audit + workflow integration
// (notifications, downstream payment-plan trigger) cleaner than overloading
// PATCH with an `applicationStatus` toggle in the allowed-fields list.
//
// `reviewNotes` is optional plain text captured at the decision moment;
// used to keep a parent-facing rejection reason or an internal "approved
// pending medical clearance" note. Stripped of nothing on the way out so
// the Participants tab can show it inline next to the status pill.
//
// Re-approving an already-approved row (or re-rejecting a rejected row) is
// tolerated and refreshes reviewedAt + reviewedById — useful when a second
// reviewer signs off.
async function decideApplication(req, res, nextStatus) {
  try {
    const trip = await loadTrip(req);
    const pid = parseInt(req.params.pid, 10);
    if (!Number.isFinite(pid)) {
      return res
        .status(400)
        .json({
          error: "pid must be a number",
          code: "INVALID_PARTICIPANT_ID",
        });
    }
    const existing = await prisma.tripParticipant.findFirst({
      where: { id: pid, tripId: trip.id },
      select: { id: true, applicationStatus: true },
    });
    if (!existing)
      return res
        .status(404)
        .json({
          error: "Participant not found",
          code: "PARTICIPANT_NOT_FOUND",
        });

    const reviewNotes =
      typeof req.body?.reviewNotes === "string"
        ? req.body.reviewNotes.slice(0, 2000)
        : null;
    if (nextStatus === "rejected" && !reviewNotes?.trim()) {
      return res.status(400).json({
        error: "A rejection reason is required",
        code: "REJECTION_REASON_REQUIRED",
      });
    }
    const reviewerId = req.user?.userId ?? null;

    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.tripParticipant.update({
        where: { id: pid },
        data: {
          applicationStatus: nextStatus,
          reviewedAt: new Date(),
          reviewedById: Number.isFinite(reviewerId) ? reviewerId : null,
          reviewNotes,
        },
      });
      if (nextStatus === "approved") {
        await materializeTripInstalmentsFromPlan({
          db: tx,
          tripId: trip.id,
          participantIds: [pid],
          allowMissingPlan: true,
        });
        await createDraftInvoiceForParticipant({
          db: tx,
          tenantId: req.travelTenant.id,
          tripId: trip.id,
          participantId: pid,
        });
      }
      return row;
    });
    res.json(updated);
    if (
      nextStatus === "approved" &&
      existing.applicationStatus !== "approved"
    ) {
      sendApprovalPaymentPortalEmail({
        tenantId: req.travelTenant.id,
        trip,
        participant: updated,
      });
    }
  } catch (e) {
    if (e.status)
      return res.status(e.status).json({ error: e.message, code: e.code });
    console.error("[travel-trips] participant decide error:", e.message);
    res.status(500).json({ error: "Failed to update application status" });
  }
}

router.post(
  "/trips/:id/participants/:pid/approve",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  (req, res) => decideApplication(req, res, "approved"),
);

router.post(
  "/trips/:id/participants/:pid/reject",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  (req, res) => decideApplication(req, res, "rejected"),
);

router.delete(
  "/trips/:id/participants/:pid",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTrip(req);
      const pid = parseInt(req.params.pid, 10);
      if (!Number.isFinite(pid)) {
        return res
          .status(400)
          .json({
            error: "pid must be a number",
            code: "INVALID_PARTICIPANT_ID",
          });
      }
      const existing = await prisma.tripParticipant.findFirst({
        where: { id: pid, tripId: trip.id },
      });
      if (!existing)
        return res
          .status(404)
          .json({
            error: "Participant not found",
            code: "PARTICIPANT_NOT_FOUND",
          });
      await prisma.tripParticipant.delete({ where: { id: pid } });
      res.json({ deleted: true, id: pid });
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] participant delete error:", e.message);
      res.status(500).json({ error: "Failed to delete participant" });
    }
  },
);

// GET /trips/:id/registrations
router.get(
  "/trips/:id/registrations",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTrip(req);
      const where = { tripId: trip.id, tenantId: req.travelTenant.id };
      const status =
        typeof req.query.status === "string" ? req.query.status : null;
      const VALID_STATUSES = [
        "DRAFT",
        "OTP_VERIFIED",
        "APPROVED",
        "REJECTED",
        "CONVERTED",
      ];
      if (status) {
        // Allow comma-separated multi-select: ?status=DRAFT,OTP_VERIFIED
        const list = status
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        for (const s of list) {
          if (!VALID_STATUSES.includes(s)) {
            return res.status(400).json({
              error: `status must be one of ${VALID_STATUSES.join(", ")}`,
              code: "INVALID_STATUS",
            });
          }
        }
        where.status = list.length === 1 ? list[0] : { in: list };
      }
      const registrations = await prisma.pendingTripRegistration.findMany({
        where,
        orderBy: { createdAt: "desc" },
        // Slim shape — omit the draftToken (server-side secret) and
        // draftTokenExpiresAt (server-side continuation signal). Operators don't
        // need either; the CRM acts on the draft id directly.
        select: {
          id: true,
          tenantId: true,
          tripId: true,
          landingPageId: true,
          studentName: true,
          studentDob: true,
          studentSchool: true,
          studentClass: true,
          studentGender: true,
          parentName: true,
          parentEmail: true,
          parentPhone: true,
          parentRelation: true,
          passportNumber: true,
          passportExpiry: true,
          passportNationality: true,
          passportPlaceOfIssue: true,
          extrasJson: true,
          status: true,
          otpVerified: true,
          otpVerifiedAt: true,
          otpPhone: true,
          convertedToParticipantId: true,
          approvedAt: true,
          approvedById: true,
          rejectedAt: true,
          rejectedById: true,
          reviewNotes: true,
          audience: true,
          subBrand: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      res.json(registrations);
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error(
        "[travel-trips] list pending-registrations error:",
        e.message,
      );
      res.status(500).json({ error: "Failed to list pending registrations" });
    }
  },
);

// GET /trips/:id/registrations/:rid/documents/:docType/view-url
// Mints a short-lived (5-min) signed URL for a passport, Aadhaar scan or
// parent consent letter uploaded during registration and stored in
// PendingTripRegistration.
// All authenticated travel users (including USER/agent role) can view documents —
// document access is controlled by trip tenancy, not by role.
// Returns { url } — the signed URL is valid for DEFAULT_VIEW_TTL_SEC seconds.
router.get(
  "/trips/:id/registrations/:rid/documents/:docType/view-url",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  verifyRole(["ADMIN", "MANAGER", "USER"]),
  async (req, res) => {
    try {
      const { trip, draft } = await loadPendingRegistration(req);
      const { docType } = req.params;
      if (
        ![
          "passport",
          "aadhaar",
          "parentConsent",
          "medicalConsent",
          "consentLetter",
        ].includes(docType)
      ) {
        return res
          .status(400)
          .json({
            error: "Invalid registration document type",
            code: "INVALID_DOC_TYPE",
          });
      }
      if (docType === "passport" && !tripRequiresPassport(trip.tripType)) {
        return res.status(404).json({ error: "This trip does not require passport documents", code: "PASSPORT_NOT_REQUIRED" });
      }
      let extras = {};
      if (draft.extrasJson) {
        try {
          extras = JSON.parse(draft.extrasJson) || {};
        } catch {
          extras = {};
        }
      }
      const descriptor = extras?.documents?.[docType];
      if (!descriptor || !descriptor.url) {
        return res.status(404).json({
          error: `No ${docType} document uploaded for this registration`,
          code: "DOC_NOT_FOUND",
        });
      }
      // Map stored descriptor shape { storage, url, key } → visaDocStore item shape
      const item = {
        attachmentUrl: descriptor.url,
        attachmentKey: descriptor.key,
        attachmentStorage: descriptor.storage,
      };
      const url = await visaDocStore.resolveViewUrl(item);
      if (!url) {
        return res
          .status(500)
          .json({ error: "Could not generate a view URL for this document" });
      }
      res.json({
        url,
        docType,
        expiresInSeconds: visaDocStore.DEFAULT_VIEW_TTL_SEC,
      });
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error(
        "[travel-trips] registration doc view-url error:",
        e.message,
      );
      res.status(500).json({ error: "Failed to generate document URL" });
    }
  },
);

async function loadPendingRegistration(req) {
  const trip = await loadTrip(req);
  const rid = parseInt(req.params.rid, 10);
  if (!Number.isFinite(rid)) {
    const err = new Error("rid must be a number");
    err.status = 400;
    err.code = "INVALID_REGISTRATION_ID";
    throw err;
  }
  const draft = await prisma.pendingTripRegistration.findFirst({
    where: { id: rid, tripId: trip.id, tenantId: req.travelTenant.id },
  });
  if (!draft) {
    const err = new Error("Pending registration not found");
    err.status = 404;
    err.code = "REGISTRATION_NOT_FOUND";
    throw err;
  }
  return { trip, draft };
}

router.post(
  "/trips/:id/registrations/:rid/approve",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const { trip, draft } = await loadPendingRegistration(req);
      // Operators can approve any draft that is not already final.
      // The original OTP_VERIFIED gate was relaxed because production
      // tenants often collect consent outside the original OTP flow
      // (in-person / phone), and blocking approval there left drafts
      // permanently stuck. CONVERTED and REJECTED remain terminal.
      if (draft.status === "CONVERTED" || draft.status === "REJECTED") {
        return res.status(409).json({
          error: `cannot approve a draft in status=${draft.status}; it is already final`,
          code: "INVALID_STATE",
          currentStatus: draft.status,
        });
      }
      const reviewNotes =
        typeof req.body?.reviewNotes === "string"
          ? req.body.reviewNotes.slice(0, 2000)
          : null;
      const reviewerId = req.user?.userId ?? null;
      const reviewerIdSafe = Number.isFinite(reviewerId) ? reviewerId : null;

      // Extract uploaded document descriptors from the draft so we can
      // carry them into the TripParticipant and trigger OCR after conversion.
      let draftExtras = {};
      if (draft.extrasJson) {
        try {
          draftExtras = JSON.parse(draft.extrasJson) || {};
        } catch {
          draftExtras = {};
        }
      }
      const draftDocs =
        draftExtras.documents && typeof draftExtras.documents === "object"
          ? draftExtras.documents
          : {};
      const requiresPassport = tripRequiresPassport(trip.tripType);

      // Atomic conversion. One transaction so we never end up with a
      // half-converted draft (participant created but draft not
      // pointed at it, or vice versa). Approve writes
      // applicationStatus="approved" directly so the operator doesn't
      // have to re-approve in the Participants tab.
      const { participant, updatedDraft } = await prisma.$transaction(
        async (tx) => {
          const createdParticipant = await tx.tripParticipant.create({
            data: {
              tripId: trip.id,
              fullName: draft.studentName,
              parentName: draft.parentName,
              parentEmail: draft.parentEmail,
              parentPhone: draft.parentPhone,
              ...(requiresPassport ? {
                passportNumber: draft.passportNumber,
                passportExpiry: draft.passportExpiry,
              } : {}),
              consentCapturedAt: draft.otpVerifiedAt,
              applicationStatus: "approved",
              reviewedAt: new Date(),
              reviewedById: reviewerIdSafe,
              reviewNotes,
              // NOTE: aadhaarDocKey / aadhaarDocStorage are intentionally omitted
              // here until `prisma generate` + `prisma db push` are run after the
              // schema change. The aadhaar scan descriptor remains accessible via
              // PendingTripRegistration.extrasJson.documents.aadhaar (draft is kept
              // and linked via convertedToParticipantId). Add them back once the
              // columns exist in the live DB.
            },
          });

          const draftUpdate = await tx.pendingTripRegistration.update({
            where: { id: draft.id },
            data: {
              status: "CONVERTED",
              convertedToParticipantId: createdParticipant.id,
              approvedAt: new Date(),
              approvedById: reviewerIdSafe,
              reviewNotes: reviewNotes ?? draft.reviewNotes,
            },
          });

          await materializeTripInstalmentsFromPlan({
            db: tx,
            tripId: trip.id,
            participantIds: [createdParticipant.id],
            allowMissingPlan: true,
          });

          await createDraftInvoiceForParticipant({
            db: tx,
            tenantId: req.travelTenant.id,
            tripId: trip.id,
            participantId: createdParticipant.id,
          });

          return { participant: createdParticipant, updatedDraft: draftUpdate };
        },
      );
      res.json({ approved: true, participant, registration: updatedDraft });
      require("../lib/eventBus").emitEvent("registration.approved", {
        parentEmail: participant.parentEmail, parentName: participant.parentName, subBrand: draft.subBrand,
        parentPhone: participant.parentPhone, studentName: participant.fullName,
        registrationId: updatedDraft.id, registrationStatus: updatedDraft.status,
        contactId: trip.schoolContactId, trip: {
          name: trip.name, code: trip.tripCode, tripCode: trip.tripCode,
          destination: trip.destination, startDate: trip.departDate, endDate: trip.returnDate,
          status: trip.status,
        }, tripId: trip.id,
      }, req.travelTenant.id, req.io).catch(() => {});
      sendApprovalPaymentPortalEmail({
        tenantId: req.travelTenant.id,
        trip,
        participant,
      });

      // Fire-and-forget passport OCR so the participant surfaces in
      // PassportVerificationQueue without blocking the conversion response.
      // Failures are logged and silently swallowed — the operator can always
      // trigger a re-upload via the verification queue's "Clear (re-upload)" action.
      if (requiresPassport && draftDocs.passport?.key) {
        setImmediate(async () => {
          try {
            const passportDescriptor = draftDocs.passport;
            const buffer = await visaDocStore.readDocBuffer(passportDescriptor);
            const extMap = {
              jpg: "image/jpeg",
              jpeg: "image/jpeg",
              png: "image/png",
              pdf: "application/pdf",
            };
            const ext = (passportDescriptor.key || "")
              .split(".")
              .pop()
              .toLowerCase();
            const mimeType = extMap[ext] || "image/jpeg";
            // Use travelTenant.id because this route's tenant guard is the
            // authoritative tenant scope for the OCR handoff.
            const tenantId = req.travelTenant?.id;
            let envelope;
            if (buffer) {
              try {
                envelope = await passportOcrClient.extractPassport({
                  tenantId,
                  fileBuffer: buffer,
                  mimeType,
                });
              } catch (_ocrErr) {
                // OCR disabled or failed — still queue the participant for manual operator review.
                envelope = {
                  extraction: {
                    passportNumber: null,
                    surname: null,
                    givenNames: null,
                    dateOfBirth: null,
                    sex: null,
                    nationality: null,
                    dateOfExpiry: null,
                    mrz: null,
                  },
                  confidence: 0,
                  provider: "manual",
                  mrzFound: false,
                  note: "Automatic extraction unavailable — please verify passport fields manually.",
                };
              }
            } else {
              // File not readable (moved/deleted) — queue with empty envelope so operator is notified.
              envelope = {
                extraction: {
                  passportNumber: null,
                  surname: null,
                  givenNames: null,
                  dateOfBirth: null,
                  sex: null,
                  nationality: null,
                  dateOfExpiry: null,
                  mrz: null,
                },
                confidence: 0,
                provider: "manual",
                mrzFound: false,
                note: "Document file not readable — ask participant to re-upload.",
              };
            }
            await prisma.tripParticipant.update({
              where: { id: participant.id },
              data: {
                passportExtractionJson: JSON.stringify({
                  ...envelope,
                  extractedAt: new Date().toISOString(),
                }),
                passportExtractedAt: new Date(),
              },
            });
          } catch (e) {
            console.error(
              "[travel-trips] post-conversion passport queue error:",
              e.message,
            );
          }
        });
      }
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error(
        "[travel-trips] approve pending-registration error:",
        e.message,
      );
      res.status(500).json({ error: "Failed to approve registration" });
    }
  },
);

router.post(
  "/trips/:id/registrations/:rid/reject",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const { draft } = await loadPendingRegistration(req);
      if (draft.status === "CONVERTED") {
        return res.status(409).json({
          error:
            "cannot reject a draft that was already converted to a participant",
          code: "INVALID_STATE",
          currentStatus: draft.status,
        });
      }
      const reviewNotes =
        typeof req.body?.reviewNotes === "string"
          ? req.body.reviewNotes.slice(0, 2000)
          : null;
      if (!reviewNotes?.trim()) {
        return res.status(400).json({
          error: "A rejection reason is required",
          code: "REJECTION_REASON_REQUIRED",
        });
      }
      const reviewerId = req.user?.userId ?? null;
      const reviewerIdSafe = Number.isFinite(reviewerId) ? reviewerId : null;
      const updated = await prisma.pendingTripRegistration.update({
        where: { id: draft.id },
        data: {
          status: "REJECTED",
          rejectedAt: new Date(),
          rejectedById: reviewerIdSafe,
          reviewNotes,
        },
      });
      res.json({ rejected: true, registration: updated });
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error(
        "[travel-trips] reject pending-registration error:",
        e.message,
      );
      res.status(500).json({ error: "Failed to reject registration" });
    }
  },
);

// ─── DigiLocker Aadhaar verification (stub-mode) ─────────────────────
//
// PRD §4.5 + §4.7. Currently uses the stub client in
// services/digilockerClient.js — real OAuth flow lands when the
// Travel Stall partner-registration creds (Q3) drop. Swap point is
// that single file; routes + DB shape stay identical.
//
// /initiate creates an OAuth-state-tracking row + returns the URL the
// browser would redirect to. /callback verifies the state, exchanges
// the (state, code) pair for an Aadhaar last-4 + opaque token, and
// writes those onto the TripParticipant. The token NEVER appears in
// any HTTP response — only persisted server-side (matches the existing
// `aadhaarTokenId` convention for opaque PII tokens).

async function loadTripAndParticipant(req) {
  const tripId = parseInt(req.params.tripId, 10);
  const participantId = parseInt(req.params.participantId, 10);
  if (!Number.isFinite(tripId)) {
    const err = new Error("tripId must be a number");
    err.status = 400;
    err.code = "INVALID_ID";
    throw err;
  }
  if (!Number.isFinite(participantId)) {
    const err = new Error("participantId must be a number");
    err.status = 400;
    err.code = "INVALID_PARTICIPANT_ID";
    throw err;
  }
  const trip = await prisma.tmcTrip.findFirst({
    where: { id: tripId, tenantId: req.travelTenant.id },
    select: { id: true },
  });
  if (!trip) {
    const err = new Error("Trip not found");
    err.status = 404;
    err.code = "NOT_FOUND";
    throw err;
  }
  const participant = await prisma.tripParticipant.findFirst({
    where: { id: participantId, tripId: trip.id },
    select: { id: true, tripId: true },
  });
  if (!participant) {
    const err = new Error("Participant not found");
    err.status = 404;
    err.code = "PARTICIPANT_NOT_FOUND";
    throw err;
  }
  return { trip, participant };
}

// POST /api/travel/trips/:tripId/participants/:participantId/digilocker/initiate
router.post(
  "/trips/:tripId/participants/:participantId/digilocker/initiate",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const { participant } = await loadTripAndParticipant(req);
      const { redirectUri } = req.body || {};
      if (!redirectUri || typeof redirectUri !== "string") {
        return res
          .status(400)
          .json({ error: "redirectUri required", code: "MISSING_FIELDS" });
      }
      const { state, oauthUrl } = await digilockerClient.initiateSession({
        participantId: participant.id,
        redirectUri,
      });
      const session = await prisma.digilockerSession.create({
        data: {
          tenantId: req.travelTenant.id,
          participantId: participant.id,
          state,
          status: "initiated",
          redirectUri,
        },
        select: { id: true, state: true },
      });
      res
        .status(200)
        .json({ state: session.state, oauthUrl, sessionId: session.id });
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] digilocker initiate error:", e.message);
      res.status(500).json({ error: "Failed to initiate DigiLocker session" });
    }
  },
);

// POST /api/travel/trips/:tripId/participants/:participantId/digilocker/callback
router.post(
  "/trips/:tripId/participants/:participantId/digilocker/callback",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const { participant } = await loadTripAndParticipant(req);
      const { state, code } = req.body || {};
      if (!state || typeof state !== "string") {
        return res
          .status(400)
          .json({ error: "state required", code: "MISSING_FIELDS" });
      }
      // Scope by tenant + participant so a state leaked from one tenant
      // can't be used to write Aadhaar onto another tenant's participant.
      const session = await prisma.digilockerSession.findFirst({
        where: {
          state,
          tenantId: req.travelTenant.id,
          participantId: participant.id,
        },
      });
      if (!session) {
        return res
          .status(404)
          .json({
            error: "DigiLocker session not found",
            code: "SESSION_NOT_FOUND",
          });
      }
      if (session.status === "verified") {
        // Replay protection — the state has already been consumed.
        return res
          .status(409)
          .json({
            error: "DigiLocker session already verified",
            code: "INVALID_STATE",
          });
      }
      if (session.status === "expired" || session.status === "failed") {
        return res
          .status(410)
          .json({
            error: `DigiLocker session ${session.status}`,
            code: "SESSION_GONE",
          });
      }
      const { aadhaarLast4, aadhaarTokenId } =
        await digilockerClient.exchangeCallback({ state, code });

      await prisma.$transaction([
        prisma.digilockerSession.update({
          where: { id: session.id },
          data: {
            status: "verified",
            verifiedAt: new Date(),
            resultLast4: aadhaarLast4,
            resultTokenId: aadhaarTokenId,
          },
        }),
        prisma.tripParticipant.update({
          where: { id: participant.id },
          data: { aadhaarLast4, aadhaarTokenId },
        }),
      ]);

      // NOTE: never leak resultTokenId / aadhaarTokenId in the response —
      // token stays server-side per the route header convention.
      res.status(200).json({ verified: true, aadhaarLast4 });
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] digilocker callback error:", e.message);
      res
        .status(500)
        .json({ error: "Failed to complete DigiLocker verification" });
    }
  },
);

// ─── Document requirements ────────────────────────────────────────────

function normalizeDocumentRequirementName(value) {
  return String(value || "").trim().toLowerCase();
}

async function getTripDocumentRequirementIndex(tripId) {
  return prisma.tripDocumentRequirement.findMany({
    // The trip was resolved by loadTrip() with the tenant scope before this lookup.
    // eslint-disable-next-line gbscrm/tenant-scope-finder-heuristic
    where: { tripId },
    select: { id: true, docType: true, captureMode: true },
  });
}

router.get(
  "/trips/:id/documents",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTrip(req);
      // Document requirements are trip-scoped and this parent trip was loaded with tenant scope.
      const rows = await prisma.tripDocumentRequirement.findMany({
        // eslint-disable-next-line gbscrm/tenant-scope-finder-heuristic
        where: { tripId: trip.id },
        orderBy: { id: "asc" },
      });
      const bundledTerms = await loadBundledTmcConsentTerms(trip.tripType);
      const consentTermsSaved = String(trip.consentTerms || "").trim();
      const consentTermsTemplate = consentTermsSaved || bundledTerms;
      res.json({
        documents: rows.map(projectTripDocumentRequirement),
        consentTermsTemplate,
        consentTermsSaved,
      });
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] docs list error:", e.message);
      res.status(500).json({ error: "Failed to list documents" });
    }
  },
);

router.post(
  "/trips/:id/documents",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTrip(req);
      const { docType, acceptedFileTypes, required, captureMode, consentTerms } = req.body || {};
      const normalizedDocType = String(docType || "").trim();
      if (!normalizedDocType) {
        return res
          .status(400)
          .json({ error: "docType required", code: "MISSING_FIELDS" });
      }
      const existingRequirements = await getTripDocumentRequirementIndex(trip.id);
      const normalizedName = normalizeDocumentRequirementName(normalizedDocType);
      if (existingRequirements.some((requirement) => normalizeDocumentRequirementName(requirement.docType) === normalizedName)) {
        return res.status(409).json({
          error: "A document requirement with this name already exists",
          code: "DUPLICATE_DOCUMENT_NAME",
        });
      }
      if (normalizeCaptureMode(captureMode) === "digital_consent"
        && existingRequirements.some((requirement) => normalizeCaptureMode(requirement.captureMode) === "digital_consent")) {
        return res.status(409).json({
          error: "A digital consent form is already configured for this trip",
          code: "CONSENT_FORM_ALREADY_EXISTS",
        });
      }
      const created = await prisma.tripDocumentRequirement.create({
        data: {
          tripId: trip.id,
          docType: normalizedDocType,
          acceptedFileTypes: JSON.stringify(normalizeAcceptedFileTypes(acceptedFileTypes)),
          required: required !== false,
          captureMode: normalizeCaptureMode(captureMode),
          consentTerms: normalizeCaptureMode(captureMode) === "digital_consent"
            ? sanitizeText(String(consentTerms || "").trim()).slice(0, 30000) || null
            : null,
        },
      });
      res.status(201).json(projectTripDocumentRequirement(created));
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] doc create error:", e.message);
      res.status(500).json({ error: "Failed to create document requirement" });
    }
  },
);

router.patch(
  "/trips/:id/documents/:docId",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTrip(req);
      const docId = parseInt(req.params.docId, 10);
      if (!Number.isFinite(docId)) {
        return res.status(400).json({ error: "docId must be a number", code: "INVALID_DOC_ID" });
      }
      const existing = await prisma.tripDocumentRequirement.findFirst({
        where: { id: docId, tripId: trip.id },
      });
      if (!existing) {
        return res.status(404).json({ error: "Document requirement not found", code: "DOC_NOT_FOUND" });
      }
      const body = req.body || {};
      const data = {};
      if (Object.prototype.hasOwnProperty.call(body, "docType")) {
        const docType = String(body.docType || "").trim();
        if (!docType) return res.status(400).json({ error: "docType required", code: "MISSING_FIELDS" });
        data.docType = docType;
      }
      const nextDocType = data.docType ?? existing.docType;
      const nextCaptureMode = normalizeCaptureMode(body.captureMode ?? existing.captureMode);
      if (Object.prototype.hasOwnProperty.call(body, "docType") || nextCaptureMode === "digital_consent") {
        const existingRequirements = await getTripDocumentRequirementIndex(trip.id);
        const normalizedName = normalizeDocumentRequirementName(nextDocType);
        if (existingRequirements.some((requirement) => (
          requirement.id !== existing.id
          && normalizeDocumentRequirementName(requirement.docType) === normalizedName
        ))) {
          return res.status(409).json({
            error: "A document requirement with this name already exists",
            code: "DUPLICATE_DOCUMENT_NAME",
          });
        }
        if (nextCaptureMode === "digital_consent" && existingRequirements.some((requirement) => (
          requirement.id !== existing.id
          && normalizeCaptureMode(requirement.captureMode) === "digital_consent"
        ))) {
          return res.status(409).json({
            error: "A digital consent form is already configured for this trip",
            code: "CONSENT_FORM_ALREADY_EXISTS",
          });
        }
      }
      if (Object.prototype.hasOwnProperty.call(body, "acceptedFileTypes")) {
        data.acceptedFileTypes = JSON.stringify(normalizeAcceptedFileTypes(body.acceptedFileTypes));
      }
      if (Object.prototype.hasOwnProperty.call(body, "required")) data.required = body.required !== false;
      if (Object.prototype.hasOwnProperty.call(body, "captureMode")) {
        data.captureMode = normalizeCaptureMode(body.captureMode);
      }
      if (Object.prototype.hasOwnProperty.call(body, "consentTerms")) {
        data.consentTerms = normalizeCaptureMode(body.captureMode ?? existing.captureMode) === "digital_consent"
          ? sanitizeText(String(body.consentTerms || "").trim()).slice(0, 30000) || null
          : null;
      }
      if (!Object.keys(data).length) return res.status(400).json({ error: "No changes supplied", code: "MISSING_FIELDS" });
      const updated = await prisma.tripDocumentRequirement.update({ where: { id: docId }, data });
      res.json(projectTripDocumentRequirement(updated));
    } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] doc update error:", e.message);
      res.status(500).json({ error: "Failed to update document requirement" });
    }
  },
);

router.delete(
  "/trips/:id/documents/:docId",
  verifyToken,
  requireTravelTenant,
  requireTmcAccess,
  async (req, res) => {
    try {
      const trip = await loadTrip(req);
      const docId = parseInt(req.params.docId, 10);
      if (!Number.isFinite(docId)) {
        return res
          .status(400)
          .json({ error: "docId must be a number", code: "INVALID_DOC_ID" });
      }
      const existing = await prisma.tripDocumentRequirement.findFirst({
        where: { id: docId, tripId: trip.id },
      });
      if (!existing)
        return res
          .status(404)
          .json({ error: "Document req not found", code: "DOC_NOT_FOUND" });
      await prisma.tripDocumentRequirement.delete({ where: { id: docId } });
      res.json({ deleted: true, id: docId });
    } catch (e) {
      if (e.status)
        return res.status(e.status).json({ error: e.message, code: e.code });
      console.error("[travel-trips] doc delete error:", e.message);
      res.status(500).json({ error: "Failed to delete document requirement" });
    }
  },
);

module.exports = router;
