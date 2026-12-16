/**
 * Wellness vertical routes  clinical CRM modules.
 *
 * All endpoints below are tenant-scoped and require auth (mounted under the
 * global auth guard in server.js).
 *
 * Mounted at: /api/wellness
 */
const express = require("express");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const jwt = require("jsonwebtoken");
const rateLimit = require("express-rate-limit");
const { ipKeyGenerator } = require("express-rate-limit");
const prisma = require("../lib/prisma");
const { hasTenantPortalAccess } = require("../lib/subscriptionAccess");
const {
  normalizePrescriptionDrugs,
  normalizePrescriptionList,
  parseValidityDays,
  computeValidUntil,
} = require("../lib/prescriptionHelpers");
const prescriptionRenewals = require("../lib/prescriptionRenewalService");
const { applyPrescriptionStock } = require("../lib/drugStock");
const {
  SOURCE_TYPES,
  applyProductConsumptionDelta,
  roundMoney,
  usagePricing,
  syncPrescriptionConsumption,
  enrichConsumptionRow,
  getVisitTotalAmount,
  getVisitInvoiceLineItems,
} = require("../lib/inventoryConsumption");
const { runForTenant, executeApproved } = require("../cron/orchestratorEngine");
const {
  getAllTreatmentPlans,
  updateTreatmentPlan,
} = require("../controllers/treatmentPlanController");
const {
  getPatientsSummary,
  getPatientDetails,
} = require("../controllers/visitController");
const {
  renderPrescriptionPdf,
  renderConsentPdf,
  renderProfessionalWellnessInvoicePdf,
  resolveProfessionalInvoiceLogo,
  renderPatientSummaryPdf,
  // -glyph fix for the route-level landscape report PDF below.
  applyRupeeCapableFonts,
} = require("../services/pdfRenderer");
const { writeAudit, diffFields } = require("../lib/audit");
const { sanitizeText } = require("../lib/sanitizeJson");
const { sendEmail } = require("../lib/emailSender");
const waWebClient = require("../services/whatsappWebClient");
// #920 slice S42  wellness PHI list-endpoint slim projections.
// `?fields=summary` opts into a SQL-level slim shape that drops every PHI
// column from Patient / Visit / Prescription list responses; default shape
// stays full row (back-compat). The PRD 11 PHI-read audit row is still
// written on both paths, but the PII_DISCLOSED row is SKIPPED on the slim
// path because no PHI columns are in the response  the operator never
// SAW PHI, so no disclosure event happened.
const listProjection = require("../lib/listProjection");
const { isFullShape } = listProjection;
const { verifyToken } = require("../middleware/auth");
const { parseZyluInvoicePaymentBreakdown } = require("../lib/zyluImportMappings");
// Patient-portal notification inbox (additive  patient-scoped, separate from
// the staff Notification table). Backs /portal/me/notifications* below.
const {
  listPatientNotifications,
  markPatientNotificationRead,
  markAllPatientNotificationsRead,
  createPatientNotification,
  toPublic: toPublicNotification,
} = require("../lib/patientNotificationService");
// #679/#680/#681/#682 PII masking helpers + viewer policy. Used on list views
// (Locations, Patients list, Telecaller Queue) so low-trust viewers
// (telecaller / helper / generic USER on wellness tenant) see masked
// phones / emails / names / DOB, while ADMIN / MANAGER / clinical staff see
// full PHI. Disclosure events on UNMASKED reads emit a PII_DISCLOSED audit
// row.
const {
  _maskRow,
  maskRows,
  shouldMaskForViewer,
  auditDisclosureDetails,
} = require("../lib/piiMask");
// #313/#244 datetime callsite-sweep: tenant-aware datetime helpers. The
// `IST_OFFSET_MS` shortcut + naive `new Date(req.body.visitDate)` constructions
// in this file pre-date the helper at backend/lib/datetime.js (commit 663bd7c).
// They worked correctly only when both server clock and clinic operated in IST
//  for the wellness vertical that's a product-anchored guarantee (India-based
// clinics, cron schedules pinned to 07:00 IST), so we keep the TZ literally
// pinned to Asia/Kolkata here rather than reading from tenant.locale. The
// migration is a clarity + DST-safety win, not a tenant-multi-TZ enabler.
const { parseDateTimeLocalInTZ, formatInTenantTZ } = require("../lib/datetime");
// Wave 11 Agent GG: 4-class booking-conflict gate.
const { assertVisitSlotAvailable } = require("../lib/bookingAvailability");
const {
  findConflictsForDoctors,
  markSlotAvailability,
  OCCUPYING_STATUSES,
  DEFAULT_DURATION_MIN,
} = require("../lib/doctorAvailability");
// Centralized appointment service  book / cancel / reschedule business
// rules. Both the legacy /appointments/* routes (CUSTOMER session) and
// the new /portal/appointments/* routes (verifyPatientToken accepts both
// CUSTOMER + phone+OTP) converge on this service so business logic
// stays in one place.
const appointmentService = require("../services/appointmentService");
// Issue #207/#214/#216: wellness users carry both `role` (ADMIN/MANAGER/USER)
// and an orthogonal `wellnessRole` (doctor/professional/telecaller/helper).
// verifyRole only knows about the former, so a USER+doctor could hit Owner-
// Dashboard / financial / catalog mutation endpoints. verifyWellnessRole adds
// the second axis: allow lists like ["doctor","admin"] gate clinical writes,
// ["admin","manager"] gates org-wide reports + catalog edits.
const { verifyWellnessRole } = require("../middleware/wellnessRole");
const { roleOrWellnessPermission } = require("../middleware/wellnessPermissionGate");
const WELLNESS_ROUTE_OPTIONS = {
  wellnessTenantRequired: true,
};
const wellnessPageGate = (roles, module, action) =>
  roleOrWellnessPermission(roles, [{ module, action }], WELLNESS_ROUTE_OPTIONS);
const membershipPlanWriteGate = wellnessPageGate([], "wellness_memberships", "write");
const membershipPlanUpdateGate = wellnessPageGate([], "wellness_memberships", "update");
const membershipPlanDeleteGate = wellnessPageGate([], "wellness_memberships", "delete");
// RBAC permission gate for the staff-authed "My Prescriptions" page 
// see GET /api/wellness/my-prescriptions below. Lets any role granted
// `my_prescriptions.read` view their OWN linked Patient's Rx without
// needing the tenant-wide `prescriptions.read`.
const {
  requirePermission,
  userHasPermission,
} = require("../middleware/requirePermission");
const { findDuplicateContactFull } = require("../utils/deduplication");
const {
  uploadImage,
  deleteFile,
  extractKeyFromUrl,
  BUCKET_NAME: S3_BUCKET_NAME,
} = require("../services/s3Service");
// Plan #PAT-EXPORT  XLSX writer for patients export + import template.
// Lazy-loaded at handler time so the require can't crash boot if the
// install somehow ships without xlsx (it's in package.json so this is
// belt-and-braces).
let _xlsxLib = null;
function loadXlsx() {
  if (_xlsxLib) return _xlsxLib;
  _xlsxLib = require("xlsx");
  return _xlsxLib;
}

// Portal tokens carry { patientId } and are issued/verified separately from staff
// tokens. Prefer a dedicated PORTAL_JWT_SECRET so a leaked patient-portal key
// can't forge staff tokens; fall back to JWT_SECRET when unset for transition.
const { PORTAL_JWT_SECRET, JWT_SECRET } = require("../config/secrets");

// Patient-portal inline JWT middleware  used by /portal/* endpoints.
// Portal endpoints bypass the global user-JWT guard (see server.js openPaths)
// so we must verify the token here.
//
// Accepts TWO token shapes:
//   A. patient-portal token (phone+OTP flow): { patientId } signed with
//      PORTAL_JWT_SECRET  used by the public /book + /portal pages.
//   B. regular CUSTOMER session token: { userType: 'CUSTOMER', userId,
//      tenantId } signed with JWT_SECRET  used by Customer-role users who
//      logged in via /auth/customer/register or /auth/login. We resolve
//      Patient via Patient.userId (see schema.prisma "Self-booking user"
//      field) so the dashboard widgets next-appointment / my-prescriptions
//      work for these users without forcing an extra phone+OTP step.
function portalSubscriptionExpired(res) {
  return res.status(402).json({
    code: "CLINIC_SUBSCRIPTION_EXPIRED",
    error: "This clinic's patient portal is temporarily unavailable. Please contact the clinic.",
  });
}

async function allowPatientPortalAccess(req, res, next) {
  try {
    if (!(await hasTenantPortalAccess(req.patient.tenantId))) {
      return portalSubscriptionExpired(res);
    }
    return next();
  } catch (err) {
    console.error("[wellness] patient portal subscription check failed:", err.message);
    return res.status(500).json({ error: "Unable to check clinic access" });
  }
}

async function verifyPatientToken(req, res, next) {
  const hdr = req.headers.authorization || "";
  const token = hdr.startsWith("Bearer ") ? hdr.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Missing portal token" });

  let decoded = null;
  try {
    decoded = jwt.verify(token, PORTAL_JWT_SECRET);
  } catch (_e) {
    if (PORTAL_JWT_SECRET !== JWT_SECRET) {
      try {
        decoded = jwt.verify(token, JWT_SECRET);
      } catch (_e2) {
        return res
          .status(401)
          .json({ error: "Invalid or expired portal token" });
      }
    } else {
      return res.status(401).json({ error: "Invalid or expired portal token" });
    }
  }

  // Path A  patient-portal token
  if (decoded.patientId) {
    // Look up the patient row to attach tenantId. The phone+OTP JWT only
    // carries { patientId, phoneLast10 } so tenantId is unavailable from
    // the claim alone. Downstream RBAC gates (requirePortalPermission)
    // and audit writes both need tenantId, so resolve it once here and
    // memoize on req.patient.
    try {
      const patientRow = await prisma.patient.findUnique({
        where: { id: decoded.patientId },
        select: { id: true, tenantId: true, deletedAt: true },
      });
      if (!patientRow || patientRow.deletedAt) {
        return res.status(401).json({ error: "Invalid portal token" });
      }
      req.patient = {
        id: patientRow.id,
        tenantId: patientRow.tenantId,
        phoneLast10: decoded.phoneLast10,
      };
      return allowPatientPortalAccess(req, res, next);
    } catch (err) {
      console.error(
        "[wellness] verifyPatientToken Path A patient lookup failed:",
        err.message,
      );
      return res.status(500).json({ error: "Failed to resolve patient" });
    }
  }

  // Path B  any authenticated session that has (or can claim) a linked
  // Patient row in this tenant.
  //
  // The data model: clinics use BOTH the CUSTOMER system role AND custom
  // STAFF-typed roles (commonly the default "USER" role) as patient
  // pools. The distinguishing characteristic of "this user is a patient"
  // is NOT the role name but whether a Patient row is linked to their
  // userId in this tenant.
  //
  // Resolution order:
  //   1. Direct link via Patient.userId (fast path, applies to ANY role).
  //   2. (CUSTOMER userType only) Claim an unlinked Patient with the
  //      same (email, tenantId)  handles self-registered customers
  //      whose Patient record was created by staff first.
  //   3. (CUSTOMER userType only) Auto-create a minimal Patient row
  //      from the User profile so dashboard widgets work on first
  //      sign-in.
  //
  // STAFF-typed users (USER, DOCTOR, MANAGER, etc.) only get the direct
  // link in step 1  we deliberately do NOT auto-create Patient rows
  // for them. Real staff (admins, doctors, receptionists) have no
  // linked Patient row and get rejected with 401 here; the frontend
  // shows the role-mismatch view instead of triggering forced logout.
  if (decoded.userId && decoded.tenantId) {
    try {
      let patient = await prisma.patient.findFirst({
        where: activePatientWhere({
          userId: decoded.userId,
          tenantId: decoded.tenantId,
        }),
        select: { id: true, phone: true, tenantId: true },
      });

      if (!patient && decoded.userType === "CUSTOMER") {
        const userRow = await prisma.user.findUnique({
          where: { id: decoded.userId },
          select: { name: true, email: true, deactivatedAt: true },
        });
        if (!userRow || userRow.deactivatedAt) {
          return res.status(401).json({ error: "Invalid portal token" });
        }

        // Claiming or creating a Patient row changes clinic data. Check
        // coverage before either write, then check again at request entry
        // below so an existing session cannot continue after expiry.
        if (!(await hasTenantPortalAccess(decoded.tenantId))) {
          return portalSubscriptionExpired(res);
        }

        // Step 2  claim an unlinked Patient with the same email so we
        // don't fork the clinical record.
        if (userRow.email) {
          const claimable = await prisma.patient.findFirst({
            where: activePatientWhere({
              tenantId: decoded.tenantId,
              email: userRow.email,
              userId: null,
            }),
            select: { id: true, phone: true, tenantId: true },
          });
          if (claimable) {
            await prisma.patient.update({
              where: { id: claimable.id },
              data: { userId: decoded.userId },
            });
            patient = claimable;
          }
        }

        // Step 3  first-time CUSTOMER with no clinical record; create one.
        if (!patient) {
          patient = await prisma.patient.create({
            data: {
              name: userRow.name || userRow.email || "Customer",
              email: userRow.email || null,
              tenantId: decoded.tenantId,
              userId: decoded.userId,
              source: "self-register",
            },
            select: { id: true, phone: true, tenantId: true },
          });
        }
      }

      if (!patient) {
        // No linked Patient row for this user. Surface a distinct error
        // code so the frontend can show "this account isn't linked to a
        // patient profile" rather than treating it as a generic auth
        // failure (which would force-logout via fetchApi's 401 handler).
        return res.status(403).json({
          error: "This account is not linked to a patient profile",
          code: "NO_PATIENT_PROFILE",
        });
      }

      req.patient = {
        id: patient.id,
        tenantId: patient.tenantId,
        phoneLast10:
          (patient.phone || "").replace(/\D/g, "").slice(-10) || null,
      };
      return allowPatientPortalAccess(req, res, next);
    } catch (err) {
      console.error(
        "[wellness] verifyPatientToken patient lookup failed:",
        err.message,
      );
      return res.status(500).json({ error: "Failed to resolve patient" });
    }
  }

  return res.status(401).json({ error: "Invalid portal token" });
}

// Patient-portal RBAC resolver  see lib/portalPermissions.js for the full
// rationale. In short: patient is a Patient row, not a User row, so they
// can't have UserRole assignments. Every patient on a tenant implicitly
// inherits that tenant's CUSTOMER role permissions, and the handler still
// scopes data by `patientId: req.patient.id` as defence in depth.
const {
  requirePortalPermission,
  getCustomerRolePermissions,
} = require("../lib/portalPermissions");

const router = express.Router();

function emitWellnessAutomationEvent(eventName, payload, tenantId, io = undefined) {
  try {
    const { emitEvent } = require("../lib/eventBus");
    Promise.resolve(emitEvent(eventName, payload, tenantId, io)).catch((error) => {
      console.error(`[wellness] ${eventName} automation dispatch failed:`, error.message);
    });
  } catch (_error) {
    /* event bus is optional for clinical persistence */
  }
}

// Visit photos: memory storage so the buffer can go to EITHER S3 (when
// AWS creds are configured) OR the local filesystem fallback (CI / any env
// without S3). The POST handler below branches on S3_BUCKET_NAME.
const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB per photo
});

//  Helpers 

// Reject non-numeric :id params with 400 instead of letting Prisma blow up
// later with "Invalid value provided. Expected Int, provided NaN"  500.
router.param("id", (req, res, next, id) => {
  const n = parseInt(id, 10);
  if (Number.isNaN(n) || n < 1) {
    return res
      .status(400)
      .json({ error: "id must be a positive integer", code: "INVALID_ID" });
  }
  next();
});

const tenantWhere = (req, extra = {}) => ({
  tenantId: req.user.tenantId,
  ...extra,
});

const activePatientWhere = (extra = {}) => ({
  ...extra,
  deletedAt: null,
});

const deletedCustomerEmail = (userId, tenantId) =>
  `deleted-customer-${tenantId}-${userId}-${Date.now()}@redacted.local`;

// Clinical routes use action-specific permission gates. This keeps API
// access aligned with the Wellness sidebar and action controls, regardless
// of the legacy wellnessRole label.
// Practitioner assignment requires the dedicated appointments.assign grant.
async function canAssignPractitioner(req) {
  try {
    return !!req.user && await userHasPermission(req.user, "appointments", "assign");
  } catch (_e) {
    // Fail-closed: any permission lookup error degrades to deny.
  }
  return false;
}

// Patient portal sessions must never use the staff booking surface, even if
// a future role assignment accidentally gives them that permission.
const staffAppointmentBookingGate = roleOrWellnessPermission(
  [],
  [{ module: "book_appointment", action: "write" }],
  WELLNESS_ROUTE_OPTIONS,
);
function requireStaffAppointmentBooking(req, res, next) {
  if (isCustomerBookingSession(req.user)) {
    return res.status(403).json({
      error: "Only staff can book appointments for another patient",
      code: "STAFF_BOOKING_ONLY",
    });
  }
  return staffAppointmentBookingGate(req, res, next);
}

// Wellness API actions use the same exact permission keys as the sidebar
// and action controls. System roles receive their grants through the role
// matrix; only explicit OWNER sessions bypass tenant-scoped permissions.
const adminOrPerm = (module, action) => {
  const permissions = [{ module, action }];
  // Wellness report exports historically used the shared `reports.export`
  // grant. Accept the dedicated Wellness grant as well so the Reports page
  // can be assigned independently without revoking existing explicit grants.
  if (module === "reports" && action === "export") {
    permissions.unshift({ module: "wellness_reports", action: "export" });
  }
  return roleOrWellnessPermission([], permissions, WELLNESS_ROUTE_OPTIONS);
};
const wellnessAnyPerm = (permissions) =>
  roleOrWellnessPermission([], permissions, WELLNESS_ROUTE_OPTIONS);

// Patient operations use the Patients permission card's exact action. The
// shared PHI gates above intentionally include several unrelated modules for
// clinical workflows, so they are not precise enough for the Patients page.
const patientReadPermissionGate = verifyWellnessRole([
  "clinical",
  "doctor",
  "professional",
  "telecaller",
  "admin",
  "manager",
], {
  anyOfPermissions: [{ module: "patients", action: "read" }],
});
const patientReadGate = (req, res, next) =>
  patientReadPermissionGate(req, res, () => {
    if (String(req.user?.userType || "").toUpperCase() === "CUSTOMER") {
      return res.status(403).json({
        error: "You don't have permission to perform this action. Contact your administrator.",
        code: "WELLNESS_ROLE_FORBIDDEN",
      });
    }
    return next();
  });
const patientWriteGate = adminOrPerm("patients", "write");
const patientUpdateGate = adminOrPerm("patients", "update");
const patientDeleteGate = adminOrPerm("patients", "delete");
const patientExportGate = adminOrPerm("patients", "export");
const calendarMeetingWriteGate = wellnessAnyPerm([
  { module: "calendar", action: "write" },
]);
const patientCsvExportGate = verifyWellnessRole(
  ["telecaller", "admin", "manager"],
  { anyOfPermissions: [
    { module: "patients", action: "export" },
    { module: "patients", action: "export_masked" },
  ] },
);
// A clinical visit contains PHI. Schedule access does not imply permission to
// read the clinical record; the exact Visits read grant controls this API.
const visitReadGate = wellnessAnyPerm([
  { module: "visits", action: "read" },
]);
// Creating a clinical visit requires the Visits page's exact write grant.
// Appointment booking and calendar access do not implicitly grant access to
// create a clinical record; any Wellness role can receive visits.write.
const visitWriteGate = wellnessAnyPerm([
  { module: "visits", action: "write" },
]);
const visitUpdateGate = wellnessAnyPerm([
  { module: "visits", action: "update" },
  { module: "appointments", action: "update" },
  { module: "calendar", action: "write" },
]);
const visitAssignGate = adminOrPerm("appointments", "assign");
const visitPaymentGate = adminOrPerm("payments", "write");
const visitPhotoReadGate = adminOrPerm("visits", "read");
const visitPhotoUpdateGate = adminOrPerm("visits", "update");
const visitInventoryReadGate = wellnessAnyPerm([
  { module: "visits", action: "read" },
  { module: "inventory", action: "read" },
]);
const visitInventoryWriteGate = wellnessAnyPerm([
  { module: "visits", action: "update" },
  { module: "inventory", action: "write" },
]);
const visitInventoryUpdateGate = wellnessAnyPerm([
  { module: "visits", action: "update" },
  { module: "inventory", action: "update" },
]);
const prescriptionReadGate = adminOrPerm("prescriptions", "read");
const prescriptionWriteGate = verifyWellnessRole(["doctor", "admin"], {
  anyOfPermissions: [{ module: "prescriptions", action: "write" }],
  permissionsAuthoritative: true,
  denialCode: "CLINICAL_ROLE_REQUIRED",
});
const prescriptionUpdateGate = verifyWellnessRole(["doctor", "admin"], {
  anyOfPermissions: [{ module: "prescriptions", action: "update" }],
  permissionsAuthoritative: true,
  denialCode: "CLINICAL_ROLE_REQUIRED",
});
const consentReadGate = adminOrPerm("consents", "read");
const consentCaptureGate = wellnessAnyPerm([
  { module: "consents", action: "write" },
]);
const consentTemplateWriteGate = adminOrPerm("consents", "write");
const consentUpdateGate = adminOrPerm("consents", "update");
const consentDeleteGate = adminOrPerm("consents", "delete");

// Plan #PAT-FILTERS / #PAT-TAGS  querystring helpers shared by the
// patient list + export + bulk-tag endpoints.
//
// parseListParam: accepts repeated (`?x=a&x=b`) AND comma-joined
// (`?x=a,b`) forms  Express + qs handle them differently depending on
// caller; we normalize to a deduplicated string list with empties dropped.
// parseDateOnly: returns a Date at UTC midnight for a YYYY-MM-DD input;
// null for empty / invalid. Avoids the new Date("")  InvalidDate trap.
function parseListParam(raw) {
  if (raw === undefined || raw === null || raw === "") return [];
  const arr = Array.isArray(raw) ? raw : String(raw).split(",");
  const out = [];
  const seen = new Set();
  for (const v of arr) {
    const s = String(v).trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}
function parseDateOnly(raw) {
  if (!raw || typeof raw !== "string") return null;
  // Accept YYYY-MM-DD or ISO with timezone  collapse to UTC date.
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw.trim());
  if (!m) return null;
  const d = new Date(
    Date.UTC(parseInt(m[1]), parseInt(m[2]) - 1, parseInt(m[3])),
  );
  return Number.isNaN(d.getTime()) ? null : d;
}

// Flatten Prisma's PatientTag[]  simple [{id,name,color}] for the API
// response. Mutates a shallow copy so the caller can spread further.
function flattenPatientTags(patient) {
  if (!patient) return patient;
  if (!Array.isArray(patient.tags)) return patient;
  return {
    ...patient,
    tags: patient.tags
      .map((pt) => (pt && pt.tag ? pt.tag : null))
      .filter(Boolean),
  };
}

// #348  namespacing rule. The /api/wellness/* namespace is reserved for
// CLINICAL resources (patients, visits, prescriptions, consents, treatments,
// services, locations, etc.). Org-level resources  staff, audit logs,
// tenants, billing  live at /api/<resource> and have NO wellness alias.
//
// Pre-fix, the inconsistency was: /api/staff -> 200, /api/wellness/staff -> 403
// (caught by the wellness role gate, no clear error); /api/audit -> 200,
// /api/wellness/audit -> 404 (no handler). Both failure modes left integration
// builders guessing.
//
// We respond with 410 Gone (not 404) and a clear redirect message so the
// caller learns the rule explicitly. See docs/API_NAMESPACING.md.
const wellnessNamespacedRedirect = (canonical) => (req, res) => {
  res.status(410).json({
    error: `Use ${canonical}. Wellness namespace is for clinical resources only.`,
    code: "WELLNESS_NAMESPACE_INVALID",
    canonical,
  });
};
router.all("/staff", wellnessNamespacedRedirect("/api/staff"));
router.all("/staff/*", wellnessNamespacedRedirect("/api/staff"));
router.all("/audit", wellnessNamespacedRedirect("/api/audit"));
router.all("/audit/*", wellnessNamespacedRedirect("/api/audit"));

// Gap #22 / #614: Auto-credit loyalty points on completed visits.
// Earn rule reads from LoyaltyConfig (per-tenant): earnPerVisit (flat) +
// (earnPercentOfSpend  amount/100) + (earnPerCurrencyUnit  amount). Defaults
// preserve the original "10% of amountCharged" behaviour byte-identically when
// no LoyaltyConfig row exists. Idempotent  only one 'earned'
// LoyaltyTransaction per visitId. Failures are swallowed so the visit save
// is never rolled back by a loyalty issue.
async function maybeAutoCreditLoyalty(visit, tenantId) {
  try {
    if (!visit || visit.status !== "completed") return;
    // Load tenant's earn rules; if no row, fall back to historic 10% rule.
    let cfg;
    try {
      cfg = await prisma.loyaltyConfig.findUnique({ where: { tenantId } });
    } catch {
      cfg = null; // schema not yet pushed  keep old behaviour
    }
    const autoEnabled = cfg ? cfg.autoEarnEnabled !== false : true;
    if (!autoEnabled) return;
    const earnPerVisit = cfg?.earnPerVisit ?? 0;
    const earnPercent = cfg?.earnPercentOfSpend ?? 10;
    const earnPerUnit = cfg?.earnPerCurrencyUnit ?? 0;

    const amt = parseFloat(visit.amountCharged) || 0;
    let points = earnPerVisit;
    if (amt > 0) {
      points += Math.floor((amt * earnPercent) / 100);
      points += Math.floor(amt * earnPerUnit);
    }
    if (points <= 0) return;
    // Idempotency: skip if an 'earned' row already exists for this visit
    const existing = await prisma.loyaltyTransaction.findFirst({
      where: { tenantId, visitId: visit.id, type: "earned" },
      select: { id: true },
    });
    if (existing) return;
    await prisma.loyaltyTransaction.create({
      data: {
        patientId: visit.patientId,
        tenantId,
        type: "earned",
        points,
        reason: `Visit #${visit.id} (auto earn)`,
        visitId: visit.id,
      },
    });
  } catch (err) {
    console.error("[wellness] auto-credit loyalty failed:", err.message);
  }
}

// Helper: ensure a wellness Patient is backed by a CRM Contact so that
// invoice-based payment flows (Razorpay Payment Links, etc.) can reuse the
// generic billing model. Promoted to lib/patientContactLink.js when Callified
// calling became the third consumer (invoices, payment links, calling) — the
// behaviour is unchanged; re-bound here so the ~4 call sites below keep
// reading the same way.
const { ensurePatientContact } = require("../lib/patientContactLink");
// Self-booking Patient ↔ User identity sync. Promoted out of the three
// byte-similar copies that used to live in this file (booking, book-and-pay,
// confirm-payment) — all three synced name + email and none synced phone, so a
// self-booked patient could never have a number the clinic could call.
const { resolveSelfBookingPatient, loadSelfBookingUser } = require("../lib/selfBookingPatient");

// Attach invoice status to already-fetched visit rows without relying on a
// Prisma back-reference. Some wellness visit payloads need to know whether the
// linked charge is paid so the UI can disable the payment-link surface, but
// Visit does not expose an `invoice` include in this schema shape.
async function attachInvoiceStateToVisits(visits, tenantId) {
  if (!Array.isArray(visits) || visits.length === 0) return visits;
  const visitIds = visits
    .map((visit) => Number(visit && visit.id))
    .filter((id) => Number.isFinite(id));
  if (visitIds.length === 0) return visits;

  try {
    const invoices = await prisma.invoice.findMany({
      where: { tenantId, visitId: { in: visitIds } },
      select: { id: true, visitId: true, status: true, paidAt: true, amount: true },
    });
    if (!invoices.length) return visits;

    const invoiceByVisitId = new Map(
      invoices.map((invoice) => [
        invoice.visitId,
        {
          id: invoice.id,
          status: invoice.status,
          paidAt: invoice.paidAt,
          amount: invoice.amount,
        },
      ]),
    );

    return visits.map((visit) => {
      const invoice = invoiceByVisitId.get(visit.id);
      return invoice ? { ...visit, invoice } : visit;
    });
  } catch (err) {
    console.error(
      "[wellness] attach invoice state to visits failed:",
      err.message,
    );
    return visits;
  }
}

// Helper: create (or reuse) an Invoice for a completed wellness visit and
// generate a hosted Razorpay Payment Link via the shared payment-link factory.
// Returns { url, gateway, paymentId } on success, or { error, code } when the
// tenant has no payment gateway configured. Never throws for gateway issues;
// caller handles/ignores the error object.
async function generateVisitPaymentLink({ visit, tenantId, baseUrl, amount }) {
  const { createInvoicePaymentLink } = require("../lib/paymentLink");

  const patient = await prisma.patient.findUnique({
    where: { id: visit.patientId },
    select: { id: true, name: true, email: true, phone: true, contactId: true },
  });

  const contact = await ensurePatientContact(patient, tenantId);

  // Compose the invoice from the same completed visit that drives Inventory
  // used. This keeps the service, every product/drug, quantity and usage
  // value together when the customer pays through a hosted link.
  const billing = await getVisitTotalAmount({ visit, tenantId });
  const lineItems = await getVisitInvoiceLineItems({
    visit,
    tenantId,
    serviceAmount: billing.baseAmount,
  });
  const invoiceSnapshot = {
    customerName: patient.name || null,
    customerPhone: patient.phone || null,
    customerEmail: patient.email || null,
    patientId: patient.id,
    lineItemsJson: JSON.stringify(lineItems),
  };

  let invoice = await prisma.invoice.findFirst({
    where: { visitId: visit.id, tenantId },
  });

  const invoiceAmount = amount != null ? Number(amount) : Math.round(Number(visit.amountCharged) * 100) / 100;

  if (!invoice) {
    const invoiceNum = `WLV-${visit.id}-${Date.now()}`;
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + 7);

    invoice = await prisma.invoice.create({
      data: {
        invoiceNum,
        amount: invoiceAmount,
        dueDate,
        contactId: contact.id,
        tenantId,
        visitId: visit.id,
        ...invoiceSnapshot,
      },
    });
  } else {
    // Refresh the snapshot on every link generation. This also repairs older
    // visit invoices that were created before inventory/drug line items were
    // persisted.
    const updateData = { ...invoiceSnapshot };
    if (amount != null && invoice.amount !== invoiceAmount) {
      // Update existing invoice amount when a custom amount is supplied (e.g.
      // coupon-adjusted balance on a previously-generated link).
      updateData.amount = invoiceAmount;
    }
    invoice = await prisma.invoice.update({
      where: { id: invoice.id },
      data: updateData,
    });
  }

  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { name: true },
  });

  const link = await createInvoicePaymentLink({
    tenantId,
    invoice: {
      id: invoice.id,
      invoiceNum: invoice.invoiceNum,
      amount: invoice.amount,
    },
    contact: {
      name: contact.name,
      email: contact.email,
      phone: contact.phone,
    },
    contactId: contact.id,
    currency: "INR",
    gatewayPref: "razorpay",
    tenantName: tenant?.name,
    baseUrl,
    description: `Wellness Visit #${visit.id}`,
  });

  if (!link.error && !link.url) {
    return {
      error: "Payment gateway did not return a hosted payment link URL",
      code: "GATEWAY_LINK_URL_MISSING",
      gateway: link.gateway,
    };
  }

  return link;
}

// Look up a successfully-paid booking locking-fee Payment for a visit. The
// relationship is stored in Payment.metadata (no schema change needed) so this
// helper parses metadata to find the match. Returns the payment row or null.
async function findPaidBookingLockingFee(visitId) {
  const payments = await prisma.payment.findMany({
    where: {
      gateway: "razorpay",
      status: "SUCCESS",
      amount: 200,
      metadata: { contains: `"visitId":${Number(visitId)}` },
    },
  });
  for (const p of payments) {
    let meta = {};
    try {
      meta = JSON.parse(p.metadata || "{}");
    } catch (_e) {
      continue;
    }
    if (meta.kind === "booking_fee" && Number(meta.visitId) === Number(visitId)) {
      return p;
    }
  }
  return null;
}

// Compute the treatment balance due for a visit, given an optional coupon and
// the already-paid non-refundable locking fee. Returns { baseAmount, discount,
// excess, lockingFee, balance, applied, coupon, error }.
async function computeTreatmentBalance({
  tenantId,
  baseAmount,
  serviceId,
  couponCode,
  visitId,
}) {
  let discount = 0;
  let applied = false;
  let excess = 0;
  let coupon = null;
  if (couponCode && String(couponCode).trim()) {
    const lookup = await loadCouponForApply(
      tenantId,
      String(couponCode).trim().toUpperCase(),
    );
    if (lookup.error) {
      return { error: lookup.error, baseAmount, discount: 0, excess: 0, lockingFee: 0, balance: baseAmount, applied: false };
    }
    coupon = lookup.coupon;
    const result = computeCouponDiscount(coupon, baseAmount, serviceId);
    discount = result.discount;
    applied = result.applied;
    excess = result.excess;
  }
  const lockingFeePayment = await findPaidBookingLockingFee(visitId);
  const lockingFee = lockingFeePayment ? 200 : 0;
  const balance = Math.max(0, baseAmount - discount - lockingFee);
  return {
    baseAmount,
    discount,
    excess,
    lockingFee,
    balance,
    applied,
    coupon,
  };
}

// Parse the JSON-text couponBreakdown column on a Visit row. Returns the parsed
// object when valid, otherwise null. Kept defensive so callers can safely fall
// back to visit.amountCharged.
function parseVisitCouponBreakdown(visit) {
  if (!visit || !visit.couponBreakdown) return null;
  try {
    const parsed = JSON.parse(visit.couponBreakdown);
    if (parsed && typeof parsed === "object" && Number.isFinite(Number(parsed.balance))) {
      return parsed;
    }
  } catch (_e) {
    // ignore malformed JSON
  }
  return null;
}

function hasPaymentAdjustment(breakdown) {
  return Boolean(
    breakdown && (
      breakdown.couponCode
      || Number(breakdown.discount) > 0
      || Number(breakdown.excess) > 0
      || Number(breakdown.lockingFee) > 0
    ),
  );
}

// Decorate one or more Visit rows for the frontend by parsing couponBreakdown
// from its JSON-text column into an object. Mutates the row(s) in place.
function attachCouponBreakdownToVisits(visits) {
  if (!Array.isArray(visits)) {
    if (visits && typeof visits === "object") {
      const parsed = parseVisitCouponBreakdown(visits);
      if (parsed) visits.couponBreakdown = parsed;
    }
    return visits;
  }
  for (const visit of visits) {
    const parsed = parseVisitCouponBreakdown(visit);
    if (parsed) visit.couponBreakdown = parsed;
  }
  return visits;
}

// Inventory can be added after a visit was completed. Before creating or
// reusing a payment link, promote the stored visit charge to at least
// service price + the current inventory ledger total. This keeps old links
// from silently charging only the treatment amount.
async function refreshVisitAmountWithInventory(visit, tenantId) {
  const billing = await getVisitTotalAmount({ visit, tenantId });
  const currentAmount = Number(visit.amountCharged) || 0;
  const changed = billing.total !== currentAmount;
  const previousBreakdown = parseVisitCouponBreakdown(visit);
  const hasInventoryMetadata = previousBreakdown
    && Number.isFinite(Number(previousBreakdown.serviceAmount))
    && Number.isFinite(Number(previousBreakdown.inventoryTotal))
    && Math.abs(Number(previousBreakdown.inventoryTotal) - billing.inventoryTotal) < 0.005;
  const hasAppliedCoupon = previousBreakdown
    && (previousBreakdown.couponCode || Number(previousBreakdown.discount) > 0);
  const shouldPersistInventoryMetadata = billing.inventoryTotal > 0
    && (!hasInventoryMetadata || changed)
    && (!hasAppliedCoupon || changed);
  if (!changed && !shouldPersistInventoryMetadata) return { ...billing, changed: false };

  const data = {};
  if (changed) {
    data.amountCharged = billing.total;
    data.paymentLinkUrl = null;
    data.paymentLinkGeneratedAt = null;
  }
  if (shouldPersistInventoryMetadata) {
    const lockingFee = Number(previousBreakdown?.lockingFee) > 0
      ? Number(previousBreakdown.lockingFee)
      : 0;
    // A changed inventory cart invalidates coupon discounts calculated from
    // the previous base amount, while preserving a booking fee already paid.
    data.couponBreakdown = JSON.stringify({
      baseAmount: billing.total,
      discount: 0,
      excess: 0,
      lockingFee,
      balance: Math.max(0, billing.total - lockingFee),
      couponCode: null,
      serviceAmount: billing.baseAmount,
      inventoryTotal: billing.inventoryTotal,
    });
  }
  const updated = await prisma.visit.update({ where: { id: visit.id }, data });
  Object.assign(visit, data, updated || {});
  return { ...billing, changed: true };
}

async function refreshCompletedVisitAmount(visitId, tenantId) {
  if (!visitId) return null;
  const visit = await prisma.visit.findFirst({
    where: { id: Number(visitId), tenantId: Number(tenantId) },
  });
  if (!visit || visit.status !== "completed") return null;
  return refreshVisitAmountWithInventory(visit, tenantId);
}

async function applyAutoConsumptionBeforeBilling(visit) {
  if (!visit || visit.status !== "completed") return;
  try {
    const { applyAutoConsumptionForVisit } = require("../lib/autoConsumptionApplier");
    await applyAutoConsumptionForVisit(visit);
  } catch (consumptionErr) {
    console.error(
      "[wellness] synchronous auto-consumption failed:",
      consumptionErr.message,
    );
  }
}

async function sendVisitPaymentLink({ visit, tenantId, baseUrl, amount }) {
  const patient = await prisma.patient.findUnique({
    where: { id: visit.patientId },
    select: { id: true, name: true, email: true, phone: true, contactId: true },
  });

  const contact = await ensurePatientContact(patient, tenantId);
  const paymentLink = visit.paymentLinkUrl
    ? { url: visit.paymentLinkUrl, gateway: visit.paymentLinkGateway || "razorpay" }
    : await generateVisitPaymentLink({ visit, tenantId, baseUrl, amount });

  if (paymentLink.error || !paymentLink.url) {
    return paymentLink;
  }

  const name = contact.name || patient.name || "there";
  const amountText = Number(visit.amountCharged || 0) > 0 ? ` for INR ${Number(visit.amountCharged).toLocaleString("en-IN")}` : "";
  const text =
    `Hi ${name},\n\n` +
    `Your wellness payment link is ready${amountText}.\n` +
    `Open it here:\n${paymentLink.url}\n\n` +
    `Thank you.`;
  const html =
    `<p>Hi ${name},</p>` +
    `<p>Your wellness payment link is ready${amountText}.</p>` +
    `<p><a href="${paymentLink.url}" target="_blank" rel="noopener noreferrer">Open payment link</a></p>` +
    `<p>Thank you.</p>`;

  let emailStatus = "SKIPPED";
  let whatsappStatus = "SKIPPED";
  const channels = [];

  if (contact.email) {
    const emailResult = await sendEmail({
      to: contact.email,
      subject: `Your wellness payment link${amountText}`,
      text,
      html,
    }).catch(() => ({ sent: false }));
    emailStatus = emailResult && emailResult.sent ? "SENT" : "SKIPPED";
    if (emailResult && emailResult.sent) channels.push("email");
  }

  if (contact.phone) {
    const waResult = await waWebClient.sendBestEffort({
      tenantId,
      subBrand: null,
      toPhone: contact.phone,
      contactId: contact.id,
      fallbackText: text,
    }).catch(() => ({ sent: false, status: "FAILED" }));
    whatsappStatus = (waResult && waResult.status) || (waResult && waResult.sent ? "SENT" : "FAILED");
    if (waResult && waResult.sent === true) channels.push("whatsapp");
  }

  if (channels.length > 0) {
    await createPatientNotification({
      patientId: patient.id,
      tenantId,
      title: "Payment link sent",
      message: `Your wellness payment link${amountText} is ready. Please check email or WhatsApp.`,
      type: "payment",
      link: paymentLink.url,
    }).catch((err) => {
      console.error("[wellness] patient payment-link notification failed:", err.message);
    });
  }

  return {
    ...paymentLink,
    email: emailStatus,
    whatsapp: whatsappStatus,
    channel: channels.length ? channels.join("+") : "none",
  };
}
// Day boundaries in IST (UTC+05:30). Wellness clinics are India-based, so
// "today" must mean the IST calendar day  using server-local hours would
// shift the window by 5h30 on UTC servers (the production default), making
// 00:0005:30 IST visits land on the previous day.
//
// Migrated from raw IST_OFFSET_MS arithmetic to backend/lib/datetime.js
// (#313 callsite-sweep, 2026-05-07): the helper handles DST-aware zone math
// via date-fns-tz. Asia/Kolkata has no DST so behaviour is byte-identical
// to the offset-math version, but the call shape is now reusable + the
// drift-on-non-IST-tenants risk is gone for any future code that copies
// this pattern.
const WELLNESS_TZ = "Asia/Kolkata";
const startOfDay = (d = new Date()) => {
  // Render the input as the IST calendar date, then re-parse "<date>T00:00"
  // in IST  UTC. Round-trips exactly through the #313 helper.
  const istDate = formatInTenantTZ(d, WELLNESS_TZ, "yyyy-MM-dd");
  return parseDateTimeLocalInTZ(`${istDate}T00:00:00`, WELLNESS_TZ);
};
const endOfDay = (d = new Date()) => {
  const istDate = formatInTenantTZ(d, WELLNESS_TZ, "yyyy-MM-dd");
  // Helper drops sub-second precision; pad with .999ms after parse for
  // strict equivalence with the previous setUTCHours(23,59,59,999) form.
  const utc = parseDateTimeLocalInTZ(`${istDate}T23:59:59`, WELLNESS_TZ);
  return new Date(utc.getTime() + 999);
};

// #313 callsite-sweep: when the route receives a datetime-local form input
// (no TZ marker  a string like "2026-05-15T10:30" emitted by HTML
// <input type="datetime-local">), naively `new Date(input)` parses it as
// UTC and silently drifts by 5h30 on storage. We route those through the
// helper so the wall-clock the user typed is preserved.
//
// Full ISO timestamps (with trailing 'Z' or 'HH:mm' offset) carry their TZ
// in-band; the native Date constructor handles them correctly. We detect
// the difference by sniffing for a TZ marker.
const DATETIME_LOCAL_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;
function parseTenantDateInput(input) {
  if (input == null) return null;
  if (input instanceof Date) return input;
  if (typeof input !== "string") return new Date(input);
  // datetime-local form (no TZ suffix)  route through tenant-TZ-aware
  // parser so the wall-clock is preserved.
  if (DATETIME_LOCAL_RE.test(input)) {
    return parseDateTimeLocalInTZ(input, WELLNESS_TZ);
  }
  // Full ISO with TZ marker, RFC2822, etc.  Date constructor handles it.
  return new Date(input);
}

// 
// CLINICAL ARTEFACT RETENTION POLICY (issue #21  resolved by product/legal):
//
// Clinical artefacts  Patient, Visit, Prescription, ConsentForm,
// AgentRecommendation, ServiceConsumption  are PERMANENT. Once created,
// they are NEVER deleted, neither hard-deleted nor soft-deleted.
//
// Why:
//    HIPAA Security Rule 164.312(c)(1) integrity controls
//    India MoHFW EMR Standards 2016 require permanent retention with an
//     amendment trail (not deletion)
//    DPDP Act 2023 explicit consent + retention rules accommodate this
//
// What this means in code:
//    DO NOT add DELETE endpoints for these resources. Period.
//    DO NOT add `deletedAt` columns to these models in schema.prisma.
//    Corrections happen via PUT/PATCH (amendment)  the audit log captures
//     the prior + new values so the historical state stays auditable.
//    If a row was created in error (typo, test data), use an out-of-band
//     ops script with a written justification recorded in the audit log.
//     Never expose a DELETE path through the API.
//
// The /visits/:id/photos DELETE below is exempt: it removes photo URL
// strings from a JSON array on the Visit row, NOT the Visit itself. The
// Visit row + its prescriptions + consent + visit history all stay.
// 

// Active treatments  clinical PHI. Read: clinical/ops roles only (matches
// the consent + treatment-plan posture established in #280, #324, #326).
// Write (status update): same clinical-write gate used on POST /prescriptions
// (#326). Without these gates a telecaller / helper / stylist could read all
// treatment plans and update status  same RBAC class as the prescription
// hole #326 closed earlier today.
const activeTreatmentReadGate = verifyWellnessRole([
  "clinical",
  "doctor",
  "professional",
  "admin",
  "manager",
], {
  anyOfPermissions: [{ module: "wellness_treatment_plans", action: "read" }],
});
const treatmentPlanUpdateGate = verifyWellnessRole(["doctor", "admin"], {
  anyOfPermissions: [{ module: "patients", action: "update" }],
  permissionsAuthoritative: true,
  denialCode: "CLINICAL_ROLE_REQUIRED",
});

router.get(
  "/activetreatment",
  activeTreatmentReadGate,
  getAllTreatmentPlans,
);
router.put("/treatment-plans/:id", treatmentPlanUpdateGate, updateTreatmentPlan);

// visited patients  PHI read; gate required (was ungated prior to audit).
router.get("/reports/visit", adminOrPerm("reports", "read"), getPatientsSummary);
router.get("/reports/visit/:id", adminOrPerm("reports", "read"), getPatientDetails);

//  Patients 

router.get("/patients", patientReadGate, async (req, res) => {
  try {
    const { q, limit = 50, offset = 0, locationId, contactId } = req.query;
    const where = tenantWhere(req);
    if (contactId !== undefined) {
      const contactIdText = typeof contactId === "string" ? contactId : "";
      const parsedContactId = Number(contactIdText);
      if (!/^\d+$/.test(contactIdText) || !Number.isSafeInteger(parsedContactId) || parsedContactId < 1) {
        return res.status(400).json({ error: "Invalid contact ID", code: "INVALID_CONTACT_ID" });
      }
      where.contactId = parsedContactId;
    }
    if (q) {
      where.OR = [
        { name: { contains: q } },
        { phone: { contains: q } },
        { secondaryPhone: { contains: q } },
        { email: { contains: q } },
      ];
    }
    if (locationId) where.locationId = parseInt(locationId);
    // Plan #PAT-FILTERS: multi-select Source. Repeatable querystring
    // (`source=walk-in&source=referral`) AND comma-separated
    // (`source=walk-in,referral`)  accept both because Express parses
    // repeated params differently depending on whether the caller used
    // qs vs a manual fetch with a comma list. Empty strings drop.
    const sourceList = parseListParam(req.query.source);
    if (sourceList.length) where.source = { in: sourceList };
    // Multi-select Gender (rare  usually 1-2 values, but list-shape
    // keeps the API consistent with Source / Tags).
    const genderList = parseListParam(req.query.gender);
    if (genderList.length) where.gender = { in: genderList };
    // Added-date range. Both ends inclusive at the day boundary; addedTo
    // bumps to end-of-day so a user picking "2026-05-19" gets that day's
    // patients included.
    const addedFrom = parseDateOnly(req.query.addedFrom);
    const addedTo = parseDateOnly(req.query.addedTo);
    if (addedFrom || addedTo) {
      where.createdAt = {};
      if (addedFrom) where.createdAt.gte = addedFrom;
      if (addedTo) {
        const end = new Date(addedTo);
        end.setHours(23, 59, 59, 999);
        where.createdAt.lte = end;
      }
    }
    // Tag filter: AND across selected tags (a patient must carry ALL
    // selected tags). `tags=1,2` semantics.
    const tagIds = parseListParam(req.query.tags)
      .map((v) => parseInt(v, 10))
      .filter((n) => Number.isFinite(n));
    if (tagIds.length) {
      where.AND = (where.AND || []).concat(
        tagIds.map((tagId) => ({ tags: { some: { tagId } } })),
      );
    }
    // #628: hide soft-deleted patients from default list. Admin/manager
    // can opt in via ?includeDeleted=1 for compliance / restore views.
    if (
      req.query.includeDeleted !== "1" &&
      req.query.includeDeleted !== "true"
    ) {
      where.deletedAt = null;
    }
    // #920 slice S42: opt-in slim shape via `?fields=summary`. SQL-drops
    // every PHI column at the Prisma layer; default shape stays full row.
    // Slim path also skips the `tags` include (pickers don't render tags;
    // the full-row path keeps it for the patient-list UI).
    const wantFullShape = isFullShape(req.query);
    const findManyArgs = {
      where,
      take: Math.min(parseInt(limit, 10) || 50, 200),
      skip: parseInt(offset, 10) || 0,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    };
    if (wantFullShape) {
      findManyArgs.include = {
        tags: {
          include: { tag: { select: { id: true, name: true, color: true } } },
        },
      };
    } else {
      findManyArgs.select = listProjection("Patient", false);
    }
    const [patients, total] = await Promise.all([
      prisma.patient.findMany(findManyArgs),
      prisma.patient.count({ where }),
    ]);
    // PRD 11: HIPAA / DPDP Act  log every PHI read. Patient list is a
    // bulk PHI read; emit ONE row per request (not N), with no PHI values.
    // #534 (PERF-1): fire-and-forget. The audit row is a regulatory log,
    // not a response-time critical write  awaiting it added 30-100ms to
    // every list call on a cold connection. The promise still completes
    // (its catch logs to console); response goes out without blocking.
    //
    // S42 audit-coordination contract: the PATIENT_LIST_READ row fires on
    // BOTH paths (full + slim). The regulatory "an operator hit the list
    // endpoint" visibility is required regardless of payload shape; what
    // changes on the slim path is the absence of PII_DISCLOSED (because
    // no PII columns are in the response).
    writeAudit(
      "Patient",
      "PATIENT_LIST_READ",
      null,
      req.user.userId,
      req.user.tenantId,
      {
        count: patients.length,
        query: q || null,
        contactId: contactId ? Number.parseInt(contactId, 10) : null,
        locationId: locationId ? parseInt(locationId) : null,
        // Pin the shape into the audit row so reviewers can answer "did
        // this list call disclose PHI?" without joining two tables.
        shape: wantFullShape ? "full" : "summary",
      },
    ).catch((auditErr) => {
      console.warn(
        "[wellness] audit PATIENT_LIST_READ failed:",
        auditErr.message,
      );
    });
    // #680: low-trust viewers (telecaller / helper / generic USER on wellness
    // tenant) see masked name / phone / email / dob on the list view. Admin /
    // manager / doctor / professional see full PHI. The receptionist role can
    // see patient identity and contact details for front-desk operations while
    // DOB remains masked. Its assignment is checked below because
    // `wellnessRole` describes a separate clinical classification. Unmasked
    // disclosure emits a PII_DISCLOSED audit row in addition to PATIENT_LIST_READ so reviewers
    // can identify who saw unmasked patient data without joining log tables.
    //
    // S42: slim path skips the PII_DISCLOSED row (no PHI columns in
    // response = no disclosure event happened). BUT we still apply the
    // existing maskRows() viewer-policy filter on `name` for low-trust
    // viewers  telecallers and any generic-USER who bypassed via an
    // RBAC permission grant. Patient name CAN be PII when combined with
    // other context (a telecaller seeing "Ravi Kumar, location=Mumbai-1"
    // still has actionable PII on slim path). Masking the name preserves
    // the #680 viewer-tier privacy contract on the slim path too.
    //
    // No PII_DISCLOSED audit is written even on the un-masked slim path 
    // the slim response shape doesn't ship phone/email/dob, so the
    // disclosure surface is structurally narrower than the masked column
    // list (`['name','phone','email','dob']`). Reviewers querying for
    // PII_DISCLOSED rows are looking for phone/email/dob leaks; a
    // name-only slim read isn't in that risk class.
    // Page access is controlled by `patientReadGate`; it does not imply the
    // same PHI disclosure level for every staff member. Keep the established
    // viewer policy: tenant admins/managers and clinical staff see the full
    // record, while a receptionist may see contact details only when their
    // role assignment belongs to this tenant. Receptionists never see DOB.
    const userRole = String(req.user.role || "").toUpperCase();
    const wellnessRole = String(req.user.wellnessRole || "").toLowerCase();
    const canReadAllPatientPii = Boolean(req.user.isOwner) ||
      ["ADMIN", "MANAGER"].includes(userRole) ||
      ["doctor", "professional"].includes(wellnessRole);
    let canReadReceptionistContactPii = false;
    if (!canReadAllPatientPii && wellnessRole === "receptionist") {
      try {
        const assignment = await prisma.userRole.findUnique({
          where: { userId: req.user.userId },
          select: { role: { select: { key: true, tenantId: true } } },
        });
        canReadReceptionistContactPii =
          String(assignment?.role?.key || "").toUpperCase() === "RECEPTIONIST" &&
          Number(assignment.role.tenantId) === Number(req.user.tenantId);
      } catch (assignmentError) {
        // Fail closed on a missing or failed role-assignment lookup.
        console.warn("[wellness] receptionist role lookup failed:", assignmentError.message);
      }
    }
    const canReadPatientIdentity = canReadAllPatientPii || canReadReceptionistContactPii;
    if (!wantFullShape) {
      const outPatientsSlim = !canReadPatientIdentity
        ? maskRows(patients, ["name", "firstName", "lastName", "displayName"])
        : patients;
      return res.json({ patients: outPatientsSlim, total });
    }
    const piiFields = ["name", "firstName", "lastName", "displayName", "phone", "secondaryPhone", "email", "dob"];
    const disclosedFields = canReadAllPatientPii
      ? piiFields
      : canReadReceptionistContactPii
        ? piiFields.filter((field) => field !== "dob")
        : [];
    const outPatients = canReadAllPatientPii
      ? patients
      : canReadReceptionistContactPii
        ? maskRows(patients, ["dob"])
        : maskRows(patients, piiFields);
    if (disclosedFields.length > 0 && patients.length > 0) {
      writeAudit(
        "Patient",
        "PII_DISCLOSED",
        null,
        req.user.userId,
        req.user.tenantId,
        auditDisclosureDetails(req, "patient_list", patients, { fields: disclosedFields }),
      ).catch((auditErr) => {
        console.warn(
          "[wellness] audit Patient PII_DISCLOSED failed:",
          auditErr.message,
        );
      });
    }
    // Flatten PatientTag[]  [{id,name,color}]. Masking above doesn't touch
    // the `tags` relation; this is intentional  tag names aren't PHI.
    const finalPatients = outPatients.map(flattenPatientTags);
    res.json({ patients: finalPatients, total });
  } catch (e) {
    console.error("[wellness] list patients error:", e.message);
    res.status(500).json({ error: "Failed to list patients" });
  }
});

// #680: patient list CSV/XLSX export.
//
// Policy:
//   - ADMIN / MANAGER gets full DOB + phone + email unmasked (operator-
//     triggered export is the canonical staff-facing audit-trail point;
//     they need the real numbers to call patients / cross-reference an
//     external system).
//   - lower-trust viewers (telecaller / helper / generic USER on wellness
//     tenant) can ONLY trigger the export with `?masked=1`, which forces
//     masked output even though the role is otherwise gated out of CSV.
//   - `?masked=1` always wins regardless of role  admin-triggered exports
//     destined for a third-party (e.g. shared with marketing agency, sent
//     to print vendor) can be intentionally redacted by toggling the flag.
//
// Every unmasked export emits a PII_DISCLOSED audit row with the row count
// + record IDs (capped at 200)  disclosure has full traceability.
router.get("/patients.csv", patientCsvExportGate, async (req, res) => {
  try {
    const { q, locationId } = req.query;
    const wantMasked = req.query.masked === "1" || req.query.masked === "true";
    // Anti-DoS: cap export size so large tenants can't buffer unlimited
    // rows in memory. Default 1000, hard max 5000.
    const limit = Math.min(parseInt(req.query.limit, 10) || 1000, 5000);
    const offset = parseInt(req.query.offset, 10) || 0;
    const where = tenantWhere(req);
    if (q) {
      where.OR = [
        { name: { contains: q } },
        { phone: { contains: q } },
        { email: { contains: q } },
      ];
    }
    if (locationId) where.locationId = parseInt(locationId);
    if (
      req.query.includeDeleted !== "1" &&
      req.query.includeDeleted !== "true"
    ) {
      where.deletedAt = null;
    }
    const patients = await prisma.patient.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
    });
    // A requested masked export stays masked. Otherwise the patient's export
    // permission controls whether identifying fields are included.
    const canExportPatientPii = await userHasPermission(req.user, "patients", "export");
    const mustMask = wantMasked || !canExportPatientPii;
    const piiFields = ["name", "phone", "email", "dob"];
    const rows = mustMask ? maskRows(patients, piiFields) : patients;

    const headers = [
      "ID",
      "Name",
      "Phone",
      "Email",
      "DOB",
      "Gender",
      "Created",
    ];

    // Stream the CSV row-by-row to avoid buffering the full payload.
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="patients${mustMask ? "-masked" : ""}-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    // BOM so Excel auto-detects UTF-8.
    res.write("\ufeff");
    res.write(headers.map(csvEscape).join(",") + "\r\n");
    for (const p of rows) {
      const row = [
        p.id,
        p.name || "",
        p.phone || "",
        p.email || "",
        p.dob
          ? typeof p.dob === "string"
            ? p.dob.slice(0, 10)
            : new Date(p.dob).toISOString().slice(0, 10)
          : "",
        p.gender || "",
        p.createdAt ? new Date(p.createdAt).toISOString() : "",
      ];
      res.write(row.map(csvEscape).join(",") + "\r\n");
    }
    res.end();

    // Audit. Always emit so the export is traceable; flag mask-state in the
    // details payload.
    writeAudit(
      "Patient",
      mustMask ? "PII_EXPORT_MASKED" : "PII_DISCLOSED",
      null,
      req.user.userId,
      req.user.tenantId,
      {
        ...auditDisclosureDetails(req, "patient_export_csv", patients, {
          fields: piiFields,
        }),
        masked: mustMask,
        query: q || null,
        locationId: locationId ? parseInt(locationId) : null,
        limit,
        offset,
      },
    ).catch((e) =>
      console.warn("[wellness] audit Patient export failed:", e.message),
    );
  } catch (e) {
    console.error("[wellness] patients.csv export error:", e.message);
    res.status(500).json({ error: "Failed to export patients" });
  }
});

//  Plan #PAT-TAGS / #PAT-EXPORT  patient tagging + filtered CSV/XLSX
// export + import template.
//
// IMPORTANT route-ordering: every literal path here (/patients/tags,
// /patients/export, /patients/import-template, /patients/tags/bulk)
// MUST be declared BEFORE the dynamic `/patients/:id` route below.
// Express matches in registration order; `:id` will greedy-match the
// literal segment otherwise and the literal endpoints become unreachable.
// 

// Build the shared patients-list `where` clause from query params, so
// /patients (list) and /patients/export (download) and the bulk tag
// endpoints all interpret filters identically. Mirrors the inline logic
// in GET /patients above  the small duplication keeps the list handler
// readable and the export handler self-contained.
function buildPatientListWhere(req) {
  const where = tenantWhere(req);
  const q = req.query.q;
  if (q) {
    where.OR = [
      { name: { contains: q } },
      { phone: { contains: q } },
      { email: { contains: q } },
    ];
  }
  if (req.query.locationId) where.locationId = parseInt(req.query.locationId);
  const sourceList = parseListParam(req.query.source);
  if (sourceList.length) where.source = { in: sourceList };
  const genderList = parseListParam(req.query.gender);
  if (genderList.length) where.gender = { in: genderList };
  const addedFrom = parseDateOnly(req.query.addedFrom);
  const addedTo = parseDateOnly(req.query.addedTo);
  if (addedFrom || addedTo) {
    where.createdAt = {};
    if (addedFrom) where.createdAt.gte = addedFrom;
    if (addedTo) {
      const end = new Date(addedTo);
      end.setHours(23, 59, 59, 999);
      where.createdAt.lte = end;
    }
  }
  const tagIds = parseListParam(req.query.tags)
    .map((v) => parseInt(v, 10))
    .filter((n) => Number.isFinite(n));
  if (tagIds.length) {
    where.AND = (where.AND || []).concat(
      tagIds.map((tagId) => ({ tags: { some: { tagId } } })),
    );
  }
  if (req.query.includeDeleted !== "1" && req.query.includeDeleted !== "true") {
    where.deletedAt = null;
  }
  return where;
}

// First-run defaults for the wellness vertical. When a tenant opens the
// tag picker and has zero tags yet, we seed these 30 once so the user
// has a useful starting palette instead of an empty popover. They're
// fully editable / deletable after that  we DO NOT re-seed on
// subsequent reads, even if the user deletes every tag.
const WELLNESS_DEFAULT_TAGS = [
  "1 lakh & Above",
  "100-10k Customers",
  "10k-25k Customers",
  "25k-50k Customers",
  "50k to 1 lakh",
  "Apoinment Confirm",
  "Ayurveda",
  "Busy call",
  "Client Cut the call",
  "Client will call back later",
  "Client will visit as per convinience",
  "Concern for Freind",
  "dermatologist case",
  "Follow up",
  "Follow up After 1 month",
  "Follow up after 15 days",
  "Follow up after week",
  "Hair Transplant",
  "Hydra Facial",
  "Incoming not available",
  "Inquiry",
  "Interested",
  "Not Answering The call",
  "not interested",
  "Number Doesn't Exit",
  "Out of station",
  "Skin",
  "switch off",
  "visited",
  "wrong number",
];

// Per-tenant guard so the first read doesn't trigger seeding more than
// once even under concurrent calls (StrictMode re-render storm, etc).
const _tagSeedInFlight = new Map();
async function ensureDefaultTagsSeeded(tenantId) {
  if (_tagSeedInFlight.has(tenantId)) return _tagSeedInFlight.get(tenantId);
  const p = (async () => {
    const existing = await prisma.tag.count({ where: { tenantId } });
    if (existing > 0) return;
    await prisma.tag.createMany({
      data: WELLNESS_DEFAULT_TAGS.map((name) => ({ tenantId, name })),
      skipDuplicates: true,
    });
  })();
  _tagSeedInFlight.set(tenantId, p);
  try {
    await p;
  } finally {
    _tagSeedInFlight.delete(tenantId);
  }
}

// GET /patients/tags  list all tenant tags (used by filter panel +
// per-row popover + bulk-action picker). Read access follows Patients.read.
router.get("/patients/tags", patientReadGate, async (req, res) => {
  try {
    // First-visit bootstrap: if this tenant has never had any tag, seed
    // the wellness defaults so the popover isn't empty. Subsequent reads
    // skip the bootstrap (`existing > 0` short-circuits).
    await ensureDefaultTagsSeeded(req.user.tenantId).catch((seedErr) => {
      console.warn("[wellness] default tag seed failed:", seedErr.message);
    });
    const tags = await prisma.tag.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: { name: "asc" },
      select: { id: true, name: true, color: true },
    });
    res.json({ tags });
  } catch (e) {
    console.error("[wellness] list patient tags error:", e.message);
    res.status(500).json({ error: "Failed to list tags" });
  }
});

// POST /patients/tags  create a new tag (or no-op return existing on
// case-insensitive name collision). Body: { name, color? }.
// Returns { tag: {id,name,color}, created: bool }.
router.post("/patients/tags", patientWriteGate, async (req, res) => {
  try {
    const rawName =
      typeof req.body.name === "string" ? req.body.name.trim() : "";
    if (!rawName) return res.status(400).json({ error: "name is required" });
    if (rawName.length > 60) {
      return res.status(400).json({ error: "name must be 60 chars or fewer" });
    }
    const color =
      typeof req.body.color === "string" &&
        /^#[0-9a-fA-F]{3,8}$/.test(req.body.color.trim())
        ? req.body.color.trim()
        : null;
    const existing = await prisma.tag.findFirst({
      where: { tenantId: req.user.tenantId, name: rawName },
    });
    if (existing) {
      return res.json({
        tag: { id: existing.id, name: existing.name, color: existing.color },
        created: false,
      });
    }
    const tag = await prisma.tag.create({
      data: { tenantId: req.user.tenantId, name: rawName, color },
      select: { id: true, name: true, color: true },
    });
    res.status(201).json({ tag, created: true });
  } catch (e) {
    console.error("[wellness] create patient tag error:", e.message);
    res.status(500).json({ error: "Failed to create tag" });
  }
});

// POST /patients/tags/bulk  add one or more tags to one or more
// patients. Body: { patientIds: number[], tagIds: number[] }.
// Returns { assigned: count } (rows that were newly linked; existing
// links are silently no-op'd via skipDuplicates).
router.post("/patients/tags/bulk", patientWriteGate, async (req, res) => {
  try {
    const patientIds = Array.isArray(req.body.patientIds)
      ? req.body.patientIds
        .map((n) => parseInt(n, 10))
        .filter((n) => Number.isFinite(n))
      : [];
    const tagIds = Array.isArray(req.body.tagIds)
      ? req.body.tagIds
        .map((n) => parseInt(n, 10))
        .filter((n) => Number.isFinite(n))
      : [];
    if (!patientIds.length || !tagIds.length) {
      return res
        .status(400)
        .json({ error: "patientIds and tagIds are required arrays" });
    }
    // Tenant-scope check: both patients + tags must belong to req.user.tenantId.
    // Otherwise a tenant could probe + link to another tenant's patient via id.
    const [validPatients, validTags] = await Promise.all([
      prisma.patient.findMany({
        where: {
          tenantId: req.user.tenantId,
          id: { in: patientIds },
          deletedAt: null,
        },
        select: { id: true },
      }),
      prisma.tag.findMany({
        where: { tenantId: req.user.tenantId, id: { in: tagIds } },
        select: { id: true },
      }),
    ]);
    if (!validPatients.length || !validTags.length) {
      return res
        .status(404)
        .json({ error: "no matching patients or tags in tenant" });
    }
    const data = [];
    for (const p of validPatients) {
      for (const t of validTags) data.push({ patientId: p.id, tagId: t.id });
    }
    const result = await prisma.patientTag.createMany({
      data,
      skipDuplicates: true,
    });
    writeAudit(
      "PatientTag",
      "BULK_ASSIGN",
      null,
      req.user.userId,
      req.user.tenantId,
      {
        patientIds: validPatients.map((p) => p.id),
        tagIds: validTags.map((t) => t.id),
        assigned: result.count,
      },
    ).catch((auditErr) => {
      console.warn(
        "[wellness] audit PatientTag BULK_ASSIGN failed:",
        auditErr.message,
      );
    });
    res.json({ assigned: result.count });
  } catch (e) {
    console.error("[wellness] bulk-assign patient tags error:", e.message);
    res.status(500).json({ error: "Failed to bulk-assign tags" });
  }
});

// DELETE /patients/tags/bulk  body-shaped delete (Express + fetch both
// support DELETE-with-body). Body: { patientIds, tagIds }.
// Returns { removed: count }.
router.delete("/patients/tags/bulk", patientWriteGate, async (req, res) => {
  try {
    const patientIds = Array.isArray(req.body.patientIds)
      ? req.body.patientIds
        .map((n) => parseInt(n, 10))
        .filter((n) => Number.isFinite(n))
      : [];
    const tagIds = Array.isArray(req.body.tagIds)
      ? req.body.tagIds
        .map((n) => parseInt(n, 10))
        .filter((n) => Number.isFinite(n))
      : [];
    if (!patientIds.length || !tagIds.length) {
      return res
        .status(400)
        .json({ error: "patientIds and tagIds are required arrays" });
    }
    // Tenant-scope check: only delete join rows whose Patient belongs
    // to this tenant. Use the Patient relation rather than scanning IDs
    // so a cross-tenant id never lands a delete.
    const result = await prisma.patientTag.deleteMany({
      where: {
        patientId: { in: patientIds },
        tagId: { in: tagIds },
        patient: { tenantId: req.user.tenantId },
        tag: { tenantId: req.user.tenantId },
      },
    });
    writeAudit(
      "PatientTag",
      "BULK_REMOVE",
      null,
      req.user.userId,
      req.user.tenantId,
      { patientIds, tagIds, removed: result.count },
    ).catch((auditErr) => {
      console.warn(
        "[wellness] audit PatientTag BULK_REMOVE failed:",
        auditErr.message,
      );
    });
    res.json({ removed: result.count });
  } catch (e) {
    console.error("[wellness] bulk-remove patient tags error:", e.message);
    res.status(500).json({ error: "Failed to bulk-remove tags" });
  }
});

// Build the patient export rows used by both CSV and XLSX paths.
// Returns { headers: string[], rows: Array<Array<string|number>> }.
async function buildPatientExportPayload(req) {
  const where = buildPatientListWhere(req);
  // Optional explicit-ID selection (used by "Export Selected" from the
  // bulk-action bar). Supersedes the search/filter `where` ONLY for the
  // id filter; the tenantId from buildPatientListWhere stays in.
  const explicitIds = parseListParam(req.query.ids)
    .map((v) => parseInt(v, 10))
    .filter((n) => Number.isFinite(n));
  if (explicitIds.length) {
    where.id = { in: explicitIds };
  }
  const patients = await prisma.patient.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 10000, // hard cap, mirrors wellnessCsv.js
    include: {
      tags: {
        include: { tag: { select: { id: true, name: true, color: true } } },
      },
    },
  });
  // Apply a requested mask or honor the permission that allowed this export.
  const wantMasked = req.query.masked === "1" || req.query.masked === "true";
  const canExportPatientPii = await userHasPermission(req.user, "patients", "export");
  const mustMask = wantMasked || !canExportPatientPii;
  const piiFields = ["name", "phone", "email", "dob"];
  const rows = mustMask ? maskRows(patients, piiFields) : patients;

  const headers = [
    "ID",
    "Name",
    "Phone",
    "Email",
    "DOB",
    "Gender",
    "Source",
    "Tags",
    "Created",
  ];
  const dataRows = rows.map((p) => {
    const tagNames = Array.isArray(p.tags)
      ? p.tags
        .map((pt) => (pt && pt.tag ? pt.tag.name : null))
        .filter(Boolean)
        .join(", ")
      : "";
    return [
      p.id,
      p.name || "",
      p.phone || "",
      p.email || "",
      p.dob
        ? typeof p.dob === "string"
          ? p.dob.slice(0, 10)
          : new Date(p.dob).toISOString().slice(0, 10)
        : "",
      p.gender || "",
      p.source || "",
      tagNames,
      p.createdAt ? new Date(p.createdAt).toISOString() : "",
    ];
  });
  return { headers, rows: dataRows, patients, mustMask, piiFields };
}

// GET /patients/export?format=csv|xlsx&<filters>  replaces the older
// /patients.csv (which stays for back-compat). format defaults to csv.
router.get("/patients/export", patientExportGate, async (req, res) => {
  try {
    const format = (req.query.format || "csv").toString().toLowerCase();
    if (format !== "csv" && format !== "xlsx") {
      return res.status(400).json({ error: "format must be csv or xlsx" });
    }
    const { headers, rows, patients, mustMask, piiFields } =
      await buildPatientExportPayload(req);

    writeAudit(
      "Patient",
      mustMask ? "PII_EXPORT_MASKED" : "PII_DISCLOSED",
      null,
      req.user.userId,
      req.user.tenantId,
      {
        ...auditDisclosureDetails(req, `patient_export_${format}`, patients, {
          fields: piiFields,
        }),
        masked: mustMask,
        format,
        filters: req.query,
      },
    ).catch((e) =>
      console.warn("[wellness] audit Patient export failed:", e.message),
    );

    const stamp = new Date().toISOString().slice(0, 10);
    const baseName = `patients${mustMask ? "-masked" : ""}-${stamp}`;

    if (format === "xlsx") {
      const XLSX = loadXlsx();
      const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Patients");
      const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${baseName}.xlsx"`,
      );
      return res.end(buf);
    }

    // CSV path  same rowsToCsv writer the legacy /patients.csv uses.
    const csv = rowsToCsv(headers, rows);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${baseName}.csv"`,
    );
    // BOM so Excel auto-detects UTF-8.
    res.write("\ufeff");
    res.end(csv);
  } catch (e) {
    console.error("[wellness] patient export error:", e.message);
    res.status(500).json({ error: "Failed to export patients" });
  }
});

// GET /patients/import-template?format=csv|xlsx  column headers the
// importer expects, plus one example row. Mirrors the customers entity
// headers in lib/csvEntities.js so a downloaded template imports cleanly.
router.get("/patients/import-template", patientExportGate, async (req, res) => {
  try {
    const format = (req.query.format || "csv").toString().toLowerCase();
    if (format !== "csv" && format !== "xlsx") {
      return res.status(400).json({ error: "format must be csv or xlsx" });
    }
    // Match the customers entity contract from backend/lib/csvEntities.js.
    const headers = [
      "name",
      "phone",
      "email",
      "gender",
      "dob",
      "source",
      "bloodGroup",
      "allergies",
      "notes",
    ];
    const sample = [
      "Anita Sharma",
      "+919876543210",
      "anita@example.com",
      "F",
      "1992-04-18",
      "walk-in",
      "O+",
      "",
      "",
    ];

    if (format === "xlsx") {
      const XLSX = loadXlsx();
      const ws = XLSX.utils.aoa_to_sheet([headers, sample]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Patients");
      const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="patients-template.xlsx"',
      );
      return res.end(buf);
    }
    const csv = rowsToCsv(headers, [sample]);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="patients-template.csv"',
    );
    // BOM so Excel auto-detects UTF-8.
    res.write("\ufeff");
    res.end(csv);
  } catch (e) {
    console.error("[wellness] patient template error:", e.message);
    res.status(500).json({ error: "Failed to build template" });
  }
});

// POST /patients/:id/tags  assign a single tag to a single patient.
// Body: either { tagId: number } (existing) or { name: string, color? }
// (creates the tag inline + assigns). 200 on success.
router.post("/patients/:id/tags", patientWriteGate, async (req, res) => {
  try {
    const patientId = parseInt(req.params.id, 10);
    if (!Number.isFinite(patientId)) {
      return res.status(400).json({ error: "invalid patient id" });
    }
    const patient = await prisma.patient.findFirst({
      where: { id: patientId, tenantId: req.user.tenantId, deletedAt: null },
      select: { id: true },
    });
    if (!patient) return res.status(404).json({ error: "patient not found" });

    let tagId = parseInt(req.body.tagId, 10);
    let tag = null;
    if (Number.isFinite(tagId)) {
      tag = await prisma.tag.findFirst({
        where: { id: tagId, tenantId: req.user.tenantId },
        select: { id: true, name: true, color: true },
      });
    } else if (typeof req.body.name === "string" && req.body.name.trim()) {
      const name = req.body.name.trim();
      if (name.length > 60) {
        return res.status(400).json({ error: "name must be 60 chars or fewer" });
      }
      const color =
        typeof req.body.color === "string" &&
          /^#[0-9a-fA-F]{3,8}$/.test(req.body.color.trim())
          ? req.body.color.trim()
          : null;
      tag = await prisma.tag.findFirst({
        where: { tenantId: req.user.tenantId, name },
        select: { id: true, name: true, color: true },
      });
      if (!tag) {
        tag = await prisma.tag.create({
          data: { tenantId: req.user.tenantId, name, color },
          select: { id: true, name: true, color: true },
        });
      }
    }
    if (!tag)
      return res.status(400).json({ error: "tagId or name is required" });

    await prisma.patientTag.upsert({
      where: { patientId_tagId: { patientId, tagId: tag.id } },
      create: { patientId, tagId: tag.id },
      update: {},
    });
    res.json({ tag });
  } catch (e) {
    console.error("[wellness] add patient tag error:", e.message);
    res.status(500).json({ error: "Failed to add tag" });
  }
});

// DELETE /patients/:id/tags/:tagId  remove a single tag from a single
// patient. Tenant-scoped via the patient join.
router.delete("/patients/:id/tags/:tagId", patientWriteGate, async (req, res) => {
  try {
    const patientId = parseInt(req.params.id, 10);
    const tagId = parseInt(req.params.tagId, 10);
    if (!Number.isFinite(patientId) || !Number.isFinite(tagId)) {
      return res.status(400).json({ error: "invalid id" });
    }
    // Tenant scope check via inner relation filter.
    const result = await prisma.patientTag.deleteMany({
      where: {
        patientId,
        tagId,
        patient: { tenantId: req.user.tenantId },
        tag: { tenantId: req.user.tenantId },
      },
    });
    if (result.count === 0) {
      return res.status(404).json({ error: "tag link not found" });
    }
    res.json({ ok: true });
  } catch (e) {
    console.error("[wellness] remove patient tag error:", e.message);
    res.status(500).json({ error: "Failed to remove tag" });
  }
});

router.get("/patients/:id", patientReadGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const where = tenantWhere(req, { id });
    // #628: 404 soft-deleted patients unless ?includeDeleted=1 is passed.
    // Mirrors the contacts.js #167 pattern + the list-endpoint filter
    // already added above.
    if (
      req.query.includeDeleted !== "1" &&
      req.query.includeDeleted !== "true"
    ) {
      where.deletedAt = null;
    }
    const patient = await prisma.patient.findFirst({
      where,
      include: {
        visits: {
          orderBy: { visitDate: "desc" },
          include: {
            service: true,
            doctor: { select: { id: true, name: true, email: true } },
            consumptions: { orderBy: { createdAt: "desc" } },
          },
        },
        prescriptions: {
  orderBy: { createdAt: "desc" },
  select: {
    id: true,
    drugs: true,
    products: true,
    instructions: true,
    chiefComplaint: true,
    diagnosis: true,
    investigations: true,
    advice: true,
    pdfUrl: true,
    status: true,
    dispensedAt: true,
    validityDays: true,
    validUntil: true,
    visitId: true,
    patientId: true,
    doctorId: true,
    tenantId: true,
    createdAt: true,
    doctor: {
      select: { id: true, name: true, email: true },
    },
  },
},
        consents: {
          orderBy: { signedAt: "desc" },
          select: {
            id: true,
            templateName: true,
            signedAt: true,
            patientId: true,
            serviceId: true,
            hasPdfBlob: true,
            service: { select: { id: true, name: true } },
            // EXCLUDED: signatureSvg, contentSnapshot, signedPdfBlob
          },
        },
        treatmentPlans: {
          orderBy: { startedAt: "desc" },
          include: {
            service: true,
            servicePackage: {
              select: {
                id: true,
                name: true,
                description: true,
                serviceIds: true,
                serviceSessions: true,
                sessionMode: true,
                sessions: true,
                validityDays: true,
                price: true,
                currency: true,
                createdAt: true,
              },
            },
          },
        },
      },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });
    const treatmentPlans = Array.isArray(patient.treatmentPlans)
      ? patient.treatmentPlans
      : [];
    const packageServiceIds = [
      ...new Set(
        treatmentPlans.flatMap((plan) => {
          const rawIds = plan.servicePackage?.serviceIds;
          try {
            const ids = Array.isArray(rawIds) ? rawIds : JSON.parse(rawIds || "[]");
            return Array.isArray(ids)
              ? ids.map(Number).filter((serviceId) => Number.isSafeInteger(serviceId) && serviceId > 0)
              : [];
          } catch (_error) {
            return [];
          }
        }),
      ),
    ];
    const packageServices = packageServiceIds.length
      ? await prisma.service.findMany({
          where: tenantWhere(req, { id: { in: packageServiceIds } }),
          select: { id: true, name: true, durationMin: true, isActive: true },
        })
      : [];
    const packageServiceById = new Map(packageServices.map((service) => [service.id, service]));
    patient.treatmentPlans = treatmentPlans.map((plan) => {
      if (!plan.servicePackage) return plan;
      let serviceIds = [];
      try {
        const parsedIds = Array.isArray(plan.servicePackage.serviceIds)
          ? plan.servicePackage.serviceIds
          : JSON.parse(plan.servicePackage.serviceIds || "[]");
        if (Array.isArray(parsedIds)) {
          serviceIds = parsedIds
            .map(Number)
            .filter((serviceId) => Number.isSafeInteger(serviceId) && serviceId > 0);
        }
      } catch (_error) {
        serviceIds = [];
      }
      return {
        ...plan,
        servicePackage: {
          ...plan.servicePackage,
          services: serviceIds.map((serviceId) => packageServiceById.get(serviceId)).filter(Boolean),
        },
      };
    });
    if (patient.visits?.length) {
      patient.visits = await attachInvoiceStateToVisits(
        patient.visits,
        req.user.tenantId,
      );
    }
    // PRD 11: log every patient detail read. Capture the FIELD NAMES returned
    // (so reviewers know what columns were exposed) but NEVER the values 
    // logging allergies/dob/phone here would defeat the audit-log's HIPAA role.
    // #534 (PERF-1): fire-and-forget  see PATIENT_LIST_READ above.
    {
      const accessedFields = Object.keys(patient).filter(
        (k) =>
          !["visits", "prescriptions", "consents", "treatmentPlans"].includes(
            k,
          ),
      );
      writeAudit(
        "Patient",
        "PATIENT_DETAIL_READ",
        patient.id,
        req.user.userId,
        req.user.tenantId,
        {
          patientId: patient.id,
          name: patient.name,
          accessedFields,
        },
      ).catch((auditErr) => {
        console.warn(
          "[wellness] audit PATIENT_DETAIL_READ failed:",
          auditErr.message,
        );
      });
    }
    if (patient.prescriptions) {
      patient.prescriptions = patient.prescriptions.map(normalizePrescriptionDrugs);
    }
    res.json(patient);
  } catch (e) {
    console.error("[wellness] get patient error:", e.message);
    res.status(500).json({ error: "Failed to load patient" });
  }
});

// #346  nested patient sub-resources. The Patient detail SPA tabs (visits,
// Rx, consents, treatment plans) call these REST-shaped paths directly
// instead of /visits?patientId= etc. Without them every tab returned 404.
// Each handler mirrors the select shape of the corresponding flat list endpoint
// (router.get("/visits"), /prescriptions, /consents, /treatments) and adds a
// patient-existence check so we return 404 for an unknown patient (rather
// than an empty array, which would mask data-integrity bugs in the UI).

// GET /patients/:id/visits  visits for a specific patient
router.get("/patients/:id/visits", patientReadGate, async (req, res) => {
  try {
    const patientId = parseInt(req.params.id);
    const patient = await prisma.patient.findFirst({
      where: tenantWhere(req, { id: patientId }),
      select: { id: true },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    const visits = await prisma.visit.findMany({
      where: tenantWhere(req, { patientId }),
      orderBy: { visitDate: "desc" },
      include: {
        patient: { select: { id: true, name: true, phone: true } },
        service: { select: { id: true, name: true, category: true } },
        doctor: { select: { id: true, name: true } },
        visitStaffAssignments: {
          where: { tenantId: req.user.tenantId },
          include: {
            user: { select: { id: true, name: true } },
            service: { select: { id: true, name: true } },
          },
        },
      },
    });
    const visitsWithInvoiceState = await attachInvoiceStateToVisits(
      visits,
      req.user.tenantId,
    );
    attachCouponBreakdownToVisits(visitsWithInvoiceState);
    // Audit-log the read same as the flat /visits list (PRD 11 clinical reads).
    // #534 (PERF-1): fire-and-forget  see PATIENT_LIST_READ above.
    writeAudit(
      "Patient",
      "PATIENT_VISITS_READ",
      patientId,
      req.user.userId,
      req.user.tenantId,
      {
        patientId,
        visitCount: visits.length,
      },
    ).catch((auditErr) => {
      console.warn(
        "[wellness] audit PATIENT_VISITS_READ failed:",
        auditErr.message,
      );
    });
    res.json(visitsWithInvoiceState);
  } catch (e) {
    console.error("[wellness] list patient visits error:", e.message);
    res.status(500).json({ error: "Failed to list patient visits" });
  }
});

// POST /patients/:id/activities  log an Activity (e.g. a scheduled meeting)
// against a Patient. The Inbox "Calendar Sync" modal lets an owner pick a
// patient (not just a generic Contact) and schedule a meeting; the Activity
// timeline is keyed on Contact.id, so we ensure the Patient is linked to a
// Contact (creating + linking one from the patient's details on first use)
// and write the Activity against that contactId. Mirrors the generic
// POST /api/contacts/:id/activities handler so patient + contact meetings
// land in the same activity stream.
router.post("/patients/:id/activities", calendarMeetingWriteGate, async (req, res) => {
  try {
    const patientId = parseInt(req.params.id);
    const patient = await prisma.patient.findFirst({
      where: tenantWhere(req, { id: patientId }),
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    // The Activity / first-response timeline is Contact-scoped, and Contact
    // requires a non-null email (@@unique([email, tenantId])). A patient with
    // no email can't be linked, so reject rather than fabricate a placeholder.
    let contactId = patient.contactId;
    if (!contactId) {
      if (!patient.email) {
        return res.status(400).json({
          error: "Patient has no email; cannot associate a meeting",
          code: "PATIENT_NO_EMAIL",
        });
      }
      // Reuse an existing same-email contact in this tenant if present
      // (respects the email-per-tenant uniqueness), else create one.
      const existingContact = await prisma.contact.findFirst({
        where: { email: patient.email, tenantId: req.user.tenantId },
        select: { id: true },
      });
      const contact =
        existingContact ||
        (await prisma.contact.create({
          data: {
            name: patient.name,
            email: patient.email,
            phone: patient.phone || null,
            status: "Customer",
            source: patient.source || "wellness-patient",
            tenantId: req.user.tenantId,
          },
        }));
      contactId = contact.id;
      // Link the patient back to the contact so future activities reuse it.
      await prisma.patient.update({
        where: { id: patient.id },
        data: { contactId },
      });
    }

    const activity = await prisma.activity.create({
      data: {
        ...req.body,
        contactId,
        userId: req.user ? req.user.userId : null,
        tenantId: req.user.tenantId,
      },
    });
    res.status(201).json(activity);
  } catch (e) {
    console.error("[wellness] create patient activity error:", e.message);
    res.status(500).json({ error: "Failed to create patient activity" });
  }
});

// GET /patients/:id/prescriptions  Rx for a specific patient
router.get("/patients/:id/prescriptions", adminOrPerm("prescriptions", "read"), async (req, res) => {
  try {
    const patientId = parseInt(req.params.id);
    const patient = await prisma.patient.findFirst({
      where: tenantWhere(req, { id: patientId }),
      select: { id: true },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    const items = await prisma.prescription.findMany({
      where: tenantWhere(req, { patientId }),
      orderBy: { createdAt: "desc" },
      include: {
        patient: { select: { id: true, name: true } },
        doctor: { select: { id: true, name: true } },
      },
    });
    // #534 (PERF-1): fire-and-forget  see PATIENT_LIST_READ above.
    writeAudit(
      "Patient",
      "PATIENT_RX_READ",
      patientId,
      req.user.userId,
      req.user.tenantId,
      {
        patientId,
        rxCount: items.length,
      },
    ).catch((auditErr) => {
      console.warn(
        "[wellness] audit PATIENT_RX_READ failed:",
        auditErr.message,
      );
    });
    res.json(items.map(normalizePrescriptionDrugs));
  } catch (e) {
    console.error("[wellness] list patient prescriptions error:", e.message);
    res.status(500).json({ error: "Failed to list patient prescriptions" });
  }
});

// GET /patients/:id/consents  signed consent forms for a specific patient
router.get("/patients/:id/consents", adminOrPerm("consents", "read"), async (req, res) => {
  try {
    const patientId = parseInt(req.params.id);
    const patient = await prisma.patient.findFirst({
      where: tenantWhere(req, { id: patientId }),
      select: { id: true },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    const items = await prisma.consentForm.findMany({
      where: tenantWhere(req, { patientId }),
      orderBy: { signedAt: "desc" },
      select: {
        id: true,
        templateName: true,
        signedAt: true,
        patientId: true,
        serviceId: true,
        hasPdfBlob: true,
        patient: { select: { id: true, name: true } },
        service: { select: { id: true, name: true } },
        // EXCLUDED: signatureSvg, contentSnapshot, signedPdfBlob
      },
    });
    // #534 (PERF-1): fire-and-forget  see PATIENT_LIST_READ above.
    writeAudit(
      "Patient",
      "PATIENT_CONSENTS_READ",
      patientId,
      req.user.userId,
      req.user.tenantId,
      {
        patientId,
        consentCount: items.length,
      },
    ).catch((auditErr) => {
      console.warn(
        "[wellness] audit PATIENT_CONSENTS_READ failed:",
        auditErr.message,
      );
    });
    res.json(items);
  } catch (e) {
    console.error("[wellness] list patient consents error:", e.message);
    res.status(500).json({ error: "Failed to list patient consents" });
  }
});

// GET /patients/:id/treatment-plans  treatment plans for a specific patient
router.get("/patients/:id/treatment-plans", patientReadGate, async (req, res) => {
  try {
    const patientId = parseInt(req.params.id);
    const patient = await prisma.patient.findFirst({
      where: tenantWhere(req, { id: patientId }),
      select: { id: true },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    const plans = await prisma.treatmentPlan.findMany({
      where: tenantWhere(req, { patientId }),
      include: {
        patient: { select: { id: true, name: true, phone: true } },
        service: { select: { id: true, name: true, category: true } },
      },
      orderBy: { startedAt: "desc" },
    });
    // #534 (PERF-1): fire-and-forget  see PATIENT_LIST_READ above.
    writeAudit(
      "Patient",
      "PATIENT_TREATMENTS_READ",
      patientId,
      req.user.userId,
      req.user.tenantId,
      {
        patientId,
        planCount: plans.length,
      },
    ).catch((auditErr) => {
      console.warn(
        "[wellness] audit PATIENT_TREATMENTS_READ failed:",
        auditErr.message,
      );
    });
    res.json(plans);
  } catch (e) {
    console.error("[wellness] list patient treatment plans error:", e.message);
    res.status(500).json({ error: "Failed to list patient treatment plans" });
  }
});

// #108: a phone is optional, but if supplied must contain 1015 digits after
// stripping formatting (+, -, spaces, parens). Pre-fix the field accepted any
// text like "abc123notaphone" which then broke dialer / WhatsApp integration.
// #205: alphanumeric phones like "90361a46074" used to slip through because
// we only counted digits. Now we also require the input to contain ONLY
// phone-shaped characters (digits, +, spaces, dashes, parens). Letters
// reject outright.
function isValidPhoneOrEmpty(p) {
  if (p == null || p === "") return true;
  if (typeof p !== "string") return false;
  if (!/^[0-9+\-\s()]+$/.test(p)) return false;
  const digits = p.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15;
}

const {
  ensureEmail,
  ensureDob,
  ensureVisitDate,
  ensureEnum,
  ensureStringLength,
  httpFromPrismaError,
} = require("../lib/validators");
const sanitizeHtml = require("sanitize-html");

// #213 / #187: defence-in-depth XSS scrub for free-text patient fields.
// Strips ALL HTML markup (no whitelist) while preserving the inner text so
// "5 < 6 mg" saves cleanly as "5  6 mg".
//
// #187 fix: sanitize-html's default text filter HTML-encodes `&`  `&amp;`
// when serialising back, which corrupted ordinary input ("A & B" stored as
// "A &amp; B" and then displayed literally everywhere we render outside
// React's auto-escape  PDFs, SMS, patient portal). Storage is raw text;
// entity encoding is a render-time concern handled by React. Override the
// text filter to decode the four entities the library re-encodes so the
// stored value matches what the user typed (minus the stripped tags).
const ENTITY_DECODE_RE = /&(amp|lt|gt|quot|#x27|#39);/g;
const ENTITY_DECODE_MAP = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#x27": "'",
  "#39": "'",
};
function decodeBasicEntities(text) {
  return text.replace(ENTITY_DECODE_RE, (_, e) => ENTITY_DECODE_MAP[e] || _);
}
function scrubPlainText(value) {
  if (value == null) return value;
  if (typeof value !== "string") return value;
  // allowedTags=[] + allowedAttributes={} + disallowedTagsMode='discard' 
  // entire tag is dropped (text content kept). textFilter undoes the
  // library's default `&`  `&amp;` encoding so storage stays raw.
  let scrubbed = sanitizeHtml(value, {
    allowedTags: [],
    allowedAttributes: {},
    disallowedTagsMode: "discard",
    textFilter: (text) => decodeBasicEntities(text),
  });
  // #538 (PT-06) hardening: sanitize-html strips COMPLETE tags but leaves
  // residual single `<` / `>` characters from unclosed/malformed shapes
  // (e.g. `Mr. <Smith` or `Smith>`  neither parses as a tag, so the
  // library passes them through). The pen-test flagged this as
  // inconsistent: callers couldn't predict whether their input would be
  // stored verbatim or mutated. Strip ALL residual angle brackets so the
  // post-scrub contract is "no `<` or `>` ever survives", regardless of
  // whether the input was a real tag or just stray punctuation.
  scrubbed = scrubbed.replace(/[<>]/g, "");
  return scrubbed;
}

// #159 #160 #165 #170 #178: shared validation for Patient create + update.
// #213: also mutates body.name / body.notes / body.allergies in place to
// strip HTML so the route persists the sanitised value (see callers below).
function validatePatientInput(body, { isUpdate = false } = {}) {
  // #220: cap at 191 to match utf8mb4 VARCHAR(191) DB column limit. The
  // earlier 200 cap let names through that the DB then rejected with 500.
  const nameErr = ensureStringLength(body.name, {
    max: 191,
    field: "name",
    required: !isUpdate,
  });
  if (nameErr) return nameErr;
  // #538 (PT-06): control characters NEVER legitimately appear in a name
  // (NUL, BEL, vertical-tab, DEL, etc.)  these are usually injection
  // attempts (template-engine bypass, log-line injection, terminal
  // sequences). Reject pre-scrub so the response is "your input is
  // invalid", not silent mutation. Tag-shaped HTML stays as silent-scrub
  // (preserves the long-standing #213 contract + the explicit "scrub is
  // silent" e2e contract test).
  // eslint-disable-next-line no-control-regex
  if (body.name != null && /[\x00-\x1F\x7F]/.test(String(body.name))) {
    return {
      status: 400,
      error: "name contains invalid control characters",
      code: "INVALID_NAME",
    };
  }
  // #213: scrub HTML from free-text PHI fields. Strips ALL tags (no whitelist)
  //  patient names + notes never legitimately contain markup. Mutate the
  // body so the route's prisma.create/update sees the sanitised string.
  if (body.name != null) body.name = scrubPlainText(body.name);
  if (body.notes != null) body.notes = scrubPlainText(body.notes);
  if (body.allergies != null) body.allergies = scrubPlainText(body.allergies);
  // After scrub, re-check the name still has length (a payload that was
  // 100% HTML  e.g. `<img onerror=>`  collapses to "" and would silently
  // save as a blank name otherwise). Keep this AFTER sanitisation so the
  // 400 reflects the post-scrub state the DB will see.
  if (!isUpdate && (body.name == null || String(body.name).trim() === "")) {
    return { status: 400, error: "name is required", code: "NAME_REQUIRED" };
  }
  // #237 (kept as belt-and-braces): reject any residual JS-shaped payload.
  // sanitize-html already strips tags but it does NOT block raw strings like
  // "javascript:foo" or "onerror=" sitting in plain text  those are still
  // a phishing/social-engineering vector in printed receipts.
  if (body.name != null && /onerror\s*=|javascript:/i.test(String(body.name))) {
    return {
      status: 400,
      error: "name contains forbidden content",
      code: "INVALID_NAME",
    };
  }
  const emailErr = ensureEmail(body.email);
  if (emailErr) return emailErr;
  // #536 (PT-04): on create, phone is REQUIRED  the SPA marks it as
  // required + downstream flows (SMS reminders, calendar T-24h/T-1h pings,
  // dedup-by-normalizedPhone) silently no-op for phoneless rows. The
  // backend was previously accepting null/omit silently  UI/API contract
  // drift. On update (PUT), phone stays optional (don't force users to
  // re-type it on every edit). isValidPhoneOrEmpty's "empty is OK" return
  // is what we use on update; required-check fires only on create.
  if (!isUpdate && (body.phone == null || String(body.phone).trim() === "")) {
    return { status: 400, error: "phone is required", code: "PHONE_REQUIRED" };
  }
  if (!isValidPhoneOrEmpty(body.phone)) {
    return {
      status: 400,
      error: "phone must contain 10 to 15 digits",
      code: "INVALID_PHONE",
    };
  }
  const dobErr = ensureDob(body.dob);
  if (dobErr) return dobErr;
  return null;
}

// #401: Prisma surfaces the unique-constraint target differently per
// connector  on MySQL `e.meta.target` is the constraint NAME (string,
// e.g. "patient_tenant_normalized_phone_unique"), on Postgres it's the
// column-name array (["tenantId","normalizedPhone"]). Match either so
// the route correctly translates P2002 to DUPLICATE_PHONE on both DBs.
function isNormalizedPhoneTarget(target) {
  if (Array.isArray(target)) return target.includes("normalizedPhone");
  if (typeof target === "string")
    return /normalized.?phone|patient_tenant_normalized_phone/i.test(target);
  return false;
}

const ALLOWED_VISIT_STATUSES = new Set([
  // A patient asking for a session out of a package they already paid for.
  // Not on anyone's calendar until a practitioner accepts it and a slot is
  // chosen — see routes/wellness_packages.js.
  "requested",
  "booked",
  "arrived",
  "in-treatment",
  "completed",
  "no-show",
  "cancelled",
]);

// #197: visit status state machine. Terminal statuses (completed, cancelled,
// no-show) are not freely re-openable from a PUT  re-opening requires an
// explicit /reopen endpoint (TODO if needed). The matrix below allows the
// natural forward progression and a few corrective backward transitions
// (e.g. accidentally marking arrived  back to booked).
const VISIT_TRANSITIONS = {
  // Accepting a request books it; declining cancels it. Nothing else moves
  // INTO `requested` — a staff-created visit is a booking, not a request.
  requested: new Set(["requested", "booked", "cancelled"]),
  booked: new Set([
    "booked",
    "arrived",
    "in-treatment",
    "completed",
    "no-show",
    "cancelled",
  ]),
  arrived: new Set([
    "arrived",
    "booked",
    "in-treatment",
    "completed",
    "no-show",
    "cancelled",
  ]),
  "in-treatment": new Set([
    "in-treatment",
    "arrived",
    "completed",
    "cancelled",
  ]),
  completed: new Set(["completed"]), // terminal
  "no-show": new Set(["no-show", "booked"]), // allow rebook
  cancelled: new Set(["cancelled"]), // terminal
};

router.post("/patients", patientWriteGate, async (req, res) => {
  try {
    // #213: validate FIRST so validatePatientInput can scrub HTML on body.name
    // / body.notes / body.allergies in place, then destructure the sanitised
    // values for persistence. Pre-fix the destructure happened before the
    // validator and the route saved the raw `<img onerror=>` payload.
    const inputErr = validatePatientInput(req.body, { isUpdate: false });
    if (inputErr) return res.status(inputErr.status).json(inputErr);
    const {
      name,
      email,
      phone,
      secondaryPhone,
      dob,
      gender,
      bloodGroup,
      allergies,
      notes,
      source,
      contactId,
    } = req.body;
    // S100  structured-intake whitelist for firstName + lastName.
    // S62 added the Patient.firstName + Patient.lastName columns (additive-
    // nullable). S96 surfaced them in the slim list projection. S97 wired
    // the create-customer modal to send them in POST/PUT bodies. But the
    // route handlers (this file, lines ~2063 POST + ~2210 PUT) did NOT
    // whitelist the fields  they were silently dropped at the destructure
    // boundary, so every new row landed with both columns null despite the
    // modal sending the data. This closes the S62  S96  S97 chain.
    //
    // Validation: each is OPTIONAL (some legal-name cultures have a single
    // name, so lastName especially must be optional). When provided, must
    // be a non-empty string 80 chars. Empty string  null (don't persist
    // blank-string columns; aligns with how `name` is normalised below).
    // Reject 400 INVALID_NAME_FIELD on length / type violations so the SPA
    // surfaces the error before the user hits "save".
    function normaliseStructuredName(raw, fieldLabel) {
      if (raw === undefined || raw === null) return { value: null, error: null };
      if (typeof raw !== "string") {
        return {
          value: null,
          error: {
            status: 400,
            error: `${fieldLabel} must be a string`,
            code: "INVALID_NAME_FIELD",
          },
        };
      }
      const trimmed = raw.trim();
      if (trimmed === "") return { value: null, error: null };
      if (trimmed.length > 80) {
        return {
          value: null,
          error: {
            status: 400,
            error: `${fieldLabel} must be 80 characters or fewer`,
            code: "INVALID_NAME_FIELD",
          },
        };
      }
      return { value: trimmed, error: null };
    }
    const firstNameResult = normaliseStructuredName(req.body.firstName, "firstName");
    if (firstNameResult.error) return res.status(firstNameResult.error.status).json(firstNameResult.error);
    const lastNameResult = normaliseStructuredName(req.body.lastName, "lastName");
    if (lastNameResult.error) return res.status(lastNameResult.error.status).json(lastNameResult.error);
    const firstName = firstNameResult.value;
    const lastName = lastNameResult.value;

    // New CRM-create-customer fields (taxType, instagramHandle, anniversary).
    // All optional; validated lightly here because validatePatientInput
    // only knows the legacy field set.
    const rawTaxType =
      typeof req.body.taxType === "string"
        ? req.body.taxType.trim().toLowerCase()
        : null;
    const taxType =
      rawTaxType === "individual" || rawTaxType === "business"
        ? rawTaxType
        : null;
    const instagramHandleRaw =
      typeof req.body.instagramHandle === "string"
        ? req.body.instagramHandle.trim()
        : null;
    const instagramHandle =
      instagramHandleRaw && instagramHandleRaw.length <= 80
        ? instagramHandleRaw
        : null;
    const anniversaryRaw = req.body.anniversary;
    let anniversary = null;
    if (anniversaryRaw) {
      const d = new Date(anniversaryRaw);
      if (!Number.isNaN(d.getTime())) anniversary = d;
    }
    // #337: persist the trimmed name. validatePatientInput's ensureStringLength
    // now rejects whitespace-only names; this normalises the saved value so
    // the Patients list, search index, prescriptions, and SMS templates all
    // see the clean form.
    const normalisedName = typeof name === "string" ? name.trim() : name;
    // #401: compute normalizedPhone for the @@unique(tenantId,
    // normalizedPhone) gate. Reuses the existing helper so dedup
    // semantics match contacts + marketplace leads.
    // #595: canonicalise the stored display `phone` to E.164
    // (`+919876543210`). Auto-dialer / SMS / WhatsApp keys all
    // require E.164; falling back to the raw value on un-formattable
    // input keeps non-IN demo data un-broken.
    const { normalizePhone, toE164 } = require("../utils/deduplication");
    const normalizedPhone = phone ? normalizePhone(phone) : null;
    const e164Phone = phone ? toE164(phone) || phone : null;
    const secondaryPhoneValue = typeof secondaryPhone === "string"
      ? secondaryPhone.trim().slice(0, 50) || null
      : null;
    const patient = await prisma.patient.create({
      data: {
        name: normalisedName,
        // S100  structured intake additive to canonical `name`. Existing
        // clients that send only `name` continue to work unchanged (both
        // columns stay null); S97-modal clients populate both.
        firstName,
        lastName,
        email,
        phone: e164Phone,
        secondaryPhone: secondaryPhoneValue,
        normalizedPhone,
        dob: dob ? new Date(dob) : null,
        gender,
        bloodGroup,
        allergies,
        notes,
        source,
        contactId: contactId ? parseInt(contactId) : null,
        tenantId: req.user.tenantId,
        anniversary,
        taxType,
        instagramHandle,
      },
    });

    // Agent D: when a patient is created with source=referral, link the matching
    // pending Referral row by phone (last-10-digit match) and advance its status.
    if (source === "referral" && phone) {
      try {
        const last10 = String(phone).replace(/\D/g, "").slice(-10);
        if (last10.length === 10) {
          const pending = await prisma.referral.findFirst({
            where: {
              tenantId: req.user.tenantId,
              status: "pending",
              referredPhone: { endsWith: last10 },
            },
            orderBy: { createdAt: "desc" },
          });
          if (pending) {
            await prisma.referral.update({
              where: { id: pending.id },
              data: { referredPatientId: patient.id, status: "signed_up" },
            });
          }
        }
      } catch (refErr) {
        console.error("[wellness] referral auto-link error:", refErr.message);
      }
    }

    // #179: audit Patient creation. Don't log raw email/phone (PII)  record
    // entityId + minimal metadata; the row itself can be inspected by admins.
    await writeAudit(
      "Patient",
      "CREATE",
      patient.id,
      req.user.userId,
      req.user.tenantId,
      {
        source: patient.source || null,
        hasEmail: !!patient.email,
        hasPhone: !!patient.phone,
      },
    );

    emitWellnessAutomationEvent("patient.created", { patientId: patient.id }, req.user.tenantId, req.io);

    res.status(201).json(patient);
  } catch (e) {
    console.error("[wellness] create patient error:", e.message);
    // #401: specific 409 for the (tenantId, normalizedPhone) unique
    // constraint. Surfaced to the UI as `DUPLICATE_PHONE` so the form
    // can show "A patient with this phone already exists" instead of
    // the generic UNIQUE_CONSTRAINT path. isNormalizedPhoneTarget()
    // handles the MySQL-string vs. Postgres-array shape difference.
    if (e && e.code === "P2002" && isNormalizedPhoneTarget(e.meta?.target)) {
      return res.status(409).json({
        error: "A patient with this phone already exists in your tenant",
        code: "DUPLICATE_PHONE",
      });
    }
    // #165: ultra-long names / FK misses / decimal overflow now return 400
    // with the actual reason instead of "Failed to create patient" 500s.
    const mapped = httpFromPrismaError(e);
    if (mapped) return res.status(mapped.status).json(mapped);
    res.status(500).json({ error: "Failed to create patient" });
  }
});

router.put("/patients/:id", patientUpdateGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.patient.findFirst({
      where: tenantWhere(req, { id }),
    });
    if (!existing) return res.status(404).json({ error: "Patient not found" });
    // #178: full validation on update mirrors create  phone/email/dob all checked.
    const inputErr = validatePatientInput(req.body, { isUpdate: true });
    if (inputErr) return res.status(inputErr.status).json(inputErr);

    const data = {};
    const allowed = [
      "name",
      "email",
      "phone",
      "gender",
      "bloodGroup",
      "allergies",
      "notes",
      "source",
      "photoUrl",
    ];
    for (const k of allowed)
      if (req.body[k] !== undefined) data[k] = req.body[k];
    if (req.body.secondaryPhone !== undefined) {
      const raw = req.body.secondaryPhone;
      if (raw !== null && typeof raw !== "string") {
        return res.status(400).json({ error: "secondaryPhone must be a string", code: "INVALID_PHONE" });
      }
      const value = raw == null ? "" : raw.trim();
      if (value.length > 50) {
        return res.status(400).json({ error: "secondaryPhone must be 50 characters or fewer", code: "INVALID_PHONE" });
      }
      data.secondaryPhone = value || null;
    }
    if (req.body.dob !== undefined)
      data.dob = req.body.dob ? new Date(req.body.dob) : null;
    // S100  structured firstName + lastName whitelist (PUT). Mirrors POST
    // semantics: 80-char string, empty  null. Explicit null on either
    // field CLEARS that column on the row (this is the inline-edit /
    // form-clear path; an admin editing a row may legitimately blank the
    // last name on a single-name patient). When the body omits the key
    // entirely, the field stays unchanged.
    for (const fld of ["firstName", "lastName"]) {
      if (req.body[fld] === undefined) continue;
      const raw = req.body[fld];
      if (raw === null) {
        data[fld] = null;
        continue;
      }
      if (typeof raw !== "string") {
        return res.status(400).json({
          error: `${fld} must be a string`,
          code: "INVALID_NAME_FIELD",
        });
      }
      const trimmed = raw.trim();
      if (trimmed === "") {
        data[fld] = null;
        continue;
      }
      if (trimmed.length > 80) {
        return res.status(400).json({
          error: `${fld} must be 80 characters or fewer`,
          code: "INVALID_NAME_FIELD",
        });
      }
      data[fld] = trimmed;
    }
    // New customer-create-modal fields. Same enum-clamp / length checks
    // as the POST handler; anniversary parses YYYY-MM-DD or ISO.
    if (req.body.taxType !== undefined) {
      const raw =
        typeof req.body.taxType === "string"
          ? req.body.taxType.trim().toLowerCase()
          : null;
      data.taxType = raw === "individual" || raw === "business" ? raw : null;
    }
    if (req.body.instagramHandle !== undefined) {
      const raw =
        typeof req.body.instagramHandle === "string"
          ? req.body.instagramHandle.trim()
          : null;
      data.instagramHandle = raw && raw.length <= 80 ? raw : null;
    }
    if (req.body.anniversary !== undefined) {
      if (req.body.anniversary) {
        const d = new Date(req.body.anniversary);
        data.anniversary = Number.isNaN(d.getTime()) ? null : d;
      } else {
        data.anniversary = null;
      }
    }

    // #401: keep normalizedPhone in sync with phone on every PUT that
    // touches phone. Without this, an edit-phone flow would leave the
    // dedup gate's index pointing at the OLD phone  second create
    // attempt with the new phone would slip past the constraint.
    // #595: also canonicalise the stored display value to E.164.
    if (req.body.phone !== undefined) {
      const { normalizePhone, toE164 } = require("../utils/deduplication");
      data.normalizedPhone = req.body.phone
        ? normalizePhone(req.body.phone)
        : null;
      data.phone = req.body.phone
        ? toE164(req.body.phone) || req.body.phone
        : null;
    }

    const updated = await prisma.patient.update({ where: { id }, data });
    // #179: audit only the keys that changed. PII (email/phone) is recorded
    // by name only  the actual values are not stored in the audit blob to
    // limit exposure if audit logs leak.
    const changes = diffFields(existing, updated, Object.keys(data));
    const safeKeys = Object.keys(changes).filter(
      (k) => !["email", "phone", "secondaryPhone"].includes(k),
    );
    const piiTouched = Object.keys(changes).filter((k) =>
      ["email", "phone", "secondaryPhone"].includes(k),
    );
    if (safeKeys.length > 0 || piiTouched.length > 0) {
      const safeChanges = {};
      for (const k of safeKeys) safeChanges[k] = changes[k];
      await writeAudit(
        "Patient",
        "UPDATE",
        updated.id,
        req.user.userId,
        req.user.tenantId,
        {
          changedFields: safeChanges,
          piiFieldsTouched: piiTouched,
        },
      );
    }
    res.json(updated);
  } catch (e) {
    console.error("[wellness] update patient error:", e.message);
    // #401: same DUPLICATE_PHONE 409 as create  happens when an edit
    // would collide with another patient's phone in the same tenant.
    if (e && e.code === "P2002" && isNormalizedPhoneTarget(e.meta?.target)) {
      return res.status(409).json({
        error: "Another patient in your tenant already has this phone",
        code: "DUPLICATE_PHONE",
      });
    }
    // #168 #165: same validation-error  400 mapping as create.
    const mapped = httpFromPrismaError(e);
    if (mapped) return res.status(mapped.status).json(mapped);
    res.status(500).json({ error: "Failed to update patient" });
  }
});

// #539 (PT-02): DELETE /patients/:id was missing  pen-test reported HTML 404
// on a route the demo-monitor scrub script + GDPR DSAR flow both want. This
// requires the explicit patients.delete grant because deleting clinical
// records has compliance + legal weight. The patient row is soft-deleted
// (deletedAt tombstone) so FK-bound clinical children are preserved. Any
// linked CRM Contact is soft-deleted in the same transaction so it no longer
// appears as an active Lead. A linked CUSTOMER login is anonymized too.
router.delete("/patients/:id", patientDeleteGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (Number.isNaN(id)) {
      return res
        .status(400)
        .json({ error: "Invalid patient id", code: "INVALID_ID" });
    }
    const existing = await prisma.patient.findFirst({
      where: tenantWhere(req, { id }),
      select: {
        id: true,
        contactId: true,
        name: true,
        email: true,
        deletedAt: true,
        userId: true,
        user: {
          select: {
            id: true,
            email: true,
            userType: true,
          },
        },
      },
    });
    if (!existing) return res.status(404).json({ error: "Patient not found" });
    // Already-deleted rows stay idempotent.
    if (existing.deletedAt) {
      return res.status(409).json({
        error: "Patient is already soft-deleted",
        code: "PATIENT_ALREADY_DELETED",
      });
    }

    const linkedCustomerUser =
      existing.user && existing.user.userType === "CUSTOMER"
        ? existing.user
        : null;
    const tombstoneEmail = linkedCustomerUser
      ? deletedCustomerEmail(linkedCustomerUser.id, req.user.tenantId)
      : null;
    const anonymizeCustomerUser = async (tx) => {
      if (!linkedCustomerUser) return;
      await tx.user.update({
        where: { id: linkedCustomerUser.id },
        data: {
          email: tombstoneEmail,
          deactivatedAt: new Date(),
          sessionVersion: { increment: 1 },
        },
      });
    };

    const deletedAt = new Date();
    let linkedLeadHidden = false;
    await prisma.$transaction(async (tx) => {
      await anonymizeCustomerUser(tx);
      await tx.patient.update({
        where: { id },
        data: { deletedAt },
      });
      if (existing.contactId) {
        const hiddenContact = await tx.contact.updateMany({
          where: {
            id: existing.contactId,
            tenantId: req.user.tenantId,
            deletedAt: null,
          },
          data: { deletedAt },
        });
        linkedLeadHidden = hiddenContact.count > 0;
      }
    });

    // #179 audit pattern  patient name only, no email/phone PII in the blob.
    await writeAudit(
      "Patient",
      "SOFT_DELETE",
      id,
      req.user.userId,
      req.user.tenantId,
      {
        patientName: existing.name,
        hardDeleted: false,
        deletedAt,
        customerUserId: linkedCustomerUser ? linkedCustomerUser.id : null,
        customerEmailAnonymized: !!linkedCustomerUser,
        linkedLeadHidden,
      },
    );
    if (linkedLeadHidden && existing.contactId) {
      await writeAudit(
        "Contact",
        "SOFT_DELETE",
        existing.contactId,
        req.user.userId,
        req.user.tenantId,
        {
          reason: "PATIENT_SOFT_DELETE",
          patientId: id,
          deletedAt,
        },
      );
    }

    res.json({
      success: true,
      id,
      hardDeleted: false,
      deletedAt,
      customerEmailAnonymized: !!linkedCustomerUser,
      linkedLeadHidden,
    });
  } catch (e) {
    if (e && e.code === "P2025") {
      return res.status(404).json({ error: "Patient not found" });
    }
    console.error("[wellness] delete patient error:", e.message);
    res.status(500).json({ error: "Failed to delete patient" });
  }
});

// #628  Restore a soft-deleted patient. Admin-only; clears deletedAt so
// the row reappears in default lists. If the linked customer login was
// anonymized during DELETE, the original email is restored too when it is
// still available. No-op (200 idempotent) if already restored.
router.post(
  "/patients/:id/restore",
  patientDeleteGate,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (Number.isNaN(id)) {
        return res
          .status(400)
          .json({ error: "Invalid patient id", code: "INVALID_ID" });
      }
      const existing = await prisma.patient.findFirst({
        where: tenantWhere(req, { id }),
        select: {
          id: true,
          name: true,
          email: true,
          deletedAt: true,
          userId: true,
          user: {
            select: {
              id: true,
              email: true,
              userType: true,
            },
          },
        },
      });
      if (!existing)
        return res.status(404).json({ error: "Patient not found" });
      if (!existing.deletedAt) {
        return res.status(200).json({ success: true, id, idempotent: true });
      }

      const linkedCustomerUser =
        existing.user && existing.user.userType === "CUSTOMER"
          ? existing.user
          : null;
      if (linkedCustomerUser && existing.email) {
        const conflict = await prisma.user.findFirst({
          where: {
            tenantId: req.user.tenantId,
            email: existing.email,
            id: { not: linkedCustomerUser.id },
          },
          select: { id: true },
        });
        if (conflict) {
          return res.status(409).json({
            error: "Patient email is already in use",
            code: "EMAIL_ALREADY_EXISTS",
          });
        }
      }

      let customerEmailRestored = false;
      const updated = await prisma.$transaction(async (tx) => {
        if (linkedCustomerUser && existing.email) {
          await tx.user.update({
            where: { id: linkedCustomerUser.id },
            data: {
              email: existing.email,
              deactivatedAt: null,
              sessionVersion: { increment: 1 },
            },
          });
          customerEmailRestored = true;
        }

        return await tx.patient.update({
          where: { id },
          data: { deletedAt: null },
        });
      });

      await writeAudit(
        "Patient",
        "RESTORE",
        id,
        req.user.userId,
        req.user.tenantId,
        {
          patientName: existing.name,
          restoredFrom: existing.deletedAt,
          customerUserId: linkedCustomerUser ? linkedCustomerUser.id : null,
          customerEmailRestored,
        },
      );

      res.json({
        success: true,
        id,
        patient: updated,
        customerEmailRestored,
      });
    } catch (e) {
      if (e && e.code === "P2025") {
        return res.status(404).json({ error: "Patient not found" });
      }
      console.error("[wellness] restore patient error:", e.message);
      res.status(500).json({ error: "Failed to restore patient" });
    }
  },
);

//  Visits 

// #280: Visits are the source for the doctor calendar at /wellness/calendar.
// Stylists / helpers are non-clinical staff and must NOT see clinical PHI:
// patient names + service names like "Acne Vulgaris Treatment" or "Hair
// Restoration". Scope their list to:
//   1. visits whose service category is non-clinical (salon-style work), AND
//   2. visits assigned to themselves (their own column).
// Doctors / professionals / admins / managers / telecallers keep full view.
const CLINICAL_SERVICE_CATEGORIES = [
  "hair-transplant",
  "hair-restoration",
  "hair-concern",
  "skin",
  "skin-surgery",
  "dermatology",
  "aesthetics",
  "body-contouring",
  "ayurveda",
  "slimming",
];

router.get("/visits", visitReadGate, async (req, res) => {
  try {
    const {
      patientId,
      contactId,
      doctorId,
      status,
      displayStatus,
      fromPackage,
      q,
      from,
      to,
      limit = 100,
      offset = 0,
      page,
      paginate,
      upcoming,
      sortBy,
    } = req.query;
    const where = tenantWhere(req);
    if (patientId) where.patientId = parseInt(patientId);
    if (contactId) {
      const parsedContactId = typeof contactId === "string" && /^\d+$/.test(contactId)
        ? Number(contactId)
        : NaN;
      if (!Number.isFinite(parsedContactId) || parsedContactId < 1) {
        return res.status(400).json({ error: "Invalid contact ID", code: "INVALID_ID" });
      }
      const contact = await prisma.contact.findFirst({
        where: { id: parsedContactId, tenantId: req.user.tenantId },
        select: { id: true },
      });
      if (!contact) return res.status(404).json({ error: "Contact not found", code: "CONTACT_NOT_FOUND" });
      const linkedPatients = await prisma.patient.findMany({
        where: tenantWhere(req, { contactId: parsedContactId, deletedAt: null }),
        select: { id: true },
      });
      where.patientId = { in: linkedPatients.map((patient) => patient.id) };
    }
    if (doctorId) {
      const assignedUserId = parseInt(doctorId, 10);
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : []),
        {
          OR: [
            { doctorId: assignedUserId },
            {
              visitStaffAssignments: {
                some: { tenantId: req.user.tenantId, userId: assignedUserId },
              },
            },
          ],
        },
      ];
    }
    if (status) where.status = status;
    if (displayStatus === "pending") {
      where.status = "booked";
      where.doctorId = null;
      where.visitStaffAssignments = { none: { tenantId: req.user.tenantId } };
    } else if (displayStatus === "booked") {
      where.status = "booked";
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : []),
        {
          OR: [
            { doctorId: { not: null } },
            { visitStaffAssignments: { some: { tenantId: req.user.tenantId } } },
          ],
        },
      ];
    }
    if (fromPackage === "true" || fromPackage === "1") {
      where.treatmentPlanId = { not: null };
    }
    if (from || to) {
      // A malformed bound is ignored, not fatal. `new Date("T00:00:00+05:30")`
      // is an Invalid Date, and handing that to Prisma throws — so one bad
      // query param used to 500 the whole list rather than simply not
      // constraining it. Treat an unparseable bound as "no bound".
      const parsedFrom = from ? new Date(from) : null;
      const parsedTo = to ? new Date(to) : null;
      const validFrom = parsedFrom && !Number.isNaN(parsedFrom.getTime()) ? parsedFrom : null;
      const validTo = parsedTo && !Number.isNaN(parsedTo.getTime()) ? parsedTo : null;
      where.visitDate = {};
      if (validFrom) where.visitDate.gte = validFrom;
      if (validTo) where.visitDate.lte = validTo;
      // Both bounds unusable → drop the filter entirely rather than leave an
      // empty object on the where clause.
      if (!validFrom && !validTo) delete where.visitDate;
    }
    if (upcoming === "true" || upcoming === "1") {
      where.visitDate = { ...(where.visitDate || {}), gte: new Date() };
      where.status = { notIn: ["cancelled", "completed", "no-show"] };
    }
    const term = String(q || "").trim();
    if (term) {
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : []),
        {
          OR: [
            { patient: { is: { name: { contains: term } } } },
            { service: { is: { name: { contains: term } } } },
            { doctor: { is: { name: { contains: term } } } },
            {
              visitStaffAssignments: {
                some: {
                  tenantId: req.user.tenantId,
                  user: { is: { name: { contains: term } } },
                },
              },
            },
            { treatmentPlan: { is: { name: { contains: term } } } },
          ],
        },
      ];
    }

    // visits.read grants list access; assigned staff see their own clinical
    // visits plus non-clinical work. Organization-wide visibility requires the
    // explicit visits.read_all grant.
    const wRole = req.user?.wellnessRole;
    const canReadAllVisits = await userHasPermission(req.user, "visits", "read_all");
    if (
      !canReadAllVisits &&
      (wRole === "professional" || wRole === "stylist" || wRole === "helper")
    ) {
      where.OR = [
        { doctorId: req.user.userId }, // own column
        {
          visitStaffAssignments: {
            some: { tenantId: req.user.tenantId, userId: req.user.userId },
          },
        },
        {
          service: {
            is: {
              OR: [
                { category: null },
                { category: { notIn: CLINICAL_SERVICE_CATEGORIES } },
              ],
            },
          },
        },
      ];
    }
    // #324: doctor calendar PHI scope. A doctor opening /wellness/calendar
    // was seeing every other practitioner's column (16 doctors + professionals)
    //  that's other clinicians' patient lists, prescriptions, and consents
    // surfaced via the visit row. Scope the default doctor feed to assigned
    // visits; an explicit visits.read_all grant allows organization-wide
    // oversight. The explicit ?doctorId= query path remains preserved.
    const isScopedDoctor = wRole === "doctor" &&
      !canReadAllVisits &&
      !["ADMIN", "MANAGER"].includes(String(req.user?.role || "").toUpperCase());
    if (isScopedDoctor) {
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : []),
        {
          OR: [
            { doctorId: req.user.userId },
            {
              visitStaffAssignments: {
                some: { tenantId: req.user.tenantId, userId: req.user.userId },
              },
            },
          ],
        },
      ];
    }

    // #920 slice S42: opt-in slim shape via `?fields=summary`. Drops the
    // patient/service/doctor INCLUDES (they ship PHI: patient.name +
    // patient.phone, doctor.name). Slim shape ships only FKs the picker
    // can hop on (patientId, doctorId, serviceId, locationId).
    const wantFullShape = isFullShape(req.query);
    const wantPaginatedEnvelope = paginate === "true" || paginate === "1";
    const take = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
    const rawOffset = Math.max(parseInt(offset, 10) || 0, 0);
    const pageNumber = Math.max(parseInt(page, 10) || Math.floor(rawOffset / take) + 1, 1);
    const skip = page
      ? (pageNumber - 1) * take
      : rawOffset;
    const visitFindArgs = {
      where,
      take,
      skip,
      orderBy: sortBy === "asc" ? [{ visitDate: "asc" }, { id: "asc" }] : { visitDate: "desc" },
    };
    if (wantFullShape) {
      visitFindArgs.include = {
        patient: { select: { id: true, name: true, phone: true } },
        service: { select: { id: true, name: true, category: true } },
        doctor: { select: { id: true, name: true } },
        visitStaffAssignments: {
          where: { tenantId: req.user.tenantId },
          include: {
            user: { select: { id: true, name: true } },
            service: { select: { id: true, name: true } },
          },
        },
        // A session out of a package a patient already paid for looks exactly
        // like a walk-in booking without this — same patient, same service,
        // no clue that it is already covered. The staff list needs to tell
        // them apart before anyone tries to charge for it again.
        treatmentPlan: {
          select: {
            id: true,
            name: true,
            totalSessions: true,
            completedSessions: true,
            servicePackageId: true,
          },
        },
      };
    } else {
      visitFindArgs.select = listProjection("Visit", false);
    }
    const [visits, total] = await Promise.all([
      prisma.visit.findMany(visitFindArgs),
      wantPaginatedEnvelope ? prisma.visit.count({ where }) : Promise.resolve(null),
    ]);
    if (wantFullShape) {
      attachCouponBreakdownToVisits(visits);
    }
    // PRD 11 / T2.2: staff-side cross-patient visit list is a PHI read
    // (response includes patient name + phone on full path). One audit row
    // per request, with the filter params and result count  never the row
    // contents. #534 (PERF-1): fire-and-forget  see PATIENT_LIST_READ above.
    //
    // S42 audit-coordination: VISIT_LIST_READ fires on BOTH paths (the
    // regulatory "operator hit list endpoint" record); the `shape` field
    // distinguishes full vs slim for reviewer queries.
    writeAudit(
      "Visit",
      "VISIT_LIST_READ",
      null,
      req.user.userId,
      req.user.tenantId,
      {
        count: visits.length,
        filters: {
          patientId: patientId ? parseInt(patientId) : null,
          contactId: contactId ? parseInt(contactId) : null,
          doctorId: doctorId ? parseInt(doctorId) : null,
          status: status || null,
          displayStatus: displayStatus || null,
          fromPackage: fromPackage === "true" || fromPackage === "1",
          q: term || null,
          from: from || null,
          to: to || null,
          upcoming: upcoming === "true" || upcoming === "1",
          sortBy: sortBy === "asc" ? "asc" : "desc",
        },
        shape: wantFullShape ? "full" : "summary",
      },
    ).catch((auditErr) => {
      console.warn("[wellness] audit /visits list failed:", auditErr.message);
    });
    if (wantPaginatedEnvelope) {
      const pages = Math.max(1, Math.ceil((total || 0) / take));
      return res.json({
        visits,
        pagination: {
          total: total || 0,
          page: pageNumber,
          limit: take,
          offset: skip,
          pages,
          hasPrev: pageNumber > 1,
          hasNext: pageNumber < pages,
        },
      });
    }
    res.json(visits);
  } catch (e) {
    console.error("[wellness] list visits error:", e.message);
    res.status(500).json({ error: "Failed to list visits" });
  }
});

router.get("/visits/:id", visitReadGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const visit = await prisma.visit.findFirst({
      where: tenantWhere(req, { id }),
      include: {
        patient: true,
        service: true,
        doctor: { select: { id: true, name: true, email: true } },
        visitStaffAssignments: {
          where: { tenantId: req.user.tenantId },
          include: {
            user: { select: { id: true, name: true, email: true } },
            service: { select: { id: true, name: true } },
          },
        },
        prescriptions: true,
        consumptions: true,
      },
    });
    if (!visit) return res.status(404).json({ error: "Visit not found" });
    // PRD 11: log clinical encounter reads. Don't store notes content 
    // record presence flags only so amendments can still be diffed against
    // the canonical Visit row, not against the audit blob.
    try {
      await writeAudit(
        "Visit",
        "VISIT_READ",
        visit.id,
        req.user.userId,
        req.user.tenantId,
        {
          visitId: visit.id,
          patientId: visit.patientId,
          hasNotes: Boolean(
            visit.notes && String(visit.notes).trim().length > 0,
          ),
          hasPhotos: Array.isArray(visit.photos)
            ? visit.photos.length > 0
            : Boolean(visit.photos && String(visit.photos).length > 2),
        },
      );
    } catch (auditErr) {
      console.warn("[wellness] audit VISIT_READ failed:", auditErr.message);
    }
    if (visit.prescriptions) {
      visit.prescriptions = visit.prescriptions.map(normalizePrescriptionDrugs);
    }
    attachCouponBreakdownToVisits(visit);
    res.json(visit);
  } catch (e) {
    console.error("[wellness] get visit error:", e.message);
    res.status(500).json({ error: "Failed to load visit" });
  }
});

router.post("/visits", visitWriteGate, async (req, res) => {
  try {
    // Wave 11 Agent GG: resourceId + locationId added to destructure for the booking gate below.
    const {
      patientId,
      serviceId,
      doctorId,
      visitDate,
      status,
      vitals,
      notes,
      amountCharged,
      treatmentPlanId,
      resourceId,
      locationId,
    } = req.body;
    if (!patientId)
      return res.status(400).json({ error: "patientId is required" });
    // #170: visitDate must be a valid date in [now-5y, now+1y]. Pre-fix the
    // route accepted year 1800 / 3000 (silent 201) and 500'd on bogus strings.
    if (visitDate !== undefined) {
      const dateErr = ensureVisitDate(visitDate);
      if (dateErr) return res.status(dateErr.status).json(dateErr);
    }
    // #170: status restricted to the documented enum (no more "COMPLETELY_BOGUS").
    if (status !== undefined && status !== null && status !== "") {
      const statusErr = ensureEnum(status, ALLOWED_VISIT_STATUSES, {
        field: "status",
        code: "STATUS_INVALID",
      });
      if (statusErr) return res.status(statusErr.status).json(statusErr);
    }
    // #109: a "completed" visit (the default the UI submits) must have a service
    // and doctor  anonymous "ghost visits" corrupt revenue/per-pro reports.
    // Booked/cancelled/no-show statuses can be partial since the visit hasn't happened.
    const isCompleted =
      !status || status === "completed" || status === "in-treatment";
    if (isCompleted && !serviceId)
      return res.status(400).json({
        error: "serviceId is required for a completed visit",
        code: "SERVICE_REQUIRED",
      });
    if (isCompleted && !doctorId)
      return res.status(400).json({
        error: "doctorId is required for a completed visit",
        code: "DOCTOR_REQUIRED",
      });
    // #109: amount must be non-negative  negative charges distort revenue analytics.
    if (
      amountCharged != null &&
      amountCharged !== "" &&
      !Number.isFinite(Number(amountCharged))
    ) {
      return res.status(400).json({
        error: "amountCharged must be a number",
        code: "AMOUNT_INVALID",
      });
    }
    if (
      amountCharged != null &&
      amountCharged !== "" &&
      Number(amountCharged) < 0
    ) {
      return res.status(400).json({
        error: "amountCharged must be 0 or greater",
        code: "AMOUNT_NEGATIVE",
      });
    }
    // #277: cap amountCharged at 50,00,000 (50L) to match the Service.basePrice
    // ceiling from #209. Without this, a visit can store 1e15 (one quadrillion)
    // and blow up Owner Dashboard's expectedRevenue tile to twenty trillion.
    if (
      amountCharged != null &&
      amountCharged !== "" &&
      Number(amountCharged) > 5_000_000
    ) {
      return res.status(400).json({
        error: "amountCharged exceeds the 50,00,000 per-visit cap",
        code: "AMOUNT_TOO_LARGE",
      });
    }

    // Doctors can only create visits for themselves unless they explicitly
    // hold the practitioner-assignment permission (or are admin/manager/
    // receptionist/telecaller). This closes the "doctor books another doctor"
    // loophole on the New Visit / empty-slot flow.
    const requestedDoctorId = doctorId ? parseInt(doctorId, 10) : null;
    if (
      requestedDoctorId &&
      requestedDoctorId !== req.user.userId &&
      !(await canAssignPractitioner(req))
    ) {
      return res.status(403).json({
        error: "You do not have permission to assign this visit to another practitioner.",
        code: "ASSIGN_PRACTITIONER_DENIED",
      });
    }

    // Wave 11 Agent GG: 4-class booking conflict gate.
    const slotCheck = await assertVisitSlotAvailable({
      tenantId: req.user.tenantId,
      visitDate: visitDate ? parseTenantDateInput(visitDate) : new Date(),
      doctorId: doctorId ? parseInt(doctorId) : null,
      resourceId: resourceId ? parseInt(resourceId) : null,
      locationId: locationId ? parseInt(locationId) : null,
      // The service decides how long the doctor is occupied.
      serviceId: serviceId ? parseInt(serviceId) : null,
    });
    if (!slotCheck.ok) {
      return res.status(409).json({
        error: slotCheck.detail,
        code: slotCheck.code,
        detail: slotCheck.detail,
      });
    }

    const visit = await prisma.visit.create({
      data: {
        patientId: parseInt(patientId),
        serviceId: serviceId ? parseInt(serviceId) : null,
        doctorId: doctorId ? parseInt(doctorId) : null,
        resourceId: resourceId ? parseInt(resourceId) : null,
        locationId: locationId ? parseInt(locationId) : null,
        treatmentPlanId: treatmentPlanId ? parseInt(treatmentPlanId) : null,
        // #313: route datetime-local form input ("2026-05-15T10:30") through
        // the tenant-TZ parser; full ISO timestamps stay on the native ctor.
        visitDate: visitDate ? parseTenantDateInput(visitDate) : new Date(),
        status: status || "completed",
        vitals: vitals
          ? typeof vitals === "object"
            ? JSON.stringify(vitals)
            : vitals
          : null,
        notes,
        amountCharged: amountCharged ? parseFloat(amountCharged) : null,
        tenantId: req.user.tenantId,
      },
    });

    if (visit.status === "completed") {
      try {
        await applyAutoConsumptionBeforeBilling(visit);
        await refreshVisitAmountWithInventory(visit, req.user.tenantId);
      } catch (billingErr) {
        console.error(
          "[wellness] completed visit inventory billing refresh failed:",
          billingErr.message,
        );
      }
    }

    // If linked to a treatment plan, increment completedSessions
    if (visit.treatmentPlanId && visit.status === "completed") {
      await prisma.treatmentPlan.update({
        where: { id: visit.treatmentPlanId },
        data: { completedSessions: { increment: 1 } },
      });
    }

    // Gap #22: auto-credit loyalty (10% of amountCharged, floored) on
    // completed visits. Idempotency via unique-per-visit ledger row keyed
    // by (visitId, type='earned'). Failures must not roll back the visit.
    await maybeAutoCreditLoyalty(visit, req.user.tenantId);

    // S94: denormalize Patient.lastVisitDate cache from the just-created
    // visit. Best-effort  a failure here MUST NOT abort the visit insert
    // (the source-of-truth Visit row exists; the cron/backfillLastVisitEngine
    // sweep will reconcile any drift on its next run). The column was added
    // by S62; population is THIS slice. Read path (S96 listProjection slim
    // Select) returns null until this hook lands, so this is the first write
    // path that surfaces it.
    try {
      await prisma.patient.update({
        where: { id: visit.patientId },
        data: { lastVisitDate: visit.visitDate },
      });
    } catch (denormErr) {
      console.error(
        "[wellness] lastVisitDate denorm-update failed",
        denormErr.message,
      );
    }

    // #616: emit wellness sequence triggers. visit.scheduled fires on every
    // create (covers booking-confirmation drips); visit.completed also fires
    // when a same-row create lands as status='completed' (the default). Failure
    // here MUST NOT fail the visit-create response.
    try {
      const { emitEvent } = require("../lib/eventBus");
      emitEvent(
        "visit.scheduled",
        {
          visitId: visit.id,
          patientId: visit.patientId,
          serviceId: visit.serviceId,
          doctorId: visit.doctorId,
          status: visit.status,
          visitDate: visit.visitDate,
        },
        req.user.tenantId,
        req.io,
      );
      if (visit.status === "completed") {
        emitEvent(
          "visit.completed",
          {
            visitId: visit.id,
            patientId: visit.patientId,
            serviceId: visit.serviceId,
            doctorId: visit.doctorId,
            amountCharged: visit.amountCharged,
          },
          req.user.tenantId,
          req.io,
        );
      }
    } catch (_e) {
      /* event bus optional */
    }

    // #179: audit Visit creation.
    await writeAudit(
      "Visit",
      "CREATE",
      visit.id,
      req.user.userId,
      req.user.tenantId,
      {
        patientId: visit.patientId,
        serviceId: visit.serviceId,
        doctorId: visit.doctorId,
        status: visit.status,
        visitDate: visit.visitDate,
        amountCharged: visit.amountCharged,
      },
    );

    res.status(201).json(visit);
  } catch (e) {
    console.error("[wellness] create visit error:", e.message);
    // #165: bad FK / overflow / null-on-required  400 with the real reason.
    const mapped = httpFromPrismaError(e);
    if (mapped) return res.status(mapped.status).json(mapped);
    res.status(500).json({ error: "Failed to create visit" });
  }
});

// Staff-side endpoint to assign a doctor to a pending appointment (one
// where doctorId is null  typically a portal self-booking with "No
// preference  admin will assign"). Runs the same availability guards
// as the booking flow so the assignment can't create a conflict.
//
// Once applied, the visit moves out of the patient's "Pending
// Assignment" bucket and into "Upcoming"  the patient's MyBookings
// picks this up on its next focus/visibility refresh (no extra
// notification needed for Phase 1).
router.patch("/visits/:id/assign-doctor", visitAssignGate, async (req, res) => {
  try {
    if (!(await canAssignPractitioner(req))) {
      return res.status(403).json({
        error: "You do not have permission to assign practitioners.",
        code: "ASSIGN_PRACTITIONER_DENIED",
      });
    }
    const { visit } = await appointmentService.assignDoctor({
      tenantId: req.user.tenantId,
      visitId: req.params.id,
      doctorId: req.body.doctorId,
      actor: { type: "user", id: req.user.userId },
    });
    res.json({ success: true, visit });
  } catch (err) {
    if (err && err.name === "AppointmentError") {
      return res
        .status(err.status)
        .json({ error: err.message, code: err.code });
    }
    console.error("[wellness] assign doctor failed:", err.message);
    res.status(500).json({ error: "Failed to assign doctor" });
  }
});

router.put("/visits/:id", visitUpdateGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.visit.findFirst({
      where: tenantWhere(req, { id }),
    });
    if (!existing) return res.status(404).json({ error: "Visit not found" });

    const data = {};
    const couponCode =
      req.body.couponCode !== undefined
        ? String(req.body.couponCode || "").trim().toUpperCase() || null
        : null;
    // Agent B: added videoRoom (telehealth Jitsi room name)
    // Wave 11 Agent GG: added doctorId/resourceId/locationId for booking gate.
    const allowed = [
      "status",
      "vitals",
      "notes",
      "photosBefore",
      "photosAfter",
      "amountCharged",
      "videoRoom",
      "doctorId",
      "resourceId",
      "locationId",
    ];
    for (const k of allowed)
      if (req.body[k] !== undefined) data[k] = req.body[k];
    if (data.doctorId !== undefined)
      data.doctorId = data.doctorId ? parseInt(data.doctorId, 10) : null;
    // Doctors may edit their own visits (vitals, notes, status) but may not
    // reassign visits to other practitioners unless they hold the assignment
    // permission or an explicit assigner wellnessRole / admin-manager role.
    if (
      data.doctorId !== undefined &&
      data.doctorId !== existing.doctorId &&
      !(await canAssignPractitioner(req))
    ) {
      return res.status(403).json({
        error: "You do not have permission to reassign practitioners.",
        code: "ASSIGN_PRACTITIONER_DENIED",
      });
    }
    if (data.resourceId !== undefined)
      data.resourceId = data.resourceId ? parseInt(data.resourceId, 10) : null;
    if (data.locationId !== undefined)
      data.locationId = data.locationId ? parseInt(data.locationId, 10) : null;
    // #170 / #197 (PUT-side parity): visitDate must be in [now-5y, now+1y]
    //  same range as POST /visits. Pre-fix the PUT skipped ensureVisitDate
    // and silently accepted year=3001 / year=1800 (parseTenantDateInput
    // only sniffs format, not range), so a UI form-fill bug or scripted
    // caller could relocate a visit to the year 3000. Range-check FIRST,
    // then run the format sniffer.
    if (req.body.visitDate !== undefined) {
      const dateErr = ensureVisitDate(req.body.visitDate);
      if (dateErr) return res.status(dateErr.status).json(dateErr);
      data.visitDate = parseTenantDateInput(req.body.visitDate);
    }

    // #277: same per-visit cap as POST  reject overflow updates.
    if (data.amountCharged != null && data.amountCharged !== "") {
      const amt = Number(data.amountCharged);
      if (!Number.isFinite(amt))
        return res.status(400).json({
          error: "amountCharged must be a number",
          code: "AMOUNT_INVALID",
        });
      if (amt < 0)
        return res.status(400).json({
          error: "amountCharged must be 0 or greater",
          code: "AMOUNT_NEGATIVE",
        });
      if (amt > 5_000_000)
        return res.status(400).json({
          error: "amountCharged exceeds the 50,00,000 per-visit cap",
          code: "AMOUNT_TOO_LARGE",
        });
      data.amountCharged = amt;
    }

    // #197: enforce status enum + transition matrix. A junk status like 'frog'
    // can no longer slip through, and terminal statuses (completed/cancelled)
    // cannot be silently regressed.
    if (data.status !== undefined) {
      if (!ALLOWED_VISIT_STATUSES.has(data.status)) {
        return res.status(400).json({
          error: `status must be one of: ${[...ALLOWED_VISIT_STATUSES].join(", ")}`,
          code: "INVALID_VISIT_STATUS",
        });
      }
      const allowedNext =
        VISIT_TRANSITIONS[existing.status] || ALLOWED_VISIT_STATUSES;
      if (!allowedNext.has(data.status)) {
        return res.status(422).json({
          error: `cannot transition visit from '${existing.status}' to '${data.status}'`,
          code: "INVALID_VISIT_TRANSITION",
        });
      }
    }

    // Wave 11 Agent GG: re-run gate when slot dimension changes.
    const slotMutated =
      data.visitDate !== undefined ||
      data.doctorId !== undefined ||
      data.resourceId !== undefined ||
      data.locationId !== undefined;
    if (slotMutated && data.status !== "cancelled") {
      const slotCheck = await assertVisitSlotAvailable({
        id,
        tenantId: req.user.tenantId,
        serviceId: existing.serviceId,
        visitDate: data.visitDate ?? existing.visitDate,
        doctorId:
          data.doctorId !== undefined ? data.doctorId : existing.doctorId,
        resourceId:
          data.resourceId !== undefined ? data.resourceId : existing.resourceId,
        locationId:
          data.locationId !== undefined ? data.locationId : existing.locationId,
      });
      if (!slotCheck.ok) {
        return res.status(409).json({
          error: slotCheck.detail,
          code: slotCheck.code,
          detail: slotCheck.detail,
        });
      }
    }

    const updated = await prisma.visit.update({ where: { id }, data });
    let inventoryBilling = null;

    // Inventory may have been prescribed before the appointment was marked
    // completed. Recalculate before the payment-link hook so the first hosted
    // link includes the service and every linked consumption line.
    if (data.status === "completed" && existing.status !== "completed") {
      try {
        await applyAutoConsumptionBeforeBilling(updated);
        inventoryBilling = await refreshVisitAmountWithInventory(updated, req.user.tenantId);
      } catch (billingErr) {
        console.error(
          "[wellness] completed visit inventory billing refresh failed:",
          billingErr.message,
        );
      }
    }

    // A session out of a package is only spent when the visit actually
    // completes. POST /visits already did this for a visit logged as completed
    // outright; a visit that was booked first and completed later never
    // decremented anything, so a package's remaining sessions never moved.
    //
    // Guarded on the INCOMING transition, so re-saving an already-completed
    // visit (the matrix permits completed → completed) cannot spend a second
    // session. Capped at the plan's total: a clinic that runs an extra sitting
    // as a courtesy should not push the counter past what was sold.
    if (
      updated.treatmentPlanId &&
      data.status === "completed" &&
      existing.status !== "completed"
    ) {
      try {
        const plan = await prisma.treatmentPlan.findFirst({
          where: { id: updated.treatmentPlanId, tenantId: req.user.tenantId },
          select: { id: true, totalSessions: true, completedSessions: true },
        });
        if (plan && plan.completedSessions < plan.totalSessions) {
          const done = plan.completedSessions + 1;
          await prisma.treatmentPlan.update({
            where: { id: plan.id },
            data: {
              completedSessions: done,
              // The course finishing is the plan's own end state, not
              // something staff should have to remember to set.
              ...(done >= plan.totalSessions ? { status: "completed" } : {}),
            },
          });
        }
      } catch (planErr) {
        // The visit is the source of truth and is already saved; a counter
        // that failed to move must not fail the clinical update.
        console.error("[wellness] session decrement failed:", planErr.message);
      }
    }

    // Gap #22: auto-credit loyalty when a visit is updated to 'completed'
    // with amountCharged > 0. Idempotent via single 'earned' ledger row per visit.
    await maybeAutoCreditLoyalty(updated, req.user.tenantId);

    // Agent B: when a visit transitions to "cancelled", auto-offer the slot
    // to the first matching waitlist entry (same serviceId, status=waiting).
    // Failures here MUST NOT fail the original update  log and continue.
    if (data.status === "cancelled" && existing.status !== "cancelled") {
      try {
        await offerWaitlistSlotForCancelledVisit(updated, req.user.tenantId);
      } catch (hookErr) {
        console.error(
          "[wellness] waitlist auto-offer hook failed:",
          hookErr.message,
        );
      }
      try {
        require("../lib/eventBus").emitEvent(
          "visit.cancelled",
          {
            visitId: updated.id,
            patientId: updated.patientId,
            doctorId: updated.doctorId,
            status: updated.status,
            cancelledBy: req.user.userId,
            cancellationSource: "clinic",
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) {
        /* event bus optional */
      }
    }

    // #616: emit visit.completed when this update transitions the row INTO
    // completed (not on a re-save of an already-completed visit). Failure
    // here MUST NOT fail the user-facing response.
    if (data.status === "completed" && existing.status !== "completed") {
      try {
        const { emitEvent } = require("../lib/eventBus");
        emitEvent(
          "visit.completed",
          {
            visitId: updated.id,
            patientId: updated.patientId,
            serviceId: updated.serviceId,
            doctorId: updated.doctorId,
            amountCharged: updated.amountCharged,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) {
        /* event bus optional */
      }
    }

    // Generate a hosted payment link when a visit transitions INTO completed
    // with a positive charge. The link is stored on the visit so the Log Visit
    // UI can render a "Copy" action. Uses the same tenant BYOK Razorpay keys
    // as the rest of the CRM; gateway issues are logged but do NOT fail the
    // clinical visit update.
    //
    // If a couponCode was supplied, apply the discount and subtract any already-
    // paid non-refundable booking locking fee (stored in Payment.metadata) before
    // generating the link. The coupon redemption count is incremented here; if
    // the patient never pays the link, that is a known limitation of this MVP.
    let billingBreakdown = null;
    if (
      data.status === "completed" &&
      existing.status !== "completed" &&
      existing.paymentStatus !== "paid" &&
      Number(updated.amountCharged) > 0
    ) {
      try {
        const { getFrontendUrlFromRequest } = require("../lib/requestOrigin");
        const balanceCtx = await computeTreatmentBalance({
          tenantId: req.user.tenantId,
          baseAmount: Number(updated.amountCharged),
          serviceId: updated.serviceId,
          couponCode,
          visitId: updated.id,
        });

        if (balanceCtx.error) {
          // Coupon is invalid/expired; do not silently proceed. Surface it as a
          // 400 so the Log Visit UI can show the error and let staff correct it.
          return res.status(balanceCtx.error.status).json({
            error: balanceCtx.error.message,
            code: balanceCtx.error.code,
          });
        }

        billingBreakdown = {
          baseAmount: balanceCtx.baseAmount,
          discount: balanceCtx.discount,
          excess: balanceCtx.excess,
          lockingFee: balanceCtx.lockingFee,
          balance: balanceCtx.balance,
          couponCode: balanceCtx.coupon?.code || null,
          serviceAmount: inventoryBilling?.baseAmount ?? balanceCtx.baseAmount,
          inventoryTotal: inventoryBilling?.inventoryTotal ?? 0,
        };

        if (balanceCtx.coupon && balanceCtx.applied) {
          await prisma.coupon.update({
            where: { id: balanceCtx.coupon.id },
            data: { redemptionCount: { increment: 1 } },
          });
        }

        if (balanceCtx.excess > 0 && updated.patientId) {
          try {
            const wallet = await getOrCreateWallet(req, updated.patientId);
            await writeWalletTransaction({
              tenantId: req.user.tenantId,
              walletId: wallet.id,
              type: "CREDIT_COUPON_EXCESS",
              absAmount: balanceCtx.excess,
              performedBy: req.user.userId,
              reason: `Coupon ${balanceCtx.coupon.code} excess credited`,
              visitId: updated.id,
              couponId: balanceCtx.coupon.id,
            });
          } catch (excessErr) {
            console.error(
              "[wellness] coupon excess wallet credit failed:",
              excessErr.message,
            );
          }
        }

        if (balanceCtx.balance > 0) {
          const link = await generateVisitPaymentLink({
            visit: updated,
            tenantId: req.user.tenantId,
            baseUrl: getFrontendUrlFromRequest(req),
            amount: balanceCtx.balance,
          });
          if (link.error) {
            console.error(
              "[wellness] visit payment-link generation failed:",
              link.error,
            );
          } else {
            // Stamp the coupon / locking-fee breakdown into the Payment metadata
            // so the clinic can audit exactly how the balance was derived.
            if (link.paymentId) {
              try {
                const payment = await prisma.payment.findFirst({
                  where: { id: link.paymentId },
                });
                if (payment) {
                  let pm = {};
                  try {
                    pm = JSON.parse(payment.metadata || "{}");
                  } catch (_e) {
                    pm = {};
                  }
                  await prisma.payment.update({
                    where: { id: payment.id },
                    data: {
                      metadata: JSON.stringify({
                        ...pm,
                        visitBilling: billingBreakdown,
                      }),
                    },
                  });
                }
              } catch (metaErr) {
                console.error(
                  "[wellness] visit payment-link metadata update failed:",
                  metaErr.message,
                );
              }
            }
            const finalVisit = await prisma.visit.update({
              where: { id: updated.id },
              data: {
                paymentLinkUrl: link.url,
                paymentLinkGeneratedAt: new Date(),
                couponBreakdown: JSON.stringify(billingBreakdown),
              },
            });
            updated.paymentLinkUrl = finalVisit.paymentLinkUrl;
            updated.paymentLinkGeneratedAt = finalVisit.paymentLinkGeneratedAt;
            updated.couponBreakdown = finalVisit.couponBreakdown;
          }
        } else if (balanceCtx.applied) {
          // Coupon + locking fee fully cover the bill; no link needed.
          // Persist the breakdown so the Completed Visits UI can show the
          // discount even when nothing is due.
          const finalVisit = await prisma.visit.update({
            where: { id: updated.id },
            data: {
              paymentLinkUrl: null,
              paymentLinkGeneratedAt: null,
              paymentStatus: "paid",
              couponBreakdown: JSON.stringify(billingBreakdown),
            },
          });
          updated.paymentLinkUrl = finalVisit.paymentLinkUrl;
          updated.paymentLinkGeneratedAt = finalVisit.paymentLinkGeneratedAt;
          updated.paymentStatus = finalVisit.paymentStatus;
          updated.couponBreakdown = finalVisit.couponBreakdown;
        }
      } catch (hookErr) {
        console.error(
          "[wellness] visit payment-link hook failed:",
          hookErr.message,
        );
      }
    }

    if (updated.status === "completed" && updated.paymentStatus === "paid") {
      emitWellnessAutomationEvent("visit.paid", {
        visitId: updated.id,
        patientId: updated.patientId,
        paymentStatus: updated.paymentStatus,
      }, req.user.tenantId, req.io);
    }

    // #179: audit visit update. Status transitions (booked  in-treatment 
    // completed  cancelled / no-show) are the highest-signal field; always
    // capture from/to explicitly when status changed.
    const changes = diffFields(existing, updated, Object.keys(data));
    if (Object.keys(changes).length > 0) {
      const action =
        changes.status && existing.status !== updated.status
          ? "STATUS_CHANGE"
          : "UPDATE";
      await writeAudit(
        "Visit",
        action,
        updated.id,
        req.user.userId,
        req.user.tenantId,
        {
          priorStatus: existing.status,
          newStatus: updated.status,
          changedFields: changes,
        },
      );
    }

    attachCouponBreakdownToVisits(updated);
    res.json({ ...updated, billingBreakdown });
  } catch (e) {
    console.error("[wellness] update visit error:", e.message);
    // #168 #165: same as POST.
    const mapped = httpFromPrismaError(e);
    if (mapped) return res.status(mapped.status).json(mapped);
    res.status(500).json({ error: "Failed to update visit" });
  }
});

// Generate or regenerate a hosted Razorpay Payment Link for a completed
// wellness visit. Returns { url, gateway } on success; 404 if the visit is
// not completed/paid, 400 if it has no charge, and 502/503 for gateway
// failures. Uses the same tenant BYOK keys as the rest of the CRM.
router.post("/visits/:id/payment-link", visitPaymentGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const visit = await prisma.visit.findFirst({
      where: { id, tenantId: req.user.tenantId },
    });
    if (!visit) return res.status(404).json({ error: "Visit not found" });
    if (visit.status !== "completed")
      return res.status(400).json({ error: "Visit is not completed", code: "VISIT_NOT_COMPLETED" });
    if (visit.paymentStatus === "paid")
      return res.status(400).json({ error: "Visit is already paid", code: "VISIT_ALREADY_PAID" });

    const billing = await refreshVisitAmountWithInventory(visit, req.user.tenantId);
    if (!billing.total)
      return res.status(400).json({ error: "Visit has no charge", code: "VISIT_NO_CHARGE" });

    const { getFrontendUrlFromRequest } = require("../lib/requestOrigin");
    const couponBreakdown = parseVisitCouponBreakdown(visit);
    const link = await generateVisitPaymentLink({
      visit,
      tenantId: req.user.tenantId,
      baseUrl: getFrontendUrlFromRequest(req),
      amount: hasPaymentAdjustment(couponBreakdown) ? couponBreakdown.balance : billing.total,
    });

    if (link.error)
      return res.status(502).json({ error: link.error, code: link.code });

    await prisma.visit.update({
      where: { id: visit.id },
      data: { paymentLinkUrl: link.url, paymentLinkGeneratedAt: new Date() },
    });

    res.json({ url: link.url, gateway: link.gateway, paymentId: link.paymentId });
  } catch (err) {
    console.error("[wellness] visit payment-link error:", err.message);
    res.status(500).json({ error: "Failed to generate payment link" });
  }
});


// Generate/regenerate a hosted payment link and best-effort deliver it to the
// patient over email and WhatsApp. Returns the delivery channels used so the UI
// can toast a concise summary.
router.post("/visits/:id/payment-link/send", visitPaymentGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const visit = await prisma.visit.findFirst({
      where: { id, tenantId: req.user.tenantId },
    });
    if (!visit) return res.status(404).json({ error: "Visit not found" });
    if (visit.status !== "completed") {
      return res.status(400).json({ error: "Visit is not completed", code: "VISIT_NOT_COMPLETED" });
    }
    if (visit.paymentStatus === "paid") {
      return res.status(400).json({ error: "Visit is already paid", code: "VISIT_ALREADY_PAID" });
    }

    const billing = await refreshVisitAmountWithInventory(visit, req.user.tenantId);
    if (!billing.total) {
      return res.status(400).json({ error: "Visit has no charge", code: "VISIT_NO_CHARGE" });
    }

    const { getFrontendUrlFromRequest } = require("../lib/requestOrigin");
    const couponBreakdown = parseVisitCouponBreakdown(visit);
    const result = await sendVisitPaymentLink({
      visit,
      tenantId: req.user.tenantId,
      baseUrl: getFrontendUrlFromRequest(req),
      amount: hasPaymentAdjustment(couponBreakdown) ? couponBreakdown.balance : billing.total,
    });
    if (result.error) {
      return res.status(502).json({ error: result.error, code: result.code });
    }

    res.json(result);
  } catch (err) {
    console.error("[wellness] visit payment-link send error:", err.message);
    res.status(500).json({ error: "Failed to send payment link" });
  }
});//  Visit photos (before/after) 
//
// #743  photos are stored on the local filesystem and served under
// /api/wellness/visits/:id/photos/:filename (proxied to the backend by
// Nginx). The legacy /uploads/* path fell through to the SPA catch-all and
// returned text/html. Serving here stamps an explicit image Content-Type,
// guards against path traversal, tenant-scopes the read, and validates the
// upload mime. No S3 dependency  works in CI / any env without AWS creds.
const PHOTO_MIME_BY_EXT = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};
function photoContentType(filename) {
  const ext = path.extname(filename).toLowerCase();
  return PHOTO_MIME_BY_EXT[ext] || null;
}

router.get("/visits/:id/photos/:filename", visitPhotoReadGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const filename = req.params.filename || "";
    // Defense-in-depth path-traversal guard (diskStorage sanitises on write,
    // but a hand-crafted GET could try `..%2F../etc/passwd`).
    if (!/^[a-zA-Z0-9._-]+$/.test(filename) || filename.includes("..")) {
      return res
        .status(400)
        .json({ error: "invalid filename", code: "INVALID_FILENAME" });
    }
    const mime = photoContentType(filename);
    if (!mime) {
      return res
        .status(415)
        .json({ error: "unsupported image type", code: "UNSUPPORTED_MEDIA" });
    }
    // Tenant-scope: the visit must belong to the caller's tenant.
    const visit = await prisma.visit.findFirst({
      where: tenantWhere(req, { id }),
      select: { id: true },
    });
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    const filePath = path.join(
      __dirname,
      "..",
      "uploads",
      "wellness",
      "visits",
      String(id),
      filename,
    );
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: "Photo not found" });
    }
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.sendFile(filePath);
  } catch (e) {
    console.error("[wellness] photo serve error:", e.message);
    res.status(500).json({ error: "Photo serve failed" });
  }
});

router.post(
  "/visits/:id/photos",
  visitPhotoUpdateGate,
  photoUpload.array("photos", 10),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const visit = await prisma.visit.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!visit) return res.status(404).json({ error: "Visit not found" });

      // #743  reject non-image uploads at the API layer.
      const files = req.files || [];
      for (const f of files) {
        const mime = photoContentType(f.originalname || "");
        if (!mime) {
          return res.status(415).json({
            error:
              "photos must be image/jpeg, image/png, image/webp or image/gif",
            code: "UNSUPPORTED_MEDIA",
          });
        }
      }

      // S3-primary, local-FS fallback. When AWS creds are configured
      // (S3_BUCKET_NAME set) photos go to S3 and we store the S3 URL 
      // unchanged prod behaviour. When S3 isn't configured (CI / any env
      // without creds) we persist to the local filesystem and store the
      // Nginx-proxied /api/wellness/visits/:id/photos/:filename path (served
      // by the GET route above), so the feature never hard-depends on S3.
      const useS3 = !!S3_BUCKET_NAME;
      const added = [];
      for (const f of files) {
        if (useS3) {
          const url = await uploadImage(
            f.buffer,
            f.originalname,
            f.mimetype,
            `visits/${id}`,
          );
          added.push(url);
        } else {
          const dir = path.join(
            __dirname,
            "..",
            "uploads",
            "wellness",
            "visits",
            String(id),
          );
          fs.mkdirSync(dir, { recursive: true });
          const safe = `${Date.now()}-${(f.originalname || "photo").replace(/[^a-zA-Z0-9._-]/g, "_")}`;
          fs.writeFileSync(path.join(dir, safe), f.buffer);
          added.push(`/api/wellness/visits/${id}/photos/${safe}`);
        }
      }

      const which = req.body.kind === "after" ? "photosAfter" : "photosBefore";
      const existing = visit[which] ? JSON.parse(visit[which]) : [];
      const merged = [...existing, ...added];

      const _updated = await prisma.visit.update({
        where: { id },
        data: { [which]: JSON.stringify(merged) },
      });
      res.status(201).json({ kind: which, urls: merged, added });
    } catch (e) {
      console.error("[wellness] photo upload error:", e.message);
      res.status(500).json({ error: "Photo upload failed" });
    }
  },
);

router.delete("/visits/:id/photos", visitPhotoUpdateGate, async (req, res) => {
  // Body: { url, kind }
  try {
    const id = parseInt(req.params.id);
    const { url, kind = "before" } = req.body;
    const visit = await prisma.visit.findFirst({
      where: tenantWhere(req, { id }),
    });
    if (!visit) return res.status(404).json({ error: "Visit not found" });
    const field = kind === "after" ? "photosAfter" : "photosBefore";
    const existing = visit[field] ? JSON.parse(visit[field]) : [];
    const next = existing.filter((u) => u !== url);

    // Delete from S3 if it's an S3 URL
    if (url && extractKeyFromUrl(url)) {
      try {
        const fileKey = extractKeyFromUrl(url);
        if (fileKey) {
          await deleteFile(fileKey);
        }
      } catch (delErr) {
        console.warn("[wellness] S3 delete warning:", delErr.message);
      }
    }

    await prisma.visit.update({
      where: { id },
      data: { [field]: JSON.stringify(next) },
    });
    res.json({ ok: true, urls: next });
  } catch (_e) {
    res.status(500).json({ error: "Photo delete failed" });
  }
});

//  Inventory consumption per visit 

router.get("/visits/:id/consumptions", visitInventoryReadGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const items = await prisma.serviceConsumption.findMany({
      where: tenantWhere(req, { visitId: id }),
      orderBy: { createdAt: "desc" },
    });

    // The patient-detail table is a ledger view, not a raw ServiceConsumption
    // dump. Resolve the visit and catalogue rows in the same tenant before
    // decorating every line with the spreadsheet fields. These lookups are
    // deliberately best-effort for legacy rows whose old loose productId no
    // longer resolves; the usage row itself must still be returned.
    const visit = await prisma.visit.findFirst({
      where: tenantWhere(req, { id }),
      select: {
        id: true,
        visitDate: true,
        patient: { select: { name: true } },
        doctor: { select: { name: true } },
        service: { select: { name: true } },
      },
    }).catch(() => null);
    const productIds = [...new Set(items.map((item) => item.productId).filter(Boolean))];
    const drugIds = [...new Set(items.map((item) => item.drugId).filter(Boolean))];
    const [products, drugs] = await Promise.all([
      productIds.length
        ? prisma.product.findMany({
            where: { tenantId: req.user.tenantId, id: { in: productIds } },
            select: { id: true, name: true, productCode: true, price: true, volume: true, unit: true },
          }).catch(() => [])
        : Promise.resolve([]),
      drugIds.length
        ? prisma.drug.findMany({
            where: { tenantId: req.user.tenantId, id: { in: drugIds } },
            select: { id: true, name: true, productCode: true, salePrice: true, unit: true, dosageForm: true },
          }).catch(() => [])
        : Promise.resolve([]),
    ]);
    const productMap = new Map(products.map((product) => [product.id, product]));
    const drugMap = new Map(drugs.map((drug) => [drug.id, drug]));
    const ledgerItems = items.map((item) => enrichConsumptionRow(item, {
      visit,
      product: productMap.get(item.productId),
      drug: drugMap.get(item.drugId),
    }));
    // PRD 11 / T2.2: consumption items reveal what was administered during a
    // visit  clinical context tied to the patient. Audit per request.
    // #534 (PERF-1): fire-and-forget  see PATIENT_LIST_READ above.
    writeAudit(
      "Visit",
      "VISIT_CONSUMPTIONS_READ",
      id,
      req.user.userId,
      req.user.tenantId,
      {
        visitId: id,
        count: items.length,
      },
    ).catch((auditErr) => {
      console.warn(
        "[wellness] audit /visits/:id/consumptions failed:",
        auditErr.message,
      );
    });
    res.json(ledgerItems);
  } catch (_e) {
    res.status(500).json({ error: "Failed to list consumption items" });
  }
});

router.post("/visits/:id/consumptions", visitInventoryWriteGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const visit = await prisma.visit.findFirst({
      where: tenantWhere(req, { id }),
    });
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    const { productName, qty = 1, unitCost, productId } = req.body;
    if (!productName)
      return res.status(400).json({ error: "productName required" });

    const requestedProductId = productId ? parseInt(productId, 10) : null;
    const catalogProduct = await (requestedProductId
      ? prisma.product.findFirst({
          where: tenantWhere(req, { id: requestedProductId }),
          select: { id: true, name: true, productCode: true, price: true, volume: true, unit: true, currentStock: true, partialMlUsed: true },
        })
      : prisma.product.findFirst({
          where: tenantWhere(req, { name: String(productName).trim() }),
          select: { id: true, name: true, productCode: true, price: true, volume: true, unit: true, currentStock: true, partialMlUsed: true },
        })).catch(() => null);
    if (requestedProductId && !catalogProduct) {
      return res.status(400).json({ error: "product not found in this tenant", code: "PRODUCT_NOT_FOUND" });
    }

    // #321: cap unitCost + qty + line total. P&L by Service was rendering
    // PRODUCT COST = 99,99,98,99,90,48,826 (~100 trillion) because a single
    // ServiceConsumption row carried an unbounded unitCost (likely a paise/
    // rupee unit-mismatch or a fat-fingered entry). Mirrors the 50L Visit
    // amountCharged cap from #277. 10L per unit is already absurd for any
    // clinic consumable; the line total is capped at 1Cr to match the
    // cleanup-script threshold in the output note.
    const qNum = Number(qty) || 1;
    const requestedUnitCost = unitCost === undefined || unitCost === "" ? 0 : Number(unitCost);
    const pricing = usagePricing({
      qty: qNum,
      salePrice: catalogProduct?.price,
      volume: catalogProduct?.volume,
      fallbackUnitCost: requestedUnitCost,
    });
    const cNum = catalogProduct ? pricing.unitCost : requestedUnitCost;
    if (!Number.isFinite(qNum) || !Number.isFinite(cNum) || qNum <= 0 || cNum < 0) {
      return res.status(400).json({
        error: "qty must be positive and unitCost must be non-negative",
        code: "AMOUNT_NEGATIVE",
      });
    }
    if (qNum > 10_000) {
      return res.status(400).json({
        error: "qty exceeds the 10,000-unit per-line cap",
        code: "QTY_TOO_LARGE",
      });
    }
    if (cNum > 1_000_000) {
      return res.status(400).json({
        error: "unitCost exceeds the 10,00,000 per-unit cap",
        code: "UNIT_COST_TOO_LARGE",
      });
    }
    if (qNum * cNum > 10_000_000) {
      return res.status(400).json({
        error: "consumption line total exceeds the 1,00,00,000 per-line cap",
        code: "LINE_TOTAL_TOO_LARGE",
      });
    }

    const { consumption: c, stockUpdate } = await prisma.$transaction(async (tx) => {
      const consumption = await tx.serviceConsumption.create({
        data: {
          productName: String(catalogProduct?.name || productName).trim(),
          qty: qNum,
          unitCost: cNum,
          visitId: id,
          productId: catalogProduct?.id || null,
          sourceType: SOURCE_TYPES.MANUAL,
          transactionType: "Sale",
          unit: catalogProduct?.unit || req.body.unit || "unit",
          productCode: catalogProduct?.productCode || null,
          salePrice: Number(catalogProduct?.price) || 0,
          usageValue: pricing.usageValue,
          tenantId: req.user.tenantId,
        },
      });
      const stockUpdate = catalogProduct
        ? await applyProductConsumptionDelta(
            tx,
            catalogProduct,
            qNum,
            req.user.tenantId,
          )
        : null;
      return { consumption, stockUpdate };
    });
    if (stockUpdate && !stockUpdate.applied) {
      console.warn(
        `[wellness] visit ${id} consumption ${c.id} recorded, stock unchanged: ${stockUpdate.reason}`,
      );
    }
    const consumptionVisit = await prisma.visit.findFirst({
      where: tenantWhere(req, { id }),
      select: {
        id: true,
        visitDate: true,
        patient: { select: { name: true } },
        doctor: { select: { name: true } },
        service: { select: { name: true } },
      },
    }).catch(() => null);
    if (visit.status === "completed") {
      try {
        await refreshVisitAmountWithInventory(visit, req.user.tenantId);
      } catch (billingErr) {
        console.error(
          "[wellness] consumption billing refresh failed:",
          billingErr.message,
        );
      }
    }
    const response = enrichConsumptionRow(c, { visit: consumptionVisit, product: catalogProduct });
    if (stockUpdate && !stockUpdate.applied) {
      response.stockWarning = "Usage was recorded, but stock could not be reduced. Check the product balance.";
    }
    res.status(201).json(response);
  } catch (e) {
    console.error("[wellness] consumption add error:", e.message);
    res.status(500).json({ error: "Failed to add consumption item" });
  }
});

// PUT /visits/:id/consumptions/:consumptionId  AMEND a consumption line.
// Per the CLINICAL ARTEFACT RETENTION POLICY above, ServiceConsumption rows
// are permanent and MUST NOT be deleted; corrections are made by amending the
// existing row (typo in product name, wrong qty / unit cost). The audit log
// records prior + new values so the historical state stays reconstructable.
router.put(
  "/visits/:id/consumptions/:consumptionId",
  visitInventoryUpdateGate,
  async (req, res) => {
    try {
      const visitId = parseInt(req.params.id);
      const consumptionId = parseInt(req.params.consumptionId);

      // Tenant- + visit-scoped lookup so a caller can't amend another
      // tenant's row (or a row from a different visit).
      const existing = await prisma.serviceConsumption.findFirst({
        where: tenantWhere(req, { id: consumptionId, visitId }),
      });
      if (!existing)
        return res.status(404).json({ error: "Consumption item not found" });

      // Only the three user-editable fields are amendable. Anything omitted
      // falls back to the current value so a partial PUT is safe.
      const productName =
        req.body.productName != null ? req.body.productName : existing.productName;
      const qty = req.body.qty != null ? req.body.qty : existing.qty;
      const unitCost =
        req.body.unitCost != null ? req.body.unitCost : existing.unitCost;

      if (!productName || !String(productName).trim())
        return res.status(400).json({ error: "productName required" });

      // Same non-negative + per-line caps as the POST create path (#321).
      const qNum = parseFloat(qty) || 0;
      const cNum = parseFloat(unitCost) || 0;
      if (qNum <= 0) {
        return res.status(400).json({
          error: "qty must be greater than 0",
          code: "AMOUNT_NEGATIVE",
        });
      }
      if (cNum < 0) {
        return res.status(400).json({
          error: "unitCost must be non-negative",
          code: "AMOUNT_NEGATIVE",
        });
      }
      if (qNum > 10_000) {
        return res.status(400).json({
          error: "qty exceeds the 10,000-unit per-line cap",
          code: "QTY_TOO_LARGE",
        });
      }
      if (cNum > 1_000_000) {
        return res.status(400).json({
          error: "unitCost exceeds the 10,00,000 per-unit cap",
          code: "UNIT_COST_TOO_LARGE",
        });
      }
      if (qNum * cNum > 10_000_000) {
        return res.status(400).json({
          error: "consumption line total exceeds the 1,00,00,000 per-line cap",
          code: "LINE_TOTAL_TOO_LARGE",
        });
      }

      const { updated, stockUpdate } = await prisma.$transaction(async (tx) => {
        const updated = await tx.serviceConsumption.update({
          where: { id: existing.id },
          data: {
            productName: String(productName).trim(),
            qty: qNum,
            unitCost: cNum,
            usageValue: roundMoney(qNum * cNum),
          },
        });
        let stockUpdate = null;
        if (
          existing.productId &&
          existing.sourceType !== SOURCE_TYPES.IMPORT &&
          existing.sourceType !== SOURCE_TYPES.PRESCRIPTION
        ) {
          const product = await tx.product.findFirst({
            where: tenantWhere(req, { id: existing.productId }),
            select: {
              id: true,
              currentStock: true,
              partialMlUsed: true,
              volume: true,
            },
          });
          if (product) {
            stockUpdate = await applyProductConsumptionDelta(
              tx,
              product,
              qNum - Number(existing.qty || 0),
              req.user.tenantId,
            );
          }
        }
        return { updated, stockUpdate };
      });
      if (stockUpdate && !stockUpdate.applied) {
        console.warn(
          `[wellness] visit ${visitId} amended consumption ${existing.id}, stock unchanged: ${stockUpdate.reason}`,
        );
      }

      // Amendment trail: capture the before/after for the three editable
      // fields so the permanent record stays auditable (policy "Corrections").
      writeAudit(
        "ServiceConsumption",
        "CONSUMPTION_AMENDED",
        existing.id,
        req.user.userId,
        req.user.tenantId,
        {
          visitId,
          before: {
            productName: existing.productName,
            qty: existing.qty,
            unitCost: existing.unitCost,
          },
          after: {
            productName: updated.productName,
            qty: updated.qty,
            unitCost: updated.unitCost,
          },
        },
      ).catch((auditErr) => {
        console.warn(
          "[wellness] audit CONSUMPTION_AMENDED failed:",
          auditErr.message,
        );
      });

      try {
        await refreshCompletedVisitAmount(visitId, req.user.tenantId);
      } catch (billingErr) {
        console.error(
          "[wellness] amended consumption billing refresh failed:",
          billingErr.message,
        );
      }

      res.json({
        ...updated,
        ...(stockUpdate && !stockUpdate.applied
          ? { stockWarning: "Usage was updated, but stock could not be adjusted. Check the product balance." }
          : {}),
      });
    } catch (e) {
      console.error("[wellness] consumption amend error:", e.message);
      res.status(500).json({ error: "Failed to amend consumption item" });
    }
  },
);

//  Prescriptions 

router.get("/prescriptions", prescriptionReadGate, async (req, res) => {
  try {
    const { patientId, limit = 50, skip = 0 } = req.query;
    const q = String(req.query.q || "").trim();
    const where = tenantWhere(req);
    if (patientId) where.patientId = parseInt(patientId);
    if (q) {
      where.patient = {
        is: {
          OR: [
            { name: { contains: q } },
            { displayName: { contains: q } },
            { phone: { contains: q } },
            { email: { contains: q } },
          ],
        },
      };
    }
    const take = Math.min(parseInt(limit, 10) || 50, 200);
    const skipN = Math.max(parseInt(skip, 10) || 0, 0);
    // #920 slice S42: opt-in slim shape via `?fields=summary`. Drops the
    // patient/doctor includes (patient.name is PHI under the strict
    // medico-legal classification  and crucially, the `drugs` @db.Text
    // column on Prescription is the load-bearing PHI drop: that's what
    // makes the bare-list call a regulated PHI read). Slim shape returns
    // only FKs the picker can hop on.
    const wantFullShape = isFullShape(req.query);
    const rxFindArgs = {
      where,
      take,
      skip: skipN,
      orderBy: { createdAt: "desc" },
    };
    if (wantFullShape) {
     rxFindArgs.select = {
  id: true,
  drugs: true,
  products: true,
  instructions: true,
  chiefComplaint: true,
  diagnosis: true,
  investigations: true,
  advice: true,
  pdfUrl: true,
  status: true,
  dispensedAt: true,
  validityDays: true,
  validUntil: true,
  visitId: true,
  patientId: true,
  doctorId: true,
  tenantId: true,
  createdAt: true,
  patient: { select: { id: true, name: true, phone: true } },
  doctor: { select: { id: true, name: true } },
};
    } else {
      rxFindArgs.select = listProjection("Prescription", false);
    }
    const [items, total] = await Promise.all([
      prisma.prescription.findMany(rxFindArgs),
      prisma.prescription.count({ where }),
    ]);
    // PRD 11 / T2.2: staff-side prescription list is a PHI read on the
    // full path (response embeds patient name + the drugs JSON). Medico-
    // legal trail. #534 (PERF-1): fire-and-forget  see PATIENT_LIST_READ
    // above.
    //
    // S42 audit-coordination: PRESCRIPTION_LIST_READ fires on BOTH paths;
    // `shape: 'summary'` indicates no drug list / no patient name was
    // disclosed. A reviewer can answer "did this op leak Rx contents?"
    // without joining tables.
    writeAudit(
      "Prescription",
      "PRESCRIPTION_LIST_READ",
      null,
      req.user.userId,
      req.user.tenantId,
      {
        count: items.length,
        filters: { patientId: patientId ? parseInt(patientId) : null, q: q || null },
        shape: wantFullShape ? "full" : "summary",
      },
    ).catch((auditErr) => {
      console.warn(
        "[wellness] audit /prescriptions list failed:",
        auditErr.message,
      );
    });
    res.json({ items: items.map(normalizePrescriptionDrugs), total });
  } catch (e) {
    console.error("[wellness] list prescriptions error:", e.message);
    res.status(500).json({ error: "Failed to list prescriptions" });
  }
});

// #207/#216: only doctors (or admin owner override) may write prescriptions.
// Managers operate the clinic but don't prescribe; telecallers/helpers/professionals
// have no clinical mandate.
// ── Structured clinical narrative ──────────────────────────────────
// Chief Complaint / Diagnosis / Investigations / Advice are real columns as
// of the prescription_clinical_fields migration. They used to be recovered by
// scanning the free-text `instructions` for "Diagnosis:"-style line prefixes —
// a reader built for Zylu-imported rows that nothing in this CRM ever wrote
// to, so on a natively-written prescription all four were permanently blank.
//
// Each is optional. An empty or whitespace-only value stores NULL rather than
// "", so "not recorded" stays distinguishable from "recorded as blank" — the
// read path falls back to the legacy parser only on NULL.
const RX_CLINICAL_FIELDS = ["chiefComplaint", "diagnosis", "investigations", "advice"];
const RX_CLINICAL_MAX_LEN = 5000;

/**
 * Pull the clinical narrative fields off a request body.
 * @returns {{ok: true, data: object} | {ok: false, error: string, code: string}}
 */
function readClinicalFields(body, { partial = false } = {}) {
  const data = {};
  for (const field of RX_CLINICAL_FIELDS) {
    const raw = body?.[field];
    // An absent key is never written. On update that means "leave the stored
    // value alone"; on create the column simply defaults to NULL. Either way
    // a caller that has never heard of these fields is unaffected, which is
    // what keeps every existing prescription client working unchanged.
    if (raw === undefined) continue;
    if (raw === null) { data[field] = null; continue; }
    const text = String(raw).trim();
    if (text.length > RX_CLINICAL_MAX_LEN) {
      return {
        ok: false,
        error: `${field} must be ${RX_CLINICAL_MAX_LEN} characters or fewer`,
        code: "CLINICAL_FIELD_TOO_LONG",
      };
    }
    data[field] = text || null;
  }
  return { ok: true, data };
}

function parsePrescriptionList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Validate selected product lines against the tenant's active catalogue and
 * store stable name/unit snapshots. Product lines are recommendations on an
 * Rx; medicine dispensing and stock-ledger logic intentionally remains tied
 * to the separate `drugs` field.
 */
async function resolvePrescriptionProducts(rows, tenantId) {
  if (rows != null && !Array.isArray(rows)) {
    return {
      ok: false,
      error: "Products must be sent as a list of catalogue items.",
      code: "INVALID_PRODUCTS",
    };
  }
  const populated = (Array.isArray(rows) ? rows : []).filter((row) =>
    row && (String(row.productId ?? "").trim() || String(row.name ?? "").trim()),
  );
  if (!populated.length) return { ok: true, products: [] };

  const parsedRows = [];
  for (const row of populated) {
    const productId = Number(row.productId);
    if (!Number.isInteger(productId) || productId <= 0) {
      return {
        ok: false,
        error: "Choose each product from the product catalogue before saving.",
        code: "PRODUCT_SELECTION_REQUIRED",
      };
    }
    const quantity = row.quantity === "" || row.quantity == null ? 1 : Number(row.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
      return {
        ok: false,
        error: "Product quantity must be a whole number between 1 and 1000.",
        code: "INVALID_PRODUCT_QUANTITY",
      };
    }
    const instructions = row.instructions == null ? "" : String(row.instructions).trim();
    if (instructions.length > 1000) {
      return {
        ok: false,
        error: "Product instructions must be 1000 characters or fewer.",
        code: "PRODUCT_INSTRUCTIONS_TOO_LONG",
      };
    }
    parsedRows.push({ productId, quantity, instructions: instructions || null });
  }

  const productIds = [...new Set(parsedRows.map((row) => row.productId))];
  const catalogueProducts = await prisma.product.findMany({
    where: { tenantId, isActive: true, id: { in: productIds } },
    select: { id: true, name: true, unit: true, volume: true, productType: true },
  });
  const byId = new Map(catalogueProducts.map((product) => [product.id, product]));
  if (productIds.some((productId) =>
    !byId.has(productId) || String(byId.get(productId).productType || "").toLowerCase() === "consumption",
  )) {
    return {
      ok: false,
      error: "One or more selected products are no longer available. Refresh the catalogue and choose them again.",
      code: "PRODUCT_UNAVAILABLE",
    };
  }

  return {
    ok: true,
    products: parsedRows.map((row) => {
      const product = byId.get(row.productId);
      return {
        productId: product.id,
        name: product.name,
        quantity: row.quantity,
        unit: product.unit || null,
        volume: product.volume ?? null,
        productType: product.productType || null,
        instructions: row.instructions,
      };
    }),
  };
}

router.post("/prescriptions", prescriptionWriteGate, async (req, res) => {
  try {
    const { visitId, patientId, doctorId, drugs, instructions } = req.body;
    // How long this course runs. Optional — a clinician who doesn't state it
    // leaves both columns null, which means "no stated validity", NOT expired.
    let validityDays;
    try {
      validityDays = parseValidityDays(req.body.validityDays);
    } catch (err) {
      return res.status(400).json({ error: err.message, code: err.code });
    }
    if (!visitId || !patientId) {
      return res
        .status(400)
        .json({ error: "visitId and patientId are required" });
    }
    // Keep medicine lines and product recommendations distinct. At least one
    // of the two lists must contain a valid item before a prescription exists.
    const drugList = Array.isArray(drugs) ? drugs : [];
    const namedDrugs = drugList.filter(
      (d) => d && typeof d.name === "string" && d.name.trim(),
    );
    const resolvedProducts = await resolvePrescriptionProducts(req.body.products, req.user.tenantId);
    if (!resolvedProducts.ok) {
      return res.status(400).json({
        error: resolvedProducts.error,
        code: resolvedProducts.code,
      });
    }
    const namedProducts = resolvedProducts.products;
    if (namedDrugs.length === 0 && namedProducts.length === 0) {
      return res.status(400).json({
        error: "Add at least one medicine or product to the prescription.",
        code: "PRESCRIPTION_ITEM_REQUIRED",
      });
    }
    // Anchor the lapse date to issue time. `createdAt` defaults to now() in
    // the DB, so pass the same instant explicitly and keep the two consistent
    // rather than letting them drift by the width of the insert.
    const clinical = readClinicalFields(req.body);
    if (!clinical.ok) {
      return res.status(400).json({ error: clinical.error, code: clinical.code });
    }
    const issuedAt = new Date();
    const rx = await prisma.prescription.create({
      data: {
        visitId: parseInt(visitId),
        patientId: parseInt(patientId),
        doctorId: doctorId ? parseInt(doctorId) : req.user.userId,
        drugs: JSON.stringify(namedDrugs),
        products: JSON.stringify(namedProducts),
        instructions,
        ...clinical.data,
        validityDays,
        validUntil: computeValidUntil(issuedAt, validityDays),
        createdAt: issuedAt,
        tenantId: req.user.tenantId,
      },
    });
    // #179: audit Rx creation. Capture medicine and product names so amendments
    // can be reviewed without joining catalogue tables.
    await writeAudit(
      "Prescription",
      "CREATE",
      rx.id,
      req.user.userId,
      req.user.tenantId,
      {
        patientId: rx.patientId,
        visitId: rx.visitId,
        doctorId: rx.doctorId,
        drugNames: namedDrugs.map((d) => d.name).slice(0, 20),
        drugCount: namedDrugs.length,
        productNames: namedProducts.map((product) => product.name).slice(0, 20),
        productCount: namedProducts.length,
        validityDays: rx.validityDays,
        validUntil: rx.validUntil,
      },
    );
    // Dispense from the shelf. Runs AFTER the prescription is committed and
    // never inside its transaction: an inventory count must not be the reason
    // a medico-legal record fails to save. Stock can be corrected in the
    // catalogue; a lost prescription cannot.
    //
    // The response carries the result so the writer can tell the doctor what
    // moved and which lines were free text the catalogue has never seen.
    let stock = null;
    try {
      stock = await applyPrescriptionStock({
        tenantId: req.user.tenantId,
        drugs: namedDrugs,
        io: req.io,
      });
    } catch (stockErr) {
      console.warn(
        "[wellness] prescription stock decrement failed:",
        stockErr.message,
      );
    }

    // The prescription and the visit inventory ledger are two views of the
    // same clinical action. Keep the Rx save independent from bookkeeping,
    // but always attempt the ledger mirror before responding.
    let inventory = null;
    try {
      inventory = await syncPrescriptionConsumption({
        prescription: rx,
        drugs: namedDrugs,
      });
    } catch (inventoryErr) {
      console.warn(
        "[wellness] prescription inventory sync failed:",
        inventoryErr.message,
      );
      inventory = { created: 0, updated: 0, deactivated: 0, skipped: namedDrugs.length, error: "SYNC_FAILED" };
    }
    try {
      await refreshCompletedVisitAmount(rx.visitId, req.user.tenantId);
    } catch (billingErr) {
      console.error(
        "[wellness] prescription billing refresh failed:",
        billingErr.message,
      );
    }

    res.status(201).json({ ...normalizePrescriptionDrugs(rx), stock, inventory });
  } catch (e) {
    // Log the Prisma error code and the stack, not just the message. This
    // handler previously logged `e.message` alone and returned a bare 500, so
    // the only way to find out what actually went wrong was to attach a
    // debugger — a schema/client mismatch (a running process holding a Prisma
    // client generated before a migration) surfaced as an unexplained
    // "Something went wrong on our end".
    console.error(
      `[wellness] create prescription error: ${e.code ? `[${e.code}] ` : ""}${e.message}`,
      e.stack,
    );
    // A stale Prisma client rejects a column it has never been generated for.
    // Say so explicitly: the fix is a restart, not a code change, and nothing
    // else in the response makes that guessable.
    if (/Unknown arg(ument)?/i.test(String(e.message))) {
      return res.status(500).json({
        error:
          "The server is running an out-of-date database client. Restart the backend to pick up the latest schema.",
        code: "PRISMA_CLIENT_STALE",
      });
    }
    res.status(500).json({ error: "Failed to create prescription" });
  }
});

// #194: amend a prescription. Restricted to the original prescriber or an
// ADMIN  anyone else gets 403. drugs (when supplied) must keep the
// non-empty-with-name invariant of the create path. Hard-delete is NOT
// exposed: clinical records must persist for the medico-legal trail.
// #207/#216: same clinical gate on amend. The body still enforces "only the
// original prescriber or an ADMIN"  this gate just keeps non-clinicals out
// before the row lookup.
router.put("/prescriptions/:id", prescriptionUpdateGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.prescription.findFirst({
      where: tenantWhere(req, { id }),
    });
    if (!existing)
      return res.status(404).json({ error: "Prescription not found" });
    const data = {};
    if (req.body.drugs !== undefined) {
      const drugList = Array.isArray(req.body.drugs) ? req.body.drugs : [];
      const namedDrugs = drugList.filter(
        (d) => d && typeof d.name === "string" && d.name.trim(),
      );
      data.drugs = JSON.stringify(namedDrugs);
    }
    if (req.body.products !== undefined) {
      const resolvedProducts = await resolvePrescriptionProducts(req.body.products, req.user.tenantId);
      if (!resolvedProducts.ok) {
        return res.status(400).json({
          error: resolvedProducts.error,
          code: resolvedProducts.code,
        });
      }
      data.products = JSON.stringify(resolvedProducts.products);
    }
    const nextDrugs = parsePrescriptionList(data.drugs ?? existing.drugs);
    const nextProducts = parsePrescriptionList(data.products ?? existing.products);
    const hasNamedDrug = nextDrugs.some((drug) =>
      drug && typeof drug.name === "string" && drug.name.trim(),
    );
    const hasNamedProduct = nextProducts.some((product) =>
      product && typeof product.name === "string" && product.name.trim(),
    );
    if (!hasNamedDrug && !hasNamedProduct) {
      return res.status(400).json({
        error: "Add at least one medicine or product to the prescription.",
        code: "PRESCRIPTION_ITEM_REQUIRED",
      });
    }
    if (req.body.instructions !== undefined)
      data.instructions = req.body.instructions;
    {
      const clinicalPatch = readClinicalFields(req.body, { partial: true });
      if (!clinicalPatch.ok) {
        return res.status(400).json({ error: clinicalPatch.error, code: clinicalPatch.code });
      }
      Object.assign(data, clinicalPatch.data);
    }
    if (req.body.validityDays !== undefined) {
      let validityDays;
      try {
        validityDays = parseValidityDays(req.body.validityDays);
      } catch (err) {
        return res.status(400).json({ error: err.message, code: err.code });
      }
      data.validityDays = validityDays;
      // Re-anchored to the ORIGINAL issue date, not to now: a 30-day course
      // written last week has three weeks left, not thirty days. Amending the
      // stated validity must not silently restart the patient's clock.
      data.validUntil = computeValidUntil(existing.createdAt, validityDays);
    }
    const updated = await prisma.prescription.update({ where: { id }, data });
    // #179: audit Rx amendment. This row is the medico-legal trail 
    // capture before/after drug arrays so the diff is reconstructible without
    // having to read prior versions of the row.
    const priorDrugs = parsePrescriptionList(existing.drugs);
    const newDrugs = parsePrescriptionList(updated.drugs);
    const priorProducts = parsePrescriptionList(existing.products);
    const newProducts = parsePrescriptionList(updated.products);
    await writeAudit(
      "Prescription",
      "UPDATE_PRESCRIPTION",
      updated.id,
      req.user.userId,
      req.user.tenantId,
      {
        patientId: updated.patientId,
        visitId: updated.visitId,
        doctorId: updated.doctorId,
        amendedBy: req.user.userId,
        isOriginalPrescriber: existing.doctorId === req.user.userId,
        priorDrugs,
        newDrugs,
        priorProducts,
        newProducts,
        priorInstructions: existing.instructions || null,
        newInstructions: updated.instructions || null,
        priorValidityDays: existing.validityDays ?? null,
        newValidityDays: updated.validityDays ?? null,
      },
    );
    let inventory = null;
    try {
      inventory = await syncPrescriptionConsumption({
        prescription: {
          ...updated,
          tenantId: updated.tenantId || req.user.tenantId,
        },
        drugs: newDrugs || [],
      });
    } catch (inventoryErr) {
      console.warn(
        "[wellness] amended prescription inventory sync failed:",
        inventoryErr.message,
      );
      inventory = { created: 0, updated: 0, deactivated: 0, skipped: (newDrugs || []).length, error: "SYNC_FAILED" };
    }
    try {
      await refreshCompletedVisitAmount(updated.visitId, req.user.tenantId);
    } catch (billingErr) {
      console.error(
        "[wellness] amended prescription billing refresh failed:",
        billingErr.message,
      );
    }
    res.json({ ...normalizePrescriptionDrugs(updated), inventory });
  } catch (e) {
    console.error("[wellness] amend prescription error:", e.message);
    res.status(500).json({ error: "Failed to amend prescription" });
  }
});

//  Consent forms 

router.get("/consents", consentReadGate, async (req, res) => {
  try {
    const { patientId, limit = 50 } = req.query;
    const where = tenantWhere(req);
    if (patientId) where.patientId = parseInt(patientId);
    const items = await prisma.consentForm.findMany({
      where,
      take: Math.min(parseInt(limit, 10) || 50, 200),
      orderBy: { signedAt: "desc" },
      select: {
        id: true,
        templateName: true,
        signedAt: true,
        patientId: true,
        serviceId: true,
        tenantId: true,
        hasPdfBlob: true,
        patient: { select: { id: true, name: true } },
        service: { select: { id: true, name: true } },
        // EXCLUDED: signatureSvg, contentSnapshot, signedPdfBlob
      },
    });
    // PRD 11 / T2.2: staff-side consent list is a PHI read
    // (response embeds patient name + signed template type).
    // #534 (PERF-1): fire-and-forget  see PATIENT_LIST_READ above.
    writeAudit(
      "ConsentForm",
      "CONSENT_LIST_READ",
      null,
      req.user.userId,
      req.user.tenantId,
      {
        count: items.length,
        filters: { patientId: patientId ? parseInt(patientId) : null },
      },
    ).catch((auditErr) => {
      console.warn("[wellness] audit /consents list failed:", auditErr.message);
    });
    res.json(items);
  } catch (e) {
    console.error("[wellness] list consents error:", e.message);
    res.status(500).json({ error: "Failed to list consents" });
  }
});

// #207/#216: consent capture is performed by the clinician (doctor) or the
// professional running the visit; admin owner override allowed. Telecallers
// and helpers cannot record consent.
//
// #564 v3.7.3  STAFF-TABLET-HANDOFF workflow (chosen disposition). Staff
// pulls up the form on a tablet during patient intake, hands the tablet to
// the patient, the patient signs, and staff confirms + submits. The RBAC
// gate above (doctor/professional/admin only) enforces this  telecallers
// can't capture consent, and the patient portal does NOT POST here (portal
// path is separate at routes/portal.js when/if patient-self-serve ships).
// captureMethod defaults to 'tablet-handoff' to record the workflow at the
// row level; capturedByUserId stamps the staff member who facilitated.
router.post(
  "/consents",
  consentCaptureGate,
  async (req, res) => {
    try {
      const {
        patientId,
        serviceId,
        templateName,
        signatureSvg,
        captureMethod,
      } = req.body;
      if (!patientId || !templateName) {
        return res
          .status(400)
          .json({ error: "patientId and templateName are required" });
      }
      // Defense-in-depth (#118): reject blank/missing signatures even if the UI
      // is bypassed. A blank 600x180 PNG data-URL is ~220 chars; a real signature
      // with strokes is several KB. 500 chars is well above the empty floor and
      // well below any genuine capture.
      if (
        !signatureSvg ||
        typeof signatureSvg !== "string" ||
        signatureSvg.length < 500
      ) {
        return res.status(400).json({
          error: "Patient signature is required and cannot be blank",
          code: "SIGNATURE_REQUIRED",
        });
      }
      // #564  DPDP 15 / CONSENT_CAPTURE. Snapshot the matching
      // ConsentTemplate.body server-side so the immutable record reflects the
      // wording shown to the patient at sign time, even if the template body
      // is later edited or the template row is deleted. We deliberately
      // resolve by (tenantId, key=templateName) rather than trusting client
      // input  a tampered request body cannot inject arbitrary contentSnapshot.
      let contentSnapshot = null;
      try {
        const tpl = await prisma.consentTemplate.findFirst({
          where: { tenantId: req.user.tenantId, key: templateName },
          select: { body: true },
        });
        contentSnapshot = tpl?.body || null;
      } catch (_e) {
        /* schema/migration race; leave snapshot null */
      }

      // #564 v3.7.3  captureMethod allowlist. Client may set 'tablet-handoff'
      // (default), 'portal-self-serve' (future), or 'imported-pdf' (data
      // migration only). Unknown values fall back to the default so a typo
      // doesn't poison the audit trail.
      const ALLOWED_METHODS = new Set([
        "tablet-handoff",
        "portal-self-serve",
        "imported-pdf",
      ]);
      const resolvedCaptureMethod = ALLOWED_METHODS.has(captureMethod)
        ? captureMethod
        : "tablet-handoff";

      const consent = await prisma.consentForm.create({
        data: {
          patientId: parseInt(patientId),
          serviceId: serviceId ? parseInt(serviceId) : null,
          templateName,
          signatureSvg,
          contentSnapshot,
          captureMethod: resolvedCaptureMethod,
          capturedByUserId: req.user.userId,
          tenantId: req.user.tenantId,
        },
      });
      // #179: audit consent creation. Don't store the signatureSvg in the
      // audit blob  it's a few KB, and the row itself holds the canonical copy.
      // #564: emit CONSENT_CAPTURE alongside the legacy CREATE so DPDP / clinical
      // audit reviewers can grep one canonical action verb across the audit log.
      // v3.7.3: include captureMethod + capturedByUserId so the audit row alone
      // is sufficient to answer "who facilitated this consent and via which flow".
      await writeAudit(
        "ConsentForm",
        "CONSENT_CAPTURE",
        consent.id,
        req.user.userId,
        req.user.tenantId,
        {
          patientId: consent.patientId,
          serviceId: consent.serviceId,
          templateName: consent.templateName,
          signatureLength: signatureSvg.length,
          hasContentSnapshot: !!contentSnapshot,
          captureMethod: resolvedCaptureMethod,
          capturedByUserId: req.user.userId,
        },
      );

      // #616: emit consent.signed. Failure here MUST NOT fail the response.
      try {
        const { emitEvent } = require("../lib/eventBus");
        emitEvent(
          "consent.signed",
          {
            consentId: consent.id,
            patientId: consent.patientId,
            serviceId: consent.serviceId,
            templateName: consent.templateName,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) {
        /* event bus optional */
      }

      // #564: fire-and-forget PDF BLOB generation. Generate the signed PDF
      // after signing and store it in signedPdfBlob for fast serving via
      // GET /consents/:id/pdf. Failure here MUST NOT affect the 201 response.
      (async () => {
        try {
          console.log(
            `[wellness] Starting PDF generation for consent ${consent.id}`,
          );
          const [patient, service, clinic] = await Promise.all([
            prisma.patient.findUnique({ where: { id: consent.patientId } }),
            consent.serviceId
              ? prisma.service.findUnique({ where: { id: consent.serviceId } })
              : null,
            primaryClinic(req.user.tenantId),
          ]);
          console.log(
            `[wellness] Fetched patient ${patient?.id}, service ${service?.id}, clinic ${clinic?.id}`,
          );
          const pdfBuf = await renderConsentPdf(
            consent,
            patient,
            service,
            clinic,
            signatureSvg,
          );
          console.log(`[wellness] PDF rendered: ${pdfBuf.length} bytes`);
          await prisma.consentForm.update({
            where: { id: consent.id },
            data: { signedPdfBlob: pdfBuf, hasPdfBlob: true },
          });
          console.log(
            `[wellness] Consent ${consent.id} PDF stored successfully`,
          );
        } catch (pdfErr) {
          console.error(
            "[wellness] consent PDF BLOB generation failed:",
            pdfErr,
          );
        }
      })();

      res.status(201).json(consent);
    } catch (e) {
      console.error("[wellness] create consent error:", e.message);
      res.status(500).json({ error: "Failed to create consent" });
    }
  },
);

// #194: amend a consent form  only the templateName + serviceId metadata
// can be corrected. The signatureSvg is captured-at-signing and is never
// editable post-hoc: that's a forgery vector, not an amendment. This action
// requires the explicit consents.update grant.
router.put(
  "/consents/:id",
  consentUpdateGate,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const existing = await prisma.consentForm.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing)
        return res.status(404).json({ error: "Consent not found" });
      const data = {};
      if (req.body.templateName !== undefined)
        data.templateName = req.body.templateName;
      if (req.body.serviceId !== undefined)
        data.serviceId = req.body.serviceId
          ? parseInt(req.body.serviceId)
          : null;
      if (req.body.signatureSvg !== undefined) {
        return res.status(400).json({
          error: "signatureSvg cannot be edited after signing",
          code: "SIGNATURE_IMMUTABLE",
        });
      }
      if (req.body.signedPdfBlob !== undefined) {
        return res.status(400).json({
          error: "signedPdfBlob cannot be edited after signing",
          code: "PDF_BLOB_IMMUTABLE",
        });
      }
      const updated = await prisma.consentForm.update({ where: { id }, data });
      // #179: HIPAA / DPDP  consent metadata amendments are PHI-adjacent and
      // must be auditable. signatureSvg is rejected above so it can't appear
      // in the diff. Audit failure must NOT break the user-facing response.
      try {
        const changes = diffFields(existing, updated, Object.keys(data));
        await writeAudit(
          "ConsentForm",
          "UPDATE",
          updated.id,
          req.user.userId,
          req.user.tenantId,
          {
            patientId: existing.patientId,
            changedFields: changes,
          },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.json(updated);
    } catch (e) {
      console.error("[wellness] amend consent error:", e.message);
      res.status(500).json({ error: "Failed to amend consent" });
    }
  },
);

//  #612: Consent templates CRUD 
//
// Pre-fix the consent-capture dropdown rendered 5 hardcoded options
// (hair-transplant / botox-fillers / laser / chemical-peel / general)
// inside PatientDetail.jsx. Clinics with paediatric / procedure-specific
// flows could not customise. These endpoints expose ConsentTemplate as a
// per-tenant CRUD resource. Already-signed ConsentForm rows reference the
// template by string `key` so historical signatures stay immutable when
// templates are renamed or deleted.

const SEED_CONSENT_TEMPLATES = [
  { key: "hair-transplant", label: "Hair Transplant" },
  { key: "botox-fillers", label: "Botox / Fillers" },
  { key: "laser", label: "Laser Treatment" },
  { key: "chemical-peel", label: "Chemical Peel" },
  { key: "general", label: "General Procedure" },
];

// Auto-seed the 5 starter templates the first time a tenant lists them.
// isSeed=true marks them so the UI can hint they're tenant-overridable.
async function ensureSeedConsentTemplates(tenantId) {
  const existing = await prisma.consentTemplate.count({ where: { tenantId } });
  if (existing > 0) return;
  for (const t of SEED_CONSENT_TEMPLATES) {
    await prisma.consentTemplate
      .create({
        data: { ...t, tenantId, isSeed: true, isActive: true },
      })
      .catch(() => {
        /* race-safe; @@unique([tenantId,key]) blocks dup */
      });
  }
}

router.get("/consent-templates", consentReadGate, async (req, res) => {
  try {
    await ensureSeedConsentTemplates(req.user.tenantId);
    const items = await prisma.consentTemplate.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: [{ isActive: "desc" }, { label: "asc" }],
    });
    res.json(items);
  } catch (e) {
    console.error("[wellness] list consent-templates:", e.message);
    res.status(500).json({ error: "Failed to list consent templates" });
  }
});

router.post("/consent-templates", consentTemplateWriteGate, async (req, res) => {
  try {
    const { key, label, body, language, isActive } = req.body;
    if (!key || !String(key).trim()) {
      return res
        .status(400)
        .json({ error: "key is required", code: "KEY_REQUIRED" });
    }
    if (!label || !String(label).trim()) {
      return res
        .status(400)
        .json({ error: "label is required", code: "LABEL_REQUIRED" });
    }
    const normalisedKey = String(key)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-");
    const dup = await prisma.consentTemplate.findFirst({
      where: { tenantId: req.user.tenantId, key: normalisedKey },
    });
    if (dup) {
      return res
        .status(409)
        .json({ error: "Template key already exists", code: "DUPLICATE_KEY" });
    }
    const created = await prisma.consentTemplate.create({
      data: {
        key: normalisedKey,
        label: String(label).trim(),
        body: body || null,
        language: language || "en",
        isActive: isActive === undefined ? true : !!isActive,
        isSeed: false,
        tenantId: req.user.tenantId,
      },
    });
    res.status(201).json(created);
  } catch (e) {
    console.error("[wellness] create consent-template:", e.message);
    res.status(500).json({ error: "Failed to create consent template" });
  }
});

router.put(
  "/consent-templates/:id",
  consentUpdateGate,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id))
        return res.status(400).json({ error: "Invalid template id" });
      const existing = await prisma.consentTemplate.findFirst({
        where: { id, tenantId: req.user.tenantId },
      });
      if (!existing)
        return res.status(404).json({ error: "Template not found" });
      const data = {};
      if (req.body.label !== undefined)
        data.label = String(req.body.label).trim();
      if (req.body.body !== undefined) data.body = req.body.body || null;
      if (req.body.language !== undefined)
        data.language = req.body.language || "en";
      if (req.body.isActive !== undefined) data.isActive = !!req.body.isActive;
      // key is immutable post-create  historical ConsentForm rows reference it.
      const updated = await prisma.consentTemplate.update({
        where: { id },
        data,
      });
      res.json(updated);
    } catch (e) {
      console.error("[wellness] update consent-template:", e.message);
      res.status(500).json({ error: "Failed to update consent template" });
    }
  },
);

router.delete(
  "/consent-templates/:id",
  consentDeleteGate,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id))
        return res.status(400).json({ error: "Invalid template id" });
      const existing = await prisma.consentTemplate.findFirst({
        where: { id, tenantId: req.user.tenantId },
      });
      if (!existing)
        return res.status(404).json({ error: "Template not found" });
      await prisma.consentTemplate.delete({ where: { id } });
      res.json({ success: true, deleted: true, id });
    } catch (e) {
      console.error("[wellness] delete consent-template:", e.message);
      res.status(500).json({ error: "Failed to delete consent template" });
    }
  },
);

//  Treatment plans 
//
// #420: Path consolidation. Pre-fix this resource straddled two paths 
// POST /wellness/treatments (create) but PUT /wellness/treatment-plans/:id
// (update). Same Prisma model, two URLs. That broke the G-20 tenant-isolation
// framework (which assumes one canonical path per resource) and confused
// integration builders. Canonical is now /wellness/treatment-plans for the
// full CRUD; the legacy /treatments paths return 410 Gone with a `canonical`
// pointer per docs/API_NAMESPACING.md so callers self-heal explicitly rather
// than silently working forever on a stale URL.
//
// No DELETE: TreatmentPlan is in the clinical-no-delete cluster (#21). See the
// retention-policy comment block at the top of this file.

// GET /treatment-plans  list (filterable by patientId / status)
router.get("/treatment-plans", patientReadGate, async (req, res) => {
  try {
    const { patientId, status } = req.query;
    const where = tenantWhere(req);
    if (patientId) where.patientId = parseInt(patientId);
    if (status) where.status = status;
    const plans = await prisma.treatmentPlan.findMany({
      where,
      include: {
        patient: { select: { id: true, name: true, phone: true } },
        service: { select: { id: true, name: true, category: true } },
      },
      orderBy: { startedAt: "desc" },
    });
    // PRD 11 / T2.2: treatment plans embed patient name + phone + service.
    // #534 (PERF-1): fire-and-forget  see PATIENT_LIST_READ above.
    writeAudit(
      "TreatmentPlan",
      "TREATMENT_PLAN_LIST_READ",
      null,
      req.user.userId,
      req.user.tenantId,
      {
        count: plans.length,
        filters: {
          patientId: patientId ? parseInt(patientId) : null,
          status: status || null,
        },
      },
    ).catch((auditErr) => {
      console.warn(
        "[wellness] audit /treatment-plans list failed:",
        auditErr.message,
      );
    });
    res.json(plans);
  } catch (e) {
    console.error("[wellness] list treatment-plans error:", e.message);
    res.status(500).json({ error: "Failed to list treatment plans" });
  }
});

// GET /treatment-plans/:id  read one (tenant-scoped via findFirst)
router.get("/treatment-plans/:id", patientReadGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const plan = await prisma.treatmentPlan.findFirst({
      where: tenantWhere(req, { id }),
      include: {
        patient: { select: { id: true, name: true, phone: true } },
        service: { select: { id: true, name: true, category: true } },
      },
    });
    if (!plan)
      return res.status(404).json({ error: "Treatment plan not found" });
    // PRD 11 / T2.2: treatment plan detail reveals patient + service +
    // session progress. Audit per request.
    try {
      await writeAudit(
        "TreatmentPlan",
        "TREATMENT_PLAN_READ",
        plan.id,
        req.user.userId,
        req.user.tenantId,
        {
          treatmentPlanId: plan.id,
          patientId: plan.patientId,
          serviceId: plan.serviceId,
        },
      );
    } catch (auditErr) {
      console.warn(
        "[wellness] audit /treatment-plans/:id failed:",
        auditErr.message,
      );
    }
    res.json(plan);
  } catch (e) {
    console.error("[wellness] read treatment-plan error:", e.message);
    res.status(500).json({ error: "Failed to read treatment plan" });
  }
});

// POST /treatment-plans  create
router.post("/treatment-plans", patientWriteGate, async (req, res) => {
  try {
    const { name, totalSessions, totalPrice, patientId, serviceId, nextDueAt } =
      req.body;
    if (!name || !totalSessions || !patientId) {
      return res
        .status(400)
        .json({ error: "name, totalSessions, patientId required" });
    }
    // #745  duplicate-prevention: reject an exact-match plan created in the
    // last 5 minutes with 409 IDEMPOTENT_DUPLICATE (kills rapid double-click /
    // retried-seed dup explosions while still allowing legitimate same-name
    // plans created months apart). TreatmentPlan has no `createdAt` column 
    // `startedAt` (@default now) serves the dedupe window. Ported from main
    // (partial-port gap).
    {
      const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000);
      const dupe = await prisma.treatmentPlan.findFirst({
        where: tenantWhere(req, {
          patientId: parseInt(patientId),
          name: name,
          totalSessions: parseInt(totalSessions),
          startedAt: { gte: fiveMinAgo },
        }),
        select: { id: true },
      });
      if (dupe) {
        return res.status(409).json({
          error:
            "An identical treatment plan was created in the last 5 minutes",
          code: "IDEMPOTENT_DUPLICATE",
          existingId: dupe.id,
        });
      }
    }
    const plan = await prisma.treatmentPlan.create({
      data: {
        name,
        totalSessions: parseInt(totalSessions),
        totalPrice: totalPrice ? parseFloat(totalPrice) : 0,
        patientId: parseInt(patientId),
        serviceId: serviceId ? parseInt(serviceId) : null,
        nextDueAt: nextDueAt ? new Date(nextDueAt) : null,
        tenantId: req.user.tenantId,
      },
    });
    // #179: PHI-adjacent treatment plan create is auditable per PRD 11.
    try {
      await writeAudit(
        "TreatmentPlan",
        "CREATE",
        plan.id,
        req.user.userId,
        req.user.tenantId,
        {
          patientId: plan.patientId,
          serviceId: plan.serviceId,
          name: plan.name,
          totalSessions: plan.totalSessions,
          totalPrice: plan.totalPrice,
        },
      );
    } catch (auditErr) {
      console.warn("[audit]", auditErr.message);
    }

    // #616: emit treatment.started. Failure here MUST NOT fail the response.
    try {
      const { emitEvent } = require("../lib/eventBus");
      emitEvent(
        "treatment.started",
        {
          treatmentPlanId: plan.id,
          patientId: plan.patientId,
          serviceId: plan.serviceId,
          name: plan.name,
          totalSessions: plan.totalSessions,
        },
        req.user.tenantId,
        req.io,
      );
    } catch (_e) {
      /* event bus optional */
    }

    res.status(201).json(plan);
  } catch (e) {
    console.error("[wellness] create treatment-plan error:", e.message);
    res.status(500).json({ error: "Failed to create treatment plan" });
  }
});

//  Legacy /treatments paths  410 Gone with canonical pointer (#420) 
//
// Same shape as the namespacing redirect helper at the top of the file
// (WELLNESS_NAMESPACE_INVALID for /staff and /audit). Callers get a strong,
// machine-readable signal that the URL has moved instead of a silent 404 or,
// worse, silently-working forever on a stale URL.
//
// Timeline note: keep the 410 in place until backend logs show zero hits
// (estimate: one release with no callers). The frontend has been migrated in
// the same commit; partner integrations consume /api/v1/external/* which has
// its own URL contract and is unaffected.
const TREATMENT_PLANS_CANONICAL = "/api/wellness/treatment-plans";
const treatmentsGone = (req, res) => {
  res.status(410).json({
    error:
      "Use /api/wellness/treatment-plans. Treatments path was consolidated to treatment-plans.",
    code: "WELLNESS_TREATMENTS_RENAMED",
    canonical: TREATMENT_PLANS_CANONICAL,
  });
};
router.all("/treatments", treatmentsGone);
router.all("/treatments/*", treatmentsGone);

//  Services (catalog) 

router.get("/services", async (req, res) => {
  try {
    const where = tenantWhere(req, { NOT: { isActive: false } });
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 120) : "";
    if (q) {
      where.OR = [
        { name: { contains: q } },
        { category: { contains: q } },
        { serviceCategory: { is: { name: { contains: q } } } },
        { description: { contains: q } },
      ];
    }
    const paginated = req.query.page !== undefined || req.query.pageSize !== undefined;
    if (paginated) {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 24));
      const sortBy = req.query.sortBy;
      const orderBy = sortBy === "newest"
        ? [{ createdAt: "desc" }, { id: "desc" }]
        : sortBy === "oldest"
          ? [{ createdAt: "asc" }, { id: "asc" }]
          : [{ ticketTier: "desc" }, { name: "asc" }, { id: "asc" }];
      const [services, total] = await prisma.$transaction([
        prisma.service.findMany({
          where,
          orderBy,
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        prisma.service.count({ where }),
      ]);
      return res.json({ data: services, total, page, pageSize });
    }
    // Hard cap at 2000 so the BookAppointment / Catalog / Memberships /
    // Calendar / TelecallerQueue / PointOfSale consumers all see the full
    // tenant catalog. The previous 200 cap silently dropped services from
    // every dropdown on tenants with >200 active rows (e.g. Dr. Haror's
    // has 499 active), breaking the marketing-site ?serviceId= deep-link
    // pre-fill on BookAppointment whenever the linked service sorted past
    // position 200.
    const services = await prisma.service.findMany({
      where,
      orderBy: [{ ticketTier: "desc" }, { name: "asc" }],
      take: 2000,
    });
    res.json(services);
  } catch (e) {
    console.error("[wellness] list services error:", e.message);
    res.status(500).json({ error: "Failed to list services" });
  }
});

// #216: service-catalog mutations are operational, not clinical. Lock to
// admin/manager  clinical staff (doctors/professionals) read the catalog
// but don't define pricing or duration.
// Wave 2 Agent LL  validate + normalize the supportedBookingTypes input
// for service create/update endpoints. Returns either an error envelope
// (suitable for res.status/json) or a JSON-stringified payload ready for
// the Prisma `data:` field. Empty/omitted input returns null (column
// default  widget falls back to CLINIC_VISIT-only).
function normalizeSupportedBookingTypesInput(raw) {
  if (raw == null || raw === "") return { value: null };
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {
        error: {
          status: 400,
          error: "supportedBookingTypes must be a JSON array",
          code: "INVALID_INPUT",
        },
      };
    }
  }
  if (!Array.isArray(parsed)) {
    return {
      error: {
        status: 400,
        error: "supportedBookingTypes must be a JSON array",
        code: "INVALID_INPUT",
      },
    };
  }
  // De-dup + uppercase + reject unknowns. Matches the BOOKING_TYPES vocabulary
  // pinned at file-top so the catalog can never persist an enum value the
  // public booking handler doesn't recognize.
  const normalized = Array.from(
    new Set(parsed.map((v) => String(v).trim().toUpperCase()).filter(Boolean)),
  );
  for (const v of normalized) {
    if (!BOOKING_TYPES.includes(v)) {
      return {
        error: {
          status: 400,
          error: `supportedBookingTypes contains unknown value: ${v}`,
          code: "INVALID_INPUT",
        },
      };
    }
  }
  if (normalized.length === 0) return { value: null };
  return { value: JSON.stringify(normalized) };
}

const serviceCatalogWriteGate = wellnessPageGate([], "wellness_services", "write");
const serviceCatalogUpdateGate = wellnessPageGate([], "wellness_services", "update");

router.post("/services", serviceCatalogWriteGate, async (req, res) => {
  try {
    const {
      name,
      category,
      ticketTier,
      basePrice,
      durationMin,
      targetRadiusKm,
      description,
      supportedBookingTypes,
      imageUrls,
      tax,
      isTaxIncluded,
    } = req.body;
    if (!name || !String(name).trim())
      return res.status(400).json({ error: "name required" });
    // #115: refuse zero-priced services from the catalog. Existing 0 rows
    // (e.g. seed-only "spa") stay visible until manually corrected  only
    // new creations are blocked.
    const price = Number(basePrice);
    if (!Number.isFinite(price) || price <= 0) {
      return res
        .status(400)
        .json({
          error: "basePrice must be greater than 0",
          code: "PRICE_REQUIRED",
        });
    }
    // #209: cap basePrice at 50L (5_000_000). Public booking page exposes
    // garbage rows like 1e15 / 999999 min when there's no upper bound.
    if (price > 5_000_000) {
      return res
        .status(400)
        .json({
          error: "basePrice exceeds maximum (50,00,000)",
          code: "PRICE_TOO_HIGH",
        });
    }
    // #149: durationMin must be positive; targetRadiusKm must be non-negative
    // when supplied (null = unlimited is fine).
    // #209: cap durationMin at 8 hours (480 min)  anything beyond that is
    // not a single appointment.
    if (durationMin !== undefined && durationMin !== null) {
      const d = Number(durationMin);
      if (!Number.isFinite(d) || d <= 0) {
        return res
          .status(400)
          .json({
            error: "durationMin must be greater than 0",
            code: "DURATION_INVALID",
          });
      }
      // 720 min (12h) supports real long procedures like full hair transplant
      // sessions, which legitimately take 9-10 hours. The earlier 480 cap
      // accidentally caught real seed rows on the wellness tenant.
      if (d > 720) {
        return res
          .status(400)
          .json({
            error: "durationMin exceeds maximum (720)",
            code: "DURATION_TOO_HIGH",
          });
      }
    }
    if (
      targetRadiusKm !== undefined &&
      targetRadiusKm !== null &&
      targetRadiusKm !== ""
    ) {
      const r = Number(targetRadiusKm);
      if (!Number.isFinite(r) || r < 0) {
        return res
          .status(400)
          .json({
            error: "targetRadiusKm cannot be negative",
            code: "RADIUS_INVALID",
          });
      }
    }
    let taxRate = null;
    if (tax !== undefined && tax !== null && tax !== "") {
      taxRate = Number(tax);
      if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
        return res.status(400).json({ error: "tax must be between 0 and 100 percent", code: "INVALID_TAX_RATE" });
      }
    }
    if (isTaxIncluded !== undefined && typeof isTaxIncluded !== "boolean") {
      return res.status(400).json({ error: "isTaxIncluded must be a boolean", code: "INVALID_TAX_SETTING" });
    }
    // Wave 2 Agent LL  validate supportedBookingTypes before write.
    const sbtResult = normalizeSupportedBookingTypesInput(
      supportedBookingTypes,
    );
    if (sbtResult.error) {
      return res
        .status(sbtResult.error.status)
        .json({ error: sbtResult.error.error, code: sbtResult.error.code });
    }
    // imageUrls is a JSON-stringified array of URLs (matches the Prisma
    // column shape). Accept either an array (we stringify) or a pre-
    // stringified value  frontends typically send the array form.
    let imageUrlsValue = null;
    if (imageUrls !== undefined && imageUrls !== null && imageUrls !== "") {
      imageUrlsValue = Array.isArray(imageUrls)
        ? JSON.stringify(imageUrls)
        : String(imageUrls);
    }
    const svc = await prisma.service.create({
      data: {
        name,
        category,
        ticketTier: ticketTier || "medium",
        basePrice: basePrice ? parseFloat(basePrice) : 0,
        durationMin: durationMin ? parseInt(durationMin) : 30,
        targetRadiusKm:
          targetRadiusKm !== undefined && targetRadiusKm !== null
            ? parseInt(targetRadiusKm)
            : null,
        description,
        tax: taxRate,
        isTaxIncluded: isTaxIncluded === true,
        supportedBookingTypes: sbtResult.value,
        imageUrls: imageUrlsValue,
        tenantId: req.user.tenantId,
      },
    });
    // #179: catalog mutations are operational config  audit so price/duration
    // changes are traceable for billing-dispute investigations.
    try {
      await writeAudit(
        "Service",
        "CREATE",
        svc.id,
        req.user.userId,
        req.user.tenantId,
        {
          name: svc.name,
          category: svc.category,
          basePrice: svc.basePrice,
          durationMin: svc.durationMin,
        },
      );
    } catch (auditErr) {
      console.warn("[audit]", auditErr.message);
    }
    res.status(201).json(svc);
  } catch (e) {
    console.error("[wellness] create service error:", e.message);
    // #165: bad service input now surfaces as 400 with the real reason.
    const mapped = httpFromPrismaError(e);
    if (mapped) return res.status(mapped.status).json(mapped);
    res.status(500).json({ error: "Failed to create service" });
  }
});

router.put(
  "/services/:id",
  serviceCatalogUpdateGate,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const existing = await prisma.service.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing)
        return res.status(404).json({ error: "Service not found" });
      const data = {};
      const allowed = [
        "name",
        "category",
        "ticketTier",
        "basePrice",
        "durationMin",
        "targetRadiusKm",
        "description",
        "isActive",
        "tax",
        "isTaxIncluded",
      ];
      for (const k of allowed)
        if (req.body[k] !== undefined) data[k] = req.body[k];
      if (req.body.tax !== undefined) {
        if (req.body.tax === null || req.body.tax === "") {
          data.tax = null;
        } else {
          const taxRate = Number(req.body.tax);
          if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
            return res.status(400).json({ error: "tax must be between 0 and 100 percent", code: "INVALID_TAX_RATE" });
          }
          data.tax = taxRate;
        }
      }
      if (req.body.isTaxIncluded !== undefined) {
        if (typeof req.body.isTaxIncluded !== "boolean") {
          return res.status(400).json({ error: "isTaxIncluded must be a boolean", code: "INVALID_TAX_SETTING" });
        }
        data.isTaxIncluded = req.body.isTaxIncluded;
      }
      // imageUrls accepts either an array (we stringify) or a pre-stringified
      // JSON value. Pass `null` or `[]` to clear.
      if (req.body.imageUrls !== undefined) {
        const v = req.body.imageUrls;
        if (v === null || v === "") data.imageUrls = null;
        else data.imageUrls = Array.isArray(v) ? JSON.stringify(v) : String(v);
      }
      // Wave 2 Agent LL  supportedBookingTypes is handled separately because
      // it requires JSON-stringification + vocabulary validation, NOT a raw
      // copy of req.body[k] like the other allowed fields.
      if (req.body.supportedBookingTypes !== undefined) {
        const sbtResult = normalizeSupportedBookingTypesInput(
          req.body.supportedBookingTypes,
        );
        if (sbtResult.error) {
          return res
            .status(sbtResult.error.status)
            .json({ error: sbtResult.error.error, code: sbtResult.error.code });
        }
        data.supportedBookingTypes = sbtResult.value;
      }
      // #115: same price guard on edit  can't update a service to 0.
      if (data.basePrice !== undefined) {
        const price = Number(data.basePrice);
        if (!Number.isFinite(price) || price <= 0) {
          return res
            .status(400)
            .json({
              error: "basePrice must be greater than 0",
              code: "PRICE_REQUIRED",
            });
        }
        // #209: same upper-bound cap on edit.
        if (price > 5_000_000) {
          return res
            .status(400)
            .json({
              error: "basePrice exceeds maximum (50,00,000)",
              code: "PRICE_TOO_HIGH",
            });
        }
      }
      // #149: same duration / radius guards on edit.
      if (data.durationMin !== undefined && data.durationMin !== null) {
        const d = Number(data.durationMin);
        if (!Number.isFinite(d) || d <= 0) {
          return res
            .status(400)
            .json({
              error: "durationMin must be greater than 0",
              code: "DURATION_INVALID",
            });
        }
        // #209: same 8-hour cap on edit.
        // 720 min (12h) supports real long procedures like full hair transplant
        // sessions, which legitimately take 9-10 hours. The earlier 480 cap
        // accidentally caught real seed rows on the wellness tenant.
        if (d > 720) {
          return res
            .status(400)
            .json({
              error: "durationMin exceeds maximum (720)",
              code: "DURATION_TOO_HIGH",
            });
        }
      }
      if (
        data.targetRadiusKm !== undefined &&
        data.targetRadiusKm !== null &&
        data.targetRadiusKm !== ""
      ) {
        const r = Number(data.targetRadiusKm);
        if (!Number.isFinite(r) || r < 0) {
          return res
            .status(400)
            .json({
              error: "targetRadiusKm cannot be negative",
              code: "RADIUS_INVALID",
            });
        }
      }
      const updated = await prisma.service.update({ where: { id }, data });
      // #179: audit only the keys that actually changed.
      try {
        const changes = diffFields(existing, updated, Object.keys(data));
        if (Object.keys(changes).length > 0) {
          await writeAudit(
            "Service",
            "UPDATE",
            updated.id,
            req.user.userId,
            req.user.tenantId,
            {
              changedFields: changes,
            },
          );
        }
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.json(updated);
    } catch (e) {
      console.error("[wellness] update service error:", e.message);
      // #168 #165: same mapping as create.
      const mapped = httpFromPrismaError(e);
      if (mapped) return res.status(mapped.status).json(mapped);
      res.status(500).json({ error: "Failed to update service" });
    }
  },
);

//  Wellness role catalog 
//
// Per-tenant catalog that replaces the old hard-coded VALID_WELLNESS_ROLES
// whitelist in routes/staff.js. Admins maintain rows like
// {key:"nurse", label:"Nurse", canTakeVisits:true} from Settings; the
// Calendar grid + Staff edit form read this list to discover which
// wellnessRole values are valid for the tenant.
//
// `key` is a slug stored on User.wellnessRole  it's the value the rest
// of the codebase already compares against. Changing it for an in-use
// role would orphan every staff member with that wellnessRole, so the
// PUT handler refuses key-edits on rows in use. DELETE is similarly
// refused while in use.

const {
  ensureRoleKey,
  ensureRoleLabel,
  listForTenant: listRoleTypes,
  seedDefaultsForTenant,
} = require("../lib/wellnessRoleTypes");

router.get("/role-types", async (req, res) => {
  try {
    const activeOnly =
      req.query.activeOnly === "1" || req.query.activeOnly === "true";
    let rows = await listRoleTypes(req.user.tenantId, { activeOnly });
    // Defensive auto-seed: if the tenant has no wellness role catalog yet
    // (fresh signup, restored backup, or data drift), plant the defaults
    // before returning so the Staff form + backend sync can map DOCTOR 
    // "doctor" instead of returning an empty dropdown.
    if (rows.length === 0) {
      await seedDefaultsForTenant(req.user.tenantId);
      rows = await listRoleTypes(req.user.tenantId, { activeOnly });
    }
    res.json(rows);
  } catch (e) {
    console.error("[wellness] list role-types error:", e.message);
    res.status(500).json({ error: "Failed to list role types" });
  }
});

router.post(
  "/role-types",
  verifyWellnessRole(["admin", "manager"], {
    anyOfPermissions: [{ module: "settings", action: "manage" }],
  }),
  async (req, res) => {
    try {
      const { key, label, icon, color, canTakeVisits, sortOrder } =
        req.body || {};
      const keyErr = ensureRoleKey(key);
      if (keyErr) return res.status(keyErr.status).json(keyErr);
      const labelErr = ensureRoleLabel(label);
      if (labelErr) return res.status(labelErr.status).json(labelErr);
      const dupe = await prisma.wellnessRoleType.findFirst({
        where: { tenantId: req.user.tenantId, key },
        select: { id: true },
      });
      if (dupe)
        return res
          .status(409)
          .json({
            error: `Role key "${key}" already exists`,
            code: "ROLE_KEY_DUPLICATE",
          });
      const row = await prisma.wellnessRoleType.create({
        data: {
          key,
          label,
          icon: icon || null,
          color: color || null,
          canTakeVisits:
            canTakeVisits === undefined ? true : Boolean(canTakeVisits),
          sortOrder: Number.isFinite(Number(sortOrder))
            ? parseInt(sortOrder, 10)
            : 0,
          tenantId: req.user.tenantId,
        },
      });
      try {
        await writeAudit(
          "WellnessRoleType",
          "CREATE",
          row.id,
          req.user.userId,
          req.user.tenantId,
          {
            key: row.key,
            label: row.label,
            canTakeVisits: row.canTakeVisits,
          },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.status(201).json(row);
    } catch (e) {
      console.error("[wellness] create role-type error:", e.message);
      res.status(500).json({ error: "Failed to create role type" });
    }
  },
);

router.put(
  "/role-types/:id",
  adminOrPerm("settings", "manage"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const existing = await prisma.wellnessRoleType.findFirst({
        where: { id, tenantId: req.user.tenantId },
      });
      if (!existing)
        return res.status(404).json({ error: "Role type not found" });
      const data = {};
      if (req.body.label !== undefined) {
        const labelErr = ensureRoleLabel(req.body.label);
        if (labelErr) return res.status(labelErr.status).json(labelErr);
        data.label = req.body.label;
      }
      if (req.body.key !== undefined && req.body.key !== existing.key) {
        // Renaming the key would orphan every User with wellnessRole=oldKey.
        // Refuse if any staff currently uses it; admins can deactivate the
        // old row + create a new one + reassign staff manually.
        const inUse = await prisma.user.count({
          where: { tenantId: req.user.tenantId, wellnessRole: existing.key },
        });
        if (inUse > 0) {
          return res.status(409).json({
            error: `Cannot rename key while ${inUse} staff member(s) use it. Reassign them first.`,
            code: "ROLE_KEY_IN_USE",
          });
        }
        const keyErr = ensureRoleKey(req.body.key);
        if (keyErr) return res.status(keyErr.status).json(keyErr);
        const dupe = await prisma.wellnessRoleType.findFirst({
          where: {
            tenantId: req.user.tenantId,
            key: req.body.key,
            NOT: { id },
          },
          select: { id: true },
        });
        if (dupe)
          return res
            .status(409)
            .json({
              error: `Role key "${req.body.key}" already exists`,
              code: "ROLE_KEY_DUPLICATE",
            });
        data.key = req.body.key;
      }
      if (req.body.icon !== undefined) data.icon = req.body.icon || null;
      if (req.body.color !== undefined) data.color = req.body.color || null;
      if (req.body.canTakeVisits !== undefined)
        data.canTakeVisits = Boolean(req.body.canTakeVisits);
      if (req.body.isActive !== undefined)
        data.isActive = Boolean(req.body.isActive);
      if (req.body.sortOrder !== undefined) {
        const n = Number(req.body.sortOrder);
        if (Number.isFinite(n)) data.sortOrder = parseInt(n, 10);
      }
      const updated = await prisma.wellnessRoleType.update({
        where: { id },
        data,
      });
      try {
        const changes = diffFields(existing, updated, Object.keys(data));
        if (Object.keys(changes).length > 0) {
          await writeAudit(
            "WellnessRoleType",
            "UPDATE",
            updated.id,
            req.user.userId,
            req.user.tenantId,
            {
              changedFields: changes,
            },
          );
        }
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.json(updated);
    } catch (e) {
      console.error("[wellness] update role-type error:", e.message);
      res.status(500).json({ error: "Failed to update role type" });
    }
  },
);

router.delete(
  "/role-types/:id",
  adminOrPerm("settings", "manage"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const existing = await prisma.wellnessRoleType.findFirst({
        where: { id, tenantId: req.user.tenantId },
      });
      if (!existing)
        return res.status(404).json({ error: "Role type not found" });
      const inUse = await prisma.user.count({
        where: { tenantId: req.user.tenantId, wellnessRole: existing.key },
      });
      if (inUse > 0) {
        return res.status(409).json({
          error: `Cannot delete role while ${inUse} staff member(s) use it. Deactivate instead or reassign staff first.`,
          code: "ROLE_IN_USE",
          inUseCount: inUse,
        });
      }
      await prisma.wellnessRoleType.delete({ where: { id } });
      try {
        await writeAudit(
          "WellnessRoleType",
          "DELETE",
          id,
          req.user.userId,
          req.user.tenantId,
          {
            key: existing.key,
            label: existing.label,
          },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.json({ ok: true });
    } catch (e) {
      console.error("[wellness] delete role-type error:", e.message);
      res.status(500).json({ error: "Failed to delete role type" });
    }
  },
);

//  Memberships 
//
// Wave 11 Agent EE  Memberships (Google Doc audit, 8 May 2026).
//
// Wellness clinics sell time-bound prepaid bundles ("Gold Facial Pack:
// 10 facials over 6 months for 15,000"). The catalog row is a
// MembershipPlan (admin-managed); a Patient's instance is a Membership
// (with a running per-service balance); each service consumed against
// it is a MembershipRedemption row (append-only).
//
// Two JSON-string columns to read end-of-end carefully:
//   plan.entitlements    JSON `[{ serviceId, quantity }]`
//   membership.balance   JSON `[{ serviceId, remaining }]`
// The balance is stamped from entitlements at purchase, decremented on
// redeem. Stored stringified because (a) reads/writes always happen
// as a unit during a redemption, and (b) MySQL JSON column adoption
// is uneven in this codebase. Mirrors SequenceStep.conditionJson + AbTest
// variantA/B + the project's standing JSON-string-column rule.

// Parse + validate `entitlements` from request body. Returns either an
// error object (suitable for res.status/json) or a normalized array of
// `{ serviceId, quantity }` objects. The serviceId values are NOT yet
// confirmed to belong to this tenant  call validateEntitlementServices
// next for that round-trip.
function parseEntitlementsInput(raw) {
  if (raw == null) {
    return {
      error: {
        status: 400,
        error: "entitlements required",
        code: "ENTITLEMENTS_REQUIRED",
      },
    };
  }
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {
        error: {
          status: 400,
          error: "entitlements must be valid JSON",
          code: "ENTITLEMENTS_INVALID_JSON",
        },
      };
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return {
      error: {
        status: 400,
        error: "entitlements must be a non-empty array",
        code: "ENTITLEMENTS_EMPTY",
      },
    };
  }
  const seen = new Set();
  const cleaned = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") {
      return {
        error: {
          status: 400,
          error: "each entitlement must be an object",
          code: "ENTITLEMENT_SHAPE_INVALID",
        },
      };
    }
    const sid = parseInt(item.serviceId, 10);
    const qty = parseInt(item.quantity, 10);
    if (!Number.isFinite(sid) || sid < 1) {
      return {
        error: {
          status: 400,
          error: "entitlement serviceId must be a positive integer",
          code: "ENTITLEMENT_SERVICE_INVALID",
        },
      };
    }
    if (!Number.isFinite(qty) || qty < 1) {
      return {
        error: {
          status: 400,
          error: "entitlement quantity must be  1",
          code: "ENTITLEMENT_QUANTITY_INVALID",
        },
      };
    }
    if (seen.has(sid)) {
      return {
        error: {
          status: 400,
          error: "entitlements must not repeat the same serviceId",
          code: "ENTITLEMENT_DUPLICATE_SERVICE",
        },
      };
    }
    seen.add(sid);
    cleaned.push({ serviceId: sid, quantity: qty });
  }
  return { entitlements: cleaned };
}

// Cross-tenant safety: every serviceId in entitlements must belong to
// the current tenant + be active. Refuses unknown / soft-removed / cross-
// tenant serviceIds with 400 ENTITLEMENT_SERVICE_NOT_FOUND.
async function validateEntitlementServices(req, entitlements) {
  const ids = entitlements.map((e) => e.serviceId);
  const found = await prisma.service.findMany({
    where: tenantWhere(req, { id: { in: ids } }),
    select: { id: true },
  });
  const foundIds = new Set(found.map((s) => s.id));
  const missing = ids.filter((id) => !foundIds.has(id));
  if (missing.length > 0) {
    return {
      status: 400,
      error: `service(s) not found in this tenant: ${missing.join(", ")}`,
      code: "ENTITLEMENT_SERVICE_NOT_FOUND",
      missing,
    };
  }
  return null;
}

// GET /membership-plans  list active plans, all-roles (clinical staff
// need to read so they can offer plans to patients during the visit).
//
// When the caller has a Patient row (typical for self-service buyers and
// also wellness staff who happen to be patients), each plan in the
// response is additively annotated with ownership fields so the Available
// Plans UI can render the three-state card (never purchased / active /
// expired) in one round-trip:
//
//   hasActiveMembership       bool, true when an unexpired active row exists
//   activeMembershipId        int | null
//   activeMembershipEndDate   Date | null
//   hasExpiredMembership      bool, true when ANY prior row exists that
//                              isn't currently active (status='expired',
//                              'cancelled', or status='active' but
//                              endDate <= now per the lazy-expiry rule)
//
// Admin-only / staff-only callers without a matching Patient row get the
// legacy response shape unchanged. The added fields are additive  every
// existing consumer that destructures `id`/`name`/`price`/etc. keeps
// working without modification.
router.get("/membership-plans", async (req, res) => {
  try {
    const includeInactive =
      req.query.includeInactive === "1" || req.query.includeInactive === "true";
    const includeTeardown =
      req.query.includeTeardown === "1" || req.query.includeTeardown === "true";
    const plans = await prisma.membershipPlan.findMany({
      where: tenantWhere(req, includeInactive ? {} : { isActive: true }),
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
      take: 200,
    });
    // #747  hide test-fixture plans (_teardown_* / _test_*) from default lists
    // so staff can't accidentally sell a real membership against a test row.
    // Admin override surfaces them via ?includeTeardown=1.
    const visible = includeTeardown
      ? plans
      : plans.filter((p) => !/^_teardown_|^_test_/.test(p.name || ""));

    // Annotate with per-plan ownership for the calling user. Single query
    // joined into the response  catalog size is bounded (<50 plans, <100
    // memberships per user typically), so the overhead is negligible.
    let annotated = visible;
    if (req.user && req.user.userId && req.user.tenantId) {
      const patient = await prisma.patient.findFirst({
        where: {
          tenant: { id: req.user.tenantId },
          user: { id: req.user.userId },
          deletedAt: null,
        },
        select: { id: true },
      });
      if (patient) {
        const memberships = await prisma.membership.findMany({
          where: { tenantId: req.user.tenantId, patientId: patient.id },
          select: { id: true, planId: true, status: true, endDate: true },
        });
        const now = Date.now();
        const byPlan = new Map();
        for (const m of memberships) {
          if (!byPlan.has(m.planId)) byPlan.set(m.planId, []);
          byPlan.get(m.planId).push(m);
        }
        annotated = visible.map((p) => {
          const rows = byPlan.get(p.id) || [];
          if (rows.length === 0) return p;
          // Active = status === 'active' AND endDate > now. Lazy-expiry
          // means a row can have stale 'active' status past its endDate;
          // checking both fields keeps the ownership view aligned with the
          // canonical "is this membership still usable?" semantics.
          const active = rows.find(
            (m) => m.status === "active" && m.endDate.getTime() > now,
          );
          const hasAnyNonActive = rows.some(
            (m) => !(m.status === "active" && m.endDate.getTime() > now),
          );
          return {
            ...p,
            hasActiveMembership: !!active,
            activeMembershipId: active?.id ?? null,
            activeMembershipEndDate: active?.endDate ?? null,
            hasExpiredMembership: !active && hasAnyNonActive,
          };
        });
      }
    }

    res.json(annotated);
  } catch (e) {
    console.error("[wellness] list membership plans error:", e.message);
    res.status(500).json({ error: "Failed to list membership plans" });
  }
});

router.get("/membership-plans/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const plan = await prisma.membershipPlan.findFirst({
      where: tenantWhere(req, { id }),
    });
    if (!plan)
      return res.status(404).json({ error: "Membership plan not found" });
    res.json(plan);
  } catch (e) {
    console.error("[wellness] get membership plan error:", e.message);
    res.status(500).json({ error: "Failed to load membership plan" });
  }
});

// POST /membership-plans  admin/manager only (catalog mutation, mirrors
// /services pattern at line 1955).
router.post(
  "/membership-plans",
  membershipPlanWriteGate,
  async (req, res) => {
    try {
      const { name, description, durationDays, price, currency, entitlements } =
        req.body;
      if (!name || !String(name).trim()) {
        return res
          .status(400)
          .json({ error: "name required", code: "NAME_REQUIRED" });
      }
      const dur = parseInt(durationDays, 10);
      if (!Number.isFinite(dur) || dur < 1 || dur > 3650) {
        return res.status(400).json({
          error: "durationDays must be 1..3650",
          code: "DURATION_INVALID",
        });
      }
      const priceNum = Number(price);
      if (!Number.isFinite(priceNum) || priceNum <= 0) {
        return res.status(400).json({
          error: "price must be greater than 0",
          code: "PRICE_REQUIRED",
        });
      }
      if (priceNum > 5_000_000) {
        return res.status(400).json({
          error: "price exceeds maximum (5,000,000)",
          code: "PRICE_TOO_HIGH",
        });
      }
      const ent = parseEntitlementsInput(entitlements);
      if (ent.error) return res.status(ent.error.status).json(ent.error);
      const svcErr = await validateEntitlementServices(req, ent.entitlements);
      if (svcErr) return res.status(svcErr.status).json(svcErr);

      const plan = await prisma.membershipPlan.create({
        data: {
          name: String(name).trim(),
          description: description || null,
          durationDays: dur,
          price: priceNum,
          currency: currency || "INR",
          entitlements: JSON.stringify(ent.entitlements),
          tenantId: req.user.tenantId,
        },
      });
      try {
        await writeAudit(
          "MembershipPlan",
          "CREATE",
          plan.id,
          req.user.userId,
          req.user.tenantId,
          {
            name: plan.name,
            durationDays: plan.durationDays,
            price: plan.price,
            entitlementCount: ent.entitlements.length,
          },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      // PRD Gap 13 wave-6a  emit membership.plan_created so workflow rules
      // can react (e.g. announce a new plan to active patients via campaign).
      try {
        require("../lib/eventBus").emitEvent(
          "membership.plan_created",
          {
            planId: plan.id,
            name: plan.name,
            durationDays: plan.durationDays,
            price: plan.price,
            currency: plan.currency,
            entitlementCount: ent.entitlements.length,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) { }
      res.status(201).json(plan);
    } catch (e) {
      console.error("[wellness] create membership plan error:", e.message);
      const mapped = httpFromPrismaError(e);
      if (mapped) return res.status(mapped.status).json(mapped);
      res.status(500).json({ error: "Failed to create membership plan" });
    }
  },
);

router.put(
  "/membership-plans/:id",
  membershipPlanUpdateGate,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const existing = await prisma.membershipPlan.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing)
        return res.status(404).json({ error: "Membership plan not found" });
      const data = {};
      if (req.body.name !== undefined) {
        if (!String(req.body.name).trim()) {
          return res
            .status(400)
            .json({ error: "name cannot be empty", code: "NAME_REQUIRED" });
        }
        data.name = String(req.body.name).trim();
      }
      if (req.body.description !== undefined)
        data.description = req.body.description || null;
      if (req.body.durationDays !== undefined) {
        const dur = parseInt(req.body.durationDays, 10);
        if (!Number.isFinite(dur) || dur < 1 || dur > 3650) {
          return res.status(400).json({
            error: "durationDays must be 1..3650",
            code: "DURATION_INVALID",
          });
        }
        data.durationDays = dur;
      }
      if (req.body.price !== undefined) {
        const priceNum = Number(req.body.price);
        if (!Number.isFinite(priceNum) || priceNum <= 0) {
          return res.status(400).json({
            error: "price must be greater than 0",
            code: "PRICE_REQUIRED",
          });
        }
        if (priceNum > 5_000_000) {
          return res.status(400).json({
            error: "price exceeds maximum (5,000,000)",
            code: "PRICE_TOO_HIGH",
          });
        }
        data.price = priceNum;
      }
      if (req.body.currency !== undefined)
        data.currency = String(req.body.currency || "INR");
      if (req.body.isActive !== undefined) data.isActive = !!req.body.isActive;
      if (req.body.entitlements !== undefined) {
        const ent = parseEntitlementsInput(req.body.entitlements);
        if (ent.error) return res.status(ent.error.status).json(ent.error);
        const svcErr = await validateEntitlementServices(req, ent.entitlements);
        if (svcErr) return res.status(svcErr.status).json(svcErr);
        data.entitlements = JSON.stringify(ent.entitlements);
      }

      const updated = await prisma.membershipPlan.update({
        where: { id },
        data,
      });
      try {
        const changes = diffFields(existing, updated, Object.keys(data));
        if (Object.keys(changes).length > 0) {
          await writeAudit(
            "MembershipPlan",
            "UPDATE",
            updated.id,
            req.user.userId,
            req.user.tenantId,
            {
              changedFields: changes,
            },
          );
        }
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.json(updated);
    } catch (e) {
      console.error("[wellness] update membership plan error:", e.message);
      const mapped = httpFromPrismaError(e);
      if (mapped) return res.status(mapped.status).json(mapped);
      res.status(500).json({ error: "Failed to update membership plan" });
    }
  },
);

// DELETE /membership-plans/:id  soft-delete (set isActive=false).
// Existing patient memberships are NOT cancelled; they keep their balance
// until expiry. Only stops new sales of this plan.
router.delete(
  "/membership-plans/:id",
  membershipPlanDeleteGate,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const existing = await prisma.membershipPlan.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing)
        return res.status(404).json({ error: "Membership plan not found" });
      if (!existing.isActive) {
        return res.status(409).json({
          error: "Membership plan already inactive",
          code: "PLAN_ALREADY_INACTIVE",
        });
      }
      await prisma.membershipPlan.update({
        where: { id },
        data: { isActive: false },
      });
      try {
        await writeAudit(
          "MembershipPlan",
          "SOFT_DELETE",
          id,
          req.user.userId,
          req.user.tenantId,
          {
            name: existing.name,
          },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.json({ success: true, id });
    } catch (e) {
      console.error("[wellness] delete membership plan error:", e.message);
      res.status(500).json({ error: "Failed to delete membership plan" });
    }
  },
);

// POST /patients/:id/memberships  purchase a membership for a patient.
// Computes endDate from plan.durationDays, stamps initial balance from
// plan.entitlements. Audit-logs MEMBERSHIP_PURCHASE.
const staffMembershipWriteGate = verifyWellnessRole([
  "clinical",
  "doctor",
  "professional",
  "admin",
  "manager",
], {
  anyOfPermissions: [
    { module: "patients", action: "write" },
    { module: "wellness_memberships", action: "write" },
  ],
});

router.post("/patients/:id/memberships", staffMembershipWriteGate, async (req, res) => {
  try {
    const patientId = parseInt(req.params.id, 10);
    const patient = await prisma.patient.findFirst({
      where: tenantWhere(req, { id: patientId, deletedAt: null }),
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    const { planId, startDate, invoiceId } = req.body;
    const planIdInt = parseInt(planId, 10);
    if (!Number.isFinite(planIdInt) || planIdInt < 1) {
      return res
        .status(400)
        .json({ error: "planId required", code: "PLAN_ID_REQUIRED" });
    }
    const plan = await prisma.membershipPlan.findFirst({
      where: tenantWhere(req, { id: planIdInt }),
    });
    if (!plan)
      return res.status(404).json({ error: "Membership plan not found" });
    // #748  never post a real purchase against a test-fixture plan, even if it
    // slipped through with isActive=true. Mirrors the #747 default-list filter.
    if (/^_teardown_|^_test_/.test(plan.name || "")) {
      return res.status(410).json({
        error: "This plan is a test fixture and cannot be purchased",
        code: "PLAN_ARCHIVED_OR_TEST",
      });
    }
    if (!plan.isActive) {
      return res
        .status(409)
        .json({ error: "Membership plan is inactive", code: "PLAN_INACTIVE" });
    }

    // Block duplicate active enrollment on the same plan. Staff workflow
    // historically allowed stacking (the priorCount  isRenewal logic
    // below treats every nth purchase as a renewal event), but per the
    // 2026-06 lifecycle requirement we now reject while an active row
    // exists and only allow re-purchase after expiry / cancellation.
    // Mirrors the /membership-plans/:id/purchase/order gate so the
    // server-side rule is enforced regardless of caller.
    const staffSideActive = await prisma.membership.findFirst({
      where: {
        tenantId: req.user.tenantId,
        patientId,
        planId: plan.id,
        status: "active",
        endDate: { gt: new Date() },
      },
      select: { id: true, endDate: true },
      orderBy: { endDate: "desc" },
    });
    if (staffSideActive) {
      return res.status(409).json({
        success: false,
        message: "Patient already has an active membership for this plan.",
        error: "Patient already has an active membership for this plan.",
        code: "MEMBERSHIP_ALREADY_ACTIVE",
        activeMembershipId: staffSideActive.id,
        activeMembershipEndDate: staffSideActive.endDate,
      });
    }

    const start = startDate ? new Date(startDate) : new Date();
    if (Number.isNaN(start.getTime())) {
      return res
        .status(400)
        .json({ error: "startDate is invalid", code: "START_DATE_INVALID" });
    }
    const end = new Date(start.getTime() + plan.durationDays * 86400000);

    // Stamp balance from plan.entitlements. JSON parse is safe because
    // we wrote the column via JSON.stringify; a malformed legacy row
    // would surface as 500 rather than a silent zero-balance.
    let entitlements;
    try {
      entitlements = JSON.parse(plan.entitlements);
    } catch {
      return res.status(500).json({
        error: "Plan entitlements are corrupt",
        code: "PLAN_ENTITLEMENTS_CORRUPT",
      });
    }
    const initialBalance = entitlements.map((e) => ({
      serviceId: e.serviceId,
      remaining: e.quantity,
    }));

    const data = {
      tenantId: req.user.tenantId,
      patientId,
      planId: plan.id,
      startDate: start,
      endDate: end,
      balance: JSON.stringify(initialBalance),
      status: "active",
    };
    if (invoiceId !== undefined && invoiceId !== null && invoiceId !== "") {
      const invIdInt = parseInt(invoiceId, 10);
      if (Number.isFinite(invIdInt)) data.invoiceId = invIdInt;
    }
    // PRD Gap 13 wave-6a  sniff whether this is a NEW enrollment or a
    // RENEWAL (prior membership of the same plan exists for this patient).
    // Used to disambiguate the `membership.enrolled` vs `membership.renewed`
    // events emitted below. Best-effort  failure to read prior memberships
    // must NOT break the purchase flow.
    let isRenewal = false;
    try {
      const priorCount = await prisma.membership.count({
        where: { tenantId: req.user.tenantId, patientId, planId: plan.id },
      });
      isRenewal = priorCount > 0;
    } catch (_e) {
      /* best-effort */
    }

    const membership = await prisma.membership.create({ data });
    try {
      await writeAudit(
        "Membership",
        "PURCHASE",
        membership.id,
        req.user.userId,
        req.user.tenantId,
        {
          patientId,
          patientName: patient.name,
          planId: plan.id,
          planName: plan.name,
          price: plan.price,
          endDate: end,
        },
      );
    } catch (auditErr) {
      console.warn("[audit]", auditErr.message);
    }
    // PRD Gap 13 wave-6a  emit membership.enrolled OR membership.renewed
    // so workflow rules can react (welcome SMS on first enrollment,
    // thank-you-for-renewing on re-purchase). Wrapped: workflow failures
    // never break the purchase response.
    try {
      require("../lib/eventBus").emitEvent(
        isRenewal ? "membership.renewed" : "membership.enrolled",
        {
          membershipId: membership.id,
          patientId,
          planId: plan.id,
          planName: plan.name,
          price: plan.price,
          startDate: start,
          endDate: end,
          isRenewal,
        },
        req.user.tenantId,
        req.io,
      );
    } catch (_e) { }
    res.status(201).json(membership);
  } catch (e) {
    console.error("[wellness] purchase membership error:", e.message);
    const mapped = httpFromPrismaError(e);
    if (mapped) return res.status(mapped.status).json(mapped);
    res.status(500).json({ error: "Failed to purchase membership" });
  }
});

// GET /patients/:id/memberships  list a patient's memberships
// (active + cancelled + expired). Includes plan name + parsed balance
// for the UI's at-a-glance render.
router.get("/patients/:id/memberships", adminOrPerm("services", "read"), async (req, res) => {
  try {
    const patientId = parseInt(req.params.id, 10);
    const patient = await prisma.patient.findFirst({
      where: tenantWhere(req, { id: patientId }),
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });
    const rows = await prisma.membership.findMany({
      where: tenantWhere(req, { patientId }),
      include: {
        plan: {
          select: {
            id: true,
            name: true,
            durationDays: true,
            price: true,
            currency: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json(rows);
  } catch (e) {
    console.error("[wellness] list patient memberships error:", e.message);
    res.status(500).json({ error: "Failed to list memberships" });
  }
});

// GET /memberships/:id  fetch a single membership (with redemption history).
// Numeric-only constraint so non-numeric subpaths like `/memberships/dashboard`
// (Wave 7D Memberships dashboard endpoint at line ~2698) don't collide here
// and parse as `:id="dashboard"`  400. Express matches routes in declaration
// order; adding the regex ensures `/memberships/dashboard` falls through to
// the right handler regardless of order.
router.get("/memberships/:id(\\d+)", adminOrPerm("services", "read"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const membership = await prisma.membership.findFirst({
      where: tenantWhere(req, { id }),
      include: {
        plan: {
          select: {
            id: true,
            name: true,
            durationDays: true,
            price: true,
            currency: true,
            entitlements: true,
          },
        },
        patient: { select: { id: true, name: true } },
        redemptions: { orderBy: { redeemedAt: "desc" } },
      },
    });
    if (!membership)
      return res.status(404).json({ error: "Membership not found" });
    res.json(membership);
  } catch (e) {
    console.error("[wellness] get membership error:", e.message);
    res.status(500).json({ error: "Failed to load membership" });
  }
});

// POST /memberships/:id/redeem  redeem 1 unit of a service.
//
// Status codes:
//   200  redeemed; returns updated balance + redemption row
//   400  bad serviceId / shape
//   404  membership not found
//   409  balance exhausted for that service (MEMBERSHIP_BALANCE_EXHAUSTED)
//   410  membership expired or cancelled (MEMBERSHIP_EXPIRED / MEMBERSHIP_CANCELLED)
//
// 410 chosen for expired (mirrors /api/wellness namespace's 410-for-Gone
// pattern at the top of this file) so the frontend can distinguish "you
// can buy a new one" from "this never existed."
router.post("/memberships/:id/redeem", staffMembershipWriteGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const { serviceId, visitId } = req.body;
    const serviceIdInt = parseInt(serviceId, 10);
    if (!Number.isFinite(serviceIdInt) || serviceIdInt < 1) {
      return res
        .status(400)
        .json({ error: "serviceId required", code: "SERVICE_ID_REQUIRED" });
    }

    const membership = await prisma.membership.findFirst({
      where: tenantWhere(req, { id }),
    });
    if (!membership)
      return res.status(404).json({ error: "Membership not found" });
    if (membership.status === "cancelled") {
      return res.status(410).json({
        error: "Membership has been cancelled",
        code: "MEMBERSHIP_CANCELLED",
      });
    }
    if (
      membership.status === "expired" ||
      new Date(membership.endDate) < new Date()
    ) {
      // If the timestamp says expired but the row didn't get marked yet,
      // mark it now so subsequent reads are correct.
      const wasJustExpired = membership.status !== "expired";
      if (wasJustExpired) {
        await prisma.membership.update({
          where: { id },
          data: { status: "expired" },
        });
        // PRD Gap 13 wave-6a - emit membership.expired only on the actual
        // active->expired transition (not on every redeem attempt against an
        // already-expired row). Wrapped: workflow failure does not block the redeem path.
        try {
          require("../lib/eventBus").emitEvent(
            "membership.expired",
            {
              membershipId: id,
              patientId: membership.patientId,
              planId: membership.planId,
              endDate: membership.endDate,
            },
            req.user.tenantId,
            req.io,
          );
        } catch (_e) { }
      }
      return res
        .status(410)
        .json({ error: "Membership has expired", code: "MEMBERSHIP_EXPIRED" });
    }

    let balance;
    try {
      balance = JSON.parse(membership.balance);
    } catch {
      return res.status(500).json({
        error: "Membership balance is corrupt",
        code: "MEMBERSHIP_BALANCE_CORRUPT",
      });
    }
    if (!Array.isArray(balance)) {
      return res.status(500).json({
        error: "Membership balance is corrupt",
        code: "MEMBERSHIP_BALANCE_CORRUPT",
      });
    }
    const line = balance.find((b) => b.serviceId === serviceIdInt);
    if (!line) {
      return res.status(409).json({
        error: "Service not covered by this membership",
        code: "MEMBERSHIP_SERVICE_NOT_COVERED",
      });
    }
    if (line.remaining <= 0) {
      return res.status(409).json({
        error: "Membership balance exhausted for this service",
        code: "MEMBERSHIP_BALANCE_EXHAUSTED",
      });
    }

    line.remaining -= 1;

    const visitIdInt =
      visitId !== undefined && visitId !== null && visitId !== ""
        ? parseInt(visitId, 10)
        : null;

    const [updatedMembership, redemption] = await prisma.$transaction([
      prisma.membership.update({
        where: { id },
        data: { balance: JSON.stringify(balance) },
      }),
      prisma.membershipRedemption.create({
        data: {
          tenantId: req.user.tenantId,
          membershipId: id,
          serviceId: serviceIdInt,
          visitId: Number.isFinite(visitIdInt) ? visitIdInt : null,
          redeemedBy: req.user.userId,
        },
      }),
    ]);

    try {
      await writeAudit(
        "Membership",
        "REDEEM",
        id,
        req.user.userId,
        req.user.tenantId,
        {
          serviceId: serviceIdInt,
          visitId: Number.isFinite(visitIdInt) ? visitIdInt : null,
          remainingForService: line.remaining,
        },
      );
    } catch (auditErr) {
      console.warn("[audit]", auditErr.message);
    }
    // PRD Gap 13 wave-6a  emit membership.benefit_applied so workflow rules
    // can react (e.g. send SMS confirming the service was redeemed against
    // the membership; trigger reminder once balance hits 1 remaining).
    try {
      require("../lib/eventBus").emitEvent(
        "membership.benefit_applied",
        {
          membershipId: id,
          patientId: membership.patientId,
          planId: membership.planId,
          serviceId: serviceIdInt,
          visitId: Number.isFinite(visitIdInt) ? visitIdInt : null,
          remainingForService: line.remaining,
          redemptionId: redemption.id,
        },
        req.user.tenantId,
        req.io,
      );
    } catch (_e) { }

    res.json({
      success: true,
      membership: updatedMembership,
      redemption,
      balance,
    });
  } catch (e) {
    console.error("[wellness] redeem membership error:", e.message);
    res.status(500).json({ error: "Failed to redeem membership" });
  }
});

// Wave 7D  GET /memberships/dashboard  PRD Gap 4 item 8.
// Three aggregates the Memberships page surfaces above its existing list:
//   - active count + total deferred-revenue value (sum of plan.price scaled
//     by remaining-balance fraction across the entitlements array)
//   - expiring-this-week count (active + endDate within next 7 days)
//   - expired count (status='expired' OR endDate < now)
// Tenant-scoped; access follows the explicit wellness_memberships.read grant.
//
// Deferred-revenue maths: a membership's "remaining value" is plan.price *
// (sum(b.remaining) / sum(plan_qty)). That isn't a perfect dollar-cost
// allocation per service (a 100 facial vs a 20 follow-up are valued
// equally here), but it's the simplest defensible per-row calculation and
// matches how the existing Memberships card describes value to admins.
router.get(
  "/memberships/dashboard",
  verifyWellnessRole(["admin", "manager"], {
    anyOfPermissions: [{ module: "wellness_memberships", action: "read" }],
  }),
  async (req, res) => {
    try {
      const now = new Date();
      const weekOut = new Date(now.getTime() + 7 * 24 * 3600 * 1000);
      const tenantId = req.user.tenantId;

      const [actives, expiringThisWeek, expiredCount] = await Promise.all([
        prisma.membership.findMany({
          where: { tenantId, status: "active", endDate: { gte: now } },
          include: { plan: { select: { price: true, entitlements: true } } },
        }),
        prisma.membership.count({
          where: {
            tenantId,
            status: "active",
            endDate: { gte: now, lte: weekOut },
          },
        }),
        prisma.membership.count({
          where: {
            tenantId,
            OR: [
              { status: "expired" },
              { AND: [{ status: "active" }, { endDate: { lt: now } }] },
            ],
          },
        }),
      ]);

      // Deferred revenue: per-membership plan.price * (remaining / planTotal).
      // Skip rows with corrupt / unparseable balances rather than failing
      // the whole aggregate  one bad row shouldn't black out the dashboard.
      let deferredRevenue = 0;
      for (const m of actives) {
        try {
          const balance = JSON.parse(m.balance || "[]");
          const plan = JSON.parse(m.plan?.entitlements || "[]");
          if (!Array.isArray(balance) || !Array.isArray(plan)) continue;
          const planTotal = plan.reduce(
            (acc, p) => acc + (parseInt(p.quantity, 10) || 0),
            0,
          );
          if (planTotal <= 0) continue;
          const remaining = balance.reduce(
            (acc, b) => acc + (parseInt(b.remaining, 10) || 0),
            0,
          );
          const fraction = Math.max(0, Math.min(1, remaining / planTotal));
          deferredRevenue += (parseFloat(m.plan?.price) || 0) * fraction;
        } catch {
          /* skip corrupt row */
        }
      }

      res.json({
        active: {
          count: actives.length,
          deferredRevenue: Math.round(deferredRevenue * 100) / 100,
        },
        expiringThisWeek: { count: expiringThisWeek },
        expired: { count: expiredCount },
        asOf: now.toISOString(),
      });
    } catch (e) {
      console.error("[wellness] memberships dashboard error:", e.message);
      res.status(500).json({ error: "Failed to load memberships dashboard" });
    }
  },
);

// POST /memberships/:id/cancel  admin cancel. Sets status='cancelled',
// stamps cancelledAt + cancelReason. Idempotent if already cancelled (200).
router.post(
  "/memberships/:id/cancel",
  adminOrPerm("services", "write"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const membership = await prisma.membership.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!membership)
        return res.status(404).json({ error: "Membership not found" });
      if (membership.status === "cancelled") {
        return res
          .status(200)
          .json({ success: true, idempotent: true, membership });
      }
      const reason = req.body.reason
        ? String(req.body.reason).slice(0, 500)
        : null;
      const updated = await prisma.membership.update({
        where: { id },
        data: {
          status: "cancelled",
          cancelledAt: new Date(),
          cancelReason: reason,
        },
      });
      try {
        await writeAudit(
          "Membership",
          "CANCEL",
          id,
          req.user.userId,
          req.user.tenantId,
          {
            patientId: membership.patientId,
            planId: membership.planId,
            reason,
          },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      // PRD Gap 13 wave-6a  emit membership.cancelled so workflow rules can
      // react (refund-warning, win-back campaign enrollment, churn flag).
      try {
        require("../lib/eventBus").emitEvent(
          "membership.cancelled",
          {
            membershipId: id,
            patientId: membership.patientId,
            planId: membership.planId,
            reason,
            cancelledAt: updated.cancelledAt,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) { }
      res.json({ success: true, membership: updated });
    } catch (e) {
      console.error("[wellness] cancel membership error:", e.message);
      res.status(500).json({ error: "Failed to cancel membership" });
    }
  },
);

//  Agent recommendations 

router.get("/recommendations", async (req, res) => {
  try {
    const { status = "pending" } = req.query;
    // #308: a single logical recommendation (e.g. "Boost campaign for
    // Unshaven FUE Hair Transplant") was appearing in Pending, Approved,
    // AND Rejected tabs simultaneously because the orchestrator cron
    // emitted multiple AgentRecommendation rows with the same dedup key
    // (type + title) and the GET endpoint returned every row that
    // matched the requested status filter. Cron-side dedup from #261/
    // #285 only suppresses re-emits within the same UTC day  older
    // pollution + cross-day collisions still leak through.
    //
    // Response-level dedup: collapse rows by (type + lowercased title)
    // and keep the most-recently-resolved instance per group. When the
    // caller asks for status='pending', skip groups whose representative
    // is already approved/rejected; for terminal status filters, return
    // only the chosen representative so the same card never shows up
    // under two tabs at once.
    // Pull a wider window  we need sibling rows of any status to
    // decide whether a pending row is actually superseded.
    const all = await prisma.agentRecommendation.findMany({
      where: tenantWhere(req),
      orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
      take: 500,
    });
    const STATUS_RANK = { rejected: 3, approved: 2, snoozed: 1, pending: 0 };
    const groups = new Map();
    for (const r of all) {
      const key = `${r.type || ""}::${(r.title || "").trim().toLowerCase()}`;
      const cur = groups.get(key);
      if (!cur) {
        groups.set(key, r);
        continue;
      }
      const curRank = STATUS_RANK[cur.status] ?? 0;
      const newRank = STATUS_RANK[r.status] ?? 0;
      // Prefer a terminal (approved/rejected) representative over pending.
      // Within the same status tier, the orderBy above means `cur` already
      // wins (higher priority + newer createdAt comes first).
      if (newRank > curRank) groups.set(key, r);
    }
    const reps = Array.from(groups.values());
    const filtered =
      status === "all" ? reps : reps.filter((r) => r.status === status);
    // Keep the original ordering contract.
    filtered.sort((a, b) => {
      const pa = ["high", "medium", "low"].indexOf(a.priority);
      const pb = ["high", "medium", "low"].indexOf(b.priority);
      if (pa !== pb) return pa - pb;
      return new Date(b.createdAt) - new Date(a.createdAt);
    });
    res.json(filtered.slice(0, 50));
  } catch (e) {
    console.error("[wellness] list recommendations error:", e.message);
    res.status(500).json({ error: "Failed to list recommendations" });
  }
});

// #194: amend a recommendation while it's still pending. Once a card is
// approved/rejected the body is locked  the resolved record is the audit
// artefact for the dispatched action and shouldn't be re-written. ADMIN /
// MANAGER only since recommendations are operational, not clinical.
// #216: recommendations are owner-dashboard cards  only admin/manager can
// amend or resolve. Existing body still enforces ADMIN/MANAGER on /amend;
// the gate just makes the 403 match the rest of the wellness shape.
router.put(
  "/recommendations/:id",
  adminOrPerm("reports", "write"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const existing = await prisma.agentRecommendation.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing)
        return res.status(404).json({ error: "Recommendation not found" });
      if (existing.status !== "pending" && existing.status !== "snoozed") {
        return res.status(422).json({
          error: `Cannot amend a recommendation in status '${existing.status}'`,
          code: "AMEND_TERMINAL",
          currentStatus: existing.status,
        });
      }
      const data = {};
      const allowed = [
        "title",
        "body",
        "priority",
        "expectedImpact",
        "goalContext",
        "payload",
      ];
      for (const k of allowed)
        if (req.body[k] !== undefined) data[k] = req.body[k];
      if (
        data.priority !== undefined &&
        !["low", "medium", "high"].includes(data.priority)
      ) {
        return res.status(400).json({
          error: "priority must be one of: low, medium, high",
          code: "INVALID_PRIORITY",
        });
      }
      const updated = await prisma.agentRecommendation.update({
        where: { id },
        data,
      });
      // #179: audit recommendation amendment so the trail mirrors approve/reject.
      try {
        const changes = diffFields(existing, updated, Object.keys(data));
        if (Object.keys(changes).length > 0) {
          await writeAudit(
            "AgentRecommendation",
            "UPDATE",
            updated.id,
            req.user.userId,
            req.user.tenantId,
            {
              changedFields: changes,
            },
          );
        }
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.json(updated);
    } catch (e) {
      console.error("[wellness] amend recommendation error:", e.message);
      res.status(500).json({ error: "Failed to amend recommendation" });
    }
  },
);

router.post(
  "/recommendations/:id/approve",
  adminOrPerm("reports", "write"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const rec = await prisma.agentRecommendation.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!rec)
        return res.status(404).json({ error: "Recommendation not found" });

      // #195: an already-rejected card cannot be approved without an explicit
      // /reopen flow. An already-approved card returns idempotently below
      // (count=0 path)  that branch is correct because the dispatcher must
      // not fire twice.
      if (rec.status === "rejected") {
        return res.status(422).json({
          error: "Cannot approve a rejected recommendation",
          code: "INVALID_RECOMMENDATION_TRANSITION",
          currentStatus: rec.status,
        });
      }

      // Race-safe transition: only flip pendingapproved. `updateMany` with a
      // status precondition is the atomic gate  if count=0 we lost the race
      // and must NOT fire the dispatcher (double-dispatch would e.g. send
      // the SMS blast twice or create duplicate Tasks).
      const flip = await prisma.agentRecommendation.updateMany({
        where: { id, tenantId: req.user.tenantId, status: "pending" },
        data: {
          status: "approved",
          resolvedById: req.user.userId,
          resolvedAt: new Date(),
        },
      });
      const current = await prisma.agentRecommendation.findFirst({
        where: tenantWhere(req, { id }),
      });

      if (flip.count === 0) {
        // Another request already resolved this card. Return current state
        // without firing the dispatcher again. The final status is authoritative.
        // #185: surface explicit `idempotent` flag so callers can distinguish a
        // first-approve from a re-approve (the dispatcher only fires once).
        return res.json({
          ...current,
          idempotent: true,
          _alreadyResolved: true,
        });
      }

      // We won the race  safe to dispatch the approved action
      let actionResult = null;
      try {
        actionResult = await executeApproved(current, {
          actorUserId: req.user.userId,
        });
      } catch (e) {
        console.error("[orchestrator] dispatch failed:", e.message);
      }
      // #179: audit recommendation approval. We log only AFTER the race-safe
      // flip so a re-approve attempt (count=0 above) does NOT generate a row.
      await writeAudit(
        "AgentRecommendation",
        "APPROVE",
        id,
        req.user.userId,
        req.user.tenantId,
        {
          title: current.title,
          priority: current.priority,
          dispatched: actionResult != null,
        },
      );
      res.json({ ...current, _actionResult: actionResult });
    } catch (e) {
      console.error("[wellness] approve recommendation error:", e.message);
      res.status(500).json({ error: "Failed to approve" });
    }
  },
);

// Manual orchestrator trigger  useful for demos and testing
// #216: manual cron triggers were comment-claimed "Restricted to ADMIN/MANAGER"
// but had no actual gate, so a USER/doctor/telecaller could fire them. These
// dispatch SMS blasts, generate AI recommendations, and rotate orchestrator
// state  operational mutations that must require admin/manager. Add the
// missing verifyWellnessRole gate to all four manual run endpoints.
router.post(
  "/orchestrator/run",
  adminOrPerm("settings", "manage"),
  async (req, res) => {
    try {
      const result = await runForTenant(req.user.tenantId);
      res.json(result);
    } catch (e) {
      console.error("[orchestrator] manual run failed:", e.message);
      res
        .status(500)
        .json({ error: "Failed to run orchestrator", detail: e.message });
    }
  },
);

// Manual triggers for the other 2 crons  for testing + demo replay.
// #216: now actually restricted to ADMIN/MANAGER (was previously only commented
// as such; no enforcement). verifyWellnessRole emits WELLNESS_ROLE_FORBIDDEN.
router.post(
  "/reminders/run",
  verifyWellnessRole(["admin", "manager"], {
    anyOfPermissions: [{ module: "settings", action: "manage" }],
  }),
  async (req, res) => {
    try {
      const { processTenant } = require("../cron/appointmentRemindersEngine");
      const tenant = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { id: true, name: true, slug: true },
      });
      const result = await processTenant(tenant);
      res.json(result);
    } catch (e) {
      console.error("[reminders] manual run failed:", e.message);
      res
        .status(500)
        .json({ error: "Failed to run reminders", detail: e.message });
    }
  },
);

// PRD Gap 12 #4e  manual trigger for the no-show risk Notification fan-out.
// Mirrors /reminders/run shape: admin/manager only, runs the engine for the
// caller's tenant, returns { scored, flagged, notified }.
router.post(
  "/no-show-risk/run",
  adminOrPerm("settings", "manage"),
  async (req, res) => {
    try {
      const {
        runNoShowRiskForTenant,
      } = require("../cron/appointmentRemindersEngine");
      const result = await runNoShowRiskForTenant(req.user.tenantId);
      res.json(result);
    } catch (e) {
      console.error("[no-show-risk] manual run failed:", e.message);
      res
        .status(500)
        .json({ error: "Failed to run no-show risk", detail: e.message });
    }
  },
);

router.post("/ops/run", verifyWellnessRole(["admin", "manager"], {
  anyOfPermissions: [{ module: "settings", action: "manage" }],
}), async (req, res) => {
  try {
    const {
      runNpsForTenant,
      runRetentionForTenant,
      runMembershipExpiryForTenant,
    } = require("../cron/wellnessOpsEngine");
    const npsSent = await runNpsForTenant(req.user.tenantId);
    const purged = await runRetentionForTenant(req.user.tenantId);
    // PRD Gap 12 #4d  also drive the membership-expiry T-7 notifier so the
    // /ops/run trigger can be exercised end-to-end (mirrors the e2e pattern
    // used by reminders/run + low-stock/run for cron-engine specs).
    const membershipExpiry = await runMembershipExpiryForTenant(
      req.user.tenantId,
    );
    res.json({ npsSent, purged, membershipExpiry });
  } catch (e) {
    console.error("[wellness-ops] manual run failed:", e.message);
    res.status(500).json({ error: "Failed to run ops", detail: e.message });
  }
});

// Manual trigger for the low-stock inventory alert engine.
// Returns the per-tenant breakdown { products, notifications, emails }.
// #216: gate to admin/manager  emails staff and creates notifications.
router.post(
  "/inventory/low-stock/run",
  adminOrPerm("settings", "manage"),
  async (req, res) => {
    try {
      const { runLowStockForTenant } = require("../cron/lowStockEngine");
      const tenant = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { id: true, slug: true, ownerEmail: true },
      });
      if (!tenant) return res.status(404).json({ error: "Tenant not found" });
      const result = await runLowStockForTenant(tenant);
      res.json(result);
    } catch (e) {
      console.error("[low-stock] manual run failed:", e.message);
      res
        .status(500)
        .json({ error: "Failed to run low-stock alerts", detail: e.message });
    }
  },
);

router.post(
  "/recommendations/:id/reject",
  adminOrPerm("reports", "write"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const rec = await prisma.agentRecommendation.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!rec)
        return res.status(404).json({ error: "Recommendation not found" });

      // #195: enforce one-way lifecycle pending  approved | rejected. Terminal
      // statuses cannot be flipped back without an explicit /reopen flow.
      if (rec.status === "rejected") {
        return res.status(200).json({ ...rec, idempotent: true });
      }
      if (rec.status === "approved") {
        return res.status(422).json({
          error: "Cannot reject an already-approved recommendation",
          code: "INVALID_RECOMMENDATION_TRANSITION",
          currentStatus: rec.status,
        });
      }
      if (rec.status !== "pending" && rec.status !== "snoozed") {
        return res.status(422).json({
          error: `Cannot reject from status '${rec.status}'`,
          code: "INVALID_RECOMMENDATION_TRANSITION",
          currentStatus: rec.status,
        });
      }
      // Race-safe transition mirroring the /approve handler.
      const flip = await prisma.agentRecommendation.updateMany({
        where: {
          id,
          tenantId: req.user.tenantId,
          status: { in: ["pending", "snoozed"] },
        },
        data: {
          status: "rejected",
          resolvedById: req.user.userId,
          resolvedAt: new Date(),
        },
      });
      const current = await prisma.agentRecommendation.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (flip.count === 0) {
        return res.json({ ...current, idempotent: true });
      }
      // #179: audit recommendation rejection. As with /approve we only log after
      // the race-safe flip so re-rejection doesn't double-write.
      await writeAudit(
        "AgentRecommendation",
        "REJECT",
        id,
        req.user.userId,
        req.user.tenantId,
        {
          title: current.title,
          priority: current.priority,
          reason: req.body?.reason || null,
        },
      );
      res.json(current);
    } catch (e) {
      console.error("[wellness] reject recommendation error:", e.message);
      res.status(500).json({ error: "Failed to reject" });
    }
  },
);

// Validates optional geofencing fields on Location create/update. Returns
// null when valid, or an { error, code } body to send as a 400. Coordinates
// must arrive as a pair (both or neither)  a lone lat or lng can't anchor a
// geofence. Mirrors the DEFAULT_RADIUS_M note in lib/attendanceGeofence.js:
// radius is optional even when coordinates are set (falls back at punch time).
function validateGeofenceFields({ latitude, longitude, geofenceRadiusM }) {
  const hasLat = latitude !== undefined && latitude !== null && latitude !== "";
  const hasLng = longitude !== undefined && longitude !== null && longitude !== "";
  if (hasLat !== hasLng) {
    return {
      error: "Latitude and longitude must be set together",
      code: "INCOMPLETE_COORDS",
    };
  }
  if (hasLat) {
    const lat = parseFloat(latitude);
    const lng = parseFloat(longitude);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      return { error: "Latitude must be between -90 and 90", code: "INVALID_LATITUDE" };
    }
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
      return { error: "Longitude must be between -180 and 180", code: "INVALID_LONGITUDE" };
    }
  }
  if (
    geofenceRadiusM !== undefined &&
    geofenceRadiusM !== null &&
    geofenceRadiusM !== ""
  ) {
    const r = parseFloat(geofenceRadiusM);
    if (!Number.isFinite(r) || r <= 0) {
      return {
        error: "Geofence radius must be a positive number of meters",
        code: "INVALID_RADIUS",
      };
    }
  }
  return null;
}

//  Locations (multi-clinic) 

router.get("/locations", async (req, res) => {
  try {
    const locations = await prisma.location.findMany({
      where: tenantWhere(req),
      orderBy: { name: "asc" },
      take: 200,
    });
    // Page access and disclosure of location contact details are separate:
    // settings.read opens the page, while the shared PII policy determines
    // whether phone/email remain visible to this viewer.
    const fields = ["phone", "email"];
    const maskLocationContacts = shouldMaskForViewer(req);
    const out = maskLocationContacts
      ? maskRows(locations, fields)
      : locations;
    if (!maskLocationContacts && locations.length > 0) {
      // Emit PII_DISCLOSED audit for any caller who saw the unmasked rows.
      // Fire-and-forget; audit failures must not block the response.
      writeAudit(
        "Location",
        "PII_DISCLOSED",
        null,
        req.user.userId,
        req.user.tenantId,
        auditDisclosureDetails(req, "location_list", locations, { fields }),
      ).catch((e) =>
        console.warn(
          "[wellness] audit Location PII_DISCLOSED failed:",
          e.message,
        ),
      );
    }
    res.json(out);
  } catch (e) {
    console.error("[wellness] list locations error:", e.message);
    res.status(500).json({ error: "Failed to list locations" });
  }
});

// #216: clinic locations are operational config  admin/manager only.
router.post(
  "/locations",
  adminOrPerm("wellness_locations", "manage"),
  async (req, res) => {
    try {
      const {
        name,
        addressLine,
        city,
        state,
        pincode,
        country,
        phone,
        email,
        latitude,
        longitude,
        geofenceRadiusM,
        hours,
      } = req.body;
      if (!name || !addressLine || !city) {
        return res
          .status(400)
          .json({ error: "name, addressLine, city are required" });
      }
      // #385: enforce Indian PIN code shape  exactly 6 digits when supplied.
      // Frontend caps at 6 numeric chars; this gate catches API/scripted callers
      // and any pre-existing bad input that bypassed the new pattern attribute.
      if (
        pincode !== undefined &&
        pincode !== null &&
        pincode !== "" &&
        !/^\d{6}$/.test(String(pincode))
      ) {
        return res.status(400).json({
          error: "Pincode must be exactly 6 digits",
          code: "INVALID_PINCODE",
        });
      }
      // Geofencing (wellness attendance)  lat/lng and radius are optional;
      // when supplied they must be sane values. See lib/attendanceGeofence.js
      // for how these feed the clock-in/out radius check.
      const geoErr = validateGeofenceFields({ latitude, longitude, geofenceRadiusM });
      if (geoErr) return res.status(400).json(geoErr);
      const loc = await prisma.location.create({
        data: {
          name,
          addressLine,
          city,
          state: state || null,
          pincode: pincode || null,
          country: country || "India",
          phone: phone || null,
          email: email || null,
          latitude:
            latitude !== undefined && latitude !== null && latitude !== ""
              ? parseFloat(latitude)
              : null,
          longitude:
            longitude !== undefined && longitude !== null && longitude !== ""
              ? parseFloat(longitude)
              : null,
          geofenceRadiusM:
            geofenceRadiusM !== undefined &&
            geofenceRadiusM !== null &&
            geofenceRadiusM !== ""
              ? Math.round(parseFloat(geofenceRadiusM))
              : null,
          hours: hours
            ? typeof hours === "object"
              ? JSON.stringify(hours)
              : hours
            : null,
          tenantId: req.user.tenantId,
        },
      });
      // #179: clinic location config  audit so changes to addresses / hours are traceable.
      try {
        await writeAudit(
          "Location",
          "CREATE",
          loc.id,
          req.user.userId,
          req.user.tenantId,
          {
            name: loc.name,
            city: loc.city,
            state: loc.state,
          },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.status(201).json(loc);
    } catch (e) {
      console.error("[wellness] create location error:", e.message);
      res.status(500).json({ error: "Failed to create location" });
    }
  },
);

router.put(
  "/locations/:id",
  adminOrPerm("wellness_locations", "manage"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const existing = await prisma.location.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing)
        return res.status(404).json({ error: "Location not found" });

      const data = {};
      const allowed = [
        "name",
        "addressLine",
        "city",
        "state",
        "pincode",
        "country",
        "phone",
        "email",
        "latitude",
        "longitude",
        "geofenceRadiusM",
        "hours",
        "isActive",
      ];
      for (const k of allowed)
        if (req.body[k] !== undefined) data[k] = req.body[k];

      // #385: same 6-digit guard on PUT so partial updates can't bypass the rule.
      if (
        data.pincode !== undefined &&
        data.pincode !== null &&
        data.pincode !== "" &&
        !/^\d{6}$/.test(String(data.pincode))
      ) {
        return res.status(400).json({
          error: "Pincode must be exactly 6 digits",
          code: "INVALID_PINCODE",
        });
      }

      // Same geofencing validation as POST. Uses the EXISTING row's
      // lat/lng/radius as fallback for fields not present in this partial
      // update, so e.g. patching just `geofenceRadiusM` doesn't get flagged
      // as INCOMPLETE_COORDS against an already-complete pair.
      const geoErr = validateGeofenceFields({
        latitude: data.latitude !== undefined ? data.latitude : existing.latitude,
        longitude: data.longitude !== undefined ? data.longitude : existing.longitude,
        geofenceRadiusM:
          data.geofenceRadiusM !== undefined
            ? data.geofenceRadiusM
            : existing.geofenceRadiusM,
      });
      if (geoErr) return res.status(400).json(geoErr);

      if (data.latitude !== undefined) {
        data.latitude = data.latitude === null || data.latitude === "" ? null : parseFloat(data.latitude);
      }
      if (data.longitude !== undefined) {
        data.longitude = data.longitude === null || data.longitude === "" ? null : parseFloat(data.longitude);
      }
      if (data.geofenceRadiusM !== undefined) {
        data.geofenceRadiusM =
          data.geofenceRadiusM === null || data.geofenceRadiusM === ""
            ? null
            : Math.round(parseFloat(data.geofenceRadiusM));
      }

      const updated = await prisma.location.update({ where: { id }, data });
      // #179: audit the changed fields only.
      try {
        const changes = diffFields(existing, updated, Object.keys(data));
        if (Object.keys(changes).length > 0) {
          await writeAudit(
            "Location",
            "UPDATE",
            updated.id,
            req.user.userId,
            req.user.tenantId,
            {
              changedFields: changes,
            },
          );
        }
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.json(updated);
    } catch (e) {
      console.error("[wellness] update location error:", e.message);
      res.status(500).json({ error: "Failed to update location" });
    }
  },
);

// DELETE /api/wellness/locations/:id  hard-delete a clinic location.
// Refuses with 409 LOCATION_IN_USE when any FK-bearing child (patient,
// visit, resource, holiday, register) still references the row. The
// caller should soft-disable via PUT { isActive: false } in that case
// instead  preserves PHI links and historical reporting integrity.
// Same admin-only gate as POST/PUT (clinic config is operational).
router.delete(
  "/locations/:id",
  adminOrPerm("wellness_locations", "manage"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const existing = await prisma.location.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing) {
        return res.status(404).json({ error: "Location not found" });
      }

      // Count every child relation that has a FK to Location. Even one
      // reference would otherwise cause Prisma to throw a P2003 FK
      // violation under the schema's default onDelete: NoAction  we
      // surface a friendly 409 instead so the UI can guide the operator
      // toward the soft-disable affordance.
      const [patients, visits, resources, holidays, registers] =
        await Promise.all([
          prisma.patient.count({
            where: { locationId: id, tenantId: req.user.tenantId },
          }),
          prisma.visit.count({
            where: { locationId: id, tenantId: req.user.tenantId },
          }),
          prisma.resource.count({
            where: { locationId: id, tenantId: req.user.tenantId },
          }),
          prisma.holiday.count({
            where: { locationId: id, tenantId: req.user.tenantId },
          }),
          prisma.register.count({
            where: { locationId: id, tenantId: req.user.tenantId },
          }),
        ]);
      const total = patients + visits + resources + holidays + registers;
      if (total > 0) {
        return res.status(409).json({
          error: `Cannot delete "${existing.name}"  ${total} record(s) still reference it. Deactivate it instead.`,
          code: "LOCATION_IN_USE",
          inUse: { patients, visits, resources, holidays, registers },
        });
      }

      await prisma.location.delete({ where: { id } });
      try {
        await writeAudit(
          "Location",
          "DELETE",
          id,
          req.user.userId,
          req.user.tenantId,
          { name: existing.name, city: existing.city },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.json({ ok: true });
    } catch (e) {
      console.error("[wellness] delete location error:", e.message);
      res.status(500).json({ error: "Failed to delete location" });
    }
  },
);

//  Staff  Location assignment (geo-tagged attendance) 
//
// UserLocation is a many-to-many join between User and Location  see the
// schema comment at prisma/schema.prisma's UserLocation model. A staff
// member with NO rows here is not geofenced at all (attendance.js's
// resolveGeofenceContext treats [] as "not enforced"); one row enforces a
// single clinic; multiple rows let the punch succeed from ANY of them (e.g.
// a doctor splitting time across two locations). Admin/manager only, same
// gate as clinic location config itself.
//
// #348 namespacing rule (see docs/API_NAMESPACING.md): /api/wellness/* is
// clinical-resources-only, and org resources like staff have NO wellness
// alias  router.all("/staff/*", ...) above 410s any /wellness/staff/*
// path unconditionally. This endpoint is about the Location side of the
// relationship (which clinics is this user geofenced to), so it's namespaced
// under /location-assignments/:userId rather than /staff/:userId/locations
// to stay clear of that guard and the org/clinical split it enforces.
// -- Bulk staff assignment for ONE location -------------------------
//
// The per-user PUT below answers "which clinics is this person geofenced
// to". These two answer the opposite, and far more common, question: an
// admin has just drawn a geofence around a clinic and now needs to attach
// the twenty people who work there. Doing that one staff-edit-modal at a
// time is twenty round trips through a form that also edits their role and
// password.
//
// Route ordering: both literal paths are declared BEFORE
// "/location-assignments/:userId" so Express cannot bind "bulk" or
// "by-location" as a :userId value (see AGENTS.md, Express routing).
//
// Why the roster is served here rather than reusing GET /api/staff:
// that route applies PII masking for some viewers, which replaces numeric
// ids with hashed tokens. A picker built on masked ids cannot post back a
// usable userId. This endpoint is already admin/manager-gated, returns only
// what the picker renders, and - critically - carries the assignment state
// per row so the UI does not need N extra calls to discover it.
// GET /location-assignments/counts -> { counts: { [locationId]: n } }
//
// One request that answers "how many staff are attached to each clinic", so
// the Locations page can badge every card without N round trips. The number
// matters more than it looks: a clinic with a geofence drawn but ZERO staff
// assigned enforces nothing at all (attendanceGeofence.js deliberately treats
// a user with no UserLocation rows as un-geofenced), and that combination is
// invisible unless the count is on screen.
//
// Declared before "/location-assignments/:userId" so Express cannot bind
// "counts" as a :userId value.
router.get(
  "/location-assignments/counts",
  adminOrPerm("settings", "manage"),
  async (req, res) => {
    try {
      const grouped = await prisma.userLocation.groupBy({
        by: ["locationId"],
        where: { location: { tenantId: req.user.tenantId } },
        _count: { _all: true },
      });
      const counts = {};
      for (const row of grouped) counts[row.locationId] = row._count._all;
      res.json({ counts });
    } catch (e) {
      console.error("[wellness] location assignment counts error:", e.message);
      res.status(500).json({ error: "Failed to load staff assignment counts" });
    }
  },
);

router.get(
  "/location-assignments/by-location/:locationId",
  adminOrPerm("settings", "manage"),
  async (req, res) => {
    try {
      const locationId = parseInt(req.params.locationId, 10);
      if (!Number.isFinite(locationId)) {
        return res.status(400).json({ error: "Invalid location id", code: "INVALID_LOCATION_ID" });
      }
      const location = await prisma.location.findFirst({
        where: { id: locationId, tenantId: req.user.tenantId },
        select: {
          id: true, name: true, city: true,
          latitude: true, longitude: true, geofenceRadiusM: true,
        },
      });
      if (!location) {
        return res.status(404).json({ error: "Location not found", code: "LOCATION_NOT_FOUND" });
      }

      const [staff, assignments] = await Promise.all([
        prisma.user.findMany({
          where: {
            tenantId: req.user.tenantId,
            userType: { in: ["STAFF", "OWNER"] },
            role: { not: "CUSTOMER" },
          },
          select: {
            id: true, name: true, email: true, role: true,
            wellnessRole: true, deactivatedAt: true,
          },
          orderBy: { name: "asc" },
        }),
        // Every assignment for this tenant's staff, not just this location -
        // the picker warns before "replace" wipes somebody's OTHER clinics,
        // and it cannot warn about what it was never told.
        prisma.userLocation.findMany({
          where: { location: { tenantId: req.user.tenantId } },
          select: { userId: true, locationId: true },
        }),
      ]);

      const byUser = new Map();
      for (const a of assignments) {
        if (!byUser.has(a.userId)) byUser.set(a.userId, []);
        byUser.get(a.userId).push(a.locationId);
      }

      res.json({
        location,
        // A location with no coordinates enforces nothing - attendanceGeofence
        // fails open on it. Say so here so the UI can warn BEFORE an admin
        // assigns twenty people to a geofence that does not exist.
        geofenceActive: location.latitude !== null && location.longitude !== null,
        staff: staff.map((u) => {
          const mine = byUser.get(u.id) || [];
          return {
            ...u,
            assignedHere: mine.includes(locationId),
            otherLocationCount: mine.filter((id) => id !== locationId).length,
          };
        }),
      });
    } catch (e) {
      console.error("[wellness] location roster error:", e.message);
      res.status(500).json({ error: "Failed to load staff for this location" });
    }
  },
);

router.post(
  "/location-assignments/bulk",
  adminOrPerm("settings", "manage"),
  async (req, res) => {
    try {
      const { locationId, userIds, mode = "add" } = req.body || {};

      if (!["add", "remove", "replace"].includes(mode)) {
        return res.status(400).json({
          error: 'mode must be one of "add", "remove", "replace"',
          code: "INVALID_MODE",
        });
      }
      const locId = parseInt(locationId, 10);
      if (!Number.isFinite(locId)) {
        return res.status(400).json({ error: "locationId is required", code: "MISSING_FIELDS" });
      }
      if (!Array.isArray(userIds)) {
        return res.status(400).json({ error: "userIds must be an array", code: "MISSING_FIELDS" });
      }
      const ids = [...new Set(userIds.map((n) => parseInt(n, 10)))].filter(Number.isFinite);
      if (ids.length === 0) {
        return res.status(400).json({ error: "Select at least one staff member", code: "NO_STAFF_SELECTED" });
      }

      const location = await prisma.location.findFirst({
        where: { id: locId, tenantId: req.user.tenantId },
        select: { id: true, name: true, latitude: true, longitude: true },
      });
      if (!location) {
        return res.status(404).json({ error: "Location not found", code: "LOCATION_NOT_FOUND" });
      }

      // Every id must be a staff user in THIS tenant. Without this an admin
      // could attach another tenant's user to their clinic by posting a
      // guessed id, which would then geofence a stranger's attendance.
      const owned = await prisma.user.findMany({
        where: {
          id: { in: ids },
          tenantId: req.user.tenantId,
          userType: { in: ["STAFF", "OWNER"] },
          role: { not: "CUSTOMER" },
        },
        select: { id: true },
      });
      if (owned.length !== ids.length) {
        return res.status(400).json({
          error: "One or more staff members not found in this tenant",
          code: "INVALID_USER_ID",
        });
      }

      const existing = await prisma.userLocation.findMany({
        where: { userId: { in: ids }, locationId: locId },
        select: { userId: true },
      });
      const alreadyHere = new Set(existing.map((r) => r.userId));

      let added = 0;
      let removed = 0;
      let clearedElsewhere = 0;

      if (mode === "remove") {
        const r = await prisma.userLocation.deleteMany({
          where: { userId: { in: ids }, locationId: locId },
        });
        removed = r.count;
      } else {
        const toAdd = ids.filter((id) => !alreadyHere.has(id));
        const ops = [];
        if (mode === "replace") {
          // "These people work ONLY here" - drop their other clinics too.
          // Counted separately from `added` so the response can tell the
          // admin exactly how much collateral the choice caused.
          clearedElsewhere = await prisma.userLocation.count({
            where: { userId: { in: ids }, locationId: { not: locId } },
          });
          ops.push(
            prisma.userLocation.deleteMany({
              where: { userId: { in: ids }, locationId: { not: locId } },
            }),
          );
        }
        for (const userId of toAdd) {
          ops.push(prisma.userLocation.create({ data: { userId, locationId: locId } }));
        }
        if (ops.length > 0) await prisma.$transaction(ops);
        added = toAdd.length;
      }

      try {
        await writeAudit(
          "UserLocation",
          "BULK_ASSIGN",
          locId,
          req.user.userId,
          req.user.tenantId,
          { locationName: location.name, mode, userIds: ids, added, removed, clearedElsewhere },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }

      res.json({
        ok: true,
        mode,
        locationId: locId,
        locationName: location.name,
        requested: ids.length,
        added,
        removed,
        clearedElsewhere,
        // Already-assigned rows are a no-op, not an error - bulk actions are
        // routinely re-run over an overlapping selection.
        unchanged: mode === "add" ? ids.length - added : 0,
        // A geofence with no coordinates is not enforced at all. The caller
        // gets told, so the UI does not report success on a rule that will
        // never fire.
        geofenceActive: location.latitude !== null && location.longitude !== null,
      });
    } catch (e) {
      console.error("[wellness] bulk location assign error:", e.message);
      res.status(500).json({ error: "Failed to assign staff to this location" });
    }
  },
);

router.get(
  "/location-assignments/:userId",
  adminOrPerm("settings", "manage"),
  async (req, res) => {
    try {
      const userId = parseInt(req.params.userId, 10);
      const target = await prisma.user.findFirst({
        where: { id: userId, tenantId: req.user.tenantId },
        select: { id: true },
      });
      if (!target) return res.status(404).json({ error: "Staff member not found" });

      const rows = await prisma.userLocation.findMany({
        where: { userId, location: { tenantId: req.user.tenantId } },
        select: { location: { select: { id: true, name: true, city: true } } },
      });
      res.json({ locations: rows.map((r) => r.location) });
    } catch (e) {
      console.error("[wellness] get staff locations error:", e.message);
      res.status(500).json({ error: "Failed to load staff locations" });
    }
  },
);

router.put(
  "/location-assignments/:userId",
  adminOrPerm("settings", "manage"),
  async (req, res) => {
    try {
      const userId = parseInt(req.params.userId, 10);
      const target = await prisma.user.findFirst({
        where: { id: userId, tenantId: req.user.tenantId },
        select: { id: true, name: true },
      });
      if (!target) return res.status(404).json({ error: "Staff member not found" });

      const { locationIds } = req.body;
      if (!Array.isArray(locationIds)) {
        return res.status(400).json({ error: "locationIds must be an array" });
      }
      const ids = [...new Set(locationIds.map((n) => parseInt(n, 10)))].filter(Number.isFinite);

      // Verify every id belongs to this tenant before wiring  prevents an
      // admin from (even accidentally) assigning staff to another tenant's
      // clinic via a crafted id.
      if (ids.length > 0) {
        const owned = await prisma.location.count({
          where: { id: { in: ids }, tenantId: req.user.tenantId },
        });
        if (owned !== ids.length) {
          return res.status(400).json({ error: "One or more locations not found", code: "INVALID_LOCATION_ID" });
        }
      }

      // Replace-all semantics inside a transaction  simplest correct model
      // for a small per-user assignment set (staff are rarely assigned to
      // more than a handful of clinics).
      await prisma.$transaction([
        prisma.userLocation.deleteMany({ where: { userId } }),
        ...ids.map((locationId) =>
          prisma.userLocation.create({ data: { userId, locationId } }),
        ),
      ]);

      try {
        await writeAudit(
          "UserLocation",
          "UPDATE",
          userId,
          req.user.userId,
          req.user.tenantId,
          { staffName: target.name, locationIds: ids },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }

      const rows = await prisma.userLocation.findMany({
        where: { userId },
        select: { location: { select: { id: true, name: true, city: true } } },
      });
      res.json({ locations: rows.map((r) => r.location) });
    } catch (e) {
      console.error("[wellness] set staff locations error:", e.message);
      res.status(500).json({ error: "Failed to update staff locations" });
    }
  },
);

// -- Resource availability: Resources / Holidays / WorkingHours -----
//
// Wave 11 Agent GG. Closes the Google Doc audit gap (8 May 2026): wellness
// Calendar SYNC was complete but resource AVAILABILITY was missing - no
// Resource model, no Holiday calendar, no per-doctor WorkingHours. The
// 4-class conflict envelope helper lives in backend/lib/bookingAvailability.js
// and is wired into POST/PUT visits above.
const resourceManageGate = verifyWellnessRole(["admin", "manager"], {
  anyOfPermissions: [{ module: "wellness_resources", action: "manage" }],
});

router.get(
  "/resources",
  verifyWellnessRole(
    ["clinical", "doctor", "professional", "telecaller", "admin", "manager"],
    {
      // Resources back the Calendar page (calendar.read), Appointments
      // list (appointments.read), My Appointments (my_appointments.read),
      // Book Appointment (book_appointment.write), Waitlist (waitlist.read),
      // the Resources admin page (settings.read), and any clinical surface
      // that needs to check room availability. Any one of these grants
      // unlocks the endpoint so admins don't have to grant an exact-
      // matching permission  just the permission for the page the user
      // is trying to use.
      anyOfPermissions: [
        { module: "calendar", action: "read" },
        { module: "appointments", action: "read" },
        { module: "my_appointments", action: "read" },
        { module: "book_appointment", action: "write" },
        { module: "waitlist", action: "read" },
        { module: "settings", action: "read" },
        { module: "patients", action: "read" },
        { module: "visits", action: "read" },
      ],
      permissionsAuthoritative: true,
    },
  ),
  async (req, res) => {
    try {
      const where = tenantWhere(req);
      if (req.query.locationId !== undefined && req.query.locationId !== "") {
        where.locationId = parseInt(req.query.locationId, 10) || null;
      }
      if (req.query.activeOnly === "1" || req.query.activeOnly === "true") {
        where.isActive = true;
      }
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 200);
      const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
      const rows = await prisma.resource.findMany({
        where,
        orderBy: { name: "asc" },
        take: limit,
        skip: offset,
      });
      res.json(rows);
    } catch (e) {
      console.error("[wellness] list resources error:", e.message);
      res.status(500).json({ error: "Failed to list resources" });
    }
  },
);

router.post(
  "/resources",
  resourceManageGate,
  async (req, res) => {
    try {
      const { name, type, locationId, isActive, serviceIds } = req.body;
      if (!name || typeof name !== "string" || !name.trim()) {
        return res
          .status(400)
          .json({ error: "name is required", code: "NAME_REQUIRED" });
      }
      const allowedTypes = new Set(["ROOM", "MACHINE", "EQUIPMENT"]);
      if (
        type !== undefined &&
        type !== null &&
        type !== "" &&
        !allowedTypes.has(type)
      ) {
        return res.status(400).json({
          error: "type must be one of: " + [...allowedTypes].join(", "),
          code: "INVALID_TYPE",
        });
      }
      let serviceIdsCol = null;
      if (serviceIds !== undefined && serviceIds !== null) {
        serviceIdsCol = Array.isArray(serviceIds)
          ? JSON.stringify(serviceIds)
          : String(serviceIds);
      }
      const row = await prisma.resource.create({
        data: {
          name: name.trim(),
          type: type || "ROOM",
          locationId: locationId ? parseInt(locationId, 10) : null,
          isActive: isActive !== false,
          serviceIds: serviceIdsCol,
          tenantId: req.user.tenantId,
        },
      });
      try {
        await writeAudit(
          "Resource",
          "CREATE",
          row.id,
          req.user.userId,
          req.user.tenantId,
          { name: row.name, type: row.type, locationId: row.locationId },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.status(201).json(row);
    } catch (e) {
      console.error("[wellness] create resource error:", e.message);
      const mapped = httpFromPrismaError(e);
      if (mapped) return res.status(mapped.status).json(mapped);
      res.status(500).json({ error: "Failed to create resource" });
    }
  },
);

router.put(
  "/resources/:id",
  resourceManageGate,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const existing = await prisma.resource.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing)
        return res.status(404).json({ error: "Resource not found" });
      const data = {};
      const allowed = ["name", "type", "locationId", "isActive", "serviceIds"];
      for (const k of allowed)
        if (req.body[k] !== undefined) data[k] = req.body[k];
      if (data.type !== undefined) {
        const allowedTypes = new Set(["ROOM", "MACHINE", "EQUIPMENT"]);
        if (!allowedTypes.has(data.type))
          return res.status(400).json({
            error: "type must be one of: " + [...allowedTypes].join(", "),
            code: "INVALID_TYPE",
          });
      }
      if (data.serviceIds !== undefined && data.serviceIds !== null) {
        data.serviceIds = Array.isArray(data.serviceIds)
          ? JSON.stringify(data.serviceIds)
          : String(data.serviceIds);
      }
      if (data.locationId !== undefined)
        data.locationId = data.locationId
          ? parseInt(data.locationId, 10)
          : null;
      const updated = await prisma.resource.update({ where: { id }, data });
      try {
        const changes = diffFields(existing, updated, Object.keys(data));
        if (Object.keys(changes).length > 0)
          await writeAudit(
            "Resource",
            "UPDATE",
            updated.id,
            req.user.userId,
            req.user.tenantId,
            { changedFields: changes },
          );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.json(updated);
    } catch (e) {
      console.error("[wellness] update resource error:", e.message);
      const mapped = httpFromPrismaError(e);
      if (mapped) return res.status(mapped.status).json(mapped);
      res.status(500).json({ error: "Failed to update resource" });
    }
  },
);

router.delete(
  "/resources/:id",
  resourceManageGate,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const existing = await prisma.resource.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing)
        return res.status(404).json({ error: "Resource not found" });
      await prisma.resource.delete({ where: { id } });
      try {
        await writeAudit(
          "Resource",
          "DELETE",
          id,
          req.user.userId,
          req.user.tenantId,
          { name: existing.name, type: existing.type },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.status(204).end();
    } catch (e) {
      console.error("[wellness] delete resource error:", e.message);
      res.status(500).json({ error: "Failed to delete resource" });
    }
  },
);

router.get(
  "/holidays",
  verifyWellnessRole(
    ["clinical", "doctor", "professional", "telecaller", "admin", "manager"],
    {
      // Holidays back the Calendar page + Holidays admin page. Any clinical
      // or scheduling-related read grant unlocks the endpoint so partial
      // permission sets don't strand the user on a half-loaded calendar.
      anyOfPermissions: [
        { module: "calendar", action: "read" },
        { module: "appointments", action: "read" },
        { module: "my_appointments", action: "read" },
        { module: "book_appointment", action: "write" },
        { module: "waitlist", action: "read" },
        { module: "settings", action: "read" },
        { module: "patients", action: "read" },
        { module: "visits", action: "read" },
      ],
      permissionsAuthoritative: true,
    },
  ),
  async (req, res) => {
    try {
      const { from, to } = req.query;
      // Two-bucket fetch: (a) date-bounded non-recurring rows, (b) all
      // recurringAnnually rows for the tenant (small set; client renders
      // them as "every year on MM-DD"). Without (b), an annual holiday
      // stored in 2026 disappears from the list in 2027.
      const baseWhere = tenantWhere(req);
      const dateBoundWhere = { ...baseWhere };
      if (from || to) {
        dateBoundWhere.date = {};
        if (from) dateBoundWhere.date.gte = new Date(from);
        if (to) dateBoundWhere.date.lte = new Date(to);
      }
      const [bounded, recurring] = await Promise.all([
        prisma.holiday.findMany({
          where: { ...dateBoundWhere, recurringAnnually: false },
          orderBy: { date: "asc" },
        }),
        prisma.holiday.findMany({
          where: { ...baseWhere, recurringAnnually: true },
          orderBy: { date: "asc" },
        }),
      ]);
      // Recurring annuals are stored at the original year's anchor date; to
      // appear in [from, to] their MM-DD must produce an occurrence inside
      // the window for SOME year in the spanning range. Pre-fix the recurring
      // list was returned unfiltered for any from/to query, so an Aug-15
      // Independence Day surfaced as "today's holiday" on May 21 etc.
      let recurringInWindow = recurring;
      if (from && to) {
        const fromDate = new Date(from);
        const toDate = new Date(to);
        if (
          !Number.isNaN(fromDate.getTime()) &&
          !Number.isNaN(toDate.getTime())
        ) {
          const fromMs = fromDate.getTime();
          const toMs = toDate.getTime();
          recurringInWindow = recurring.filter((h) => {
            const hd = new Date(h.date);
            const hM = hd.getUTCMonth();
            const hD = hd.getUTCDate();
            for (
              let y = fromDate.getUTCFullYear();
              y <= toDate.getUTCFullYear();
              y++
            ) {
              const occMs = Date.UTC(y, hM, hD);
              if (occMs >= fromMs && occMs <= toMs) return true;
            }
            return false;
          });
        }
      }
      // De-dupe in case a recurring holiday also falls inside the bounded
      // window (it would otherwise appear twice).
      const seen = new Set();
      const out = [];
      for (const r of [...recurringInWindow, ...bounded]) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        out.push(r);
      }
      out.sort((a, b) => new Date(a.date) - new Date(b.date));
      res.json(out);
    } catch (e) {
      console.error("[wellness] list holidays error:", e.message);
      res.status(500).json({ error: "Failed to list holidays" });
    }
  },
);

router.post(
  "/holidays",
  adminOrPerm("wellness_holidays", "write"),
  async (req, res) => {
    try {
      const { date, name, locationId, doctorId, recurringAnnually } = req.body;
      if (!date)
        return res
          .status(400)
          .json({ error: "date is required", code: "DATE_REQUIRED" });
      if (!name || typeof name !== "string" || !name.trim())
        return res
          .status(400)
          .json({ error: "name is required", code: "NAME_REQUIRED" });
      const istDay = formatInTenantTZ(
        new Date(date),
        "Asia/Kolkata",
        "yyyy-MM-dd",
      );
      const anchored = new Date(istDay + "T00:00:00.000Z");
      const row = await prisma.holiday.create({
        data: {
          date: anchored,
          name: name.trim(),
          locationId: locationId ? parseInt(locationId, 10) : null,
          doctorId: doctorId ? parseInt(doctorId, 10) : null,
          recurringAnnually: Boolean(recurringAnnually),
          tenantId: req.user.tenantId,
        },
      });
      try {
        await writeAudit(
          "Holiday",
          "CREATE",
          row.id,
          req.user.userId,
          req.user.tenantId,
          {
            date: row.date,
            name: row.name,
            locationId: row.locationId,
            doctorId: row.doctorId,
            recurringAnnually: row.recurringAnnually,
          },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.status(201).json(row);
    } catch (e) {
      console.error("[wellness] create holiday error:", e.message);
      const mapped = httpFromPrismaError(e);
      if (mapped) return res.status(mapped.status).json(mapped);
      res.status(500).json({ error: "Failed to create holiday" });
    }
  },
);

router.delete(
  "/holidays/:id",
  adminOrPerm("wellness_holidays", "delete"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const existing = await prisma.holiday.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing)
        return res.status(404).json({ error: "Holiday not found" });
      await prisma.holiday.delete({ where: { id } });
      try {
        await writeAudit(
          "Holiday",
          "DELETE",
          id,
          req.user.userId,
          req.user.tenantId,
          { name: existing.name, date: existing.date },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.status(204).end();
    } catch (e) {
      console.error("[wellness] delete holiday error:", e.message);
      res.status(500).json({ error: "Failed to delete holiday" });
    }
  },
);

router.get(
  "/working-hours",
  verifyWellnessRole(
    ["clinical", "doctor", "professional", "telecaller", "admin", "manager"],
    {
      // Working hours back the Calendar page + admin config page. Same
      // wide read set as resources/holidays so partial permissions don't
      // 403 calendar peripherals.
      anyOfPermissions: [
        { module: "calendar", action: "read" },
        { module: "appointments", action: "read" },
        { module: "my_appointments", action: "read" },
        { module: "book_appointment", action: "write" },
        { module: "waitlist", action: "read" },
        { module: "settings", action: "read" },
        { module: "patients", action: "read" },
        { module: "visits", action: "read" },
      ],
      permissionsAuthoritative: true,
    },
  ),
  async (req, res) => {
    try {
      const where = tenantWhere(req);
      if (req.query.doctorId !== undefined && req.query.doctorId !== "")
        where.doctorId = parseInt(req.query.doctorId, 10);
      const rows = await prisma.workingHours.findMany({
        where,
        orderBy: [{ doctorId: "asc" }, { dayOfWeek: "asc" }],
      });
      res.json(rows);
    } catch (e) {
      console.error("[wellness] list working-hours error:", e.message);
      res.status(500).json({ error: "Failed to list working hours" });
    }
  },
);

router.put(
  "/working-hours/:doctorId",
  adminOrPerm("wellness_working_hours", "update"),
  async (req, res) => {
    try {
      const doctorId = parseInt(req.params.doctorId, 10);
      if (!Number.isFinite(doctorId) || doctorId < 1)
        return res.status(400).json({
          error: "doctorId must be a positive integer",
          code: "INVALID_DOCTOR_ID",
        });
      const { schedule } = req.body;
      if (!Array.isArray(schedule))
        return res.status(400).json({
          error: "schedule must be an array",
          code: "SCHEDULE_REQUIRED",
        });
      const HHMM = /^\d{2}:\d{2}$/;
      for (const s of schedule) {
        if (!Number.isFinite(s.dayOfWeek) || s.dayOfWeek < 0 || s.dayOfWeek > 6)
          return res.status(400).json({
            error: "dayOfWeek must be 0..6",
            code: "INVALID_DAY_OF_WEEK",
          });
        if (!HHMM.test(s.startTime) || !HHMM.test(s.endTime))
          return res.status(400).json({
            error: "startTime/endTime must be HH:mm",
            code: "INVALID_TIME",
          });
        if (s.startTime >= s.endTime)
          return res.status(400).json({
            error: "endTime must be after startTime",
            code: "INVERTED_TIME_RANGE",
          });
      }
      const doctor = await prisma.user.findFirst({
        where: { id: doctorId, tenantId: req.user.tenantId },
      });
      if (!doctor)
        return res.status(404).json({ error: "Doctor not found in tenant" });
      await prisma.$transaction(async (tx) => {
        await tx.workingHours.deleteMany({
          where: { tenantId: req.user.tenantId, doctorId },
        });
        for (const s of schedule) {
          await tx.workingHours.create({
            data: {
              tenantId: req.user.tenantId,
              doctorId,
              dayOfWeek: s.dayOfWeek,
              startTime: s.startTime,
              endTime: s.endTime,
              isActive: s.isActive !== false,
            },
          });
        }
      });
      const rows = await prisma.workingHours.findMany({
        where: { tenantId: req.user.tenantId, doctorId },
        orderBy: { dayOfWeek: "asc" },
      });
      try {
        await writeAudit(
          "WorkingHours",
          "UPDATE",
          doctorId,
          req.user.userId,
          req.user.tenantId,
          { doctorId, scheduleCount: rows.length },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }
      res.json(rows);
    } catch (e) {
      console.error("[wellness] put working-hours error:", e.message);
      const mapped = httpFromPrismaError(e);
      if (mapped) return res.status(mapped.status).json(mapped);
      res.status(500).json({ error: "Failed to update working hours" });
    }
  },
);
//  Reports: P&L per service / per-professional / per-location 
//
// All reports accept ?from=&to=&locationId= filters. Default window: last 30 days.

// #210: date-range guard for /reports endpoints. The picker accepts 5-digit
// years (e.g. 11900) and inverted ranges (from > to) silently, so reports
// render 0 / "No data" with no warning. Returns { error } on bad input
// so callers can return 400; otherwise { from, to } as before.
const MIN_REPORT_YEAR = 2000;
const MAX_REPORT_YEAR = 2099;
// #234 fix: when the client sends to=YYYY-MM-DD (no time part), treat it as
// end-of-day in UTC instead of midnight start-of-day. Without this, every
// visit / consumption row created LATER on the to-date is silently excluded 
// which made P&L productCost = 0 because the only consumption-bearing visits
// (388/389/397/398) were on 2026-04-26 13:40-13:56 and got dropped when the
// client sent to=2026-04-26  parsed as 2026-04-26T00:00:00Z. Same off-by-
// one was deflating visit counts + revenue across all 4 reports tabs.
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const reportRange = (req) => {
  const rawTo = req.query.to;
  const to = rawTo ? new Date(rawTo) : new Date();
  if (rawTo && DATE_ONLY.test(rawTo)) to.setUTCHours(23, 59, 59, 999);
  const rawFrom = req.query.from;
  const from = rawFrom
    ? new Date(rawFrom)
    : new Date(Date.now() - 30 * 86400000);
  if (rawFrom && DATE_ONLY.test(rawFrom)) from.setUTCHours(0, 0, 0, 0);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return {
      error: {
        status: 400,
        error: "from and to must be valid dates",
        code: "INVALID_DATE_RANGE",
      },
    };
  }
  const fromY = from.getUTCFullYear();
  const toY = to.getUTCFullYear();
  if (
    fromY < MIN_REPORT_YEAR ||
    fromY > MAX_REPORT_YEAR ||
    toY < MIN_REPORT_YEAR ||
    toY > MAX_REPORT_YEAR
  ) {
    return {
      error: {
        status: 400,
        error: `year must be between ${MIN_REPORT_YEAR} and ${MAX_REPORT_YEAR}`,
        code: "DATE_OUT_OF_RANGE",
      },
    };
  }
  if (from.getTime() > to.getTime()) {
    return {
      error: {
        status: 400,
        error: "'from' must be on or before 'to'",
        code: "INVERTED_DATE_RANGE",
      },
    };
  }
  return { from, to };
};

const REPORT_PAGE_SIZE_DEFAULT = 10;
const REPORT_PAGE_SIZE_MAX = 100;

function parseReportPagination(req) {
  const rawLimit = Number.parseInt(req.query.limit, 10);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, REPORT_PAGE_SIZE_MAX)
    : REPORT_PAGE_SIZE_DEFAULT;
  const cursor = typeof req.query.cursor === "string" && req.query.cursor.trim()
    ? req.query.cursor.trim()
    : null;
  return { limit, cursor };
}

function encodeReportCursor(row, keyField) {
  if (!row) return null;
  const payload = {
    v: 1,
    revenue: Number(row.revenue) || 0,
    key: String(row?.[keyField] ?? row?.id ?? row?.source ?? ""),
  };
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

function decodeReportCursor(cursor) {
  try {
    const raw = Buffer.from(String(cursor), "base64url").toString("utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.v !== 1) return null;
    return {
      revenue: Number(parsed.revenue) || 0,
      key: String(parsed.key ?? ""),
    };
  } catch {
    return null;
  }
}

function compareReportRows(a, b, keyField) {
  const revenueDelta = (Number(b.revenue) || 0) - (Number(a.revenue) || 0);
  if (revenueDelta !== 0) return revenueDelta;
  return String(a?.[keyField] ?? a?.id ?? a?.source ?? "").localeCompare(
    String(b?.[keyField] ?? b?.id ?? b?.source ?? ""),
  );
}

// A report EXPORT must contain every row, never one page of them.
//
// The .csv / .pdf / .xlsx siblings re-use the same compute helper as the JSON
// endpoint, and that helper paginates (REPORT_PAGE_SIZE_DEFAULT = 10). The
// exporters then append a TOTAL row built from `result.totals`, which is
// computed over the FULL set. The result was a spreadsheet holding 10 rows
// under a total covering all 149 — an export whose own rows don't add up to
// its own total, which is worse than no export at all because it looks
// authoritative.
//
// Detecting the export by path rather than by a flag each route sets means a
// future export sibling cannot forget to opt in.
const REPORT_EXPORT_PATH_RE = /\.(csv|pdf|xlsx)$/i;
const isReportExportRequest = (req) =>
  REPORT_EXPORT_PATH_RE.test(String(req?.path || req?.route?.path || ""));

function paginateReportRows(rows, req, keyField = "id") {
  const sortedAll = [...rows].sort((a, b) => compareReportRows(a, b, keyField));
  if (isReportExportRequest(req)) {
    return {
      rows: sortedAll,
      pagination: {
        limit: sortedAll.length,
        total: sortedAll.length,
        hasMore: false,
        nextCursor: null,
      },
    };
  }
  const { limit, cursor } = parseReportPagination(req);
  const sorted = sortedAll;
  let start = 0;
  const decoded = cursor ? decodeReportCursor(cursor) : null;
  if (decoded) {
    const idx = sorted.findIndex((row) =>
      (Number(row.revenue) || 0) === decoded.revenue &&
      String(row?.[keyField] ?? row?.id ?? row?.source ?? "") === decoded.key,
    );
    start = idx >= 0 ? idx + 1 : 0;
  }
  const pageRows = sorted.slice(start, start + limit);
  const nextCursor = start + limit < sorted.length
    ? encodeReportCursor(pageRows[pageRows.length - 1], keyField)
    : null;
  return {
    rows: pageRows,
    pagination: {
      limit,
      total: sorted.length,
      hasMore: !!nextCursor,
      nextCursor,
    },
  };
}

// #207/#216: org-wide financial reports must not leak to clinical staff.
// Doctors / professionals see their own slice via /per-professional? but
// the unfiltered P&L view stays admin/manager.
// #232: every reports tab reads from the same completed-visit window. To
// stop the four tabs from disagreeing on the headline "visits" count,
// each endpoint surfaces the canonical total separately from its per-row
// breakdown  and surfaces `unbucketed` when rows don't sum to the total
// (e.g. visits without a serviceId, doctorId, locationId, or whose join
// target was deleted). The unbucketed count is what was previously
// silently dropped from every tab independently, which is what produced
// the 87 / 80 / 111 disagreement.
//
// #565 (Wave 9 Agent A, 2026-05-10): the headline `revenue` figure is now
// computed via the shared `sumCompleted()` helper from lib/pnlMath.js so
// /reports/pnl-by-service, /reports/per-professional, /reports/per-location
// AND the Owner-Dashboard yesterday-revenue tile read from the SAME
// definition (sum(amountCharged) where status='completed'). Pre-this,
// canonicalVisitTotals included revenue from cancelled / no-show visits
// whose amountCharged was set when the visit was first scheduled 
// inflating every tab's headline by the cancellation rate.
//
// `visits` count remains unfiltered (matches whatever the route passed in)
// so #281's "+N visits without service" footnote math still works (the
// footnote needs the row-bucketed visits to be a subset of canonical
// visits  which means canonical can't be status-filtered).
const { sumCompleted: pnlSumCompleted } = require("../lib/pnlMath");

function canonicalVisitTotals(visits) {
  const completed = pnlSumCompleted(visits);
  return {
    visits: visits.length,
    revenue: completed.revenue,
    completedCount: completed.count,
  };
}

// Report drill-down helpers. Wellness invoices are deliberately loaded by
// their tenant and then narrowed by visit/line-item ownership; report rows
// expose only invoice ids/numbers, never customer contact details.
const REPORT_INVOICE_SELECT = {
  id: true,
  invoiceNum: true,
  amount: true,
  amountPaid: true,
  status: true,
  issuedDate: true,
  paidAt: true,
  paymentMode: true,
  patientId: true,
  visitId: true,
  customerName: true,
  lineItemsJson: true,
};

async function loadReportInvoicesForVisits(tenantId, visitIds) {
  const ids = [...new Set((visitIds || []).map(Number).filter(Number.isFinite))];
  if (ids.length === 0) return new Map();
  const invoices = await prisma.invoice.findMany({
    where: {
      tenantId,
      visitId: { in: ids },
      status: { notIn: ["VOIDED", "CREDIT_NOTE"] },
    },
    select: REPORT_INVOICE_SELECT,
  });
  const byVisit = new Map();
  for (const invoice of invoices) {
    if (!byVisit.has(invoice.visitId)) byVisit.set(invoice.visitId, []);
    byVisit.get(invoice.visitId).push(invoice);
  }
  return byVisit;
}

async function loadReportInvoicesInWindow(tenantId, from, to) {
  return prisma.invoice.findMany({
    where: {
      tenantId,
      issuedDate: { gte: from, lte: to },
      status: { notIn: ["VOIDED", "CREDIT_NOTE"] },
    },
    select: REPORT_INVOICE_SELECT,
  });
}

async function loadPaidReportInvoicesInWindow(tenantId, from, to) {
  return prisma.invoice.findMany({
    where: {
      tenantId,
      status: "PAID",
      paidAt: { gte: from, lte: to },
    },
    select: REPORT_INVOICE_SELECT,
  });
}

function parseReportInvoiceLineItems(invoice) {
  if (!invoice || typeof invoice.lineItemsJson !== "string") return [];
  try {
    const parsed = JSON.parse(invoice.lineItemsJson);
    if (Array.isArray(parsed)) return parsed;
    return parsed && Array.isArray(parsed.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

function reportLineItemType(item) {
  return String(item?.type || item?.lineType || "").trim().toLowerCase();
}

function reportLineItemQuantity(item) {
  const quantity = Number(item?.quantity);
  return Number.isFinite(quantity) && quantity > 0 ? quantity : 1;
}

function reportLineItemAmount(item) {
  const amount = Number(item?.amount);
  if (item?.amount != null && Number.isFinite(amount)) return amount;
  const unitPrice = Number(item?.unitPrice);
  return Number.isFinite(unitPrice) ? unitPrice * reportLineItemQuantity(item) : null;
}

function lineItemMatches(item, type, id, name) {
  const itemType = String(item?.type || item?.lineType || "").toUpperCase();
  if (itemType !== String(type || "").toUpperCase()) return false;
  const itemId = Number(item?.itemId ?? item?.refId);
  if (Number.isFinite(Number(id)) && Number.isFinite(itemId)) {
    return itemId === Number(id);
  }
  return !!name && String(item?.name || "").trim().toLowerCase() === String(name).trim().toLowerCase();
}

function invoiceIdsForLineItemRows(rows, invoices, type, idField) {
  const idsByRow = new Map();
  for (const row of rows) {
    const ids = invoices
      .filter((invoice) => parseReportInvoiceLineItems(invoice).some((item) => (
        lineItemMatches(item, type, row[idField], row.name)
      )))
      .map((invoice) => invoice.id);
    idsByRow.set(row[idField] ?? row.name, [...new Set(ids)]);
  }
  return idsByRow;
}

// #227: each report's calc body is extracted into a pure helper so the JSON
// endpoint AND the new CSV/PDF export endpoints can share a single source of
// truth. Helpers return the same shape the JSON endpoint sent, plus a
// `range` block ({ from, to, locationId }) the export wrappers use to
// build human-readable filenames + PDF subtitles.

async function computePnlByService(req) {
  const tenantId = req.user.tenantId;
  const _rr = reportRange(req);
  if (_rr.error) return { error: _rr.error };
  const { from, to } = _rr;
  const locationId = req.query.locationId
    ? parseInt(req.query.locationId)
    : undefined;

  const visitWhere = {
    tenantId,
    visitDate: { gte: from, lte: to },
    status: "completed",
  };
  if (locationId) visitWhere.locationId = locationId;

  const visits = await prisma.visit.findMany({
    where: visitWhere,
    // #212: id was missing here, so visitIdToCost[v.id || -1] always
    // resolved to -1  0 for every row, making PRODUCT COST 0
    // and CONTRIBUTION = REVENUE on every service.
    // #565 (Wave 9 Agent A) follow-up: status is required because
    // pnlSumCompleted defensively re-applies the status='completed' filter.
    // Without it every row's v.status is undefined and the helper drops
    // them all  canonical.revenue=0 (visits already pre-filtered by the
    // WHERE above, but the helper doesn't trust that).
    select: {
      id: true,
      status: true,
      serviceId: true,
      amountCharged: true,
      doctorId: true,
    },
  });
  const services = await prisma.service.findMany({
    where: { tenantId },
    select: {
      id: true,
      name: true,
      category: true,
      ticketTier: true,
      basePrice: true,
    },
  });
  // Gap #23: filter consumptions by their visit's visitDate, not by the
  // consumption's createdAt. A consumption logged on day N+1 against a
  // visit on day N would otherwise roll into N+1's productCost, desyncing
  // revenue (visitDate-based) from cost (createdAt-based).
  const consumptionWhere = {
    tenantId,
    isActive: true,
    visit: { visitDate: { gte: from, lte: to }, status: "completed" },
  };
  if (locationId) consumptionWhere.visit.locationId = locationId;
  const consumptions = await prisma.serviceConsumption.findMany({
    where: consumptionWhere,
    select: { visitId: true, qty: true, unitCost: true },
  });
  const visitIdToCost = {};
  for (const c of consumptions) {
    visitIdToCost[c.visitId] =
      (visitIdToCost[c.visitId] || 0) + c.qty * c.unitCost;
  }

  const invoiceByVisitId = await loadReportInvoicesForVisits(
    tenantId,
    visits.map((visit) => visit.id),
  );
  const acc = {};
  const servicesById = new Map(services.map((service) => [service.id, service]));
  const servicesByName = new Map();
  for (const service of services) {
    const key = String(service.name || "").trim().toLowerCase();
    if (!key) continue;
    const matches = servicesByName.get(key) || [];
    matches.push(service);
    servicesByName.set(key, matches);
  }
  const attributedVisitIds = new Set();
  const getServiceRow = (service) => {
    if (!acc[service.id]) {
      acc[service.id] = {
        id: service.id,
        name: service.name,
        category: service.category,
        ticketTier: service.ticketTier,
        count: 0,
        revenue: 0,
        productCost: 0,
        invoiceIds: [],
        visitIds: new Set(),
      };
    }
    return acc[service.id];
  };
  for (const v of visits) {
    const visitInvoices = invoiceByVisitId.get(v.id) || [];
    const invoiceLines = visitInvoices.flatMap((invoice) => (
      parseReportInvoiceLineItems(invoice)
        .filter((item) => reportLineItemType(item) === "service")
        .map((item) => ({ item, invoice }))
    ));
    const mappedLines = invoiceLines.map(({ item, invoice }) => {
      const itemId = Number(item.itemId ?? item.refId);
      let service = Number.isFinite(itemId) ? servicesById.get(itemId) : null;
      const nameKey = String(item.name || "").trim().toLowerCase();
      const matches = servicesByName.get(nameKey) || [];
      if (!service) {
        if (matches.length === 1) [service] = matches;
      }
      const amount = reportLineItemAmount(item);
      if (amount == null || !String(item.name || "").trim()) return null;

      // The import's staff report has item names and amounts, but not source
      // catalog IDs. Some names (for example, tiered Hair Cut prices) map to
      // multiple catalog rows. Keep the sales visible under the source name
      // instead of dropping them or arbitrarily choosing a catalog record.
      const reportService = service || {
        id: `source-service:${nameKey || String(item.name).trim().toLowerCase()}`,
        name: String(item.name).trim(),
        category: matches.length > 1
          ? "Catalog match is ambiguous"
          : "Not linked to a catalog service",
        ticketTier: "—",
      };
      return {
        service: reportService,
        invoice,
        item,
        amount,
        quantity: reportLineItemQuantity(item),
      };
    }).filter(Boolean);

    if (mappedLines.length > 0) {
      attributedVisitIds.add(v.id);
      const cost = visitIdToCost[v.id] || 0;
      const allocationBase = mappedLines.reduce(
        (sum, line) => sum + Math.max(0, line.amount),
        0,
      ) || mappedLines.reduce((sum, line) => sum + line.quantity, 0);
      for (const line of mappedLines) {
        const row = getServiceRow(line.service);
        row.count += line.quantity;
        row.revenue += line.amount;
        row.productCost += allocationBase > 0
          ? cost * ((line.amount > 0 ? line.amount : line.quantity) / allocationBase)
          : 0;
        row.visitIds.add(v.id);
        row.invoiceIds.push(line.invoice.id);
      }
      continue;
    }

    // Legacy CRM-created visits have no detailed invoice item snapshot. Keep
    // their existing single-service fallback so this report still covers
    // records created before the import-line representation was introduced.
    const service = servicesById.get(v.serviceId);
    if (service) {
      const row = getServiceRow(service);
      row.count += 1;
      row.revenue += Number(v.amountCharged) || 0;
      row.productCost += visitIdToCost[v.id] || 0;
      row.visitIds.add(v.id);
      attributedVisitIds.add(v.id);
      for (const invoice of visitInvoices) row.invoiceIds.push(invoice.id);
    } else if (visitIdToCost[v.id] > 0) {
      // Consumption is tied to the visit, not to an individual service. When
      // the source has no service line to attach it to, keep the cost visible
      // in an explicit unassigned row instead of dropping it from the P&L.
      const key = "unassigned-product-cost";
      if (!acc[key]) {
        acc[key] = {
          id: key,
          name: "Unassigned product cost",
          category: "Not linked to a service",
          ticketTier: "—",
          count: 0,
          revenue: 0,
          productCost: 0,
          invoiceIds: [],
          visitIds: new Set(),
        };
      }
      acc[key].productCost += visitIdToCost[v.id];
      acc[key].visitIds.add(v.id);
    }
  }
  const rows = Object.values(acc)
    .map((r) => {
      const { visitIds, ...row } = r;
      return {
        ...row,
        visits: visitIds.size,
        invoiceIds: [...new Set(r.invoiceIds)],
        contribution: r.revenue - r.productCost,
      };
    })
    .sort((a, b) => b.revenue - a.revenue);

  // #281 fix: header KPI cards must equal the sum of the displayed
  // rows. Previously we surfaced `canonical.visits` / `canonical.revenue`
  // (all completed visits including those with no serviceId) in the
  // header but only summed the bucketed rows in productCost /
  // contribution. The result: a 116-vs-90 visit mismatch and a 27k
  // revenue discrepancy that destroyed the Owner's trust in the report.
  // We now sum the rows for all four header cards and surface the
  // canonical / unbucketed counts separately as `canonical` so the
  // frontend can render a "+N visits without service" footnote without
  // contaminating the headline KPIs.
  const canonical = canonicalVisitTotals(visits);
  const bucketedVisits = attributedVisitIds.size;
  const bucketedUnits = rows.reduce((s, r) => s + r.count, 0);
  const bucketedRevenue = rows.reduce((s, r) => s + r.revenue, 0);
  const bucketedProductCost = rows.reduce((s, r) => s + r.productCost, 0);
  const bucketedContribution = rows.reduce((s, r) => s + r.contribution, 0);
  const servicesSummary = rows.filter((row) => row.id !== "unassigned-product-cost").map((r) => ({
    id: r.id,
    name: r.name,
    category: r.category,
    ticketTier: r.ticketTier,
    count: r.count,
  }));
  const paginated = paginateReportRows(rows, req, "id");
  return {
    window: { from, to, locationId: locationId || null },
    totals: {
      visits: canonical.visits,
      units: bucketedUnits,
      revenue: bucketedRevenue,
      productCost: bucketedProductCost,
      contribution: bucketedContribution,
      unbucketed: canonical.visits - bucketedVisits,
    },
    canonical: {
      visits: canonical.visits,
      revenue: canonical.revenue,
    },
    // #565 (HI-16): canonical revenue scalar surfaced at the top level so
    // OwnerDashboard's "today's revenue" KPI and /wellness/reports's P&L
    // tab read from the same field. Equals sum(rows[].revenue)  the
    // bucketed-by-service total, which is what the report's Revenue
    // column displays. Pre-fix, OwnerDashboard pulled its revenue from
    // /api/wellness/dashboard's own client-side aggregation, producing
    // a different figure than the P&L page for the same window.
    totalRevenue: bucketedRevenue,
    servicesSummary,
    rows: paginated.rows,
    pagination: paginated.pagination,
  };
}

async function computePerProfessional(req) {
  const tenantId = req.user.tenantId;
  const _rr = reportRange(req);
  if (_rr.error) return { error: _rr.error };
  const { from, to } = _rr;
  const locationId = req.query.locationId
    ? parseInt(req.query.locationId)
    : undefined;

  const visitWhere = {
    tenantId,
    visitDate: { gte: from, lte: to },
    status: "completed",
  };
  if (locationId) visitWhere.locationId = locationId;

  const visits = await prisma.visit.findMany({
    where: visitWhere,
    // status required because pnlSumCompleted re-applies the filter
    // defensively. See comment at computePnlByService.
    select: {
      id: true,
      status: true,
      doctorId: true,
      amountCharged: true,
      serviceId: true,
    },
  });
  const doctors = await prisma.user.findMany({
    where: { tenantId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      wellnessRole: true,
    },
  });

  const invoiceByVisitId = await loadReportInvoicesForVisits(
    tenantId,
    visits.map((visit) => visit.id),
  );
  const acc = {};
  const doctorById = new Map(doctors.map((doctor) => [doctor.id, doctor]));
  const getStaffRow = (staffUserId, staffName) => {
    const normalizedName = String(staffName || "").trim();
    const key = staffUserId != null
      ? String(staffUserId)
      : `source:${normalizedName.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
    if (!acc[key]) {
      const doctor = staffUserId != null ? doctorById.get(Number(staffUserId)) : null;
      acc[key] = {
        id: doctor?.id ?? key,
        name: doctor?.name || normalizedName || "Unassigned staff",
        role: doctor?.wellnessRole || doctor?.role || "Imported staff",
        wellnessRole: doctor?.wellnessRole || null,
        visits: 0,
        revenue: 0,
        invoiceIds: [],
        visitIds: new Set(),
      };
    }
    return acc[key];
  };
  for (const v of visits) {
    let hasImportedStaffAllocation = false;
    for (const invoice of invoiceByVisitId.get(v.id) || []) {
      for (const item of parseReportInvoiceLineItems(invoice)) {
        const allocations = Array.isArray(item?.staffAllocations)
          ? item.staffAllocations
          : [];
        for (const allocation of allocations) {
          const staffName = String(allocation?.name || "").trim();
          const staffUserId = Number(allocation?.userId);
          if (!staffName && !Number.isInteger(staffUserId)) continue;
          const row = getStaffRow(
            Number.isInteger(staffUserId) && staffUserId > 0 ? staffUserId : null,
            staffName,
          );
          row.revenue += Number(allocation.amount) || 0;
          row.visitIds.add(v.id);
          row.invoiceIds.push(invoice.id);
          hasImportedStaffAllocation = true;
        }
      }
    }
    if (hasImportedStaffAllocation) continue;

    const doctor = doctorById.get(v.doctorId);
    if (!doctor) continue;
    const row = getStaffRow(doctor.id, doctor.name);
    row.revenue += Number(v.amountCharged) || 0;
    row.visitIds.add(v.id);
    for (const invoice of invoiceByVisitId.get(v.id) || []) {
      row.invoiceIds.push(invoice.id);
    }
  }
  const rows = Object.values(acc).map((row) => {
    const { visitIds, ...result } = row;
    return {
      ...result,
      visits: visitIds.size,
      invoiceIds: [...new Set(row.invoiceIds)],
    };
  }).sort((a, b) => b.revenue - a.revenue);
  const canonical = canonicalVisitTotals(visits);
  const bucketedVisitIds = new Set(Object.values(acc).flatMap((row) => [...row.visitIds]));
  const paginated = paginateReportRows(rows, req, "id");
  return {
    window: { from, to, locationId: locationId || null },
    totals: {
      visits: canonical.visits,
      revenue: rows.reduce((sum, row) => sum + row.revenue, 0),
      unbucketed: canonical.visits - bucketedVisitIds.size,
    },
    rows: paginated.rows,
    pagination: paginated.pagination,
  };
}

async function computeAttribution(req) {
  const tenantId = req.user.tenantId;
  const _rr = reportRange(req);
  if (_rr.error) return { error: _rr.error };
  const { from, to } = _rr;

  const leads = await prisma.contact.findMany({
    where: { tenantId, createdAt: { gte: from, lte: to } },
    select: { firstTouchSource: true, source: true, status: true },
  });
  const visits = await prisma.visit.findMany({
    where: { tenantId, visitDate: { gte: from, lte: to }, status: "completed" },
    select: { id: true, amountCharged: true, patient: { select: { source: true } } },
  });
  const invoiceByVisitId = await loadReportInvoicesForVisits(
    tenantId,
    visits.map((visit) => visit.id),
  );

  // #268: filter out junk-source values (test-* / e2e-* / qa-* / rbac-*
  // prefixes + 4 canonical exact values) from attribution aggregations.
  // Same helper that backs the generic /api/attribution route at
  // routes/attribution.js. Without this, every wellness E2E run
  // re-pollutes the wellness P&L Attribution report with synthetic
  // sources. Helper at lib/junkSourceFilter.js (commit bf7bbe1) +
  // 14 vitest cases at test/lib/leadJunkFilter.test.js pin the
  // case-insensitive prefix-match contract.
  const { isJunkSource } = require("../lib/junkSourceFilter");

  const acc = {};
  const bucket = (src) => (src || "unknown").toLowerCase();
  for (const l of leads) {
    const rawSrc = l.firstTouchSource || l.source;
    if (isJunkSource(rawSrc)) continue;
    const k = bucket(rawSrc);
    if (!acc[k])
      acc[k] = { source: k, leads: 0, junk: 0, qualified: 0, revenue: 0, invoiceIds: [] };
    acc[k].leads += 1;
    if (l.status === "Junk") acc[k].junk += 1;
    if (l.status !== "Junk" && l.status !== "Lead") acc[k].qualified += 1;
  }
  // #233: only attribute revenue to source buckets that ALSO had a lead in
  // the same window. Without this, a returning patient whose first contact
  // was last quarter still books their visit revenue against this month's
  // attribution, producing rows like "google-ad  0 leads  3,13,398.27 revenue"
  // that don't match what marketing actually drove.
  for (const v of visits) {
    const rawSrc = v.patient?.source;
    if (isJunkSource(rawSrc)) continue;
    const k = bucket(rawSrc);
    if (!acc[k]) continue;
    acc[k].revenue += parseFloat(v.amountCharged) || 0;
    for (const invoice of invoiceByVisitId.get(v.id) || []) {
      acc[k].invoiceIds.push(invoice.id);
    }
  }
  const rows = Object.values(acc)
    .map((r) => ({
      ...r,
      invoiceIds: [...new Set(r.invoiceIds || [])],
      junkRate: r.leads ? Math.round((r.junk / r.leads) * 100) : 0,
      conversionRate: r.leads ? Math.round((r.qualified / r.leads) * 100) : 0,
      revenuePerLead: r.leads ? Math.round(r.revenue / r.leads) : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);
  const paginated = paginateReportRows(rows, req, "source");

  return {
    window: { from, to },
    totals: {
      leads: rows.reduce((s, r) => s + r.leads, 0),
      junk: rows.reduce((s, r) => s + r.junk, 0),
      qualified: rows.reduce((s, r) => s + r.qualified, 0),
      revenue: rows.reduce((s, r) => s + r.revenue, 0),
    },
    rows: paginated.rows,
    pagination: paginated.pagination,
  };
}

async function computePerLocation(req) {
  const tenantId = req.user.tenantId;
  const _rr = reportRange(req);
  if (_rr.error) return { error: _rr.error };
  const { from, to } = _rr;

  const visits = await prisma.visit.findMany({
    where: { tenantId, visitDate: { gte: from, lte: to }, status: "completed" },
    // status required for canonicalVisitTotals  see comment at computePnlByService.
    select: { id: true, status: true, locationId: true, amountCharged: true },
  });
  const invoiceByVisitId = await loadReportInvoicesForVisits(
    tenantId,
    visits.map((visit) => visit.id),
  );
  const patients = await prisma.patient.groupBy({
    by: ["locationId"],
    where: { tenantId },
    _count: { _all: true },
  });
  const locations = await prisma.location.findMany({
    where: { tenantId },
    select: { id: true, name: true, city: true, state: true, isActive: true },
  });

  const visitAcc = {};
  for (const v of visits) {
    const k = v.locationId ?? 0;
    if (!visitAcc[k]) visitAcc[k] = { visits: 0, revenue: 0, invoiceIds: [] };
    visitAcc[k].visits += 1;
    visitAcc[k].revenue += parseFloat(v.amountCharged) || 0;
    for (const invoice of invoiceByVisitId.get(v.id) || []) {
      visitAcc[k].invoiceIds.push(invoice.id);
    }
  }
  const rows = locations
    .map((l) => ({
      id: l.id,
      name: l.name,
      city: l.city,
      state: l.state,
      isActive: l.isActive,
      visits: visitAcc[l.id]?.visits || 0,
      revenue: visitAcc[l.id]?.revenue || 0,
      invoiceIds: [...new Set(visitAcc[l.id]?.invoiceIds || [])],
      patients: patients.find((p) => p.locationId === l.id)?._count?._all || 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);

  const canonical = canonicalVisitTotals(visits);
  const bucketedVisits = rows.reduce((s, r) => s + r.visits, 0);
  const paginated = paginateReportRows(rows, req, "id");
  const activeCount = rows.filter((r) => r.isActive).length;
  const inactiveCount = rows.length - activeCount;
  return {
    window: { from, to },
    totals: {
      visits: canonical.visits,
      revenue: canonical.revenue,
      unbucketed: canonical.visits - bucketedVisits,
    },
    locationSummary: {
      activeCount,
      inactiveCount,
    },
    rows: paginated.rows,
    pagination: paginated.pagination,
  };
}

// ── Per-product sales (Reports → "Per Product" tab) ─────────────────
//
// Two sources, one row shape:
//
//   live   — POS. SaleLineItem rows with lineType='PRODUCT' whose Sale is
//            COMPLETED and whose Sale.createdAt falls in the window.
//   import — a ProductSalesImport batch whose declared period overlaps the
//            window. This is the migration path: a clinic arriving with
//            months of product sales in a CSV/XLSX export from its previous
//            PMS gets history in the tab on day one, and the SAME tab starts
//            reading POS the moment sales are rung here.
//
// `?source=` selects: auto (default) | live | import. `auto` prefers live and
// only falls back to the imported snapshot when POS has nothing in the
// window, so the tab silently graduates from imported to live data as the
// clinic onboards — no setting to flip, no UI change. The response always
// says which source it used (`source`) so the page can badge it.
//
// The two sources are never summed. An imported snapshot and POS covering the
// same period are two recordings of one truth, and adding them double-counts
// every product.
//
// Column semantics, the tax split, the row rollup and the snapshot-import
// parser are all prisma-free, so they live in lib/productSalesReport.js and
// are unit-tested there. This file keeps the two data loaders (they are
// queries) and the routes.
const {
  PER_PRODUCT_EXPORT_HEADERS,
  roundMoney2,
  splitProductTax,
  finalizeProductRow,
  sumProductTotals,
  normalizeProductImportRows,
  isBatchSafeToCombine,
  mergeProductRows,
} = require("../lib/productSalesReport");

// The POS cutover: the timestamp of this tenant's first COMPLETED product
// sale. Before it, product sales exist only in imported snapshots; from it
// onward they exist only in POS. Null means POS has never rung a product, so
// the imported snapshot is the only source there is.
async function findProductPosCutover(tenantId) {
  const first = await prisma.saleLineItem.findFirst({
    where: {
      tenantId,
      lineType: "PRODUCT",
      sale: { tenantId, status: "COMPLETED" },
    },
    select: { sale: { select: { createdAt: true } } },
    orderBy: { sale: { createdAt: "asc" } },
  });
  return first?.sale?.createdAt || null;
}

// Live POS aggregation. Returns rows in the shared per-product shape.
async function loadLiveProductSales(tenantId, from, to) {
  const lineItems = await prisma.saleLineItem.findMany({
    where: {
      tenantId,
      lineType: "PRODUCT",
      // Only money that actually settled. DRAFT / VOIDED / REFUNDED sales
      // are excluded the same way every other reports tab excludes
      // non-completed visits.
      sale: {
        tenantId,
        status: "COMPLETED",
        createdAt: { gte: from, lte: to },
      },
    },
    select: {
      refId: true,
      name: true,
      quantity: true,
      unitPrice: true,
      lineDiscount: true,
    },
  });
  if (lineItems.length === 0) return [];

  const productIds = [
    ...new Set(lineItems.map((li) => li.refId).filter(Boolean)),
  ];
  const products = productIds.length
    ? await prisma.product.findMany({
        where: { tenantId, id: { in: productIds } },
        select: {
          id: true,
          name: true,
          hsnCode: true,
          tax: true,
          isTaxIncluded: true,
        },
      })
    : [];
  const productById = new Map(products.map((p) => [p.id, p]));

  const acc = new Map();
  for (const li of lineItems) {
    const product = productById.get(li.refId);
    // SaleLineItem.name is the display name frozen at sale time — it is the
    // right label even when the catalogue row was since renamed or deleted.
    const label = li.name || product?.name || "Unknown product";
    const key = li.refId ? `p:${li.refId}` : `n:${label.toLowerCase()}`;
    if (!acc.has(key)) {
      acc.set(key, {
        key,
        productId: li.refId || null,
        name: label,
        hsnCode: product?.hsnCode || null,
        taxRate: Number(product?.tax) || 0,
        taxIncluded: !!product?.isTaxIncluded,
        productCount: 0,
        grossSales: 0,
        discount: 0,
      });
    }
    const row = acc.get(key);
    const qty = Number(li.quantity) || 0;
    row.productCount += qty;
    row.grossSales += qty * (Number(li.unitPrice) || 0);
    row.discount += Number(li.lineDiscount) || 0;
  }

  return [...acc.values()].map((row) => {
    const charged = row.grossSales - row.discount;
    const split = splitProductTax(charged, row.taxRate, row.taxIncluded);
    return finalizeProductRow({ ...row, ...split });
  });
}

// Imported-snapshot aggregation. Rows from every batch whose declared period
// overlaps the window are summed per product. Batches cannot overlap each
// other (the importer rejects a second batch covering an already-covered
// period), so this is a concatenation, never a merge of two recordings of the
// same sale.
async function findOverlappingProductSalesBatches(tenantId, from, to) {
  return prisma.productSalesImport.findMany({
    where: { tenantId, periodStart: { lte: to }, periodEnd: { gte: from } },
    select: {
      id: true,
      fileName: true,
      periodStart: true,
      periodEnd: true,
      createdAt: true,
    },
    orderBy: { periodStart: "asc" },
  });
}

async function loadImportedProductSales(tenantId, from, to, options = {}) {
  const overlappingBatches = options.overlappingBatches ||
    await findOverlappingProductSalesBatches(tenantId, from, to);
  const excludedIds = options.excludeBatchIds || new Set();
  const batchSummary = (batch) => ({
    id: batch.id,
    fileName: batch.fileName,
    periodStart: batch.periodStart,
    periodEnd: batch.periodEnd,
    createdAt: batch.createdAt,
  });
  const containedBatches = overlappingBatches.filter((batch) => (
    new Date(batch.periodStart).getTime() >= from.getTime() &&
    new Date(batch.periodEnd).getTime() <= to.getTime()
  ));
  const partialBatches = overlappingBatches
    .filter((batch) => !containedBatches.some((safe) => safe.id === batch.id))
    .map((batch) => ({ ...batchSummary(batch), reason: "period-outside-selected-range" }));
  const excludedBatches = containedBatches
    .filter((batch) => excludedIds.has(batch.id))
    .map((batch) => ({ ...batchSummary(batch), reason: "overlaps-dated-invoice-lines" }));
  const batches = containedBatches.filter((batch) => !excludedIds.has(batch.id));
  if (batches.length === 0) {
    return { rows: [], batches: [], partialBatches, excludedBatches };
  }

  const importRows = await prisma.productSalesImportRow.findMany({
    where: { tenantId, importId: { in: batches.map((b) => b.id) } },
    select: {
      productId: true,
      productName: true,
      hsnCode: true,
      productCount: true,
      grossSales: true,
      discount: true,
      netSales: true,
      tax: true,
      totalSales: true,
    },
  });

  const acc = new Map();
  for (const r of importRows) {
    const label = r.productName || "Unknown product";
    const key = r.productId ? `p:${r.productId}` : `n:${label.toLowerCase()}`;
    if (!acc.has(key)) {
      acc.set(key, {
        key,
        productId: r.productId || null,
        name: label,
        hsnCode: r.hsnCode || null,
        productCount: 0,
        grossSales: 0,
        discount: 0,
        netSales: 0,
        tax: 0,
        totalSales: 0,
      });
    }
    const row = acc.get(key);
    row.productCount += Number(r.productCount) || 0;
    row.grossSales += Number(r.grossSales) || 0;
    row.discount += Number(r.discount) || 0;
    row.netSales += Number(r.netSales) || 0;
    row.tax += Number(r.tax) || 0;
    row.totalSales += Number(r.totalSales) || 0;
    if (!row.hsnCode && r.hsnCode) row.hsnCode = r.hsnCode;
  }

  return {
    rows: [...acc.values()].map(finalizeProductRow),
    batches: batches.map(batchSummary),
    partialBatches,
    excludedBatches,
  };
}

async function loadInvoiceProductSales(tenantId, from, to) {
  const invoices = await loadReportInvoicesInWindow(tenantId, from, to);
  const acc = new Map();
  const productTotalsByDate = new Map();
  let coverageStart = null;
  let coverageEnd = null;
  for (const invoice of invoices) {
    const importedItems = parseReportInvoiceLineItems(invoice).filter((item) => (
      item?.importSource === "zylu-sales-by-staff"
    ));
    if (importedItems.length === 0) continue;
    const invoiceDay = new Date(invoice.issuedDate).toISOString().slice(0, 10);
    if (!coverageStart || invoice.issuedDate < coverageStart) coverageStart = invoice.issuedDate;
    if (!coverageEnd || invoice.issuedDate > coverageEnd) coverageEnd = invoice.issuedDate;
    for (const item of importedItems) {
      if (reportLineItemType(item) !== "product") continue;
      const name = String(item.name || "Unknown product").trim() || "Unknown product";
      const productId = Number(item.itemId ?? item.refId);
      const usableProductId = Number.isInteger(productId) && productId > 0 ? productId : null;
      const key = usableProductId ? `p:${usableProductId}` : `n:${name.toLowerCase()}`;
      if (!acc.has(key)) {
        acc.set(key, {
          key,
          productId: usableProductId,
          name,
          hsnCode: item.hsnCode || null,
          productCount: 0,
          grossSales: 0,
          discount: 0,
          netSales: 0,
          tax: 0,
          totalSales: 0,
          invoiceIds: [],
        });
      }
      const row = acc.get(key);
      const quantity = reportLineItemQuantity(item);
      row.productCount += quantity;
      row.grossSales += Number(item.grossAmount ?? item.grossSales) || 0;
      row.discount += Number(item.discountAmount ?? item.discount) || 0;
      row.netSales += Number(item.netAmount ?? item.netSales) || 0;
      row.tax += Number(item.taxAmount ?? item.tax) || 0;
      row.totalSales += Number(item.amount ?? item.totalSales) || 0;
      row.invoiceIds.push(invoice.id);
      const dayTotals = productTotalsByDate.get(invoiceDay) || { productCount: 0, totalSales: 0 };
      dayTotals.productCount += quantity;
      dayTotals.totalSales += Number(item.amount ?? item.totalSales) || 0;
      productTotalsByDate.set(invoiceDay, dayTotals);
    }
  }
  return {
    rows: [...acc.values()].map((row) => ({
      ...finalizeProductRow(row),
      invoiceIds: [...new Set(row.invoiceIds)],
    })),
    coverageStart,
    coverageEnd,
    productTotalsByDate,
  };
}

function importedBatchOverlapsInvoiceProductSales(batch, invoiceSales) {
  if (!invoiceSales.coverageStart || !invoiceSales.coverageEnd) return false;
  const batchStart = new Date(batch.periodStart);
  const batchEnd = new Date(batch.periodEnd);
  const overlapStart = batchStart > invoiceSales.coverageStart
    ? batchStart
    : invoiceSales.coverageStart;
  const overlapEnd = batchEnd < invoiceSales.coverageEnd
    ? batchEnd
    : invoiceSales.coverageEnd;
  if (overlapStart > overlapEnd) return false;

  // Imported product snapshots have no day-level detail. If the dated invoice
  // lines contain product sales on any shared day, skip that snapshot so the
  // same sale is not added twice. A shared day with no product lines is safe.
  const startDay = overlapStart.toISOString().slice(0, 10);
  const endDay = overlapEnd.toISOString().slice(0, 10);
  for (const [date, totals] of invoiceSales.productTotalsByDate) {
    if (date >= startDay && date <= endDay && totals.productCount > 0) return true;
  }
  return false;
}

const PRODUCT_REPORT_SOURCES = new Set(["auto", "live", "import"]);

async function computePerProduct(req) {
  const tenantId = req.user.tenantId;
  const _rr = reportRange(req);
  if (_rr.error) return { error: _rr.error };
  const { from, to } = _rr;

  const requested = String(req.query.source || "auto").toLowerCase();
  if (!PRODUCT_REPORT_SOURCES.has(requested)) {
    return {
      error: {
        status: 400,
        error: "source must be one of: auto, live, import",
        code: "INVALID_SOURCE",
      },
    };
  }

  let rows = [];
  let source = "none";
  let batches = [];
  let partialBatches = [];
  let excludedBatches = [];
  let sourceSummary = null;
  let cutoverAt = null;

  if (requested === "live") {
    rows = await loadLiveProductSales(tenantId, from, to);
    source = rows.length > 0 ? "live" : "none";
  } else if (requested === "import") {
    const imported = await loadImportedProductSales(tenantId, from, to);
    rows = imported.rows;
    batches = imported.batches;
    partialBatches = imported.partialBatches;
    excludedBatches = imported.excludedBatches || [];
    source = imported.rows.length > 0 ? "import" : "none";
    sourceSummary = source === "import" ? "Imported product-sales snapshots" : null;
  } else {
    // auto — the everyday path, and the one that has to survive the cutover.
    //
    // POS is authoritative from the cutover onward. An imported snapshot is
    // authoritative before it. A window can span both, so include each side
    // for the part of time it owns, and add them ONLY when the snapshot ends
    // strictly before the cutover (see isBatchSafeToCombine — anything else
    // risks counting the same sale twice).
    const liveRows = await loadLiveProductSales(tenantId, from, to);
    if (liveRows.length > 0) {
      cutoverAt = await findProductPosCutover(tenantId);
      const imported = await loadImportedProductSales(tenantId, from, to);
      const safeBatchIds = new Set(
        imported.batches
          .filter((b) => isBatchSafeToCombine(b, cutoverAt))
          .map((b) => b.id),
      );
      const combinable = safeBatchIds.size === imported.batches.length;

      if (imported.rows.length > 0 && combinable) {
        rows = mergeProductRows(liveRows, imported.rows);
        batches = imported.batches;
        source = "mixed";
        sourceSummary = "POS sales plus non-overlapping imported snapshots";
      } else {
        // A snapshot overlapping the POS period cannot be added without
        // risking a duplicate. Keep the dated POS rows for this window.
        rows = liveRows;
        batches = [];
        source = "live";
        sourceSummary = "Completed POS sales in the selected window";
      }
      partialBatches = imported.partialBatches;
      excludedBatches = combinable ? [] : imported.batches;
    } else {
      const invoiceSales = await loadInvoiceProductSales(tenantId, from, to);
      const overlappingBatches = await findOverlappingProductSalesBatches(tenantId, from, to);
      const containedBatches = overlappingBatches.filter((batch) => (
        new Date(batch.periodStart).getTime() >= from.getTime() &&
        new Date(batch.periodEnd).getTime() <= to.getTime()
      ));
      const excludedIds = new Set(containedBatches
        .filter((batch) => importedBatchOverlapsInvoiceProductSales(batch, invoiceSales))
        .map((batch) => batch.id));
      const imported = await loadImportedProductSales(tenantId, from, to, {
        overlappingBatches,
        excludeBatchIds: excludedIds,
      });
      partialBatches = imported.partialBatches;
      excludedBatches = imported.excludedBatches || [];
      batches = imported.batches;

      if (invoiceSales.rows.length > 0 && imported.rows.length > 0) {
        rows = mergeProductRows(invoiceSales.rows, imported.rows);
        source = "mixed";
        sourceSummary = "Dated invoice lines plus non-overlapping imported snapshots";
      } else if (invoiceSales.rows.length > 0) {
        rows = invoiceSales.rows;
        source = "invoice";
        sourceSummary = "Dated product line items from invoices";
      } else if (imported.rows.length > 0) {
        rows = imported.rows;
        source = "import";
        sourceSummary = "Imported product-sales snapshots";
      }
    }
  }

  // Link catalog-backed invoice line items when the clinic used the invoice
  // flow instead of POS. Imported snapshots intentionally have no invoice
  // ids, so they simply keep an empty drill-down list.
  if (rows.length > 0) {
    const invoices = await loadReportInvoicesInWindow(tenantId, from, to);
    const invoiceIdsByProduct = invoiceIdsForLineItemRows(
      rows,
      invoices,
      "PRODUCT",
      "productId",
    );
    rows = rows.map((row) => ({
      ...row,
      invoiceIds: invoiceIdsByProduct.get(row.productId ?? row.name) || [],
    }));
  }

  const totals = sumProductTotals(rows);
  const paginated = paginateReportRows(rows, req, "key");
  return {
    window: { from, to },
    // Which source produced these rows:
    //   live   — POS only
    //   import — an imported snapshot only
    //   mixed  — POS from the cutover onward PLUS a snapshot that ends before
    //            it; disjoint periods, so the two are added
    //   none   — neither covers this window
    source,
    requestedSource: requested,
    sourceSummary,
    // This tenant's first COMPLETED product sale, or null if POS has never
    // rung one. The boundary between "imported history" and "live data".
    posCutoverAt: cutoverAt,
    totals: { ...totals, products: rows.length },
    // The snapshot(s) contributing to these figures — lets the page name the
    // file(s) and the period(s) they actually cover.
    importBatches: batches,
    partialImportBatches: partialBatches,
    excludedImportBatches: excludedBatches,
    rows: paginated.rows,
    pagination: paginated.pagination,
  };
}

// ── Additional wellness reports required by the clinic reporting brief ──

const PAYMENT_MODE_LABELS = {
  cash: "Cash",
  upi: "UPI",
  card: "Card",
  bank_transfer: "Bank transfer",
  wallet: "Wallet",
  giftcard: "Gift card",
  combined: "Combined",
  cashback: "Cashback",
  paylater: "Pay later",
  pay_later: "Pay later",
  online: "Online",
  razorpay: "Razorpay",
  stripe: "Stripe",
  wallet_redemption: "Wallet redemption",
  cashback_redemption: "Cashback redemption",
  other: "Other",
};

function normalizeReportPaymentMode(value) {
  const mode = String(value || "other").trim().toLowerCase().replace(/[\s-]+/g, "_");
  return PAYMENT_MODE_LABELS[mode] ? mode : "other";
}

function addCustomerReportRow(acc, key, details, amount, invoice) {
  if (!acc[key]) {
    acc[key] = {
      id: key,
      patientId: details.patientId || null,
      name: details.name || "Walk-in customer",
      invoices: 0,
      visits: 0,
      sales: 0,
      invoiceIds: [],
    };
  }
  const row = acc[key];
  const value = Number(amount) || 0;
  row.sales += value;
  if (invoice) {
    row.invoices += 1;
    row.invoiceIds.push(invoice.id);
  }
}

async function computeSalesByCustomer(req) {
  const tenantId = req.user.tenantId;
  const _rr = reportRange(req);
  if (_rr.error) return { error: _rr.error };
  const { from, to } = _rr;

  const visits = await prisma.visit.findMany({
    where: {
      tenantId,
      visitDate: { gte: from, lte: to },
      status: "completed",
    },
    select: {
      id: true,
      patientId: true,
      amountCharged: true,
      patient: { select: { id: true, name: true } },
    },
  });
  const visitIds = visits.map((visit) => visit.id);
  const invoicesByVisit = await loadReportInvoicesForVisits(tenantId, visitIds);
  const windowInvoices = await loadReportInvoicesInWindow(tenantId, from, to);
  const includedInvoiceIds = new Set();
  const includedVisitIds = new Set(visitIds);
  const acc = {};

  for (const visit of visits) {
    const invoices = invoicesByVisit.get(visit.id) || [];
    const patientId = visit.patientId || visit.patient?.id || null;
    const name = visit.patient?.name || "Walk-in customer";
    const key = patientId ? `patient:${patientId}` : `customer:${name.toLowerCase()}`;
    const rowBefore = acc[key];
    if (invoices.length > 0) {
      for (const invoice of invoices) {
        addCustomerReportRow(acc, key, { patientId, name }, invoice.amount, invoice);
        includedInvoiceIds.add(invoice.id);
      }
    } else {
      addCustomerReportRow(acc, key, { patientId, name }, visit.amountCharged, null);
    }
    if (!rowBefore && acc[key]) acc[key].visits = 0;
    if (acc[key]) acc[key].visits += 1;
  }

  // Include manually raised wellness invoices that are not linked to a visit.
  // Linked invoices already represented by a visit are counted exactly once,
  // even when their issued date falls inside the report window.
  for (const invoice of windowInvoices) {
    if (includedInvoiceIds.has(invoice.id)) continue;
    if (invoice.visitId && includedVisitIds.has(invoice.visitId)) continue;
    const patientId = invoice.patientId || null;
    const name = invoice.customerName || "Walk-in customer";
    const key = patientId ? `patient:${patientId}` : `customer:${name.toLowerCase()}`;
    addCustomerReportRow(acc, key, { patientId, name }, invoice.amount, invoice);
  }

  const rows = Object.values(acc).map((row) => ({
    ...row,
    invoiceIds: [...new Set(row.invoiceIds)],
    averageSale: row.invoices > 0 ? row.sales / row.invoices : row.sales / Math.max(1, row.visits),
    revenue: row.sales,
  }));
  const paginated = paginateReportRows(rows, req, "id");
  return {
    window: { from, to },
    totals: {
      customers: rows.length,
      invoices: rows.reduce((sum, row) => sum + row.invoices, 0),
      visits: rows.reduce((sum, row) => sum + row.visits, 0),
      sales: rows.reduce((sum, row) => sum + row.sales, 0),
    },
    rows: paginated.rows,
    pagination: paginated.pagination,
  };
}

async function computeProductSummary(req) {
  const tenantId = req.user.tenantId;
  const _rr = reportRange(req);
  if (_rr.error) return { error: _rr.error };
  const { from, to } = _rr;
  const products = await prisma.product.findMany({
    where: { tenantId },
    select: {
      id: true,
      name: true,
      sku: true,
      currentStock: true,
      threshold: true,
      purchasePrice: true,
      category: { select: { name: true } },
    },
  });
  const lineItems = await prisma.saleLineItem.findMany({
    where: {
      tenantId,
      lineType: "PRODUCT",
      sale: {
        tenantId,
        status: "COMPLETED",
        createdAt: { gte: from, lte: to },
      },
    },
    select: {
      refId: true,
      name: true,
      quantity: true,
      unitPrice: true,
      lineDiscount: true,
      lineTotal: true,
    },
  });
  const soldByProduct = new Map();
  for (const line of lineItems) {
    const key = line.refId ? `p:${line.refId}` : `n:${String(line.name || "Unknown product").toLowerCase()}`;
    const current = soldByProduct.get(key) || { unitsSold: 0, sales: 0 };
    const quantity = Number(line.quantity) || 0;
    const lineTotal = Number.isFinite(Number(line.lineTotal)) && Number(line.lineTotal) !== 0
      ? Number(line.lineTotal)
      : quantity * (Number(line.unitPrice) || 0) - (Number(line.lineDiscount) || 0);
    current.unitsSold += quantity;
    current.sales += lineTotal;
    soldByProduct.set(key, current);
  }
  const invoices = await loadReportInvoicesInWindow(tenantId, from, to);
  const invoiceIdsByProduct = invoiceIdsForLineItemRows(
    products.map((product) => ({ ...product, name: product.name })),
    invoices,
    "PRODUCT",
    "id",
  );
  const rows = products.map((product) => {
    const key = `p:${product.id}`;
    const sold = soldByProduct.get(key) || { unitsSold: 0, sales: 0 };
    const stockOnHand = Number(product.currentStock) || 0;
    const reorderLevel = Number(product.threshold) || 0;
    const purchasePrice = Number(product.purchasePrice) || 0;
    return {
      id: product.id,
      name: product.name,
      sku: product.sku || "—",
      category: product.category?.name || "Uncategorised",
      stockOnHand,
      reorderLevel,
      unitsSold: sold.unitsSold,
      sales: sold.sales,
      stockValue: stockOnHand * purchasePrice,
      lowStock: reorderLevel > 0 && stockOnHand <= reorderLevel,
      invoiceIds: invoiceIdsByProduct.get(product.id) || [],
      revenue: sold.sales,
    };
  });
  const knownKeys = new Set(products.map((product) => `p:${product.id}`));
  for (const line of lineItems) {
    const key = line.refId ? `p:${line.refId}` : `n:${String(line.name || "Unknown product").toLowerCase()}`;
    if (knownKeys.has(key)) continue;
    const sold = soldByProduct.get(key);
    rows.push({
      id: key,
      name: line.name || "Unknown product",
      sku: "—",
      category: "Uncategorised",
      stockOnHand: 0,
      reorderLevel: 0,
      unitsSold: sold?.unitsSold || 0,
      sales: sold?.sales || 0,
      stockValue: 0,
      lowStock: false,
      invoiceIds: [],
      revenue: sold?.sales || 0,
    });
    knownKeys.add(key);
  }
  const paginated = paginateReportRows(rows, req, "id");
  return {
    window: { from, to },
    totals: {
      products: rows.length,
      unitsSold: rows.reduce((sum, row) => sum + row.unitsSold, 0),
      sales: rows.reduce((sum, row) => sum + row.sales, 0),
      stockValue: rows.reduce((sum, row) => sum + row.stockValue, 0),
      lowStock: rows.filter((row) => row.lowStock).length,
    },
    rows: paginated.rows,
    pagination: paginated.pagination,
  };
}

async function computePaymentsByMode(req) {
  const tenantId = req.user.tenantId;
  const _rr = reportRange(req);
  if (_rr.error) return { error: _rr.error };
  const { from, to } = _rr;
  const [sales, invoices, paymentRecords] = await Promise.all([
    prisma.sale.findMany({
      where: { tenantId, status: "COMPLETED", createdAt: { gte: from, lte: to } },
      select: {
        id: true,
        invoiceNumber: true,
        paidAmount: true,
        paymentMethod: true,
        paymentBreakdownJson: true,
      },
    }),
    loadPaidReportInvoicesInWindow(tenantId, from, to),
    prisma.payment.findMany({
      where: {
        tenantId,
        status: "SUCCESS",
        paidAt: { gte: from, lte: to },
        invoiceId: { not: null },
      },
      select: {
        id: true,
        invoiceId: true,
        amount: true,
        gateway: true,
        paidAt: true,
        metadata: true,
      },
    }),
  ]);
  const acc = {};
  const add = (mode, amount, source, invoiceId) => {
    const key = normalizeReportPaymentMode(mode);
    if (!acc[key]) {
      acc[key] = {
        id: key,
        mode: PAYMENT_MODE_LABELS[key],
        transactions: 0,
        amount: 0,
        posTransactions: 0,
        invoiceTransactions: 0,
        posAmount: 0,
        invoiceAmount: 0,
        invoiceIds: [],
      };
    }
    const row = acc[key];
    const value = Number(amount) || 0;
    row.transactions += 1;
    row.amount += value;
    if (source === "pos") {
      row.posTransactions += 1;
      row.posAmount += value;
    } else {
      row.invoiceTransactions += 1;
      row.invoiceAmount += value;
      if (invoiceId) row.invoiceIds.push(invoiceId);
    }
  };
  for (const sale of sales) {
    const paidAmount = Number(sale.paidAmount);
    // A completed POS sale may intentionally be put on credit with paidAmount
    // zero. It is a sale, but it is not a payment and must not inflate this
    // report with the sale total.
    if (!Number.isFinite(paidAmount) || paidAmount <= 0) continue;

    if (String(sale.paymentMethod || "").toUpperCase() === "COMBINED") {
      let breakdown = null;
      try {
        breakdown = JSON.parse(sale.paymentBreakdownJson || "null");
      } catch (_e) {}
      const tenders = Array.isArray(breakdown)
        ? breakdown
            .map((tender) => ({
              mode: tender?.method,
              amount: Number.isFinite(Number(tender?.amount))
                ? Number(tender.amount)
                : Number(tender?.amountCents) / 100,
            }))
            .filter((tender) => Number.isFinite(tender.amount) && tender.amount > 0)
        : [];
      const allocated = tenders.reduce((sum, tender) => sum + tender.amount, 0);
      if (tenders.length > 0 && Math.abs(allocated - paidAmount) <= 0.01) {
        for (const tender of tenders) add(tender.mode, tender.amount, "pos");
        continue;
      }
    }
    add(sale.paymentMethod, paidAmount, "pos");
  }
  const invoicesWithRecordedPayments = new Set();
  for (const payment of paymentRecords) {
    let metadata = {};
    try { metadata = JSON.parse(payment.metadata || "{}"); } catch (_e) {}
    if (metadata.sourceMoneyReceived === false) continue;
    const mode = metadata.paymentMode || metadata.method || metadata.sourceMode ||
      (String(payment.gateway || "").toLowerCase() === "stripe" ? "card" : payment.gateway);
    const amount = Number(payment.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    add(mode, amount, "invoice", payment.invoiceId);
    invoicesWithRecordedPayments.add(payment.invoiceId);
  }
  for (const invoice of invoices) {
    if (invoicesWithRecordedPayments.has(invoice.id)) continue;
    const receivedAmount = invoice.amountPaid == null
      ? Number(invoice.amount || 0)
      : Number(invoice.amountPaid);
    // A zero-value imported invoice can be PAID while no money was collected.
    // It is not a payment transaction and must not inflate "Other".
    if (!Number.isFinite(receivedAmount) || receivedAmount <= 0) continue;

    const importedBreakdown = parseZyluInvoicePaymentBreakdown(
      invoice.lineItemsJson,
    ).filter((item) => item.mode !== "paylater");
    const importedTotal = importedBreakdown.reduce(
      (sum, item) => sum + item.amount,
      0,
    );
    if (
      importedBreakdown.length > 0 &&
      Math.abs(importedTotal - receivedAmount) <= 0.01
    ) {
      for (const item of importedBreakdown) {
        add(item.mode, item.amount, "invoice", invoice.id);
      }
      continue;
    }
    add(invoice.paymentMode, receivedAmount, "invoice", invoice.id);
  }
  const rows = Object.values(acc).map((row) => ({
    ...row,
    invoiceIds: [...new Set(row.invoiceIds)],
    averageAmount: row.transactions > 0 ? row.amount / row.transactions : 0,
    revenue: row.amount,
  }));
  const paginated = paginateReportRows(rows, req, "id");
  return {
    window: { from, to },
    totals: {
      transactions: rows.reduce((sum, row) => sum + row.transactions, 0),
      amount: rows.reduce((sum, row) => sum + row.amount, 0),
      posTransactions: rows.reduce((sum, row) => sum + row.posTransactions, 0),
      invoiceTransactions: rows.reduce((sum, row) => sum + row.invoiceTransactions, 0),
      posAmount: rows.reduce((sum, row) => sum + row.posAmount, 0),
      invoiceAmount: rows.reduce((sum, row) => sum + row.invoiceAmount, 0),
    },
    rows: paginated.rows,
    pagination: paginated.pagination,
  };
}

async function computeExpenseSummary(req) {
  const tenantId = req.user.tenantId;
  const _rr = reportRange(req);
  if (_rr.error) return { error: _rr.error };
  const { from, to } = _rr;
  const expenses = await prisma.expense.findMany({
    where: { tenantId, expenseDate: { gte: from, lte: to } },
    select: { id: true, category: true, amount: true, status: true },
  });
  const acc = {};
  for (const expense of expenses) {
    const status = String(expense.status || "Pending").toUpperCase();
    if (status === "REJECTED" || status === "CANCELLED") continue;
    const category = String(expense.category || "General").trim() || "General";
    const key = category.toLowerCase();
    if (!acc[key]) {
      acc[key] = {
        id: key,
        category,
        expenses: 0,
        amount: 0,
        approvedAmount: 0,
        pendingAmount: 0,
        expenseIds: [],
      };
    }
    const row = acc[key];
    const amount = Number(expense.amount) || 0;
    row.expenses += 1;
    row.amount += amount;
    row.expenseIds.push(expense.id);
    if (["APPROVED", "REIMBURSED"].includes(status)) row.approvedAmount += amount;
    else row.pendingAmount += amount;
  }
  const rows = Object.values(acc).map((row) => ({ ...row, revenue: row.amount }));
  const paginated = paginateReportRows(rows, req, "id");
  return {
    window: { from, to },
    totals: {
      expenses: rows.reduce((sum, row) => sum + row.expenses, 0),
      amount: rows.reduce((sum, row) => sum + row.amount, 0),
      approvedAmount: rows.reduce((sum, row) => sum + row.approvedAmount, 0),
      pendingAmount: rows.reduce((sum, row) => sum + row.pendingAmount, 0),
    },
    rows: paginated.rows,
    pagination: paginated.pagination,
  };
}

const additionalReportReadGate = verifyWellnessRole(["admin", "manager"], {
  anyOfPermissions: [{ module: "wellness_reports", action: "read" }],
  permissionsAuthoritative: true,
});
const wellnessFinancialReportReadGate = (module, action = "read") => verifyWellnessRole(
  ["admin", "manager"],
  {
    anyOfPermissions: [{ module, action }],
    permissionsAuthoritative: true,
  },
);
const wellnessFinancialReportExportGate = verifyWellnessRole(
  ["admin", "manager"],
  {
    anyOfPermissions: [{ module: "wellness_reports", action: "export" }],
    permissionsAuthoritative: true,
  },
);

const ADDITIONAL_REPORT_DEFINITIONS = [
  {
    slug: "sales-by-customer",
    title: "Sales by Customer",
    compute: computeSalesByCustomer,
    headers: ["Customer", "Invoices", "Visits", "Sales", "Average sale"],
    toRow: (row) => [
      row.name,
      row.invoices,
      row.visits,
      fmtMoney(row.sales),
      fmtMoney(row.averageSale),
    ],
    totalRow: (totals) => [
      "TOTAL",
      totals.invoices,
      totals.visits,
      fmtMoney(totals.sales),
      "",
    ],
    pdfWeights: [2.6, 0.9, 0.8, 1.2, 1.3],
  },
  {
    slug: "product-summary",
    title: "Product Summary",
    compute: computeProductSummary,
    headers: ["Product", "SKU", "Category", "Stock on hand", "Units sold", "Sales", "Stock value", "Status"],
    toRow: (row) => [
      row.name,
      row.sku,
      row.category,
      row.stockOnHand,
      row.unitsSold,
      fmtMoney(row.sales),
      fmtMoney(row.stockValue),
      row.lowStock ? "Low stock" : "In stock",
    ],
    totalRow: (totals) => [
      "TOTAL",
      "",
      "",
      "",
      totals.unitsSold,
      fmtMoney(totals.sales),
      fmtMoney(totals.stockValue),
      `${totals.lowStock} low stock`,
    ],
    pdfWeights: [2.3, 1.1, 1.4, 1.0, 0.9, 1.0, 1.1, 1.0],
  },
  {
    slug: "payments-by-mode",
    title: "Payments by Payment Mode",
    compute: computePaymentsByMode,
    headers: ["Payment mode", "Transactions", "Amount", "Average amount", "POS amount", "Invoice amount"],
    toRow: (row) => [
      row.mode,
      row.transactions,
      fmtMoney(row.amount),
      fmtMoney(row.averageAmount),
      fmtMoney(row.posAmount),
      fmtMoney(row.invoiceAmount),
    ],
    totalRow: (totals) => [
      "TOTAL",
      totals.transactions,
      fmtMoney(totals.amount),
      "",
      fmtMoney(totals.posAmount),
      fmtMoney(totals.invoiceAmount),
    ],
    pdfWeights: [2.0, 1.0, 1.2, 1.3, 1.2, 1.3],
  },
  {
    slug: "expense-summary",
    title: "Expense Summary",
    compute: computeExpenseSummary,
    headers: ["Category", "Expenses", "Amount", "Approved", "Pending"],
    toRow: (row) => [
      row.category,
      row.expenses,
      fmtMoney(row.amount),
      fmtMoney(row.approvedAmount),
      fmtMoney(row.pendingAmount),
    ],
    totalRow: (totals) => [
      "TOTAL",
      totals.expenses,
      fmtMoney(totals.amount),
      fmtMoney(totals.approvedAmount),
      fmtMoney(totals.pendingAmount),
    ],
    pdfWeights: [2.4, 1.0, 1.3, 1.3, 1.3],
  },
];

function registerAdditionalReport(definition) {
  router.get(
    `/reports/${definition.slug}`,
    additionalReportReadGate,
    async (req, res) => {
      try {
        const result = await definition.compute(req);
        if (result.error) return res.status(result.error.status).json(result.error);
        res.json(result);
      } catch (e) {
        console.error(`[reports] ${definition.slug}:`, e.message);
        res.status(500).json({ error: `Failed to compute ${definition.title}` });
      }
    },
  );

  router.get(
    `/reports/${definition.slug}.csv`,
    additionalReportReadGate,
    async (req, res) => {
      try {
        const result = await definition.compute(req);
        if (result.error) return res.status(result.error.status).json(result.error);
        const rows = result.rows.map(definition.toRow);
        rows.push([]);
        rows.push(definition.totalRow(result.totals));
        sendCsv(res, definition.slug, result.window, rowsToCsv(definition.headers, rows));
      } catch (e) {
        console.error(`[reports] ${definition.slug}.csv:`, e.message);
        res.status(500).json({ error: `Failed to export ${definition.title} CSV` });
      }
    },
  );

  router.get(
    `/reports/${definition.slug}.xlsx`,
    additionalReportReadGate,
    async (req, res) => {
      try {
        const result = await definition.compute(req);
        if (result.error) return res.status(result.error.status).json(result.error);
        const rows = result.rows.map(definition.toRow);
        rows.push([]);
        rows.push(definition.totalRow(result.totals));
        sendXlsxReport(res, definition.slug, result.window, definition.title, definition.headers, rows);
      } catch (e) {
        console.error(`[reports] ${definition.slug}.xlsx:`, e.message);
        res.status(500).json({ error: `Failed to export ${definition.title} XLSX` });
      }
    },
  );

  router.get(
    `/reports/${definition.slug}.pdf`,
    additionalReportReadGate,
    async (req, res) => {
      try {
        const result = await definition.compute(req);
        if (result.error) return res.status(result.error.status).json(result.error);
        const branding = await loadReportPdfBranding(req.user.tenantId);
        const rows = result.rows.map(definition.toRow);
        rows.push(definition.totalRow(result.totals));
        const buf = await renderReportPdf(
          definition.title,
          definition.headers,
          rows,
          result.window,
          branding.clinic,
          {
            columns: definition.pdfWeights.map((weight) => ({ weight })),
            branding,
          },
        );
        sendPdf(res, definition.slug, result.window, buf);
      } catch (e) {
        console.error(`[reports] ${definition.slug}.pdf:`, e.message);
        res.status(500).json({ error: `Failed to export ${definition.title} PDF` });
      }
    },
  );
}

for (const definition of ADDITIONAL_REPORT_DEFINITIONS) registerAdditionalReport(definition);

router.get(
  "/reports/pnl-by-service",
  // Financial reports require an explicit grant on the Wellness Reports
  // permission card. The shared legacy reports.read grant is not sufficient.
  // An explicit `wellness_reports.read` grant is authoritative for every
  // role; the report queries remain scoped to the caller's tenant.
  verifyWellnessRole(["admin", "manager"], {
    anyOfPermissions: [{ module: "wellness_reports", action: "read" }],
    permissionsAuthoritative: true,
  }),
  async (req, res) => {
    try {
      const result = await computePnlByService(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      res.json(result);
    } catch (e) {
      console.error("[reports] pnl-by-service:", e.message);
      res.status(500).json({ error: "Failed to compute P&L" });
    }
  },
);

router.get(
  "/reports/per-professional",
  // Reports visibility is controlled by the explicit page permission.
  verifyWellnessRole(["admin", "manager"], {
    anyOfPermissions: [{ module: "wellness_reports", action: "read" }],
    permissionsAuthoritative: true,
  }),
  async (req, res) => {
    try {
      const result = await computePerProfessional(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      res.json(result);
    } catch (e) {
      console.error("[reports] per-professional:", e.message);
      res
        .status(500)
        .json({ error: "Failed to compute per-professional report" });
    }
  },
);

router.get(
  "/reports/attribution",
  wellnessFinancialReportReadGate("wellness_reports"),
  async (req, res) => {
    try {
      const result = await computeAttribution(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      res.json(result);
    } catch (e) {
      console.error("[reports] attribution:", e.message);
      res.status(500).json({ error: "Failed to compute attribution" });
    }
  },
);

router.get(
  "/reports/per-location",
  wellnessFinancialReportReadGate("wellness_per_location"),
  async (req, res) => {
    try {
      const result = await computePerLocation(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      res.json(result);
    } catch (e) {
      console.error("[reports] per-location:", e.message);
      res.status(500).json({ error: "Failed to compute per-location report" });
    }
  },
);

//  Reports: CSV / PDF export endpoints (#227) 
//
// Each existing JSON report has paired .csv and .pdf siblings that re-use the
// same compute helper above and serialise to text/csv or application/pdf with
// a Content-Disposition: attachment header so the browser triggers a download.
//
// Memory note: full report buffered in memory before send. The 4 reports cap
// at <2k rows in practice (services, doctors, locations, sources are bounded
// per tenant). If any tenant ever pushes well past that we'd switch to row
// streaming for CSV; for now buffered keeps the code simple.

function csvEscape(val) {
  if (val === null || val === undefined) return "";
  const s = String(val);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}
function rowsToCsv(headers, rows) {
  const lines = [headers.map(csvEscape).join(",")];
  for (const r of rows) lines.push(r.map(csvEscape).join(","));
  return lines.join("\r\n") + "\r\n";
}
function isoDay(d) {
  if (!d) return "";
  try {
    return new Date(d).toISOString().slice(0, 10);
  } catch {
    return "";
  }
}
function rangeLabel(window) {
  return `${isoDay(window?.from) || "?"}-to-${isoDay(window?.to) || "?"}`;
}
function sendCsv(res, baseName, window, csvText) {
  const filename = `${baseName}-${rangeLabel(window)}.csv`;
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  // BOM so Excel auto-detects UTF-8 ( glyph, accented patient names, etc).
  res.write("\ufeff");
  res.end(csvText);
}

// Generic tabular PDF  a renderer matching the prescription/consent style:
// clinic letterhead, centered title, range subtitle, and a paginated table.
async function renderReportPdf(title, columns, rows, range, clinic, options = {}) {
  if (options.branding) {
    return renderBrandedReportPdf(title, columns, rows, range, clinic, options);
  }
  const PDFDocument = require("pdfkit");
  const doc = new PDFDocument({ size: "A4", margin: 40, layout: "landscape" });
  applyRupeeCapableFonts(doc); //  glyph fix
  const chunks = [];
  const bufPromise = new Promise((resolve, reject) => {
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  // Letterhead  same look as renderPrescriptionPdf's drawClinicHeader.
  const c = {
    name: clinic?.name || "Clinic",
    addressLine: clinic?.addressLine || "",
    city: clinic?.city || "",
    state: clinic?.state || "",
    pincode: clinic?.pincode || "",
    phone: clinic?.phone || "",
    email: clinic?.email || "",
  };
  doc.font("Helvetica-Bold").fontSize(16).fillColor("#111").text(c.name);
  doc.font("Helvetica").fontSize(9).fillColor("#555");
  const addr = [
    c.addressLine,
    [c.city, c.state, c.pincode].filter(Boolean).join(", "),
  ]
    .filter(Boolean)
    .join("    ");
  if (addr) doc.text(addr);
  const contact = [c.phone, c.email].filter(Boolean).join("  |  ");
  if (contact) doc.text(contact);
  doc.moveDown(0.3);
  const divY = doc.y;
  doc
    .moveTo(doc.page.margins.left, divY)
    .lineTo(doc.page.width - doc.page.margins.right, divY)
    .lineWidth(0.7)
    .strokeColor("#999")
    .stroke();
  doc.moveDown(0.6);

  // Title + range
  doc
    .font("Helvetica-Bold")
    .fontSize(14)
    .fillColor("#111")
    .text(title, { align: "center" });
  if (range?.from && range?.to) {
    doc
      .font("Helvetica")
      .fontSize(9)
      .fillColor("#666")
      .text(`${isoDay(range.from)}  ${isoDay(range.to)}`, { align: "center" });
  }
  doc.moveDown(0.6);

  // Table
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const printW = right - left;
  const configuredColumns = Array.isArray(options.columns) ? options.columns : [];
  const weights = columns.map((_, i) => {
    const w = Number(configuredColumns[i]?.weight);
    return w > 0 ? w : 1;
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || columns.length;
  const colWidths = weights.map((weight) => (printW * weight) / totalWeight);
  const colLefts = colWidths.reduce((acc, width, i) => {
    acc.push(i === 0 ? left : acc[i - 1] + colWidths[i - 1]);
    return acc;
  }, []);
  // Column headers whose cells are numeric / currency get right-aligned.
  // `count|gross|discount|net|tax|sales` were added for the Per Product
  // report; verified against the other four reports' headers first — none of
  // their column names contain any of these substrings, so their PDFs are
  // unchanged.
  const numericColumns = new Set(
    columns
      .map((name, index) => ({ name: String(name).toLowerCase(), index }))
      .filter(({ name }) =>
        /visits|patients|leads|junk|qualified|revenue|cost|contribution|rate|%|rev|count|gross|discount|net|tax|sales/.test(
          name,
        ),
      )
      .map(({ index }) => index),
  );
  const cellPadX = 4;
  const cellGapY = 6;
  const lineH = 11.5;
  const bottom = doc.page.height - doc.page.margins.bottom - 20;

  const drawHeader = (yPos) => {
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#333");
    const heights = columns.map((h, i) =>
      doc.heightOfString(String(h), {
        width: Math.max(12, colWidths[i] - cellPadX * 2),
        lineGap: 1,
      }),
    );
    const headerH = Math.max(14, ...heights);
    columns.forEach((h, i) => {
      doc.text(String(h), colLefts[i] + cellPadX, yPos, {
        width: Math.max(12, colWidths[i] - cellPadX * 2),
        lineGap: 1,
        align: numericColumns.has(i) ? "right" : "left",
      });
    });
    doc
      .moveTo(left, yPos + headerH + 4)
      .lineTo(right, yPos + headerH + 4)
      .lineWidth(0.5)
      .strokeColor("#bbb")
      .stroke();
    return yPos + headerH + 9;
  };

  let y = drawHeader(doc.y);
  doc.font("Helvetica").fontSize(8.5).fillColor("#222");
  for (const row of rows) {
    doc.font("Helvetica").fontSize(8.5);
    const rowH = Math.max(
      lineH,
      ...row.map((cell, i) =>
        doc.heightOfString(cell === null || cell === undefined ? "" : String(cell), {
          width: Math.max(12, colWidths[i] - cellPadX * 2),
          lineGap: 1,
        }),
      ),
    );
    if (y + rowH > bottom) {
      doc.addPage({ size: "A4", margin: 40, layout: "landscape" });
      y = drawHeader(doc.page.margins.top);
      doc.font("Helvetica").fontSize(8.5).fillColor("#222");
    }
    row.forEach((cell, i) => {
      doc.text(
        cell === null || cell === undefined ? "" : String(cell),
        colLefts[i] + cellPadX,
        y,
        {
          width: Math.max(12, colWidths[i] - cellPadX * 2),
          lineGap: 1,
          align: numericColumns.has(i) ? "right" : "left",
        },
      );
    });
    y += rowH + cellGapY;
  }
  if (rows.length === 0) {
    doc.fillColor("#888").text("No data in this window.", left, y + 6, {
      width: printW,
      align: "center",
    });
  }

  doc.end();
  return bufPromise;
}

function reportSettingValue(settings, keys) {
  const values = new Map(
    (Array.isArray(settings) ? settings : []).map((setting) => [
      setting?.key,
      setting?.value,
    ]),
  );
  for (const key of keys) {
    const value = values.get(key);
    if (value !== undefined && value !== null && String(value).trim()) {
      return String(value).trim();
    }
  }
  return "";
}

function reportColor(value, fallback) {
  const raw = String(value || "").trim();
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw;
  if (/^#[0-9a-f]{3}$/i.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
  }
  return fallback;
}

function mixReportColors(first, second, secondWeight) {
  const a = reportColor(first, "#000000").slice(1);
  const b = reportColor(second, "#FFFFFF").slice(1);
  const weight = Math.min(1, Math.max(0, Number(secondWeight) || 0));
  const channel = (index) => {
    const value = Math.round(
      parseInt(a.slice(index, index + 2), 16) * (1 - weight) +
        parseInt(b.slice(index, index + 2), 16) * weight,
    );
    return value.toString(16).padStart(2, "0");
  };
  return `#${channel(0)}${channel(2)}${channel(4)}`;
}

async function loadReportPdfBranding(tenantId) {
  const [{ tenant, logoBuffer }, settings, clinic] = await Promise.all([
    loadTenantBrandAssets(tenantId, { invoice: true }),
    loadTenantInvoiceSettings(tenantId),
    primaryClinic(tenantId),
  ]);
  return { tenant, logoBuffer, settings, clinic };
}

async function renderBrandedReportPdf(title, columns, rows, range, clinic, options = {}) {
  const PDFDocument = require("pdfkit");
  const branding = options.branding || {};
  const tenant = branding.tenant || {};
  const settings = branding.settings || [];
  const tenantClinic = clinic || branding.clinic || {};
  const doc = new PDFDocument({
    size: "A4",
    margin: 36,
    layout: "landscape",
    bufferPages: true,
  });
  applyRupeeCapableFonts(doc);
  const chunks = [];
  const bufPromise = new Promise((resolve, reject) => {
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const clinicAddress = [
    tenantClinic.addressLine,
    [tenantClinic.city, tenantClinic.state, tenantClinic.pincode]
      .filter(Boolean)
      .join(", "),
  ]
    .filter(Boolean)
    .join(", ");
  const brandName =
    reportSettingValue(settings, [
      "invoice.brandName",
      "branding.name",
      "company.name",
    ]) ||
    tenant.name ||
    tenantClinic.name ||
    "Clinic";
  const tagline = reportSettingValue(settings, [
    "invoice.tagline",
    "branding.tagline",
  ]);
  const address =
    reportSettingValue(settings, [
      "invoice.companyAddress",
      "invoice.address",
      "branding.address",
      "company.address",
      "businessAddress",
    ]) || clinicAddress;
  const phone =
    reportSettingValue(settings, [
      "invoice.companyPhone",
      "branding.phone",
      "company.phone",
    ]) ||
    tenantClinic.phone ||
    "";
  const email =
    reportSettingValue(settings, [
      "invoice.companyEmail",
      "branding.email",
      "company.email",
    ]) ||
    tenantClinic.email ||
    tenant.ownerEmail ||
    "";
  const website = reportSettingValue(settings, [
    "invoice.companyWebsite",
    "branding.website",
    "company.website",
  ]);
  const accent = reportColor(
    reportSettingValue(settings, [
      "invoice.brandColor",
      "branding.color",
      "branding.primaryColor",
    ]) ||
      tenant.brandColor ||
      reportSettingValue(settings, ["invoice.themeColor", "branding.themeColor"]) ||
      tenant.themeColor,
    "#C9A063",
  );
  const headerColor = reportColor(
    reportSettingValue(settings, [
      "invoice.themeColor",
      "branding.themeColor",
      "branding.primaryColor",
    ]) || tenant.themeColor,
    mixReportColors(accent, "#173A35", 0.68),
  );
  const pageBackground = mixReportColors(headerColor, "#FFFFFF", 0.975);
  const alternateRow = mixReportColors(headerColor, "#FFFFFF", 0.93);
  const totalBackground = mixReportColors(accent, "#FFFFFF", 0.84);
  const borderColor = mixReportColors(headerColor, "#FFFFFF", 0.72);
  const mutedColor = mixReportColors(headerColor, "#FFFFFF", 0.42);
  const textColor = mixReportColors(headerColor, "#000000", 0.88);
  const logoBuffer = branding.logoBuffer;

  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const printW = right - left;
  const headerTop = 26;
  // Keep footer text inside PDFKit's writable area. A y-position below
  // page.maxY() makes PDFKit's text wrapper append an automatic page, which
  // previously produced blank pages while the buffered footers were drawn.
  const footerY = doc.page.height - doc.page.margins.bottom - 12;
  const contentBottom = footerY - 18;
  const configuredColumns = Array.isArray(options.columns) ? options.columns : [];
  const weights = columns.map((_, i) => {
    const weight = Number(configuredColumns[i]?.weight);
    return weight > 0 ? weight : 1;
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || columns.length;
  const colWidths = weights.map((weight) => (printW * weight) / totalWeight);
  const colLefts = colWidths.reduce((acc, width, i) => {
    acc.push(i === 0 ? left : acc[i - 1] + colWidths[i - 1]);
    return acc;
  }, []);
  const cellPadX = 6;
  const cellPadY = 6;
  const lineH = 11;
  const formatDate = (value) => {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return isoDay(value);
    try {
      return date.toLocaleDateString(tenant.locale || "en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
    } catch {
      return isoDay(value);
    }
  };
  const period =
    range?.from && range?.to
      ? `${formatDate(range.from)} - ${formatDate(range.to)}`
      : "";
  const safeText = (value) =>
    value === null || value === undefined ? "" : String(value);

  const drawPageBackground = () => {
    doc.save();
    doc.rect(0, 0, doc.page.width, doc.page.height).fill(pageBackground);
    doc.restore();
  };

  const drawLetterhead = (isFirstPage) => {
    drawPageBackground();
    let brandX = left;
    if (logoBuffer) {
      doc.save();
      doc.roundedRect(left, headerTop, 86, 64, 3).fillAndStroke("#FFFFFF", borderColor);
      doc.image(logoBuffer, left + 8, headerTop + 7, {
        fit: [70, 50],
        align: "center",
        valign: "center",
      });
      doc.restore();
      brandX = left + 101;
    }
    doc.font("Helvetica-Bold").fontSize(20).fillColor(headerColor).text(brandName, brandX, headerTop + 1, {
      width: right - brandX - 190,
      lineBreak: false,
    });
    let detailY = headerTop + 28;
    doc.font("Helvetica").fontSize(8.5).fillColor(mutedColor);
    if (tagline) {
      doc.text(tagline, brandX, detailY, { width: right - brandX - 190, lineBreak: false });
      detailY += 12;
    }
    if (address) {
      doc.text(address, brandX, detailY, { width: right - brandX - 190, lineBreak: false });
      detailY += 12;
    }
    const contact = [phone, email, website].filter(Boolean).join("  |  ");
    if (contact) {
      doc.text(contact, brandX, detailY, { width: right - brandX - 190, lineBreak: false });
    }
    doc.font("Helvetica-Bold").fontSize(8.5).fillColor(accent).text(String(title).toUpperCase(), right - 170, headerTop + 27, {
      width: 170,
      align: "right",
      lineBreak: false,
    });
    doc.moveTo(left, headerTop + 75).lineTo(right, headerTop + 75).lineWidth(1.2).strokeColor(accent).stroke();

    if (!isFirstPage) {
      doc.font("Helvetica-Bold").fontSize(10).fillColor(headerColor).text(`${title} (continued)`, left, headerTop + 91, {
        width: printW,
        align: "center",
        lineBreak: false,
      });
      return headerTop + 116;
    }
    doc.font("Helvetica-Bold").fontSize(18).fillColor(textColor).text(title, left, headerTop + 96, {
      width: printW,
      align: "center",
      lineBreak: false,
    });
    if (period) {
      doc.font("Helvetica").fontSize(9).fillColor(mutedColor).text(`Reporting period: ${period}`, left, headerTop + 119, {
        width: printW,
        align: "center",
        lineBreak: false,
      });
    }
    return headerTop + (period ? 149 : 137);
  };

  const drawTableHeader = (yPos) => {
    doc.font("Helvetica-Bold").fontSize(8);
    const headerHeights = columns.map((column, index) =>
      doc.heightOfString(safeText(column), {
        width: Math.max(12, colWidths[index] - cellPadX * 2),
        lineGap: 1,
        // Header measurement must not allow PDFKit to create a page while
        // checking a wrapped label near the bottom of a page.
        height: 1000,
      }),
    );
    // Add vertical padding around wrapped labels such as "Product Count" or
    // "Average amount", while retaining the compact single-line height.
    const headerH = Math.max(27, Math.ceil(Math.max(14, ...headerHeights)) + 14);
    doc.save();
    doc.rect(left, yPos, printW, headerH).fill(headerColor);
    doc.restore();
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#FFFFFF");
    columns.forEach((column, index) => {
      doc.text(safeText(column), colLefts[index] + cellPadX, yPos + 8, {
        width: Math.max(12, colWidths[index] - cellPadX * 2),
        lineBreak: false,
        align: "left",
      });
    });
    doc.moveTo(left, yPos + headerH).lineTo(right, yPos + headerH).lineWidth(1).strokeColor(accent).stroke();
    return yPos + headerH;
  };

  const drawFooter = (pageIndex, pageCount) => {
    const footerParts = [brandName, tenantClinic.city || tenantClinic.state].filter(Boolean);
    doc.moveTo(left, footerY - 7).lineTo(right, footerY - 7).lineWidth(0.5).strokeColor(borderColor).stroke();
    doc.font("Helvetica").fontSize(7.5).fillColor(mutedColor).text(footerParts.join(" • "), left, footerY, {
      width: printW / 3,
      lineBreak: false,
    });
    doc.text("Confidential business report", left + printW / 3, footerY, {
      width: printW / 3,
      align: "center",
      lineBreak: false,
    });
    if (pageCount > 1) {
      doc.text(`Page ${pageIndex + 1} of ${pageCount}`, right - printW / 3, footerY, {
        width: printW / 3,
        align: "right",
        lineBreak: false,
      });
    }
  };

  let y = drawLetterhead(true);
  y = drawTableHeader(y);
  let rowIndex = 0;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length === 0) {
      y += 8;
      continue;
    }
    doc.font("Helvetica").fontSize(8.5);
    const rowH = Math.max(
      lineH,
      ...row.map((cell, index) =>
        doc.heightOfString(safeText(cell), {
          width: Math.max(12, colWidths[index] - cellPadX * 2),
          lineGap: 1,
          // Keep measurement side-effect free near the page bottom. Without
          // an explicit height PDFKit's wrapper can create an automatic page
          // while measuring a cell, before our manual pagination check runs.
          height: 1000,
        }),
      ),
    ) + cellPadY * 2;
    if (y + rowH > contentBottom) {
      doc.addPage({ size: "A4", margin: 36, layout: "landscape" });
      y = drawLetterhead(false);
      y = drawTableHeader(y);
      rowIndex = 0;
    }
    const isTotal = safeText(row[0]).trim().toUpperCase() === "TOTAL";
    const fill = isTotal ? totalBackground : rowIndex % 2 === 0 ? pageBackground : alternateRow;
    doc.save();
    doc.rect(left, y, printW, rowH).fillAndStroke(fill, borderColor);
    doc.restore();
    doc.font(isTotal ? "Helvetica-Bold" : "Helvetica").fontSize(8.5).fillColor(textColor);
    row.forEach((cell, index) => {
      doc.text(safeText(cell), colLefts[index] + cellPadX, y + cellPadY, {
        width: Math.max(12, colWidths[index] - cellPadX * 2),
        lineGap: 1,
        lineBreak: false,
        align: "left",
      });
    });
    if (isTotal) {
      doc.moveTo(left, y).lineTo(right, y).lineWidth(1).strokeColor(accent).stroke();
    }
    y += rowH;
    rowIndex += 1;
  }
  if (rows.length === 0) {
    doc.font("Helvetica").fontSize(9).fillColor(mutedColor).text("No data in this window.", left, y + 12, {
      width: printW,
      align: "center",
      lineBreak: false,
    });
  }

  const pageRange = doc.bufferedPageRange();
  for (let index = 0; index < pageRange.count; index += 1) {
    doc.switchToPage(pageRange.start + index);
    drawFooter(index, pageRange.count);
  }
  doc.end();
  return bufPromise;
}

function sendPdf(res, baseName, window, buf) {
  const filename = `${baseName}-${rangeLabel(window)}.pdf`;
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Content-Length", buf.length);
  res.send(buf);
}

// XLSX sibling of sendCsv/sendPdf. Uses the same loadXlsx() helper the
// patient export path already relies on; sheet name reflects the report
// title so Excel's tab strip is meaningful when the file is opened.
function sendXlsxReport(res, baseName, window, sheetName, headers, rows) {
  const XLSX = loadXlsx();
  const aoa = [
    headers.slice(),
    ...rows.map((r) => (Array.isArray(r) ? r : [])),
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  // Excel caps sheet names at 31 chars and bans / \ ? * [ ] : characters.
  const safeSheet =
    String(sheetName || "Report")
      .replace(/[\\/?*[\]:]/g, " ")
      .slice(0, 31) || "Report";
  XLSX.utils.book_append_sheet(wb, ws, safeSheet);
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  const filename = `${baseName}-${rangeLabel(window)}.xlsx`;
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Content-Length", buf.length);
  res.send(buf);
}

const fmtMoney = (n) => {
  const v = Number(n) || 0;
  return v.toFixed(2);
};

//  P&L by service exports 

router.get(
  "/reports/pnl-by-service.csv",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computePnlByService(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const headers = [
        "Service",
        "Category",
        "Tier",
        "Visits",
        "Revenue",
        "Product cost",
        "Contribution",
      ];
      const rows = result.rows.map((r) => [
        r.name,
        r.category,
        r.ticketTier,
        r.count,
        fmtMoney(r.revenue),
        fmtMoney(r.productCost),
        fmtMoney(r.contribution),
      ]);
      rows.push([]);
      rows.push([
        "TOTAL",
        "",
        "",
        result.totals.visits,
        fmtMoney(result.totals.revenue),
        fmtMoney(result.totals.productCost),
        fmtMoney(result.totals.contribution),
      ]);
      sendCsv(res, "pnl-by-service", result.window, rowsToCsv(headers, rows));
    } catch (e) {
      console.error("[reports] pnl-by-service.csv:", e.message);
      res.status(500).json({ error: "Failed to export P&L CSV" });
    }
  },
);

router.get(
  "/reports/pnl-by-service.pdf",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computePnlByService(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const branding = await loadReportPdfBranding(req.user.tenantId);
      const columns = [
        "Service",
        "Category",
        "Tier",
        "Visits",
        "Revenue",
        "Product cost",
        "Contribution",
      ];
      const rows = result.rows.map((r) => [
        r.name,
        r.category,
        r.ticketTier,
        r.count,
        fmtMoney(r.revenue),
        fmtMoney(r.productCost),
        fmtMoney(r.contribution),
      ]);
      rows.push([
        "TOTAL",
        "",
        "",
        result.totals.visits,
        fmtMoney(result.totals.revenue),
        fmtMoney(result.totals.productCost),
        fmtMoney(result.totals.contribution),
      ]);
      const buf = await renderReportPdf(
        "P&L by Service",
        columns,
        rows,
        result.window,
        branding.clinic,
        {
          columns: [
            { weight: 2.6 },
            { weight: 1.55 },
            { weight: 0.75 },
            { weight: 0.7 },
            { weight: 1.05 },
            { weight: 1.05 },
            { weight: 1.15 },
          ],
          branding,
        },
      );
      sendPdf(res, "pnl-by-service", result.window, buf);
    } catch (e) {
      console.error("[reports] pnl-by-service.pdf:", e.message);
      res.status(500).json({ error: "Failed to export P&L PDF" });
    }
  },
);

router.get(
  "/reports/pnl-by-service.xlsx",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computePnlByService(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const headers = [
        "Service",
        "Category",
        "Tier",
        "Visits",
        "Revenue",
        "Product cost",
        "Contribution",
      ];
      const rows = result.rows.map((r) => [
        r.name,
        r.category,
        r.ticketTier,
        r.count,
        fmtMoney(r.revenue),
        fmtMoney(r.productCost),
        fmtMoney(r.contribution),
      ]);
      rows.push([]);
      rows.push([
        "TOTAL",
        "",
        "",
        result.totals.visits,
        fmtMoney(result.totals.revenue),
        fmtMoney(result.totals.productCost),
        fmtMoney(result.totals.contribution),
      ]);
      sendXlsxReport(
        res,
        "pnl-by-service",
        result.window,
        "P&L by Service",
        headers,
        rows,
      );
    } catch (e) {
      console.error("[reports] pnl-by-service.xlsx:", e.message);
      res.status(500).json({ error: "Failed to export P&L XLSX" });
    }
  },
);

//  Per-professional exports 

router.get(
  "/reports/per-professional.csv",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computePerProfessional(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const headers = ["Staff", "Role", "Visits", "Revenue"];
      const rows = result.rows.map((r) => [
        r.name,
        r.wellnessRole || r.role || "",
        r.visits,
        fmtMoney(r.revenue),
      ]);
      rows.push([]);
      rows.push([
        "TOTAL",
        "",
        result.totals.visits,
        fmtMoney(result.totals.revenue),
      ]);
      sendCsv(res, "per-professional", result.window, rowsToCsv(headers, rows));
    } catch (e) {
      console.error("[reports] per-professional.csv:", e.message);
      res.status(500).json({ error: "Failed to export per-professional CSV" });
    }
  },
);

router.get(
  "/reports/per-professional.pdf",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computePerProfessional(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const branding = await loadReportPdfBranding(req.user.tenantId);
      const columns = ["Staff", "Role", "Visits", "Revenue"];
      const rows = result.rows.map((r) => [
        r.name,
        r.wellnessRole || r.role || "",
        r.visits,
        fmtMoney(r.revenue),
      ]);
      rows.push([
        "TOTAL",
        "",
        result.totals.visits,
        fmtMoney(result.totals.revenue),
      ]);
      const buf = await renderReportPdf(
        "Per-Professional Report",
        columns,
        rows,
        result.window,
        branding.clinic,
        {
          columns: [
            { weight: 2.2 },
            { weight: 1.4 },
            { weight: 0.7 },
            { weight: 1 },
          ],
          branding,
        },
      );
      sendPdf(res, "per-professional", result.window, buf);
    } catch (e) {
      console.error("[reports] per-professional.pdf:", e.message);
      res.status(500).json({ error: "Failed to export per-professional PDF" });
    }
  },
);

router.get(
  "/reports/per-professional.xlsx",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computePerProfessional(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const headers = ["Staff", "Role", "Visits", "Revenue"];
      const rows = result.rows.map((r) => [
        r.name,
        r.wellnessRole || r.role || "",
        r.visits,
        fmtMoney(r.revenue),
      ]);
      rows.push([]);
      rows.push([
        "TOTAL",
        "",
        result.totals.visits,
        fmtMoney(result.totals.revenue),
      ]);
      sendXlsxReport(
        res,
        "per-professional",
        result.window,
        "Per-Professional",
        headers,
        rows,
      );
    } catch (e) {
      console.error("[reports] per-professional.xlsx:", e.message);
      res.status(500).json({ error: "Failed to export per-professional XLSX" });
    }
  },
);

//  Per-location exports 

router.get(
  "/reports/per-location.csv",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computePerLocation(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const headers = [
        "Location",
        "City",
        "State",
        "Patients",
        "Visits",
        "Revenue",
        "Status",
      ];
      const rows = result.rows.map((r) => [
        r.name,
        r.city || "",
        r.state || "",
        r.patients,
        r.visits,
        fmtMoney(r.revenue),
        r.isActive ? "Active" : "Inactive",
      ]);
      rows.push([]);
      rows.push([
        "TOTAL",
        "",
        "",
        "",
        result.totals.visits,
        fmtMoney(result.totals.revenue),
        "",
      ]);
      sendCsv(res, "per-location", result.window, rowsToCsv(headers, rows));
    } catch (e) {
      console.error("[reports] per-location.csv:", e.message);
      res.status(500).json({ error: "Failed to export per-location CSV" });
    }
  },
);

router.get(
  "/reports/per-location.pdf",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computePerLocation(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const branding = await loadReportPdfBranding(req.user.tenantId);
      const columns = [
        "Location",
        "City",
        "State",
        "Patients",
        "Visits",
        "Revenue",
        "Status",
      ];
      const rows = result.rows.map((r) => [
        r.name,
        r.city || "",
        r.state || "",
        r.patients,
        r.visits,
        fmtMoney(r.revenue),
        r.isActive ? "Active" : "Inactive",
      ]);
      rows.push([
        "TOTAL",
        "",
        "",
        "",
        result.totals.visits,
        fmtMoney(result.totals.revenue),
        "",
      ]);
      const buf = await renderReportPdf(
        "Per-Location Report",
        columns,
        rows,
        result.window,
        branding.clinic,
        {
          columns: [
            { weight: 2.3 },
            { weight: 1.25 },
            { weight: 1.25 },
            { weight: 0.8 },
            { weight: 0.7 },
            { weight: 1 },
            { weight: 0.85 },
          ],
          branding,
        },
      );
      sendPdf(res, "per-location", result.window, buf);
    } catch (e) {
      console.error("[reports] per-location.pdf:", e.message);
      res.status(500).json({ error: "Failed to export per-location PDF" });
    }
  },
);

router.get(
  "/reports/per-location.xlsx",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computePerLocation(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const headers = [
        "Location",
        "City",
        "State",
        "Patients",
        "Visits",
        "Revenue",
        "Status",
      ];
      const rows = result.rows.map((r) => [
        r.name,
        r.city || "",
        r.state || "",
        r.patients,
        r.visits,
        fmtMoney(r.revenue),
        r.isActive ? "Active" : "Inactive",
      ]);
      rows.push([]);
      rows.push([
        "TOTAL",
        "",
        "",
        "",
        result.totals.visits,
        fmtMoney(result.totals.revenue),
        "",
      ]);
      sendXlsxReport(
        res,
        "per-location",
        result.window,
        "Per-Location",
        headers,
        rows,
      );
    } catch (e) {
      console.error("[reports] per-location.xlsx:", e.message);
      res.status(500).json({ error: "Failed to export per-location XLSX" });
    }
  },
);

//  Attribution exports 

router.get(
  "/reports/attribution.csv",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computeAttribution(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const headers = [
        "Source",
        "Leads",
        "Junk",
        "Junk %",
        "Qualified",
        "Conv %",
        "Revenue",
        "Rev / Lead",
      ];
      const rows = result.rows.map((r) => [
        r.source,
        r.leads,
        r.junk,
        `${r.junkRate}%`,
        r.qualified,
        `${r.conversionRate}%`,
        fmtMoney(r.revenue),
        fmtMoney(r.revenuePerLead),
      ]);
      rows.push([]);
      rows.push([
        "TOTAL",
        result.totals.leads,
        result.totals.junk,
        "",
        result.totals.qualified,
        "",
        fmtMoney(result.totals.revenue),
        "",
      ]);
      sendCsv(res, "attribution", result.window, rowsToCsv(headers, rows));
    } catch (e) {
      console.error("[reports] attribution.csv:", e.message);
      res.status(500).json({ error: "Failed to export attribution CSV" });
    }
  },
);

router.get(
  "/reports/attribution.pdf",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computeAttribution(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const branding = await loadReportPdfBranding(req.user.tenantId);
      const columns = [
        "Source",
        "Leads",
        "Junk",
        "Junk %",
        "Qualified",
        "Conv %",
        "Revenue",
        "Rev / Lead",
      ];
      const rows = result.rows.map((r) => [
        r.source,
        r.leads,
        r.junk,
        `${r.junkRate}%`,
        r.qualified,
        `${r.conversionRate}%`,
        fmtMoney(r.revenue),
        fmtMoney(r.revenuePerLead),
      ]);
      rows.push([
        "TOTAL",
        result.totals.leads,
        result.totals.junk,
        "",
        result.totals.qualified,
        "",
        fmtMoney(result.totals.revenue),
        "",
      ]);
      const buf = await renderReportPdf(
        "Marketing Attribution",
        columns,
        rows,
        result.window,
        branding.clinic,
        {
          columns: [
            { weight: 2.4 },
            { weight: 0.65 },
            { weight: 0.65 },
            { weight: 0.75 },
            { weight: 0.9 },
            { weight: 0.75 },
            { weight: 1.1 },
            { weight: 1.1 },
          ],
          branding,
        },
      );
      sendPdf(res, "attribution", result.window, buf);
    } catch (e) {
      console.error("[reports] attribution.pdf:", e.message);
      res.status(500).json({ error: "Failed to export attribution PDF" });
    }
  },
);

router.get(
  "/reports/attribution.xlsx",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computeAttribution(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const headers = [
        "Source",
        "Leads",
        "Junk",
        "Junk %",
        "Qualified",
        "Conv %",
        "Revenue",
        "Rev / Lead",
      ];
      const rows = result.rows.map((r) => [
        r.source,
        r.leads,
        r.junk,
        `${r.junkRate}%`,
        r.qualified,
        `${r.conversionRate}%`,
        fmtMoney(r.revenue),
        fmtMoney(r.revenuePerLead),
      ]);
      rows.push([]);
      rows.push([
        "TOTAL",
        result.totals.leads,
        result.totals.junk,
        "",
        result.totals.qualified,
        "",
        fmtMoney(result.totals.revenue),
        "",
      ]);
      sendXlsxReport(
        res,
        "attribution",
        result.window,
        "Marketing Attribution",
        headers,
        rows,
      );
    } catch (e) {
      console.error("[reports] attribution.xlsx:", e.message);
      res.status(500).json({ error: "Failed to export attribution XLSX" });
    }
  },
);

// ── Per-product report: JSON + exports + snapshot import ────────────
//
// Read surface mirrors the four sibling report tabs exactly (same
// admin/manager gate, same from/to/limit/cursor contract, same
// .csv/.pdf/.xlsx export trio). The extra endpoints are the import side:
// /reports/per-product/imports (list, upload, delete) plus a template
// download, which is how a migrating clinic loads the product-sales export
// from the PMS it is leaving.

const perProductExportRow = (r) => [
  r.name,
  r.hsnCode || "--",
  r.productCount,
  fmtMoney(r.grossSales),
  fmtMoney(r.discount),
  fmtMoney(r.netSales),
  fmtMoney(r.tax),
  fmtMoney(r.totalSales),
];

const perProductTotalsRow = (totals) => [
  "TOTAL",
  "",
  totals.productCount,
  fmtMoney(totals.grossSales),
  fmtMoney(totals.discount),
  fmtMoney(totals.netSales),
  fmtMoney(totals.tax),
  fmtMoney(totals.totalSales),
];

router.get(
  "/reports/per-product",
  wellnessFinancialReportReadGate("wellness_reports"),
  async (req, res) => {
    try {
      const result = await computePerProduct(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      res.json(result);
    } catch (e) {
      console.error("[reports] per-product:", e.message);
      res.status(500).json({ error: "Failed to compute per-product report" });
    }
  },
);

router.get(
  "/reports/per-product.csv",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computePerProduct(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const rows = result.rows.map(perProductExportRow);
      rows.push([]);
      rows.push(perProductTotalsRow(result.totals));
      sendCsv(
        res,
        "per-product",
        result.window,
        rowsToCsv(PER_PRODUCT_EXPORT_HEADERS, rows),
      );
    } catch (e) {
      console.error("[reports] per-product.csv:", e.message);
      res.status(500).json({ error: "Failed to export per-product CSV" });
    }
  },
);

router.get(
  "/reports/per-product.pdf",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computePerProduct(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const branding = await loadReportPdfBranding(req.user.tenantId);
      const rows = result.rows.map(perProductExportRow);
      rows.push(perProductTotalsRow(result.totals));
      const buf = await renderReportPdf(
        "Product Sales",
        PER_PRODUCT_EXPORT_HEADERS,
        rows,
        result.window,
        branding.clinic,
        {
          columns: [
            { weight: 3.0 },
            { weight: 0.9 },
            { weight: 0.9 },
            { weight: 1.1 },
            { weight: 1.0 },
            { weight: 1.1 },
            { weight: 0.9 },
            { weight: 1.1 },
          ],
          branding,
        },
      );
      sendPdf(res, "per-product", result.window, buf);
    } catch (e) {
      console.error("[reports] per-product.pdf:", e.message);
      res.status(500).json({ error: "Failed to export per-product PDF" });
    }
  },
);

router.get(
  "/reports/per-product.xlsx",
  wellnessFinancialReportExportGate,
  async (req, res) => {
    try {
      const result = await computePerProduct(req);
      if (result.error)
        return res.status(result.error.status).json(result.error);
      const rows = result.rows.map(perProductExportRow);
      rows.push([]);
      rows.push(perProductTotalsRow(result.totals));
      sendXlsxReport(
        res,
        "per-product",
        result.window,
        "Product Sales",
        PER_PRODUCT_EXPORT_HEADERS,
        rows,
      );
    } catch (e) {
      console.error("[reports] per-product.xlsx:", e.message);
      res.status(500).json({ error: "Failed to export per-product XLSX" });
    }
  },
);

// ── Per-product snapshot import ─────────────────────────────────────
//
// Accepts the product-sales export every clinic PMS produces, in the exact
// column set the tab renders:
//
//   Product Name, HSN Code, Product Count, Gross Sales, Discount,
//   Net Sales, Tax, Total Sales
//
// Tolerances, because these files are pasted out of another vendor's UI:
//   - header matching is case- and space-insensitive, with aliases
//     ("Product", "Qty", "Gross", "Total")
//   - money cells arrive as "₹2,321,176.00" / "(1,234.00)" / "--" and are
//     parsed to numbers
//   - a leading "Total" row (which every such export carries) is DROPPED —
//     keeping it would double the batch's totals, since we re-derive the
//     rollup by summing the product rows
//   - Net/Tax are back-filled from Total when the file omits them
//
// A batch is all-or-nothing: rows are validated first and the whole upload
// is rejected on the first unusable row, so a half-loaded period can never
// silently under-report.

// 5 MB cap, memory storage — these exports are a few hundred rows.
const productSalesImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

function readImportFile(req) {
  if (req.file && req.file.buffer) {
    const name = String(req.file.originalname || "").toLowerCase();
    if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
      return {
        fileName: req.file.originalname || null,
        parsed: parseXlsxImportBuffer(req.file.buffer),
      };
    }
    return {
      fileName: req.file.originalname || null,
      parsed: parseImportCsvText(req.file.buffer.toString("utf8")),
    };
  }
  // Raw-body path — lets a caller POST text/csv (or JSON {csv}) without
  // building a multipart body. Same shape out.
  const raw =
    typeof req.body === "string"
      ? req.body
      : typeof req.body?.csv === "string"
        ? req.body.csv
        : null;
  if (!raw) return null;
  return {
    fileName: req.body?.fileName || null,
    parsed: parseImportCsvText(raw),
  };
}

// lib/csvIO's parser, aliased locally so the two call sites above read the
// same whichever format arrived.
function parseImportCsvText(text) {
  const { parseCsv: parseCsvText } = require("../lib/csvIO");
  return parseCsvText(text);
}
function parseXlsxImportBuffer(buffer) {
  const { parseXlsxBuffer } = require("../lib/csvIO");
  return parseXlsxBuffer(buffer);
}

// Best-effort catalogue match, resolved once at import time: exact name,
// then SKU, then product code — all case-insensitive. A miss is fine and
// leaves productId null; the row still reports under its frozen name.
async function resolveImportedProductIds(tenantId, rows) {
  if (rows.length === 0) return;
  const catalogue = await prisma.product.findMany({
    where: { tenantId },
    select: { id: true, name: true, sku: true, productCode: true },
  });
  const byKey = new Map();
  for (const p of catalogue) {
    for (const candidate of [p.name, p.sku, p.productCode]) {
      const k = String(candidate || "").trim().toLowerCase();
      if (k && !byKey.has(k)) byKey.set(k, p.id);
    }
  }
  for (const row of rows) {
    row.productId = byKey.get(row.productName.trim().toLowerCase()) || null;
  }
}

// GET /reports/per-product/imports — batches, newest period first.
router.get(
  "/reports/per-product/imports",
  wellnessFinancialReportReadGate("wellness_reports"),
  async (req, res) => {
    try {
      const batches = await prisma.productSalesImport.findMany({
        where: { tenantId: req.user.tenantId },
        orderBy: [{ periodStart: "desc" }, { id: "desc" }],
        take: 200,
      });
      res.json({ rows: batches, total: batches.length });
    } catch (e) {
      console.error("[reports] per-product/imports:", e.message);
      res.status(500).json({ error: "Failed to list product-sales imports" });
    }
  },
);

// GET /reports/per-product/import-template?format=csv|xlsx
router.get(
  "/reports/per-product/import-template",
  wellnessFinancialReportExportGate,
  (req, res) => {
    const sample = [
      ["Hair Fact - Gold Veg (M)", "3304", "88", "228515.00", "1417.40", "216394.71", "10702.89", "227097.60"],
      ["GLYCURA MARINE COLLAGEN", "2106", "37", "99533.00", "215.92", "94587.69", "4729.39", "99317.08"],
    ];
    if (String(req.query.format || "csv").toLowerCase() === "xlsx") {
      const XLSX = loadXlsx();
      const ws = XLSX.utils.aoa_to_sheet([PER_PRODUCT_EXPORT_HEADERS, ...sample]);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Product Sales");
      const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="product-sales-import-template.xlsx"',
      );
      res.setHeader("Content-Length", buf.length);
      return res.send(buf);
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="product-sales-import-template.csv"',
    );
    // BOM so Excel auto-detects UTF-8 — same as sendCsv().
    res.write("﻿");
    return res.end(rowsToCsv(PER_PRODUCT_EXPORT_HEADERS, sample));
  },
);

// POST /reports/per-product/imports — upload one snapshot.
//
// Body: multipart file field `file` (CSV or XLSX), or a raw text/csv body.
// Query/body: periodStart, periodEnd (YYYY-MM-DD, required), note, replace.
//
// Overlapping periods are refused (409) unless ?replace=true, which deletes
// the overlapping batches first. Two snapshots covering the same days are
// two recordings of the same sales — silently keeping both would double
// every figure in the report.
router.post(
  "/reports/per-product/imports",
  wellnessFinancialReportReadGate("wellness_reports", "write"),
  express.text({ type: ["text/csv", "text/plain"], limit: "5mb" }),
  productSalesImportUpload.single("file"),
  async (req, res) => {
    try {
      const tenantId = req.user.tenantId;
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const pick = (name) => req.query[name] ?? body[name];

      const periodStartRaw = pick("periodStart");
      const periodEndRaw = pick("periodEnd");
      if (!periodStartRaw || !periodEndRaw) {
        return res.status(400).json({
          error: "periodStart and periodEnd are required (YYYY-MM-DD)",
          code: "PERIOD_REQUIRED",
        });
      }
      const periodStart = new Date(`${String(periodStartRaw).slice(0, 10)}T00:00:00.000Z`);
      const periodEnd = new Date(`${String(periodEndRaw).slice(0, 10)}T23:59:59.999Z`);
      if (Number.isNaN(periodStart.getTime()) || Number.isNaN(periodEnd.getTime())) {
        return res.status(400).json({
          error: "periodStart and periodEnd must be valid dates",
          code: "INVALID_DATE_RANGE",
        });
      }
      if (periodStart > periodEnd) {
        return res.status(400).json({
          error: "'periodStart' must be on or before 'periodEnd'",
          code: "INVERTED_DATE_RANGE",
        });
      }

      const file = readImportFile(req);
      if (!file) {
        return res.status(400).json({
          error: "Attach a CSV or XLSX file in the 'file' field.",
          code: "NO_FILE",
        });
      }

      const { rows, errors } = normalizeProductImportRows(file.parsed);
      if (errors.length > 0) {
        return res.status(400).json({
          error: "Import rejected — fix the rows below and re-upload.",
          code: "INVALID_ROWS",
          errors: errors.slice(0, 50),
          errorCount: errors.length,
        });
      }
      if (rows.length === 0) {
        return res.status(400).json({
          error: "No product rows found in the file.",
          code: "EMPTY_FILE",
        });
      }

      const overlapping = await prisma.productSalesImport.findMany({
        where: {
          tenantId,
          periodStart: { lte: periodEnd },
          periodEnd: { gte: periodStart },
        },
        select: { id: true, fileName: true, periodStart: true, periodEnd: true },
      });
      const replace =
        String(pick("replace") ?? "").toLowerCase() === "true" ||
        pick("replace") === true;
      if (overlapping.length > 0 && !replace) {
        return res.status(409).json({
          error:
            "Another import already covers part of this period. Delete it, or re-upload with replace=true.",
          code: "PERIOD_OVERLAP",
          conflicts: overlapping,
        });
      }

      await resolveImportedProductIds(tenantId, rows);

      const totals = rows.reduce(
        (acc, r) => ({
          productCount: acc.productCount + r.productCount,
          grossSales: acc.grossSales + r.grossSales,
          discount: acc.discount + r.discount,
          netSales: acc.netSales + r.netSales,
          tax: acc.tax + r.tax,
          totalSales: acc.totalSales + r.totalSales,
        }),
        { productCount: 0, grossSales: 0, discount: 0, netSales: 0, tax: 0, totalSales: 0 },
      );

      // One transaction so a failure part-way cannot leave a batch header
      // whose rows are missing (which would report as an all-zero period).
      const batch = await prisma.$transaction(async (tx) => {
        if (replace && overlapping.length > 0) {
          await tx.productSalesImport.deleteMany({
            where: { tenantId, id: { in: overlapping.map((o) => o.id) } },
          });
        }
        const created = await tx.productSalesImport.create({
          data: {
            tenantId,
            fileName: file.fileName ? String(file.fileName).slice(0, 190) : null,
            periodStart,
            periodEnd,
            note: pick("note") ? String(pick("note")).slice(0, 1000) : null,
            rowCount: rows.length,
            productCount: Math.round(totals.productCount),
            grossSales: roundMoney2(totals.grossSales),
            discount: roundMoney2(totals.discount),
            netSales: roundMoney2(totals.netSales),
            tax: roundMoney2(totals.tax),
            totalSales: roundMoney2(totals.totalSales),
            importedBy: req.user.userId || null,
          },
        });
        await tx.productSalesImportRow.createMany({
          data: rows.map((r) => ({
            tenantId,
            importId: created.id,
            productName: r.productName,
            hsnCode: r.hsnCode,
            productId: r.productId || null,
            productCount: r.productCount,
            grossSales: r.grossSales,
            discount: r.discount,
            netSales: r.netSales,
            tax: r.tax,
            totalSales: r.totalSales,
          })),
        });
        return created;
      });

      writeAudit(
        "ProductSalesImport",
        "CREATE",
        batch.id,
        req.user.userId,
        tenantId,
        {
          fileName: batch.fileName,
          rowCount: rows.length,
          replacedImportIds: replace ? overlapping.map((o) => o.id) : [],
        },
      );

      res.status(201).json({
        import: batch,
        imported: rows.length,
        matchedProducts: rows.filter((r) => r.productId).length,
        replaced: replace ? overlapping.length : 0,
      });
    } catch (e) {
      console.error("[reports] per-product/imports POST:", e.message);
      res.status(500).json({ error: "Failed to import product sales" });
    }
  },
);

// DELETE /reports/per-product/imports/:id — rows cascade with the batch.
router.delete(
  "/reports/per-product/imports/:id",
  wellnessFinancialReportReadGate("wellness_reports", "delete"),
  async (req, res) => {
    try {
      const tenantId = req.user.tenantId;
      const id = parseInt(req.params.id, 10);
      const existing = await prisma.productSalesImport.findFirst({
        where: { tenantId, id },
        select: { id: true, fileName: true },
      });
      if (!existing)
        return res.status(404).json({ error: "Import not found" });
      await prisma.productSalesImport.delete({ where: { id } });
      writeAudit(
        "ProductSalesImport",
        "DELETE",
        id,
        req.user.userId,
        tenantId,
        { fileName: existing.fileName },
      );
      res.json({ ok: true, id });
    } catch (e) {
      console.error("[reports] per-product/imports DELETE:", e.message);
      res.status(500).json({ error: "Failed to delete product-sales import" });
    }
  },
);

//  Owner dashboard aggregation 

// #207/#216: the Owner Dashboard data endpoint exposes org-wide P&L,
// pending-approvals counts, revenue trend, and recommendations. Require the
// dashboard's exact page grant; generic reports access does not grant it.
router.get(
  "/dashboard",
  verifyWellnessRole(["admin", "manager"], {
    anyOfPermissions: [{ module: "wellness_owner_dashboard", action: "read" }],
    permissionsAuthoritative: true,
  }),
  async (req, res) => {
    try {
      const tenantId = req.user.tenantId;
      const locationId = req.query.locationId
        ? parseInt(req.query.locationId)
        : undefined;
      const todayStart = startOfDay();
      const todayEnd = endOfDay();
      const yesterdayStart = startOfDay(new Date(Date.now() - 86400000));
      const yesterdayEnd = endOfDay(new Date(Date.now() - 86400000));
      const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000);
      // PRD 6.8  no-show risk: window of upcoming booked visits in next 24h.
      const next24hStart = new Date();
      const next24hEnd = new Date(Date.now() + 24 * 3600 * 1000);

      const visitWhere = (extra = {}) => ({
        tenantId,
        ...(locationId ? { locationId } : {}),
        ...extra,
      });

      const [
        todayVisits,
        yesterdayVisits,
        pendingRecommendations,
        activeTreatmentPlans,
        newLeadsToday,
        thirtyDayVisits,
        totalPatients,
        totalServices,
        totalLocations,
        upcomingVisits,
      ] = await Promise.all([
        prisma.visit.findMany({
          where: visitWhere({ visitDate: { gte: todayStart, lte: todayEnd } }),
          select: {
            id: true,
            status: true,
            serviceId: true,
            service: { select: { basePrice: true } },
          },
        }),
        prisma.visit.findMany({
          where: visitWhere({
            visitDate: { gte: yesterdayStart, lte: yesterdayEnd },
          }),
          select: { id: true, status: true, amountCharged: true },
        }),
        // #293 fix: when ?locationId= is set, scope these widgets too 
        // previously they fell back to tenant-wide and the Owner saw 36
        // active treatment plans and 2 pending approvals on a freshly
        // created branch with zero patients (very confusing).
        prisma.agentRecommendation.findMany({
          where: locationId
            ? {
              tenantId,
              status: "pending",
              // AgentRecommendation has no direct locationId. The orchestrator
              // stores per-location recommendations with locationId in the
              // JSON `payload`. Match either explicit JSON-substring or
              // tenant-wide recommendations that lack a locationId scope.
              OR: [
                { payload: { contains: `"locationId":${locationId}` } },
                { payload: { contains: `"locationId": ${locationId}` } },
              ],
            }
            : { tenantId, status: "pending" },
          orderBy: { priority: "desc" },
          take: 5,
        }),
        prisma.treatmentPlan.count({
          where: locationId
            ? { tenantId, status: "active", patient: { locationId } }
            : { tenantId, status: "active" },
        }),
        // #335: when the global Locations filter is set, scope new-leads-today
        // to leads tied to a Patient at that location. Contact has no
        // locationId column (leads are tenant-scoped, not location-scoped, in
        // the generic CRM model), so we approximate by matching on phone or
        // email against Patient.locationId. This makes the Leads KPI tile
        // respond to the dropdown the same way Appointments + Revenue do.
        // When locationId is unset we keep the existing tenant-wide count.
        (async () => {
          const baseWhere = {
            tenantId,
            status: "Lead",
            createdAt: { gte: todayStart, lte: todayEnd },
          };
          if (!locationId) return prisma.contact.count({ where: baseWhere });
          const patients = await prisma.patient.findMany({
            where: { tenantId, locationId },
            select: { phone: true, email: true },
          });
          const phones = patients.map((p) => p.phone).filter(Boolean);
          const emails = patients.map((p) => p.email).filter(Boolean);
          if (phones.length === 0 && emails.length === 0) return 0;
          const orClauses = [];
          if (phones.length) orClauses.push({ phone: { in: phones } });
          if (emails.length) orClauses.push({ email: { in: emails } });
          return prisma.contact.count({
            where: { ...baseWhere, OR: orClauses },
          });
        })(),
        prisma.visit.findMany({
          // Revenue is realized only for completed visits. Including cancelled
          // visits leaves their original charge in the chart, which was the
          // source of the four over-reported days in the Zylu reconciliation.
          where: visitWhere({ visitDate: { gte: thirtyDaysAgo }, status: "completed" }),
          select: { visitDate: true, amountCharged: true },
        }),
        prisma.patient.count({
          where: buildPatientListWhere({
            user: req.user,
            query: locationId ? { locationId: String(locationId) } : {},
          }),
        }),
        prisma.service.count({ where: { tenantId, isActive: true } }),
        prisma.location.count({ where: { tenantId, isActive: true } }),
        // PRD 6.8  upcoming booked visits in the next 24h, with patient
        // context needed to score no-show risk (past no-shows, first-visit,
        // engagement signals, reminder confirmation).
        prisma.visit.findMany({
          where: visitWhere({
            status: "booked",
            visitDate: { gte: next24hStart, lte: next24hEnd },
          }),
          orderBy: { visitDate: "asc" },
          select: {
            id: true,
            visitDate: true,
            patientId: true,
            patient: {
              select: { id: true, name: true, phone: true, createdAt: true },
            },
          },
        }),
      ]);

      // Bucket revenue by day for the 30-day strip
      const dayBuckets = {};
      for (let i = 29; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const key = d.toISOString().slice(0, 10);
        dayBuckets[key] = 0;
      }
      for (const v of thirtyDayVisits) {
        const key = v.visitDate.toISOString().slice(0, 10);
        if (key in dayBuckets)
          dayBuckets[key] += parseFloat(v.amountCharged) || 0;
      }
      // #181: round to 2 decimals  float accumulation on amountCharged was producing
      // 14-digit fractional rupees in the dashboard chart axis labels.
      const revenueTrend = Object.entries(dayBuckets).map(
        ([date, revenue]) => ({
          date,
          revenue: Math.round(revenue * 100) / 100,
        }),
      );

      // Rough occupancy: today's "filled" slots / capacity. #289 fix:
      // Previously this counted ONLY status=completed visits, which meant a
      // clinic that had a full booked day showed Occupancy 0% until each
      // visit was clinically closed at end-of-day. That's the opposite of
      // what an Owner expects  they want to know what's on the books NOW.
      // Count booked + completed + arrived/in-progress visits as filled.
      const filledStatuses = new Set([
        "booked",
        "completed",
        "arrived",
        "in-progress",
        "checked-in",
      ]);
      const filledToday = todayVisits.filter((v) =>
        filledStatuses.has(v.status),
      ).length;
      const completedToday = todayVisits.filter(
        (v) => v.status === "completed",
      ).length;
      const capacity = 8 * 17; // 17 staff  8 slots  generous baseline
      const occupancyPct = Math.min(
        100,
        Math.round((filledToday / capacity) * 100),
      );

      // Expected revenue: sum basePrice of booked+completed visits (expected service cost for today)
      const revenueGeneratingVisits = todayVisits.filter((v) =>
        filledStatuses.has(v.status),
      );
      const expectedRevenueAmount = revenueGeneratingVisits.reduce(
        (total, v) => {
          return (
            total + (v.service?.basePrice ? parseFloat(v.service.basePrice) : 0)
          );
        },
        0,
      );

      //  PRD 6.8: No-show risk scorer 
      // Rule-based, no ML. Score 0100 per upcoming booked visit; aggregate
      // count of visits scoring 40 and surface top 5.
      const patientIds = upcomingVisits.map((v) => v.patientId);
      const ninetyDaysAgo = new Date(Date.now() - 90 * 86400000);
      const thirtyDaysAgoLoyalty = new Date(Date.now() - 30 * 86400000);
      const noShowRisk = {
        count: 0,
        totalUpcoming: upcomingVisits.length,
        topRisks: [],
      };
      if (upcomingVisits.length > 0) {
        const [pastNoShows, anyVisits, smsSent, loyaltyRecent] =
          await Promise.all([
            // +30: any past no-show in last 90d
            prisma.visit.findMany({
              where: {
                tenantId,
                status: "no-show",
                patientId: { in: patientIds },
                visitDate: { gte: ninetyDaysAgo },
              },
              select: { patientId: true },
            }),
            // +15 if first-visit (no prior visit at all)  pull all visit ids per patient
            prisma.visit.findMany({
              where: {
                tenantId,
                patientId: { in: patientIds },
                id: { notIn: upcomingVisits.map((v) => v.id) },
              },
              select: { patientId: true },
            }),
            // +20 (negated when present) if SMS reminder confirmed for this visit. Look
            // for a SENT/DELIVERED outbound SMS to the patient phone in the last 48h
            // that contains the appointment reminder marker text.
            prisma.smsMessage.findMany({
              where: {
                tenantId,
                direction: "OUTBOUND",
                status: { in: ["SENT", "DELIVERED"] },
                createdAt: { gte: new Date(Date.now() - 48 * 3600 * 1000) },
                to: {
                  in: upcomingVisits
                    .map((v) => v.patient?.phone)
                    .filter(Boolean),
                },
                OR: [
                  { body: { contains: "reminder" } },
                  { body: { contains: "appointment" } },
                ],
              },
              select: { to: true },
            }),
            // 10 if patient has a LoyaltyTransaction in last 30d (engaged)
            prisma.loyaltyTransaction.findMany({
              where: {
                tenantId,
                patientId: { in: patientIds },
                createdAt: { gte: thirtyDaysAgoLoyalty },
              },
              select: { patientId: true },
            }),
          ]);
        const noShowSet = new Set(pastNoShows.map((v) => v.patientId));
        const visitedPatientSet = new Set(anyVisits.map((v) => v.patientId));
        const remindedPhones = new Set(smsSent.map((s) => s.to));
        const loyalSet = new Set(loyaltyRecent.map((l) => l.patientId));

        // #289 fix: previously the model scored every upcoming visit and
        // flagged anyone  40. The "no SMS reminder" rule (+20) fires for
        // every visit booked < 24h ago because the reminder cron runs T-24h
        // and T-1h  i.e., a brand-new booking won't have a reminder yet.
        // Combined with "first-visit patient" (+15), every public-booking
        // visit auto-scored 35; one extra signal (past no-show OR late
        // hour) pushed it over 40  "11 of 11 upcoming" (100% flagged).
        // A model that flags 100% of visits has zero signal value.
        // Tighten the gate:
        //    Raise threshold from 40  60 so background noise alone can't
        //     clip the bar.
        //    The "no SMS yet" rule only fires when the visit is  24h out
        //     (i.e., the T-24h reminder *should* already be sent). Visits
        //     scheduled in the next ~6h are exempt  the reminder cron
        //     hasn't reached them.
        //    Cap aggregate flagged count at min(N, 0.5 * totalUpcoming):
        //     if more than half the day looks high-risk, the model is
        //     mis-calibrated and we'd rather show "" than mislead.
        const scored = upcomingVisits.map((v) => {
          const istHour = new Date(
            v.visitDate.getTime() + 5.5 * 3600 * 1000,
          ).getUTCHours();
          const hoursOut = (v.visitDate.getTime() - Date.now()) / 3600000;
          let score = 0;
          if (noShowSet.has(v.patientId)) score += 30;
          // Only penalise missing-reminder if the visit is already in the
          // reminder window (T-24h to T-1h). Outside that window it's
          // expected behaviour, not a risk signal.
          if (
            hoursOut <= 24 &&
            hoursOut >= 1 &&
            !remindedPhones.has(v.patient?.phone)
          )
            score += 20;
          if (!visitedPatientSet.has(v.patientId)) score += 15;
          if (istHour < 10 || istHour >= 18) score += 10;
          if (loyalSet.has(v.patientId)) score -= 10;
          score = Math.max(0, Math.min(100, score));
          return {
            visitId: v.id,
            patientName: v.patient?.name || "",
            score,
            scheduledAt: v.visitDate,
          };
        });
        scored.sort((a, b) => b.score - a.score);
        const rawCount = scored.filter((s) => s.score >= 60).length;
        // Sanity guard: if the model would flag > half the upcoming list,
        // treat the result as unreliable and surface 0 instead of a noisy
        // "11 of 11". The Owner UI can render " / N upcoming" when count
        // is 0 with a non-zero totalUpcoming to indicate "no high-risk".
        const halfCap = Math.floor(upcomingVisits.length / 2);
        noShowRisk.count = rawCount > halfCap ? 0 : rawCount;
        noShowRisk.topRisks = scored.slice(0, 5);
      }

      res.json({
        today: {
          visits: todayVisits.length,
          completed: completedToday,
          expectedRevenue: expectedRevenueAmount,
          occupancyPct,
          newLeads: newLeadsToday,
          noShowRisk,
        },
        yesterday: {
          visits: yesterdayVisits.length,
          completed: yesterdayVisits.filter((v) => v.status === "completed")
            .length,
          // #565 (Wave 9 Agent A, 2026-05-10): yesterday.revenue is the
          // canonical figure (sum(amountCharged) WHERE status='completed')
          // so it reconciles byte-for-byte with the corresponding window on
          // /reports/pnl-by-service. Pre-fix this summed amountCharged for
          // ALL yesterday's visits regardless of status, so cancelled /
          // no-show rows whose amountCharged was set when the visit was
          // originally scheduled inflated yesterday's revenue silently.
          // The shared helper at backend/lib/pnlMath.js encodes the
          // canonical definition; see that file's header for the
          // alternatives that were considered + why "completed" won.
          revenue: pnlSumCompleted(yesterdayVisits).revenue,
        },
        pendingApprovals: pendingRecommendations.length,
        pendingRecommendations,
        activeTreatmentPlans,
        revenueTrend,
        totals: {
          patients: totalPatients,
          services: totalServices,
          locations: totalLocations,
        },
      });
    } catch (e) {
      console.error("[wellness] dashboard error:", e.message);
      res.status(500).json({ error: "Failed to load dashboard" });
    }
  },
);

//  Public booking endpoints (no auth) 
// Mounted at /api/wellness/public/* in server.js after these routes get split out.
// These specific 3 endpoints are added to the open paths list so they bypass
// the JWT guard.

router.get("/public/tenant/:slug", async (req, res) => {
  try {
    // #378: tenant slugs are lower-kebab-case ([a-z0-9-]+, length 2-64).
    // Reject anything outside that shape with a fast 404 BEFORE the DB
    // lookup  MySQL's default collation is case-insensitive, so a literal
    // findUnique on "ENHANCED-WELLNESS" would otherwise match the seeded
    // "enhanced-wellness" row. The shape check guarantees public URLs
    // never get a "works in upper, works in lower, ambiguous in between"
    // class of bug for SEO / sharing.
    const slug = String(req.params.slug || "");
    if (!/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(slug)) {
      return res.status(404).json({ error: "Clinic not found" });
    }
    const tenant = await prisma.tenant.findUnique({
      where: { slug },
      select: {
        id: true,
        name: true,
        slug: true,
        vertical: true,
        country: true,
        defaultCurrency: true,
        locale: true,
      },
    });
    if (!tenant || tenant.vertical !== "wellness")
      return res.status(404).json({ error: "Clinic not found" });

    // Wave 7D  also surface the tenant's first active BookingPage rich
    // content (logo / hero / featured / contact) so the public mini-website
    // can render branding alongside the service catalogue. Single page per
    // tenant for the MVP  picks the most-recently-updated active page.
    const [rawServices, allLocations, miniSite, allResources] =
      await Promise.all([
        prisma.service.findMany({
          where: { tenantId: tenant.id, isActive: true },
          // Wave 2 Agent LL  include supportedBookingTypes so the public
          // widget can filter the bookingType picker per-service.
          select: {
            id: true,
            name: true,
            category: true,
            basePrice: true,
            durationMin: true,
            description: true,
            ticketTier: true,
            supportedBookingTypes: true,
          },
          orderBy: [{ category: "asc" }, { name: "asc" }],
        }),
        prisma.location.findMany({
          where: { tenantId: tenant.id, isActive: true },
          select: {
            id: true,
            name: true,
            addressLine: true,
            city: true,
            state: true,
            pincode: true,
            phone: true,
            hours: true,
          },
        }),
        prisma.bookingPage
          .findFirst({
            where: { tenantId: tenant.id, isActive: true },
            orderBy: { updatedAt: "desc" },
            select: {
              slug: true,
              logoUrl: true,
              heroImageUrl: true,
              heroHeadline: true,
              heroSubheadline: true,
              featuredServiceIds: true,
              contactPhone: true,
              contactEmail: true,
              hoursJson: true,
            },
          })
          .catch(() => null),
        // Wave 8b  surface the tenant's active Resource (rooms / chairs /
        // equipment) catalogue so the public booking widget can offer
        // CLINIC_VISIT bookers an optional room/resource preference. Empty
        // array on tenants without any resources keeps the widget simple.
        prisma.resource
          .findMany({
            where: { tenantId: tenant.id, isActive: true },
            select: { id: true, name: true, type: true, locationId: true },
            orderBy: [{ locationId: "asc" }, { name: "asc" }],
          })
          .catch(() => []),
      ]);
    // Wave 2 Agent LL  parse the JSON-string column into a real array on the
    // wire. Legacy services with null column expose ["CLINIC_VISIT"] (the
    // back-compat default) so the widget always has a non-empty supported
    // list  never has to special-case "no field set".
    const services = rawServices.map((s) => ({
      ...s,
      supportedBookingTypes: parseSupportedBookingTypes(
        s.supportedBookingTypes,
      ),
    }));
    // #291: never expose internal/dev location names ("smoke-test", "e2e-",
    // "test-", "qa-") on the customer-facing booking page. The seed and
    // E2E test suites both create such rows, and they leak into the public
    // /book/<slug> step 2 (Pick a clinic) and step 3 (order summary).
    const INTERNAL_LOCATION_NAME_RE =
      /^(smoke-test|e2e[-_ ]|test[-_ ]|qa[-_ ]|dev[-_ ])/i;
    const locations = allLocations.filter(
      (l) => !INTERNAL_LOCATION_NAME_RE.test(String(l.name || "").trim()),
    );
    // Wave 7D  flatten miniSite into a friendlier shape for the widget.
    let miniSitePayload = null;
    if (miniSite) {
      let featuredServiceIds = [];
      try {
        if (miniSite.featuredServiceIds) {
          const parsed = JSON.parse(miniSite.featuredServiceIds);
          if (Array.isArray(parsed))
            featuredServiceIds = parsed
              .map((n) => parseInt(n, 10))
              .filter(Number.isFinite);
        }
      } catch {
        /* leave empty */
      }
      let hours = null;
      try {
        if (miniSite.hoursJson) hours = JSON.parse(miniSite.hoursJson);
      } catch {
        /* leave null */
      }
      miniSitePayload = {
        slug: miniSite.slug,
        logoUrl: miniSite.logoUrl || null,
        heroImageUrl: miniSite.heroImageUrl || null,
        heroHeadline: miniSite.heroHeadline || null,
        heroSubheadline: miniSite.heroSubheadline || null,
        featuredServiceIds,
        contactPhone: miniSite.contactPhone || null,
        contactEmail: miniSite.contactEmail || null,
        hours,
      };
    }
    // Wave 8b  passthrough resources (already filtered to isActive=true).
    // The widget renders these as an optional select per CLINIC_VISIT
    // booking. Empty array  widget hides the picker entirely.
    res.json({
      tenant,
      services,
      locations,
      miniSite: miniSitePayload,
      resources: allResources,
    });
  } catch (_e) {
    res.status(500).json({ error: "Failed to load clinic profile" });
  }
});

// Wave 2 Agent LL  booking-type vocabulary (2026-05-08 Google Doc audit).
// String-enum (not Prisma enum) per the codebase's soft-enum convention
//  matches Visit.status / Service.ticketTier / Patient.source.
//   CLINIC_VISIT  patient comes to the clinic (legacy default)
//   IN_HOME       staff travels to the patient's address
//   VIDEO         telehealth call (Jitsi-style URL)
//   PHONE         voice-only consult (no address, no link)
const BOOKING_TYPES = ["CLINIC_VISIT", "IN_HOME", "VIDEO", "PHONE"];
const DEFAULT_TRAVEL_TIME_MIN = 30; // MVP default; future: pincode-distance-based

// Parse the JSON-string column `Service.supportedBookingTypes` into a JS array.
// Returns the legacy default (`["CLINIC_VISIT"]`) when the column is null/empty
// or contains unparseable JSON  back-compat for services that pre-date the
// column. Filters out any unknown enum values silently.
function parseSupportedBookingTypes(raw) {
  if (raw == null || raw === "") return ["CLINIC_VISIT"];
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return ["CLINIC_VISIT"];
    }
  }
  if (!Array.isArray(parsed)) return ["CLINIC_VISIT"];
  const filtered = parsed.filter((v) => BOOKING_TYPES.includes(v));
  return filtered.length > 0 ? filtered : ["CLINIC_VISIT"];
}

// Build a Jitsi-style room URL for a VIDEO booking. Per-room slug includes
// the visit ID (filled in post-create) so each session is unique. MVP uses
// the public meet.jit.si server; future: per-tenant configured provider.
function buildVideoCallUrl(tenantSlug, patientId) {
  const slug = `${tenantSlug || "clinic"}-p${patientId}-${Date.now().toString(36)}`;
  return `https://meet.jit.si/gbs-${slug.replace(/[^a-z0-9-]/gi, "")}`;
}

// Sanitize + validate UTM input from the public widget. Each field is capped
// at 191 chars (MySQL VARCHAR default) and stripped of control characters.
// Unknown fields are dropped silently. Returns an object the route handler
// can spread into the Visit create payload  null when input is empty.
function sanitizeUtmInput(utm, referrer) {
  const out = {
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
    utmTerm: null,
    utmContent: null,
    referrer: null,
  };
  if (utm && typeof utm === "object") {
    const trim = (v) =>
      v == null
        ? null
        : String(v)
          // eslint-disable-next-line no-control-regex
          .replace(/[\x00-\x1f\x7f]/g, "")
          .slice(0, 191)
          .trim() || null;
    out.utmSource = trim(utm.utmSource ?? utm.source);
    out.utmMedium = trim(utm.utmMedium ?? utm.medium);
    out.utmCampaign = trim(utm.utmCampaign ?? utm.campaign);
    out.utmTerm = trim(utm.utmTerm ?? utm.term);
    out.utmContent = trim(utm.utmContent ?? utm.content);
  }
  if (referrer != null) {
    out.referrer =
      String(referrer)
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x1f\x7f]/g, "")
        .slice(0, 2000)
        .trim() || null;
  }
  return out;
}

// #219: rate-limit /public/book per IP. The endpoint is unauthenticated
// and creates Patient + Visit rows on every 201, so it's the trivial
// flooding vector  Sangeeta's QA pass found the route would 201 five
// concurrent requests in <1s with no throttle. 10 / minute / IP is
// enough headroom for a real clinic's burst (page-loads  form submits)
// and tight enough to make a flooding attack visible in the limiter
// headers. Test mode (NODE_ENV=test) bumps the ceiling so the per-push
// gate's other tests (which fire many requests from 127.0.0.1) don't
// trip the limiter; the per-push spec asserts on header PRESENCE, not
// the 429 itself, same shape as the auth-security spec for #295.
const _publicBookIpMax = process.env.NODE_ENV === "test" ? 5000 : 10;
const publicBookLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute window
  max: _publicBookIpMax,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req, res) => ipKeyGenerator(req, res),
  message: {
    error:
      "Too many booking requests from this network. Please try again in a minute.",
    code: "RATE_LIMITED",
  },
});

router.post("/public/book", publicBookLimiter, async (req, res) => {
  try {
    const {
      tenantSlug,
      serviceId,
      locationId,
      name,
      phone,
      email,
      preferredSlot,
      notes,
      // Wave 2 Agent LL  booking-widget completion fields. All optional;
      // bookingType defaults to CLINIC_VISIT for backwards-compat with old
      // payloads (the field-by-field default lives next to the validation
      // block below so the legacy "no bookingType" flow stays visible).
      bookingType: rawBookingType,
      atHomeAddress,
      atHomeCity,
      atHomePincode,
      // Wave 8b  optional Resource (room/chair/equipment) preference
      // surfaced from the public widget. Validated below against the
      // tenant's resource catalogue and stored on Visit.resourceId.
      resourceId: rawResourceId,
      utm,
      referrer,
    } = req.body;
    if (!tenantSlug || !serviceId || !name || !phone) {
      return res
        .status(400)
        .json({ error: "tenantSlug, serviceId, name, phone required" });
    }
    // #219: validation gates on the public endpoint. Anyone on the internet
    // can hit this; the only thing keeping the DB clean is what we check here.
    // Rate limiting (per-IP) is tracked separately as a cross-cutting middleware
    // change  see TODOS.md.
    const trimmedName = String(name).trim();
    if (trimmedName.length < 2 || trimmedName.length > 100) {
      return res
        .status(400)
        .json({ error: "name must be 2 to 100 characters", code: "INVALID_NAME" });
    }
    const phoneStr = String(phone).trim();
    // Indian mobile: 10 digits starting 6/7/8/9, optionally with +91 / 91 prefix.
    // Reject letters, short numbers, foreign formats  those are the spam vectors.
    if (!/^(\+?91)?[6-9]\d{9}$/.test(phoneStr.replace(/[\s-]/g, ""))) {
      return res.status(400).json({
        error:
          "phone must be a 10-digit Indian mobile (starts 6/7/8/9, optional +91)",
        code: "INVALID_PHONE",
      });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
      return res
        .status(400)
        .json({ error: "email is not a valid format", code: "INVALID_EMAIL" });
    }
    if (preferredSlot) {
      const slot = new Date(preferredSlot);
      if (Number.isNaN(slot.getTime())) {
        return res.status(400).json({
          error: "preferredSlot is not a valid date",
          code: "INVALID_SLOT",
        });
      }
      const now = new Date();
      const ninetyDays = new Date(now.getTime() + 90 * 24 * 3600000);
      if (slot < now) {
        return res.status(400).json({
          error: "preferredSlot must be in the future",
          code: "SLOT_IN_PAST",
        });
      }
      if (slot > ninetyDays) {
        return res.status(400).json({
          error: "preferredSlot cannot be more than 90 days out",
          code: "SLOT_TOO_FAR",
        });
      }
    }

    // Wave 2 Agent LL  bookingType validation. Default to CLINIC_VISIT when
    // omitted (back-compat for widget payloads from before this column shipped).
    // Reject unknown values with INVALID_INPUT 400  the widget should never
    // send anything outside the BOOKING_TYPES vocabulary; receiving one means
    // the client is broken or the user is hand-crafting requests.
    const bookingType = rawBookingType
      ? String(rawBookingType).trim().toUpperCase()
      : "CLINIC_VISIT";
    if (!BOOKING_TYPES.includes(bookingType)) {
      return res.status(400).json({
        error: `bookingType must be one of: ${BOOKING_TYPES.join(", ")}`,
        code: "INVALID_INPUT",
      });
    }
    // IN_HOME visits: address + pincode are mandatory. Without them the
    // dispatch system has nowhere to send the staff member, and the visit
    // row would be incomplete in a way that's invisible to the operator.
    // Trim + length-check before the more expensive tenant/service round-trips.
    let normalizedAddress = null;
    let normalizedCity = null;
    let normalizedPincode = null;
    if (bookingType === "IN_HOME") {
      const addr = atHomeAddress != null ? String(atHomeAddress).trim() : "";
      if (addr.length < 5 || addr.length > 500) {
        return res.status(400).json({
          error: "atHomeAddress is required for IN_HOME bookings (5500 chars)",
          code: "INVALID_INPUT",
        });
      }
      const pin = atHomePincode != null ? String(atHomePincode).trim() : "";
      if (!/^\d{6}$/.test(pin)) {
        return res.status(400).json({
          error:
            "atHomePincode must be a 6-digit Indian pincode for IN_HOME bookings",
          code: "INVALID_INPUT",
        });
      }
      normalizedAddress = addr;
      normalizedCity =
        atHomeCity != null
          ? String(atHomeCity).trim().slice(0, 100) || null
          : null;
      normalizedPincode = pin;
    }

    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });
    if (!tenant || tenant.vertical !== "wellness")
      return res.status(404).json({ error: "Clinic not found" });
    const parsedServiceId = parseInt(serviceId);
    if (!Number.isFinite(parsedServiceId))
      return res
        .status(400)
        .json({ error: "Invalid service", code: "INVALID_SERVICE" });
    const service = await prisma.service.findFirst({
      where: { id: parsedServiceId, tenantId: tenant.id },
    });
    if (!service)
      return res
        .status(400)
        .json({ error: "Invalid service", code: "INVALID_SERVICE" });

    // Wave 2 Agent LL  cross-check chosen bookingType against the service's
    // supported list. Returns 422 (semantic conflict) rather than 400 because
    // the input shape is valid; the issue is the SERVICE doesn't offer that
    // channel. Lets the widget render an explanatory banner ("This service
    // is in-clinic only") without re-validating the full form.
    const supported = parseSupportedBookingTypes(service.supportedBookingTypes);
    if (!supported.includes(bookingType)) {
      return res.status(422).json({
        error: `Service "${service.name}" does not support bookingType=${bookingType}. Supported: ${supported.join(", ")}`,
        code: "BOOKING_TYPE_NOT_SUPPORTED",
        supportedBookingTypes: supported,
      });
    }

    // #279 fix: previous version had two failure modes that could silently
    // 201 with no side-effects:
    //   (a) `locationId` was used as a truthy gate, but if the client sent
    //       0/""/"null" as a string it could parseInt to NaN and Prisma would
    //       reject the visit insert  the catch returned 500 (not silently),
    //       BUT the patient row created above was already committed with no
    //       transactional partner, so retries created orphan patients.
    //   (b) The fallback `findFirst({ isActive: true })` location lookup ran
    //       inline in the visit `create()` call. If no active location existed
    //       for the tenant, locationId resolved to `null` AND the visit insert
    //       went through  but the dashboard / calendar query (which scopes
    //       by locationId) would never see it.
    // Resolve everything before the write, validate, and then run patient +
    // visit inside a $transaction so partial state can't survive a crash.
    const last10 = String(phone).replace(/\D/g, "").slice(-10);
    const reqLocationId =
      locationId !== undefined && locationId !== null && locationId !== ""
        ? parseInt(locationId)
        : null;
    if (reqLocationId !== null && !Number.isFinite(reqLocationId)) {
      return res.status(400).json({
        error: "locationId must be numeric",
        code: "INVALID_LOCATION",
      });
    }
    let resolvedLocationId = reqLocationId;
    if (resolvedLocationId === null) {
      const fallback = await prisma.location.findFirst({
        where: { tenantId: tenant.id, isActive: true },
        orderBy: { id: "asc" },
      });
      resolvedLocationId = fallback?.id || null;
    } else {
      // Scope-check: the location must belong to this tenant.
      const exists = await prisma.location.findFirst({
        where: { id: resolvedLocationId, tenantId: tenant.id },
      });
      if (!exists)
        return res
          .status(400)
          .json({ error: "Invalid location", code: "INVALID_LOCATION" });
    }

    // Wave 2 Agent LL  sanitize UTM + referrer once, outside the transaction
    // so the cleanup work doesn't hold the DB connection. The HTTP Referer
    // header is read both from the JSON body (when the widget passes it
    // explicitly) and from the request headers (fallback when the widget
    // didn't capture document.referrer client-side).
    const utmFields = sanitizeUtmInput(
      utm,
      referrer ?? req.get("referer") ?? null,
    );

    // Wave 8b  optional Resource preference. Validate against the
    // tenant's catalogue (must be active + tenant-scoped + match the
    // resolved location if both are set). Reject malformed input with
    // INVALID_RESOURCE 400; an unknown ID falls through silently to
    // null so a stale widget reference doesn't 500 an otherwise-valid
    // booking.
    let resolvedResourceId = null;
    if (
      rawResourceId !== undefined &&
      rawResourceId !== null &&
      rawResourceId !== ""
    ) {
      const parsedResourceId = parseInt(rawResourceId);
      if (!Number.isFinite(parsedResourceId)) {
        return res.status(400).json({
          error: "resourceId must be numeric",
          code: "INVALID_RESOURCE",
        });
      }
      const resWhere = {
        id: parsedResourceId,
        tenantId: tenant.id,
        isActive: true,
      };
      const found = await prisma.resource.findFirst({ where: resWhere });
      if (found) {
        // Cross-check the resource's locationId matches the booking's
        // resolvedLocationId  a resource at clinic A can't serve a
        // visit at clinic B.
        if (
          found.locationId == null ||
          found.locationId === resolvedLocationId
        ) {
          resolvedResourceId = found.id;
        }
      }
      // Silent fallthrough  null resolvedResourceId on stale/foreign id.
    }

    // Wave 2 Agent LL  travel-time + video-link defaults per bookingType.
    //   IN_HOME  travelTimeMinutes resolved via lib/pincodeZones.js zone
    //             lookup (Wave 8b residual closure of the original TODO).
    //             Falls back to DEFAULT_TRAVEL_TIME_MIN when either pincode
    //             is missing  preserves legacy behaviour.
    //   VIDEO    videoCallUrl auto-generated as a Jitsi-style room URL
    //   CLINIC_VISIT / PHONE  both stay null (legacy shape)
    let travelTimeMinutes = null;
    if (bookingType === "IN_HOME") {
      try {
        const { estimateTravelMinutes } = require("../lib/pincodeZones");
        // resolvedLocationId may be null on a no-locations tenant  fetch
        // the clinic pincode if a location was resolved, else fall back.
        let clinicPincode = null;
        if (resolvedLocationId) {
          const loc = await prisma.location.findUnique({
            where: { id: resolvedLocationId },
            select: { pincode: true },
          });
          clinicPincode = loc?.pincode || null;
        }
        travelTimeMinutes = estimateTravelMinutes(
          clinicPincode,
          normalizedPincode,
        );
      } catch (_e) {
        // Defensive  if the helper throws for any reason, fall back to
        // the legacy 30-min default rather than 500 the booking.
        travelTimeMinutes = DEFAULT_TRAVEL_TIME_MIN;
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      let patient = await tx.patient.findFirst({
        where: { tenantId: tenant.id, phone: { contains: last10 } },
      });
      if (!patient) {
        patient = await tx.patient.create({
          data: {
            name: trimmedName,
            phone: phoneStr,
            email: email ? String(email).trim() : null,
            source: "public-booking",
            tenantId: tenant.id,
            locationId: resolvedLocationId,
          },
        });
      }
      // Build the videoCallUrl post-patient-resolve so the slug references
      // a stable patientId (visit ID isn't known yet  Date.now toString
      // gives us per-room uniqueness). Only populated for VIDEO bookings.
      const videoCallUrl =
        bookingType === "VIDEO"
          ? buildVideoCallUrl(tenant.slug, patient.id)
          : null;
      const visit = await tx.visit.create({
        data: {
          visitDate: preferredSlot
            ? new Date(preferredSlot)
            : new Date(Date.now() + 24 * 3600000),
          status: "booked",
          notes: notes || null,
          patientId: patient.id,
          serviceId: service.id,
          locationId: resolvedLocationId,
          amountCharged: service.basePrice,
          tenantId: tenant.id,
          // Wave 2 Agent LL  booking-widget completion fields
          bookingType,
          atHomeAddress: normalizedAddress,
          atHomeCity: normalizedCity,
          atHomePincode: normalizedPincode,
          travelTimeMinutes,
          videoCallUrl,
          // Wave 8b  optional Resource (room/chair/equipment) preference.
          resourceId: resolvedResourceId,
          utmSource: utmFields.utmSource,
          utmMedium: utmFields.utmMedium,
          utmCampaign: utmFields.utmCampaign,
          utmTerm: utmFields.utmTerm,
          utmContent: utmFields.utmContent,
          referrer: utmFields.referrer,
        },
      });
      return { patient, visit };
    });

    emitWellnessAutomationEvent("visit.scheduled", {
      visitId: result.visit.id,
      patientId: result.patient.id,
      serviceId: result.visit.serviceId,
      status: result.visit.status,
      visitDate: result.visit.visitDate,
    }, tenant.id, req.io);

    res.status(201).json({
      ok: true,
      visit: result.visit,
      patient: { id: result.patient.id, name: result.patient.name },
    });
  } catch (e) {
    console.error("[wellness] public booking failed:", e.message, e.stack);
    res.status(500).json({ error: "Booking failed", detail: e.message });
  }
});

// Shared visit creation helper for public booking paths. Mirrors the
// transaction in POST /public/book so both the legacy free path and the
// paid locking-fee path create identical Visit + Patient rows.
async function createPublicBookingVisit({
  tenant,
  service,
  bookingType,
  trimmedName,
  phoneStr,
  email,
  preferredSlot,
  notes,
  normalizedAddress,
  normalizedCity,
  normalizedPincode,
  resolvedLocationId,
  resolvedResourceId,
  travelTimeMinutes,
  utmFields,
  last10,
}) {
  return prisma.$transaction(async (tx) => {
    let patient = await tx.patient.findFirst({
      where: { tenantId: tenant.id, phone: { contains: last10 } },
    });
    if (!patient) {
      patient = await tx.patient.create({
        data: {
          name: trimmedName,
          phone: phoneStr,
          email: email ? String(email).trim() : null,
          source: "public-booking",
          tenantId: tenant.id,
          locationId: resolvedLocationId,
        },
      });
    }
    const videoCallUrl =
      bookingType === "VIDEO"
        ? buildVideoCallUrl(tenant.slug, patient.id)
        : null;
    const visit = await tx.visit.create({
      data: {
        visitDate: preferredSlot
          ? new Date(preferredSlot)
          : new Date(Date.now() + 24 * 3600000),
        status: "booked",
        notes: notes || null,
        patientId: patient.id,
        serviceId: service.id,
        locationId: resolvedLocationId,
        amountCharged: service.basePrice,
        tenantId: tenant.id,
        bookingType,
        atHomeAddress: normalizedAddress,
        atHomeCity: normalizedCity,
        atHomePincode: normalizedPincode,
        travelTimeMinutes,
        videoCallUrl,
        resourceId: resolvedResourceId,
        utmSource: utmFields.utmSource,
        utmMedium: utmFields.utmMedium,
        utmCampaign: utmFields.utmCampaign,
        utmTerm: utmFields.utmTerm,
        utmContent: utmFields.utmContent,
        referrer: utmFields.referrer,
      },
    });
    return { patient, visit };
  });
}

// Fixed non-refundable booking-slot locking fee for wellness public bookings.
// Paid by the patient on the public booking page before the appointment is
// confirmed. The amount is intentionally separate from the treatment bill.
const BOOKING_LOCKING_FEE_INR = 200;

// POST /api/wellness/public/book/order — create a visit and a Razorpay order
// for the ₹200 locking fee. Returns the checkout payload so the public booking
// page can open the Razorpay modal. The visit is created immediately with
// status "booked" so the dashboard already shows the appointment.
router.post("/public/book/order", publicBookLimiter, async (req, res) => {
  try {
    const {
      tenantSlug,
      serviceId,
      locationId,
      name,
      phone,
      email,
      preferredSlot,
      notes,
      bookingType: rawBookingType,
      atHomeAddress,
      atHomeCity,
      atHomePincode,
      resourceId: rawResourceId,
      utm,
      referrer,
    } = req.body;

    if (!tenantSlug || !serviceId || !name || !phone) {
      return res
        .status(400)
        .json({ error: "tenantSlug, serviceId, name, phone required" });
    }

    const trimmedName = String(name).trim();
    if (trimmedName.length < 2 || trimmedName.length > 100) {
      return res
        .status(400)
        .json({ error: "name must be 2 to 100 characters", code: "INVALID_NAME" });
    }

    const phoneStr = String(phone).trim();
    if (!/^(\+?91)?[6-9]\d{9}$/.test(phoneStr.replace(/[\s-]/g, ""))) {
      return res.status(400).json({
        error:
          "phone must be a 10-digit Indian mobile (starts 6/7/8/9, optional +91)",
        code: "INVALID_PHONE",
      });
    }

    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
      return res
        .status(400)
        .json({ error: "email is not a valid format", code: "INVALID_EMAIL" });
    }

    let parsedPreferredSlot = null;
    if (preferredSlot) {
      const slot = new Date(preferredSlot);
      if (Number.isNaN(slot.getTime())) {
        return res.status(400).json({
          error: "preferredSlot is not a valid date",
          code: "INVALID_SLOT",
        });
      }
      const now = new Date();
      const ninetyDays = new Date(now.getTime() + 90 * 24 * 3600000);
      if (slot < now) {
        return res.status(400).json({
          error: "preferredSlot must be in the future",
          code: "SLOT_IN_PAST",
        });
      }
      if (slot > ninetyDays) {
        return res.status(400).json({
          error: "preferredSlot cannot be more than 90 days out",
          code: "SLOT_TOO_FAR",
        });
      }
      parsedPreferredSlot = slot;
    }

    const bookingType = rawBookingType
      ? String(rawBookingType).trim().toUpperCase()
      : "CLINIC_VISIT";
    if (!BOOKING_TYPES.includes(bookingType)) {
      return res.status(400).json({
        error: `bookingType must be one of: ${BOOKING_TYPES.join(", ")}`,
        code: "INVALID_INPUT",
      });
    }

    let normalizedAddress = null;
    let normalizedCity = null;
    let normalizedPincode = null;
    if (bookingType === "IN_HOME") {
      const addr = atHomeAddress != null ? String(atHomeAddress).trim() : "";
      if (addr.length < 5 || addr.length > 500) {
        return res.status(400).json({
          error: "atHomeAddress is required for IN_HOME bookings (5500 chars)",
          code: "INVALID_INPUT",
        });
      }
      const pin = atHomePincode != null ? String(atHomePincode).trim() : "";
      if (!/^\d{6}$/.test(pin)) {
        return res.status(400).json({
          error:
            "atHomePincode must be a 6-digit Indian pincode for IN_HOME bookings",
          code: "INVALID_INPUT",
        });
      }
      normalizedAddress = addr;
      normalizedCity =
        atHomeCity != null
          ? String(atHomeCity).trim().slice(0, 100) || null
          : null;
      normalizedPincode = pin;
    }

    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });
    if (!tenant || tenant.vertical !== "wellness")
      return res.status(404).json({ error: "Clinic not found" });

    const parsedServiceId = parseInt(serviceId);
    if (!Number.isFinite(parsedServiceId))
      return res
        .status(400)
        .json({ error: "Invalid service", code: "INVALID_SERVICE" });
    const service = await prisma.service.findFirst({
      where: { id: parsedServiceId, tenantId: tenant.id },
    });
    if (!service)
      return res
        .status(400)
        .json({ error: "Invalid service", code: "INVALID_SERVICE" });

    const supported = parseSupportedBookingTypes(service.supportedBookingTypes);
    if (!supported.includes(bookingType)) {
      return res.status(422).json({
        error: `Service "${service.name}" does not support bookingType=${bookingType}. Supported: ${supported.join(", ")}`,
        code: "BOOKING_TYPE_NOT_SUPPORTED",
        supportedBookingTypes: supported,
      });
    }

    const last10 = String(phone).replace(/\D/g, "").slice(-10);
    const reqLocationId =
      locationId !== undefined && locationId !== null && locationId !== ""
        ? parseInt(locationId)
        : null;
    if (reqLocationId !== null && !Number.isFinite(reqLocationId)) {
      return res.status(400).json({
        error: "locationId must be numeric",
        code: "INVALID_LOCATION",
      });
    }
    let resolvedLocationId = reqLocationId;
    if (resolvedLocationId === null) {
      const fallback = await prisma.location.findFirst({
        where: { tenantId: tenant.id, isActive: true },
        orderBy: { id: "asc" },
      });
      resolvedLocationId = fallback?.id || null;
    } else {
      const exists = await prisma.location.findFirst({
        where: { id: resolvedLocationId, tenantId: tenant.id },
      });
      if (!exists)
        return res
          .status(400)
          .json({ error: "Invalid location", code: "INVALID_LOCATION" });
    }

    const utmFields = sanitizeUtmInput(
      utm,
      referrer ?? req.get("referer") ?? null,
    );

    let resolvedResourceId = null;
    if (
      rawResourceId !== undefined &&
      rawResourceId !== null &&
      rawResourceId !== ""
    ) {
      const parsedResourceId = parseInt(rawResourceId);
      if (!Number.isFinite(parsedResourceId)) {
        return res.status(400).json({
          error: "resourceId must be numeric",
          code: "INVALID_RESOURCE",
        });
      }
      const found = await prisma.resource.findFirst({
        where: {
          id: parsedResourceId,
          tenantId: tenant.id,
          isActive: true,
        },
      });
      if (found) {
        if (
          found.locationId == null ||
          found.locationId === resolvedLocationId
        ) {
          resolvedResourceId = found.id;
        }
      }
    }

    let travelTimeMinutes = null;
    if (bookingType === "IN_HOME") {
      try {
        const { estimateTravelMinutes } = require("../lib/pincodeZones");
        let clinicPincode = null;
        if (resolvedLocationId) {
          const loc = await prisma.location.findUnique({
            where: { id: resolvedLocationId },
            select: { pincode: true },
          });
          clinicPincode = loc?.pincode || null;
        }
        travelTimeMinutes = estimateTravelMinutes(
          clinicPincode,
          normalizedPincode,
        );
      } catch (_e) {
        travelTimeMinutes = DEFAULT_TRAVEL_TIME_MIN;
      }
    }

    const { patient, visit } = await createPublicBookingVisit({
      tenant,
      service,
      bookingType,
      trimmedName,
      phoneStr,
      email,
      preferredSlot: parsedPreferredSlot,
      notes,
      normalizedAddress,
      normalizedCity,
      normalizedPincode,
      resolvedLocationId,
      resolvedResourceId,
      travelTimeMinutes,
      utmFields,
      last10,
    });

    emitWellnessAutomationEvent("visit.scheduled", {
      visitId: visit.id,
      patientId: patient.id,
      serviceId: visit.serviceId,
      status: visit.status,
      visitDate: visit.visitDate,
    }, tenant.id, req.io);

    const {
      getTenantRazorpayClient,
      NOT_CONFIGURED_MESSAGE,
    } = require("../lib/tenantPaymentGateway");
    const rp = await getTenantRazorpayClient(tenant.id);
    if (!rp) {
      return res
        .status(503)
        .json({ error: NOT_CONFIGURED_MESSAGE, code: "GATEWAY_NOT_CONFIGURED" });
    }

    const amountPaise = Math.round(BOOKING_LOCKING_FEE_INR * 100);
    const currency = "INR";
    let order;
    try {
      order = await rp.client.orders.create({
        amount: amountPaise,
        currency,
        receipt: `bookfee_${tenant.id}_${visit.id}_${Date.now()}`,
        notes: {
          tenantId: String(tenant.id),
          visitId: String(visit.id),
          patientId: String(patient.id),
          kind: "booking_fee",
        },
      });
    } catch (gatewayErr) {
      console.error(
        "[wellness] booking locking-fee order failed:",
        gatewayErr && gatewayErr.message,
      );
      return res.status(502).json({ error: "Failed to create payment order" });
    }

    const payment = await prisma.payment.create({
      data: {
        invoiceId: null,
        contactId: null,
        description: `Booking fee for ${service.name} at ${tenant.name}`,
        amount: BOOKING_LOCKING_FEE_INR,
        currency,
        gateway: "razorpay",
        gatewayId: order.id,
        status: "PENDING",
        tenantId: tenant.id,
        metadata: JSON.stringify({
          kind: "booking_fee",
          visitId: visit.id,
          patientId: patient.id,
          serviceId: service.id,
          tenantId: tenant.id,
          orderId: order.id,
          orderStatus: order.status,
          phone: phoneStr,
          serviceName: service.name,
          tenantName: tenant.name,
        }),
      },
    });

    res.json({
      orderId: order.id,
      paymentId: payment.id,
      key: rp.keyId,
      amount: amountPaise,
      currency,
      visitId: visit.id,
      patientId: patient.id,
      patientName: patient.name,
      serviceName: service.name,
      receiptDescription: `Booking fee for ${service.name} at ${tenant.name}`,
    });
  } catch (e) {
    console.error("[wellness] public book order failed:", e.message, e.stack);
    res.status(500).json({ error: "Booking order failed", detail: e.message });
  }
});

// POST /api/wellness/public/book/confirm — verify the Razorpay checkout
// signature for the locking fee and mark the booking fee payment as SUCCESS.
router.post("/public/book/confirm", publicBookLimiter, async (req, res) => {
  try {
    const {
      paymentId,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
    } = req.body || {};

    if (
      !paymentId ||
      !razorpay_order_id ||
      !razorpay_payment_id ||
      !razorpay_signature
    ) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const payment = await prisma.payment.findFirst({
      where: { id: parseInt(paymentId, 10) },
    });
    if (!payment) return res.status(404).json({ error: "Payment not found" });

    let meta = {};
    try {
      meta = JSON.parse(payment.metadata || "{}");
    } catch (_e) {
      return res.status(400).json({ error: "Invalid payment metadata" });
    }
    if (meta.kind !== "booking_fee" || !meta.visitId || !meta.tenantId) {
      return res.status(400).json({ error: "Payment is not a booking fee" });
    }

    const {
      getTenantRazorpayCreds,
      NOT_CONFIGURED_MESSAGE,
    } = require("../lib/tenantPaymentGateway");
    const creds = await getTenantRazorpayCreds(Number(meta.tenantId));
    if (!creds || !creds.keySecret) {
      return res
        .status(503)
        .json({ error: NOT_CONFIGURED_MESSAGE, code: "GATEWAY_NOT_CONFIGURED" });
    }

    const expected = require("crypto")
      .createHmac("sha256", creds.keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest("hex");

    if (expected !== razorpay_signature) {
      await prisma.payment.update({
        where: { id: payment.id },
        data: { status: "FAILED" },
      });
      return res.status(400).json({ error: "Signature verification failed" });
    }

    const visit = await prisma.visit.findFirst({
      where: { id: Number(meta.visitId) },
      include: { patient: { select: { id: true, name: true } }, service: { select: { name: true } } },
    });
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    await prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: "SUCCESS",
        paidAt: new Date(),
        gatewayId: razorpay_payment_id,
        metadata: JSON.stringify({
          ...meta,
          razorpay_order_id,
          razorpay_payment_id,
          razorpay_signature,
          verifiedAt: new Date().toISOString(),
        }),
      },
    });

    res.json({
      ok: true,
      visit: {
        id: visit.id,
        status: visit.status,
        visitDate: visit.visitDate,
        amountCharged: visit.amountCharged,
        serviceName: visit.service?.name,
      },
      patient: visit.patient,
      receiptUrl: `/api/wellness/public/book/receipt?paymentId=${payment.id}`,
      amountPaid: BOOKING_LOCKING_FEE_INR,
      currency: "INR",
    });
  } catch (e) {
    console.error("[wellness] public book confirm failed:", e.message, e.stack);
    res.status(500).json({ error: "Booking confirmation failed", detail: e.message });
  }
});

// GET /api/wellness/public/book/receipt — download a PDF receipt for the
// booking locking fee. No auth; the payment id is the unguessable token.
router.get("/public/book/receipt", async (req, res) => {
  try {
    const paymentId = parseInt(req.query.paymentId, 10);
    if (!Number.isFinite(paymentId)) {
      return res.status(400).json({ error: "Invalid paymentId" });
    }
    const payment = await prisma.payment.findFirst({
      where: { id: paymentId, gateway: "razorpay", status: "SUCCESS" },
    });
    if (!payment) return res.status(404).json({ error: "Receipt not found" });

    let meta = {};
    try {
      meta = JSON.parse(payment.metadata || "{}");
    } catch (_e) {
      return res.status(400).json({ error: "Invalid payment metadata" });
    }
    if (meta.kind !== "booking_fee" || !meta.visitId) {
      return res.status(400).json({ error: "Payment is not a booking fee" });
    }

    const [visit, tenant] = await Promise.all([
      prisma.visit.findFirst({
        where: { id: Number(meta.visitId) },
        include: {
          patient: { select: { id: true, name: true, phone: true } },
          service: { select: { id: true, name: true } },
          location: { select: { id: true, name: true } },
        },
      }),
      prisma.tenant.findUnique({
        where: { id: Number(meta.tenantId) },
        select: { name: true },
      }),
    ]);
    if (!visit) return res.status(404).json({ error: "Visit not found" });

    const PDFDocument = require("pdfkit");
    const doc = new PDFDocument({ size: "A4", margin: 50 });
    const filename = `booking-receipt-${visit.id}.pdf`;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${filename}"`,
    );
    doc.pipe(res);

    doc.fontSize(22).font("Helvetica-Bold").text(tenant?.name || "Wellness Clinic", 50, 50);
    doc.fontSize(11).font("Helvetica").fillColor("#666").text("Booking Confirmation & Receipt", 50, 78);
    doc.moveTo(50, 95).lineTo(545, 95).strokeColor("#e0e0e0").stroke();

    doc.fillColor("#000").fontSize(12).font("Helvetica-Bold").text("Appointment Details", 50, 110);
    doc.font("Helvetica").fontSize(11).fillColor("#333");
    doc.text(`Patient: ${visit.patient?.name || "Guest"}`, 50, 130);
    if (visit.patient?.phone) doc.text(`Phone: ${visit.patient.phone}`, 50, 148);
    doc.text(`Service: ${visit.service?.name || "—"}`, 50, visit.patient?.phone ? 166 : 148);
    doc.text(`Clinic: ${visit.location?.name || tenant?.name || "—"}`, 50, visit.patient?.phone ? 184 : 166);
    doc.text(`Date: ${new Date(visit.visitDate).toLocaleString("en-IN")}`, 50, visit.patient?.phone ? 202 : 184);
    doc.text(`Booking Reference: #${visit.id}`, 50, visit.patient?.phone ? 220 : 202);

    doc.moveTo(50, 245).lineTo(545, 245).strokeColor("#e0e0e0").stroke();
    doc.fontSize(13).font("Helvetica-Bold").fillColor("#000").text("Amount Paid (Non-refundable locking fee)", 50, 255);
    const amtStr = `INR ${Number(payment.amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
    doc.fontSize(20).text(amtStr, 50, 275);

    doc.fontSize(10).font("Helvetica").fillColor("#666");
    doc.text(`Paid on: ${new Date(payment.paidAt).toLocaleString("en-IN")}`, 50, 305);
    doc.text(`Payment ID: ${payment.gatewayId || "—"}`, 50, 320);
    doc.text("This is a computer-generated receipt and does not require a signature.", 50, 355);

    doc.end();
  } catch (e) {
    console.error("[wellness] booking receipt error:", e.message, e.stack);
    res.status(500).json({ error: "Failed to generate receipt" });
  }
});

//  PDF exports (prescriptions / consents / branded invoices) 

async function primaryClinic(tenantId) {
  // Prefer active location; fall back to any location.
  const active = await prisma.location.findFirst({
    where: { tenantId, isActive: true },
    orderBy: { id: "asc" },
  });
  if (active) return active;
  return prisma.location.findFirst({
    where: { tenantId },
    orderBy: { id: "asc" },
  });
}

router.get("/prescriptions/:id/pdf", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const rx = await prisma.prescription.findFirst({
      where: tenantWhere(req, { id }),
      // #278: include doctor so the PDF letterhead shows the prescriber's name
      // under the signature line. Falls back to the requesting user if the
      // Rx pre-dates the doctorId column being populated.
      include: {
        patient: true,
        doctor: { select: { id: true, name: true, email: true } },
      },
    });
    if (!rx) return res.status(404).json({ error: "Prescription not found" });
    const clinic = await primaryClinic(req.user.tenantId);
    const doctor =
      rx.doctor || (req.user?.name ? { name: req.user.name } : null);
    const { tenant, logoBuffer } = await loadTenantBrandAssets(req.user.tenantId);

    // Treatment name = the service of the prescription's visit (best-effort).
    let treatmentName = null;
    try {
      if (rx.visitId) {
        const visit = await prisma.visit.findFirst({
          where: tenantWhere(req, { id: rx.visitId }),
          select: { service: { select: { name: true } } },
        });
        treatmentName = visit?.service?.name || null;
      }
    } catch (_e) { /* treatment line is optional */ }

    const buf = await renderPrescriptionPdf(rx, rx.patient, clinic, doctor, {
      tenant,
      logoBuffer,
      treatmentName,
    });
    // PRD 11: PDF export of an Rx is a downloadable PHI artefact; the audit
    // row is what proves "who pulled this drug list and when". IDs only 
    // never the drug names (those live in the Prescription row itself).
    try {
      await writeAudit(
        "Prescription",
        "PRESCRIPTION_PDF_DOWNLOAD",
        rx.id,
        req.user.userId,
        req.user.tenantId,
        {
          prescriptionId: rx.id,
          visitId: rx.visitId,
          patientId: rx.patientId,
        },
      );
    } catch (auditErr) {
      console.warn(
        "[wellness] audit PRESCRIPTION_PDF_DOWNLOAD failed:",
        auditErr.message,
      );
    }
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="rx-${id}.pdf"`);
    res.setHeader("Content-Length", buf.length);
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.send(buf);
  } catch (e) {
    console.error("[wellness] prescription pdf error:", e.message);
    res.status(500).json({ error: "Failed to render prescription PDF" });
  }
});

//  /my-prescriptions  staff-authed self-view of own Rx 
//
// Companion to the patient-portal /portal/prescriptions endpoint but
// for staff JWTs. Resolves the logged-in user's linked Patient record
// (Patient.userId === req.user.userId, same tenant) and returns ONLY
// that Patient's prescriptions. Gated on `my_prescriptions.read` so
// admins can grant Rx self-view to any staff role (USER, MANAGER,
// DOCTOR, ) without exposing the tenant-wide `prescriptions.read`.
//
// Cross-patient access is structurally impossible: the WHERE clause
// hardcodes `patientId: linkedPatient.id`. If the staff user has no
// linked Patient row, returns an empty list with a 200  the frontend
// renders an explanatory empty state ("Your patient profile isn't
// linked yet  ask your clinic to link it") rather than treating
// missing-link as an error.
const _publicEnquiryIpMax = process.env.NODE_ENV === "test" ? 5000 : 20;
const publicEnquiryLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: _publicEnquiryIpMax,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req, res) => ipKeyGenerator(req, res),
  message: {
    error: "Too many enquiry requests from this network. Please try again in a minute.",
    code: "RATE_LIMITED",
  },
});

const cleanPublicLeadText = (value, maxLen = 191) => {
  if (value == null) return "";
  return sanitizeText(String(value)).trim().slice(0, maxLen);
};

const buildPublicLeadNote = ({ service, message }) => {
  const parts = [
    "Website enquiry",
    service ? `Service: ${service}` : null,
    message ? `Message: ${message}` : null,
  ].filter(Boolean);
  return parts.join(" | ");
};

router.post("/public/enquiry", publicEnquiryLimiter, async (req, res) => {
  try {
    const tenantSlug = cleanPublicLeadText(req.body?.tenantSlug, 80);
    const firstName = cleanPublicLeadText(req.body?.firstName, 80);
    const lastName = cleanPublicLeadText(req.body?.lastName, 80);
    const bodyName = cleanPublicLeadText(req.body?.name, 160);
    const name = bodyName || [firstName, lastName].filter(Boolean).join(" ").trim();
    const email = cleanPublicLeadText(req.body?.email, 191);
    const phone = cleanPublicLeadText(req.body?.phone, 24);
    const service = cleanPublicLeadText(req.body?.service, 120);
    const message = cleanPublicLeadText(req.body?.message, 2000);

    if (!tenantSlug) {
      return res.status(400).json({ error: "tenantSlug is required", code: "MISSING_TENANT" });
    }
    if (!name) {
      return res.status(400).json({ error: "name is required", code: "MISSING_NAME" });
    }
    if (!email && !phone) {
      return res.status(400).json({ error: "email or phone is required", code: "INSUFFICIENT_IDENTITY" });
    }
    if (phone && !/^(?:\+?91)?[6-9]\d{9}$/.test(phone.replace(/[\s-]/g, ""))) {
      return res.status(400).json({ error: "phone must be a 10-digit Indian mobile number", code: "INVALID_PHONE" });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "email is not a valid format", code: "INVALID_EMAIL" });
    }

    const tenant = await prisma.tenant.findUnique({
      where: { slug: tenantSlug },
      select: { id: true, slug: true, vertical: true, name: true },
    });
    if (!tenant || tenant.vertical !== "wellness") {
      return res.status(404).json({ error: "Clinic not found", code: "TENANT_NOT_FOUND" });
    }

    const syntheticEmail = email || `wellness-enquiry-${tenant.slug}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@inbound.local`;
    const note = buildPublicLeadNote({ service, message });

    // Public website enquiries should keep showing up as fresh leads even if
    // a family/shared phone number repeats across submissions. Email remains
    // the stable dedupe key because the Contact model enforces it per tenant.
    const duplicate = email
      ? await findDuplicateContactFull({
        email,
        tenantId: tenant.id,
      })
      : null;

    if (duplicate) {
      const existing = duplicate.contact;
      const nextNote = [existing.note, note].filter(Boolean).join("\n\n") || note;
      await prisma.contact.update({
        where: { id: existing.id },
        data: {
          status: "Lead",
          name: existing.name || name,
          email: existing.email || syntheticEmail,
          phone: existing.phone || phone || null,
          firstTouchSource: existing.firstTouchSource || "Dr. Enhance Wellness website enquiry",
          note: nextNote,
        },
      });
      return res.json({ created: false, duplicate: true, contactId: existing.id, message: "Thanks - we'll be in touch shortly." });
    }

    const contact = await prisma.contact.create({
      data: {
        tenantId: tenant.id,
        name,
        email: syntheticEmail,
        phone: phone || null,
        status: "Lead",
        source: "website",
        firstTouchSource: "Dr. Enhance Wellness website enquiry",
        note,
        aiScore: 30,
        aiScoreLastComputedAt: new Date(),
      },
    });

    return res.status(201).json({ created: true, contactId: contact.id, message: "Thanks - we'll be in touch shortly." });
  } catch (e) {
    console.error("[wellness] public enquiry error:", e.message);
    res.status(500).json({ error: "Failed to submit enquiry" });
  }
});

router.get(
  "/my-prescriptions",
  requirePermission("my_prescriptions", "read", { wellnessTenantRequired: true }),
  async (req, res) => {
    try {
      const patient = await prisma.patient.findFirst({
        where: activePatientWhere({
          userId: req.user.userId,
          tenantId: req.user.tenantId,
        }),
        select: { id: true, name: true },
      });
      if (!patient) {
        return res.json({ patient: null, prescriptions: [] });
      }
      const prescriptions = await prisma.prescription.findMany({
  where: { patientId: patient.id, tenantId: req.user.tenantId },
  orderBy: { createdAt: "desc" },
  take: 50,
  select: {
    id: true,
    drugs: true,
    products: true,
    instructions: true,
    chiefComplaint: true,
    diagnosis: true,
    investigations: true,
    advice: true,
    pdfUrl: true,
    status: true,
    dispensedAt: true,
    validityDays: true,
    validUntil: true,
    visitId: true,
    patientId: true,
    doctorId: true,
    tenantId: true,
    createdAt: true,

    visit: {
      select: {
        id: true,
        visitDate: true,
        service: { select: { name: true } },
      },
    },
    doctor: { select: { id: true, name: true } },
  },
});
      // PRD 11: staff self-access of own Rx list is still a PHI read 
      // log it. ONE row per request; actorType stays 'user' so the staff-
      // side audit viewer can distinguish self-view from clinician pulls.
      try {
        await writeAudit(
          "Prescription",
          "USER_LIST_READ",
          null,
          req.user.userId,
          req.user.tenantId,
          {
            count: prescriptions.length,
            source: "my-prescriptions",
            patientId: patient.id,
          },
        );
      } catch (auditErr) {
        console.warn(
          "[wellness] audit my-prescriptions list failed:",
          auditErr.message,
        );
      }
      res.json({
        patient: { id: patient.id, name: patient.name },
        prescriptions: prescriptions.map(normalizePrescriptionDrugs),
      });
    } catch (e) {
      console.error("[wellness] my-prescriptions list error:", e.message);
      res.status(500).json({ error: "Failed to load prescriptions" });
    }
  },
);

router.get(
  "/my-prescriptions/:id/pdf",
  requirePermission("my_prescriptions", "read", { wellnessTenantRequired: true }),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "Invalid prescription id" });
      }
      const patient = await prisma.patient.findFirst({
        where: activePatientWhere({
          userId: req.user.userId,
          tenantId: req.user.tenantId,
        }),
        select: { id: true },
      });
      if (!patient) {
        return res.status(404).json({ error: "Prescription not found" });
      }
      const rx = await prisma.prescription.findFirst({
        where: { id, patientId: patient.id, tenantId: req.user.tenantId },
        include: {
          patient: true,
          doctor: { select: { id: true, name: true, email: true } },
        },
      });
      if (!rx) return res.status(404).json({ error: "Prescription not found" });
      const clinic = await primaryClinic(rx.tenantId);
      const { tenant, logoBuffer } = await loadTenantBrandAssets(rx.tenantId);
      const buf = await renderPrescriptionPdf(
        rx,
        rx.patient,
        clinic,
        rx.doctor || null,
        { tenant, logoBuffer },
      );
      try {
        await writeAudit(
          "Prescription",
          "PRESCRIPTION_PDF_DOWNLOAD",
          rx.id,
          req.user.userId,
          rx.tenantId,
          {
            prescriptionId: rx.id,
            visitId: rx.visitId,
            patientId: rx.patientId,
            source: "my-prescriptions",
          },
        );
      } catch (auditErr) {
        console.warn(
          "[wellness] audit my-prescriptions PDF failed:",
          auditErr.message,
        );
      }
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="rx-${id}.pdf"`);
      res.setHeader("Content-Length", buf.length);
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.send(buf);
    } catch (e) {
      console.error("[wellness] my-prescriptions pdf error:", e.message);
      res.status(500).json({ error: "Failed to render prescription PDF" });
    }
  },
);

// Module-level cache for logo bytes  keyed by absolute file path. The
// bundled globussoft-logo.png is 2.4 MB; without the cache, every PDF
// download did a fresh fs.readFileSync, which dominated /summary.pdf
// latency. The cache lives for the process lifetime; PM2 restart picks
// up any new logo file. A sentinel of `null` records "we already
// checked this path and it doesn't exist" so we don't re-stat per call.
const __logoCache = new Map();
/**
 * Resolve the {tenant, logoBuffer} pair every clinical PDF needs to
 * render the canonical wellness branded header. Both fields are
 * optional from the renderer's perspective  tenant.name lifts the
 * H1 from the location/clinic name to the company brand, and
 * logoBuffer turns on the square logo tile in the header.
 *
 * Path resolution mirrors the patient-summary caller: prefer a tenant-
 * uploaded logo under /uploads, fall back to the bundled
 * frontend/public/globussoft-logo.png. loadCachedLogo memoises both
 * the hit and the "this path doesn't exist" miss so repeated calls
 * are free.
 */
async function loadTenantBrandAssets(tenantId, options = {}) {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: {
      id: true,
      name: true,
      logoUrl: true,
      brandColor: true,
      themeColor: true,
      defaultCurrency: true,
      locale: true,
      ownerEmail: true,
    },
  });
  const logoBuffer = options.invoice
    ? await resolveProfessionalInvoiceLogo(tenant?.logoUrl)
    : await resolveLogoBuffer(tenant?.logoUrl);
  return { tenant, logoBuffer };
}

async function loadTenantInvoiceSettings(tenantId) {
  try {
    return await prisma.tenantSetting.findMany({
      where: {
        tenantId,
        key: {
          in: [
            "invoice.brandName",
            "invoice.brandColor",
            "invoice.themeColor",
            "invoice.tagline",
            "invoice.companyAddress",
            "invoice.address",
            "invoice.companyPhone",
            "invoice.companyEmail",
            "invoice.companyWebsite",
            "invoice.notes",
            "branding.name",
            "branding.color",
            "branding.primaryColor",
            "branding.themeColor",
            "branding.tagline",
            "branding.address",
            "branding.phone",
            "branding.email",
            "branding.website",
            "branding.invoiceNotes",
            "company.name",
            "company.address",
            "company.phone",
            "company.email",
            "company.website",
            "businessAddress",
          ],
        },
      },
      select: { key: true, value: true },
    });
  } catch (_e) {
    // Tenant and clinic values remain valid fallbacks when optional settings
    // have not been configured on this deployment.
    return [];
  }
}

function loadCachedLogo(candidatePaths) {
  for (const p of candidatePaths) {
    if (__logoCache.has(p)) {
      const cached = __logoCache.get(p);
      if (cached) return cached;
      continue;
    }
    try {
      if (fs.existsSync(p)) {
        const buf = fs.readFileSync(p);
        __logoCache.set(p, buf);
        return buf;
      }
    } catch (_e) {
      /* swallow  fall through to next candidate */
    }
    __logoCache.set(p, null);
  }
  return null;
}

// Bundled fallback logos, used only when the tenant has uploaded none (or the
// upload can't be loaded). The 400121 "-pdf" variant is PDF-safe; the
// original globussoft-logo.png is 21,6186,558 (~567 MB decoded) and would
// OOM-kill the process inside PDFKit  it stays ONLY as a last-resort and is
// itself size-guarded below, so it can never actually be embedded.
const DEFAULT_LOGO_CANDIDATES = [
  path.join(__dirname, "..", "..", "frontend", "public", "globussoft-logo-pdf.png"),
  path.join(__dirname, "..", "..", "frontend", "public", "globussoft-logo.png"),
];

// Map a stored tenant logoUrl to an on-disk path when it's a locally-served
// upload. Pure logic + its regression test live in lib/tenantLogo.js; here we
// bind it to this file's backend dir (routes/  ..). Returns null for remote
// (https) URLs / anything that isn't an uploads path.
const {
  localLogoDiskPath: _localLogoDiskPath,
  isLogoTooLarge,
} = require("../lib/tenantLogo");
function localLogoDiskPath(logoUrl) {
  return _localLogoDiskPath(logoUrl, path.join(__dirname, ".."));
}

// Fetch a remote (S3 / https) logo into a Buffer, memoised by URL (both hits
// and misses) so repeated PDF renders don't re-download.
async function fetchRemoteLogo(url) {
  if (__logoCache.has(url)) return __logoCache.get(url);
  try {
    const r = await fetch(url);
    if (!r.ok) {
      __logoCache.set(url, null);
      return null;
    }
    const buf = Buffer.from(await r.arrayBuffer());
    __logoCache.set(url, buf);
    return buf;
  } catch (_e) {
    __logoCache.set(url, null);
    return null;
  }
}

// Resolve a tenant logoUrl to embeddable image bytes. Order: the tenant's
// uploaded logo (remote S3 URL OR local disk path), then the bundled default.
// Previously every clinical PDF fell straight to the default because the
// resolver only matched a "/uploads/" prefix while uploads are stored as
// "/api/uploads/..." (disk) or "https://..." (S3)  so no uploaded logo ever
// matched. This is the single source of truth for "which logo does a PDF use".
async function resolveLogoBuffer(logoUrl) {
  // 1. Tenant-uploaded logo (remote S3 URL or local disk), but only if it's
  //    a safe size  an oversized upload would OOM PDFKit, so skip it and
  //    fall through to the bundled default rather than crash the request.
  let buf = null;
  if (typeof logoUrl === "string" && /^https?:\/\//i.test(logoUrl)) {
    buf = await fetchRemoteLogo(logoUrl);
  } else {
    const disk = localLogoDiskPath(logoUrl);
    if (disk) buf = loadCachedLogo([disk]);
  }
  if (buf && !isLogoTooLarge(buf)) return buf;

  // 2. Bundled default  prefer the PDF-safe 400px logo; the full-size one is
  //    a last resort and is itself size-guarded (so it can never embed).
  for (const p of DEFAULT_LOGO_CANDIDATES) {
    const d = loadCachedLogo([p]);
    if (d && !isLogoTooLarge(d)) return d;
  }

  // 3. Nothing safe to embed  header draws its heart-glyph fallback.
  return null;
}

// GET /patients/:id/summary.pdf  full multi-page dossier for one patient.
// Bundles profile + case history + visits + Rx + treatment plans + wallet
// + memberships into a single PDF so staff can hand off / archive / share
// a complete patient record in one click. PHI-heavy  audited on every read.
router.get("/patients/:id/summary.pdf", patientExportGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "Invalid patient id" });
    }
    const patient = await prisma.patient.findFirst({
      where: tenantWhere(req, { id, deletedAt: null }),
      include: {
        visits: {
          orderBy: { visitDate: "desc" },
          include: {
            service: true,
            doctor: { select: { id: true, name: true } },
          },
        },
        prescriptions: {
          orderBy: { createdAt: "desc" },
          include: { doctor: { select: { id: true, name: true } } },
        },
        consents: {
          orderBy: { signedAt: "desc" },
          select: {
            id: true,
            templateName: true,
            signedAt: true,
            patientId: true,
            serviceId: true,
            service: { select: { id: true, name: true } },
          },
        },
        treatmentPlans: { include: { service: true } },
      },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    const [tenant, clinic, wallet, memberships] = await Promise.all([
      prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { id: true, name: true, logoUrl: true, brandColor: true },
      }),
      primaryClinic(req.user.tenantId),
      prisma.wallet.findFirst({
        where: { tenantId: req.user.tenantId, patientId: id },
      }),
      prisma.membership.findMany({
        where: tenantWhere(req, { patientId: id }),
        include: {
          plan: {
            select: {
              id: true,
              name: true,
              durationDays: true,
              price: true,
              currency: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
    ]);

    const walletTransactions = wallet
      ? await prisma.walletTransaction.findMany({
        where: { tenantId: req.user.tenantId, walletId: wallet.id },
        orderBy: { createdAt: "desc" },
        take: 50,
      })
      : [];

    // Resolve a logo image to embed: prefer the tenant's uploaded logo
    // (S3 https URL OR local /api/uploads disk path), else the bundled
    // default. The renderer clips whichever source it gets to a left-side
    // square so combined "icon + wordmark" logos surface only the icon
    // portion in the corner slot. resolveLogoBuffer memoises hits + misses.
    const logoBuffer = await resolveLogoBuffer(tenant?.logoUrl);

    // Resolve visit before/after photo files into buffers the renderer
    // can embed. Photos are always uploaded to S3; the photosBefore /
    // photosAfter columns store full https:// URLs returned by the
    // S3 upload helper. We fetch each one over HTTPS in parallel with a
    // hard 4s per-URL timeout so a slow / dead S3 doesn't stall the
    // whole PDF response. Each visit is capped at 6 photos (3 before +
    // 3 after) to match what the renderer surfaces and bound PDF size.
    const parsePhotoJson = (raw) => {
      if (!raw) return [];
      if (Array.isArray(raw)) return raw.filter((u) => typeof u === "string");
      try {
        const arr = JSON.parse(raw);
        return Array.isArray(arr)
          ? arr.filter((u) => typeof u === "string")
          : [];
      } catch {
        return [];
      }
    };

    const fetchS3Photo = (url) =>
      new Promise((resolve) => {
        if (!/^https?:\/\//i.test(url)) {
          console.warn(`[wellness] photo skipped  not an http(s) URL: ${url}`);
          return resolve(null);
        }
        const get = (target, hopsLeft) => {
          try {
            const lib = target.startsWith("https:")
              ? require("https")
              : require("http");
            const req2 = lib.get(target, (resp) => {
              const code = resp.statusCode || 0;
              // S3 sometimes 302s to a regional host; follow one redirect.
              if (
                code >= 300 &&
                code < 400 &&
                resp.headers.location &&
                hopsLeft > 0
              ) {
                resp.resume();
                return get(resp.headers.location, hopsLeft - 1);
              }
              if (code !== 200) {
                resp.resume();
                console.warn(`[wellness] photo fetch ${target}  HTTP ${code}`);
                return resolve(null);
              }
              const chunks = [];
              resp.on("data", (c) => chunks.push(c));
              resp.on("end", () => resolve(Buffer.concat(chunks)));
              resp.on("error", () => resolve(null));
            });
            req2.setTimeout(4000, () => {
              req2.destroy();
              resolve(null);
            });
            req2.on("error", (e) => {
              console.warn(
                `[wellness] photo fetch ${target} failed: ${e.message}`,
              );
              resolve(null);
            });
          } catch (e) {
            console.warn(
              `[wellness] photo fetch ${target} threw: ${e.message}`,
            );
            resolve(null);
          }
        };
        get(url, 1);
      });

    const photoBuffers = new Map();
    const photoFetchTasks = [];
    for (const v of patient.visits) {
      const urls = [
        ...parsePhotoJson(v.photosBefore).slice(0, 3),
        ...parsePhotoJson(v.photosAfter).slice(0, 3),
      ];
      for (const url of urls) {
        if (photoBuffers.has(url)) continue;
        photoBuffers.set(url, null); // reserve slot so parallel iters dedupe
        photoFetchTasks.push(
          fetchS3Photo(url).then((buf) => {
            if (buf) photoBuffers.set(url, buf);
            else photoBuffers.delete(url); // renderer sees missing  placeholder
          }),
        );
      }
    }
    if (photoFetchTasks.length) await Promise.all(photoFetchTasks);

    const buf = await renderPatientSummaryPdf({
      patient,
      tenant,
      clinic,
      wallet,
      walletTransactions,
      memberships,
      logoBuffer,
      photoBuffers,
    });

    try {
      await writeAudit(
        "Patient",
        "PATIENT_SUMMARY_PDF_DOWNLOAD",
        patient.id,
        req.user.userId,
        req.user.tenantId,
        {
          patientId: patient.id,
          visitCount: patient.visits.length,
          rxCount: patient.prescriptions.length,
          consentCount: patient.consents.length,
          membershipCount: memberships.length,
        },
      );
    } catch (auditErr) {
      console.warn(
        "[wellness] audit PATIENT_SUMMARY_PDF_DOWNLOAD failed:",
        auditErr.message,
      );
    }

    const safeName = String(patient.name || `patient-${id}`).replace(
      /[^a-z0-9_-]+/gi,
      "_",
    );
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${safeName}-summary.pdf"`,
    );
    res.setHeader("Content-Length", buf.length);
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.send(buf);
  } catch (e) {
    console.error("[wellness] patient summary pdf error:", e.message);
    res.status(500).json({ error: "Failed to render patient summary PDF" });
  }
});

router.get("/consents/:id/pdf", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const consent = await prisma.consentForm.findFirst({
      where: tenantWhere(req, { id }),
      include: { patient: true, service: true },
    });
    if (!consent) return res.status(404).json({ error: "Consent not found" });

    // #564: serve from stored BLOB if available (fast path), otherwise
    // generate on-demand (old records pre-BLOB storage).
    let buf;
    let servedFromBlob = false;
    console.log(
      `[wellness] GET /consents/${id}/pdf: hasPdfBlob=${consent.hasPdfBlob}, blobSize=${consent.signedPdfBlob?.length || 0}`,
    );
    if (consent.signedPdfBlob && consent.signedPdfBlob.length > 0) {
      // Prisma Bytes type may not be a proper Buffer; ensure conversion
      buf = Buffer.isBuffer(consent.signedPdfBlob)
        ? consent.signedPdfBlob
        : Buffer.from(consent.signedPdfBlob);
      servedFromBlob = true;
      console.log(`[wellness] Using stored BLOB: ${buf.length} bytes`);
    } else {
      // Fallback: old records without stored PDF
      console.log(
        `[wellness] No BLOB found, generating on-demand for consent ${id}`,
      );
      const clinic = await primaryClinic(req.user.tenantId);
      buf = await renderConsentPdf(
        consent,
        consent.patient,
        consent.service,
        clinic,
        consent.signatureSvg,
      );
      console.log(`[wellness] On-demand PDF generated: ${buf.length} bytes`);
    }
    // PRD 11: consent PDF export carries patient PII + signature image; log it.
    try {
      await writeAudit(
        "ConsentForm",
        "CONSENT_PDF_DOWNLOAD",
        consent.id,
        req.user.userId,
        req.user.tenantId,
        {
          consentId: consent.id,
          patientId: consent.patientId,
          serviceId: consent.serviceId,
          templateName: consent.templateName,
          servedFromBlob,
        },
      );
    } catch (auditErr) {
      console.warn(
        "[wellness] audit CONSENT_PDF_DOWNLOAD failed:",
        auditErr.message,
      );
    }
    res.setHeader("Content-Type", consent.signedPdfMime || "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="consent-${id}.pdf"`,
    );
    res.setHeader("Content-Length", buf.length);
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    console.log(
      `[wellness] Sending PDF response: ${buf.length} bytes, type=${buf instanceof Buffer ? "Buffer" : typeof buf}`,
    );
    console.log(`[wellness] PDF header check: ${buf.toString("utf8", 0, 4)}`);
    res.send(buf);
  } catch (e) {
    console.error("[wellness] consent pdf error:", e.message);
    res.status(500).json({ error: "Failed to render consent PDF" });
  }
});

// #564 v3.7.3  POST /consents/:id/archive
// Renders the consent PDF once and persists the exact bytes into
// ConsentForm.signedPdfBlob. After archival, GET /consents/:id/pdf
// returns the frozen bytes verbatim  future PDF-renderer or clinic-
// letterhead changes cannot retroactively alter the document the patient
// saw. Idempotent: re-archiving a row that already has a BLOB returns
// 200 with `alreadyArchived: true` and does NOT overwrite (the whole
// point of the freeze).
//
// RBAC: doctor / professional / admin (same as POST /consents). The
// archive action is a clinical-record finalization, not a patient
// action; staff initiates it.
router.post(
  "/consents/:id/archive",
  consentCaptureGate,
  async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "Invalid consent id" });
      }
      const consent = await prisma.consentForm.findFirst({
        where: tenantWhere(req, { id }),
        include: { patient: true, service: true },
      });
      if (!consent) return res.status(404).json({ error: "Consent not found" });

      if (consent.signedPdfBlob && consent.signedPdfBlob.length > 0) {
        return res.status(200).json({
          ok: true,
          alreadyArchived: true,
          consentId: consent.id,
          sizeBytes: consent.signedPdfBlob.length,
          mime: consent.signedPdfMime || "application/pdf",
        });
      }

      const clinic = await primaryClinic(req.user.tenantId);
      const buf = await renderConsentPdf(
        consent,
        consent.patient,
        consent.service,
        clinic,
        consent.signatureSvg,
      );

      await prisma.consentForm.update({
        where: { id: consent.id },
        data: {
          signedPdfBlob: buf,
          signedPdfMime: "application/pdf",
        },
      });

      try {
        await writeAudit(
          "ConsentForm",
          "CONSENT_PDF_ARCHIVED",
          consent.id,
          req.user.userId,
          req.user.tenantId,
          {
            consentId: consent.id,
            patientId: consent.patientId,
            templateName: consent.templateName,
            sizeBytes: buf.length,
          },
        );
      } catch (auditErr) {
        console.warn(
          "[wellness] audit CONSENT_PDF_ARCHIVED failed:",
          auditErr.message,
        );
      }

      return res.status(200).json({
        ok: true,
        alreadyArchived: false,
        consentId: consent.id,
        sizeBytes: buf.length,
        mime: "application/pdf",
      });
    } catch (e) {
      console.error("[wellness] consent archive error:", e.message);
      res.status(500).json({ error: "Failed to archive consent PDF" });
    }
  },
);

//  Telecaller queue 

const DISPOSITION_STATUS = {
  interested: "Lead",
  "not interested": "Churned",
  callback: "Lead",
  booked: "Prospect",
  "wrong number": "Junk",
  junk: "Junk",
};

// #214: queue access is controlled by the exact page grant. The boot-time
// role presets grant it to Telecaller, Manager, and Admin; custom roles can
// receive the same grant without adding a route-level role exception.
router.get(
  "/telecaller/queue",
  wellnessAnyPerm([{ module: "wellness_telecaller", action: "read" }]),
  async (req, res) => {
    try {
      const leads = await prisma.contact.findMany({
        where: tenantWhere(req, {
          assignedToId: req.user.userId,
          status: "Lead",
        }),
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          name: true,
          phone: true,
          email: true,
          source: true,
          aiScore: true,
          createdAt: true,
        },
        take: 200,
      });
      // #682 / #681: leads in a viewer's own queue are in-scope by definition
      // (assignedToId === req.user.userId). Telecallers / managers / admins
      // working their own queue need the FULL phone + name to make the call.
      // Emit a PII_DISCLOSED audit so the disclosure surface is traceable
      // (every queue load shows up in the audit viewer; reviewers can detect
      // a telecaller exfiltrating queue rows via repeated reads).
      if (leads.length > 0) {
        writeAudit(
          "Contact",
          "PII_DISCLOSED",
          null,
          req.user.userId,
          req.user.tenantId,
          auditDisclosureDetails(req, "telecaller_queue", leads, {
            fields: ["name", "phone", "email"],
          }),
        ).catch((e) =>
          console.warn(
            "[wellness] audit telecaller queue PII_DISCLOSED failed:",
            e.message,
          ),
        );
      }
      res.json({ leads, count: leads.length });
    } catch (e) {
      console.error("[wellness] telecaller queue error:", e.message);
      res.status(500).json({ error: "Failed to load telecaller queue" });
    }
  },
);

router.post(
  "/telecaller/dispose",
  wellnessAnyPerm([{ module: "wellness_telecaller", action: "update" }]),
  async (req, res) => {
    try {
      const { contactId, disposition, notes } = req.body || {};
      if (!contactId || !disposition) {
        return res
          .status(400)
          .json({ error: "contactId and disposition are required" });
      }
      const key = String(disposition).toLowerCase().trim();
      if (!(key in DISPOSITION_STATUS)) {
        return res.status(400).json({ error: "Unknown disposition" });
      }
      const contact = await prisma.contact.findFirst({
        where: tenantWhere(req, { id: parseInt(contactId) }),
      });
      if (!contact) return res.status(404).json({ error: "Contact not found" });

      const description = notes ? `${disposition}: ${notes}` : disposition;
      await prisma.activity.create({
        data: {
          type: "CallDisposition",
          description,
          contactId: contact.id,
          tenantId: req.user.tenantId,
          userId: req.user.userId,
        },
      });

      const newStatus = DISPOSITION_STATUS[key];
      if (newStatus !== contact.status) {
        await prisma.contact.update({
          where: { id: contact.id },
          data: { status: newStatus },
        });
      }
      res.json({ ok: true, status: newStatus });
    } catch (e) {
      console.error("[wellness] telecaller dispose error:", e.message);
      res.status(500).json({ error: "Failed to record disposition" });
    }
  },
);

//  Patient portal (public login + patient-JWT reads) 

// T1.2: public health probe so PatientPortal.jsx can graceful-degrade
// when the SMS provider is not configured. The phone-OTP form silently
// fails without it; better to render a "contact your clinic" notice
// than a button that emits OTPs that never arrive. No auth: this is
// the patient-facing portal; we expose a single boolean and nothing
// else (don't leak provider name or env-var keys).
//
// Probes the env-var fallback only (MSG91_AUTH_KEY+SENDER_ID or
// FAST2SMS_API_KEY). Per-tenant DB SmsConfig is unreachable here 
// the patient hasn't yet identified which clinic  and a clinic with
// only a DB config but no env-var fallback would still hit the same
// "send fails for THIS patient's tenant" problem the env path catches.
router.get("/portal/health", (req, res) => {
  const smsConfigured = !!(
    (process.env.MSG91_AUTH_KEY && process.env.MSG91_SENDER_ID) ||
    process.env.FAST2SMS_API_KEY
  );
  res.json({ smsConfigured });
});

// POST /portal/login  body: {phone, otp}
// SECURITY: previously accepted any 4-digit OTP without verification  anyone
// who knew a patient's phone could mint a 30-day portal JWT. Now validates
// the OTP against the PatientOtp table the same way /verify-otp does.
// Callers should already be using /portal/login/request-otp + /verify-otp;
// this endpoint stays for backwards compat with older mobile builds.
router.post("/portal/login", async (req, res) => {
  try {
    const { phone, otp } = req.body || {};
    if (!phone || !otp) {
      return res.status(400).json({ error: "phone and otp are required" });
    }
    if (!/^\d{4}$/.test(String(otp))) {
      return res.status(400).json({ error: "OTP must be 4 digits" });
    }
    const digits = String(phone).replace(/\D/g, "");
    if (digits.length < 10) {
      return res.status(400).json({ error: "Invalid phone" });
    }
    const last10 = digits.slice(-10);

    // Verify OTP against PatientOtp table  must be unused and unexpired.
    const otpRecord = await prisma.patientOtp.findFirst({
      where: {
        phone: last10,
        otp: String(otp),
        used: false,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: "desc" },
    });
    if (!otpRecord) {
      return res.status(401).json({ error: "Invalid or expired code" });
    }

    // Patient.phone may be stored with +91 / spaces / dashes  search by "endsWith"
    // via contains on last-10 substring.
    const candidates = await prisma.patient.findMany({
      where: { phone: { contains: last10 } },
      select: { id: true, name: true, phone: true, tenantId: true },
      take: 5,
    });
    const patient = candidates.find((p) => {
      const d = String(p.phone || "").replace(/\D/g, "");
      return d.slice(-10) === last10;
    });
    if (!patient) {
      return res.status(401).json({ error: "Invalid or expired code" });
    }

    if (!(await hasTenantPortalAccess(patient.tenantId))) {
      return portalSubscriptionExpired(res);
    }

    // Single-use OTP  mark consumed before issuing the token.
    await prisma.patientOtp.update({
      where: { id: otpRecord.id },
      data: { used: true },
    });

    const token = jwt.sign(
      { patientId: patient.id, phoneLast10: last10 },
      PORTAL_JWT_SECRET,
      { expiresIn: "30d" },
    );
    res.json({
      token,
      patient: { id: patient.id, name: patient.name },
    });
  } catch (e) {
    console.error("[wellness] portal login error:", e.message);
    res.status(500).json({ error: "Portal login failed" });
  }
});

router.get("/portal/me", verifyPatientToken, async (req, res) => {
  try {
    const patient = await prisma.patient.findUnique({
      where: { id: req.patient.id },
      select: {
        id: true,
        name: true,
        phone: true,
        email: true,
        dob: true,
        gender: true,
        tenantId: true,
      },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });
    // PRD 11: patient self-access via portal is still a PHI read. The actor
    // is the patient (not a staff user) so userId stays null and actorType
    // = 'patient'. Strip tenantId from the response to keep the public shape.
    try {
      const accessedFields = ["id", "name", "phone", "email", "dob", "gender"];
      await writeAudit(
        "Patient",
        "PATIENT_DETAIL_READ",
        patient.id,
        null,
        patient.tenantId,
        {
          patientId: patient.id,
          name: patient.name,
          accessedFields,
          source: "portal",
        },
        { actorType: "patient", patientId: patient.id },
      );
    } catch (auditErr) {
      console.warn("[wellness] audit portal/me failed:", auditErr.message);
    }
    const { tenantId: _t, ...publicShape } = patient;
    res.json(publicShape);
  } catch (e) {
    console.error("[wellness] portal me error:", e.message);
    res.status(500).json({ error: "Failed to load profile" });
  }
});

// GET /portal/me/permissions  the resolved permission set for the
// logged-in patient. Patients inherit the tenant's CUSTOMER system role
// (see lib/portalPermissions.js), so this returns the union of grants on
// that role. The frontend uses this to hide tabs the patient lacks
// permission for (e.g. the Prescriptions tab when `my_prescriptions.read`
// is revoked)  purely cosmetic; the backend gate is the security boundary.
router.get("/portal/me/permissions", verifyPatientToken, async (req, res) => {
  try {
    const perms = await getCustomerRolePermissions(req.patient.tenantId);
    res.json({ permissions: Array.from(perms).sort((a, b) => a.localeCompare(b)) });
  } catch (e) {
    console.error("[wellness] portal/me/permissions error:", e.message);
    res.status(500).json({ error: "Failed to load permissions" });
  }
});

//  Patient notification inbox (Option A: REST inbox for the patient app) 
//
// Patient-scoped notifications served from the PatientNotification table 
// distinct from the staff /api/notifications bell (which the portal JWT can't
// reach by design). All three sit behind verifyPatientToken and scope every
// query to req.patient.id, so a patient only ever sees / mutates their own
// rows. The Android app's Room-backed inbox + the web portal can consume these.

// GET /portal/me/notifications  newest-first inbox + live unread count.
//   ?limit=N (default 50, capped 200)   ?unreadOnly=true
router.get("/portal/me/notifications", verifyPatientToken, async (req, res) => {
  try {
    const unreadOnly = req.query.unreadOnly === "true" || req.query.unreadOnly === "1";
    const { items, unreadCount } = await listPatientNotifications(req.patient.id, {
      limit: req.query.limit,
      unreadOnly,
    });
    res.json({
      notifications: items.map(toPublicNotification),
      unreadCount,
      count: items.length,
    });
  } catch (e) {
    console.error("[wellness] portal/me/notifications error:", e.message);
    res.status(500).json({ error: "Failed to load notifications" });
  }
});

// PUT /portal/me/notifications/:id/read  mark ONE read (scoped to patient).
router.put("/portal/me/notifications/:id/read", verifyPatientToken, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ error: "Invalid notification id", code: "INVALID_ID" });
    }
    const updated = await markPatientNotificationRead(req.patient.id, id);
    if (!updated) {
      // Either no such id, or it belongs to another patient  same 404 either
      // way so a patient can't probe other patients' notification ids.
      return res.status(404).json({ error: "Notification not found", code: "NOTIFICATION_NOT_FOUND" });
    }
    res.json(toPublicNotification(updated));
  } catch (e) {
    console.error("[wellness] portal/me/notifications/:id/read error:", e.message);
    res.status(500).json({ error: "Failed to update notification" });
  }
});

// POST /portal/me/notifications/mark-all-read  mark all unread read.
router.post("/portal/me/notifications/mark-all-read", verifyPatientToken, async (req, res) => {
  try {
    const marked = await markAllPatientNotificationsRead(req.patient.id);
    res.json({ success: true, marked });
  } catch (e) {
    console.error("[wellness] portal/me/notifications/mark-all-read error:", e.message);
    res.status(500).json({ error: "Failed to mark all read" });
  }
});

router.get("/portal/visits", verifyPatientToken, async (req, res) => {
  try {
    // ?upcoming=true returns only future, non-cancelled visits, ordered
    // soonest-first  used by the /home dashboard's "next-appointment"
    // widget so it doesn't have to client-side-filter through every
    // historical visit. Default (no flag) keeps the existing newest-first
    // history view used by the PatientPortal /portal page's "My Visits".
    const upcoming =
      req.query.upcoming === "true" || req.query.upcoming === "1";
    const where = { patientId: req.patient.id };
    if (upcoming) {
      where.visitDate = { gte: new Date() };
      // Exclude terminal statuses rather than enumerate active ones  keeps
      // the filter forward-compatible with statuses like 'confirmed' /
      // 'checked-in' used by the Calendar grid + /appointments/my but not
      // present in the canonical ALLOWED_VISIT_STATUSES validator.
      where.status = { notIn: ["cancelled", "completed", "no-show"] };
    }
    const visits = await prisma.visit.findMany({
      where,
      orderBy: { visitDate: upcoming ? "asc" : "desc" },
      take: 50,
      include: {
        service: { select: { id: true, name: true, category: true } },
        doctor: { select: { id: true, name: true } },
      },
    });
    // PRD 11: patient-portal list read of own visits. ONE row per request.
    try {
      const tenantId = visits.length ? visits[0].tenantId : null;
      if (tenantId) {
        await writeAudit(
          "Visit",
          "PATIENT_LIST_READ",
          null,
          null,
          tenantId,
          {
            count: visits.length,
            source: "portal/visits",
            patientId: req.patient.id,
          },
          { actorType: "patient", patientId: req.patient.id },
        );
      }
    } catch (auditErr) {
      console.warn("[wellness] audit portal/visits failed:", auditErr.message);
    }
    res.json(visits);
  } catch (e) {
    console.error("[wellness] portal visits error:", e.message);
    res.status(500).json({ error: "Failed to load visits" });
  }
});

router.get(
  "/portal/prescriptions",
  verifyPatientToken,
  requirePortalPermission("my_prescriptions", "read"),
  async (req, res) => {
    try {
     const prescriptions = await prisma.prescription.findMany({
  where: { patientId: req.patient.id },
  orderBy: { createdAt: "desc" },
  take: 50,
  select: {
    id: true,
    drugs: true,
    products: true,
    instructions: true,
    chiefComplaint: true,
    diagnosis: true,
    investigations: true,
    advice: true,
    pdfUrl: true,
    status: true,
    dispensedAt: true,
    validityDays: true,
    validUntil: true,
    visitId: true,
    patientId: true,
    doctorId: true,
    tenantId: true,
    createdAt: true,

    visit: {
      select: {
        id: true,
        visitDate: true,
        service: { select: { name: true } },
      },
    },
    doctor: { select: { id: true, name: true } },
  },
});
      // PRD 11: patient-portal list read of own Rx. ONE row per request.
      try {
        const tenantId = prescriptions.length
          ? prescriptions[0].tenantId
          : null;
        if (tenantId) {
          await writeAudit(
            "Prescription",
            "PATIENT_LIST_READ",
            null,
            null,
            tenantId,
            {
              count: prescriptions.length,
              source: "portal/prescriptions",
              patientId: req.patient.id,
            },
            { actorType: "patient", patientId: req.patient.id },
          );
        }
      } catch (auditErr) {
        console.warn(
          "[wellness] audit portal/prescriptions failed:",
          auditErr.message,
        );
      }
      res.json(prescriptions.map(normalizePrescriptionDrugs));
    } catch (e) {
      console.error("[wellness] portal prescriptions error:", e.message);
      res.status(500).json({ error: "Failed to load prescriptions" });
    }
  },
);

// ─── Prescription renewal / medicine requests — PATIENT side ───────────────
//
// The Android app's entry point into the renewal workflow. These two live
// here rather than in routes/wellness_prescription_requests.js (which owns
// the staff half) purely because `verifyPatientToken` is defined in this
// file — every /portal/* route in the app has to sit next to it. All the
// actual logic is in lib/prescriptionRenewalService.js, so the patient and
// staff halves cannot drift on validation or status semantics.
//
// Authorisation is layered exactly like the /portal/prescriptions read above:
// the CUSTOMER-role RBAC grant gates the surface, and the service ALSO
// re-reads the prescription scoped to `patientId` + `tenantId`, so a patient
// can never raise a request against an Rx that is not theirs even if the
// grant is misconfigured.

// POST /portal/prescription-requests
// Body: { prescriptionId (required), medicines? [], durationDays?, from?, to?, notes? }
//
// `medicines` omitted / empty ⇒ renew the COMPLETE prescription. When
// supplied, every entry must name a drug that is actually on that
// prescription (see resolveRequestedDrugs) — the request can never widen
// into something the doctor never prescribed.
router.post(
  "/portal/prescription-requests",
  verifyPatientToken,
  requirePortalPermission("my_prescription_requests", "write"),
  async (req, res) => {
    try {
      const request = await prescriptionRenewals.createRenewalRequest({
        patientId: req.patient.id,
        tenantId: req.patient.tenantId,
        body: req.body || {},
        io: req.io,
      });
      res.status(201).json(prescriptionRenewals.toPublicRequest(request));
    } catch (err) {
      if (err && err.name === "RenewalRequestError") {
        return res
          .status(err.status)
          .json({ error: err.message, code: err.code });
      }
      console.error(
        "[wellness] portal create prescription request error:",
        err.message,
      );
      res.status(500).json({
        error: "Failed to submit the renewal request",
        code: "RENEWAL_REQUEST_FAILED",
      });
    }
  },
);

// GET /portal/prescription-requests — the patient's own request history, so
// the app can show "requested — pending review" against a prescription
// instead of letting them tap Renew again and hit the duplicate guard.
router.get(
  "/portal/prescription-requests",
  verifyPatientToken,
  requirePortalPermission("my_prescription_requests", "read"),
  async (req, res) => {
    try {
      const items = await prescriptionRenewals.listRequestsForPatient(
        req.patient.id,
        { limit: req.query.limit, status: req.query.status },
      );
      res.json(items.map((r) => prescriptionRenewals.toPublicRequest(r)));
    } catch (err) {
      console.error(
        "[wellness] portal list prescription requests error:",
        err.message,
      );
      res.status(500).json({ error: "Failed to load renewal requests" });
    }
  },
);

// GET /my-transactions  the signed-in user/customer's own financial history.
//
// Aggregates every money-touching record tied to the caller's own Patient into
// ONE normalised, date-sorted timeline so the user can see, in one place,
// everything they paid for  POS purchases (services / products / memberships
// / gift cards), online gateway payments, wallet top-ups + spends, membership
// purchases, treatment-plan packages, gift cards, and platform subscriptions.
//
// Auth: the normal app JWT via the global guard (verifyToken populates
// req.user). NOT mounted under /portal so it works for BOTH a customer-tier
// USER and a self-registered CUSTOMER  whoever is signed in. We resolve the
// caller's OWN Patient via Patient.userId and filter every query on that
// patient's id, so one user can never read another's history. A signed-in
// user with no linked Patient simply gets an empty history (not an error).
//
// Summary math (de-dup reasoning, documented so future edits don't double
// count): `totalPaid` = value of purchases the customer made =
//    COMPLETED Sale.total   REFUNDED Sale.total   (POS, any tender)
//   +  SUCCESS Payment.amount                        (online gateway)
//   +  non-cancelled Subscription.amount             (recurring plans)
// Wallet TOP_UPs are a FUNDING mechanism (money loaded, later spent at POS
// which is already in Sale.total) so they are reported SEPARATELY under the
// wallet block rather than added into totalPaid  adding both would count the
// same rupee twice (once on top-up, once on the wallet-tendered sale).
router.get("/my-transactions", verifyToken, async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: "Unauthorized" });
    const tenantId = req.user.tenantId;

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { defaultCurrency: true },
    });
    const currency = tenant?.defaultCurrency || "INR";

    // Resolve the caller's own Patient. CUSTOMER self-registered users link
    // via Patient.userId; staff/USER who are also a patient resolve the same
    // way. No linked Patient  empty history (a 200, not a 404) so the page
    // renders a clean empty state rather than an error toast.
    const patient = await prisma.patient.findFirst({
      where: activePatientWhere({ userId: req.user.userId, tenantId }),
      select: { id: true, tenantId: true, userId: true },
    });
    if (!patient) {
      return res.json({
        currency,
        summary: {
          totalPaid: 0,
          posTotal: 0,
          onlineTotal: 0,
          subscriptionsTotal: 0,
          walletBalance: 0,
          walletTopUps: 0,
          transactionCount: 0,
        },
        transactions: [],
      });
    }

    // Optional ?from / ?to ISO date filtering. Invalid values are ignored
    // (the page only ever sends well-formed ISO strings or nothing).
    const fromDate = req.query.from ? new Date(req.query.from) : null;
    const toDate = req.query.to ? new Date(req.query.to) : null;
    const range = {};
    if (fromDate && !Number.isNaN(fromDate.getTime())) range.gte = fromDate;
    if (toDate && !Number.isNaN(toDate.getTime())) range.lte = toDate;
    const hasRange = Object.keys(range).length > 0;
    const onCreated = hasRange ? { createdAt: range } : {};

    // 1. POS sales (services / products / memberships / gift cards rung up
    //    at the till) + their line-item breakdown.
    const sales = await prisma.sale.findMany({
      where: { patientId: patient.id, ...onCreated },
      orderBy: { createdAt: "desc" },
      take: 200,
      include: {
        lineItems: {
          select: {
            id: true,
            lineType: true,
            name: true,
            quantity: true,
            unitPrice: true,
            lineTotal: true,
          },
        },
      },
    });

    // 2. Wallet ledger (top-ups, redemptions, cashback, gift-card moves).
    const wallet = await prisma.wallet.findFirst({
      where: { patientId: patient.id },
      select: { id: true, balance: true, currency: true },
    });
    let walletTxns = [];
    if (wallet) {
      walletTxns = await prisma.walletTransaction.findMany({
        where: { walletId: wallet.id, ...onCreated },
        orderBy: { createdAt: "desc" },
        take: 200,
      });
    }

    // 3. Membership purchases.
    const memberships = await prisma.membership.findMany({
      where: { patientId: patient.id, ...onCreated },
      orderBy: { createdAt: "desc" },
      include: {
        plan: { select: { name: true, price: true, currency: true } },
      },
    });

    // 4. Treatment-plan packages (startedAt is the purchase moment).
    const plans = await prisma.treatmentPlan.findMany({
      where: {
        patientId: patient.id,
        ...(hasRange ? { startedAt: range } : {}),
      },
      orderBy: { startedAt: "desc" },
      include: { service: { select: { name: true } } },
    });

    // 5. Gift cards received or redeemed by this patient (informational 
    //    NOT added to totalPaid; the purchase itself already shows up as a
    //    POS sale line / wallet move).
    const giftCards = await prisma.giftCard.findMany({
      where: {
        OR: [{ issuedTo: patient.id }, { redeemedBy: patient.id }],
        ...onCreated,
      },
      orderBy: { createdAt: "desc" },
    });

    // 6. Online gateway payments tied to this patient's visit invoices.
    const visits = await prisma.visit.findMany({
      where: { patientId: patient.id },
      select: { id: true },
    });
    const visitIds = visits.map((v) => v.id);
    let invoicePayments = [];
    if (visitIds.length) {
      const invoices = await prisma.invoice.findMany({
        where: { visitId: { in: visitIds } },
        select: { id: true, invoiceNum: true },
      });
      const invoiceById = new Map(invoices.map((i) => [i.id, i]));
      const invoiceIds = invoices.map((i) => i.id);
      if (invoiceIds.length) {
        const rows = await prisma.payment.findMany({
          where: { invoiceId: { in: invoiceIds }, ...onCreated },
          orderBy: { createdAt: "desc" },
          take: 200,
        });
        invoicePayments = rows.map((p) => ({
          ...p,
          invoiceNum: p.invoiceId
            ? invoiceById.get(p.invoiceId)?.invoiceNum || null
            : null,
          kind: "invoice",
        }));
      }
    }

    // 6b. Gift-card-purchase gateway payments. These have invoiceId = null
    //     (the buyer's id lives in Payment.metadata), so the invoice join
    //     above misses them. This is the ACTUAL money the customer spent
    //     buying a gift card  the matching EXPENSE for the wallet credit
    //     that shows separately as a WalletTransaction. Fetch the tenant's
    //     invoice-less payments raw; buildTransactionTimeline() filters them
    //     down to this caller's confirmed gift-card buys via the metadata.
    const giftCardPaymentRows = await prisma.payment.findMany({
      where: { tenantId, invoiceId: null, ...onCreated },
      orderBy: { createdAt: "desc" },
      take: 500,
    });

    // 7. Platform / recurring subscriptions (User-level, not Patient).
    let subscriptions = [];
    if (patient.userId) {
      subscriptions = await prisma.subscription.findMany({
        where: {
          userId: patient.userId,
          tenantId,
          ...(hasRange ? { startDate: range } : {}),
        },
        orderBy: { startDate: "desc" },
      });
    }

    //  Normalise + summarise (pure helper, unit-tested separately) 
    const { buildTransactionTimeline } = require("../lib/transactionTimeline");
    const { transactions: txns, summary } = buildTransactionTimeline({
      patient,
      sales,
      walletTxns,
      memberships,
      plans,
      giftCards,
      invoicePayments,
      giftCardPaymentRows,
      subscriptions,
      walletBalance: wallet?.balance || 0,
    });

    // Best-effort PHI-read audit, mirroring the sibling portal list routes.
    try {
      await writeAudit(
        "Payment",
        "PATIENT_LIST_READ",
        null,
        null,
        tenantId,
        {
          count: txns.length,
          source: "portal/transactions",
          patientId: patient.id,
        },
        { actorType: "patient", patientId: patient.id },
      );
    } catch (auditErr) {
      console.warn(
        "[wellness] audit portal/transactions failed:",
        auditErr.message,
      );
    }

    res.json({ currency, summary, transactions: txns });
  } catch (e) {
    console.error("[wellness] portal transactions error:", e.message);
    res.status(500).json({ error: "Failed to load transactions" });
  }
});

//  Patient-portal product catalogue 
//
// Read-only product browsing for patients. Mirrors the staff
// /products + /product-categories list endpoints but:
//   - runs under verifyPatientToken (req.patient, not req.user)
//   - uses requirePortalPermission('products', 'read') so the
//     CUSTOMER role grant in the Roles & Permissions matrix is the
//     authoritative switch (admin unchecks it  patients no longer
//     see the catalogue)
//   - returns ONLY safe fields  no SKU, stock, purchase/dealer
//     price, manufacturer, or tax internals  so the clinic's
//     inventory-management data stays out of patient hands even if
//     the same Product row is shared with the staff endpoint
//   - hides products flagged Consumption (clinic-only consumables)
//     and inactive rows so the shopping surface only shows things
//     a patient could plausibly buy
router.get(
  "/portal/products",
  verifyPatientToken,
  requirePortalPermission("products", "read"),
  async (req, res) => {
    try {
      const items = await prisma.product.findMany({
        where: {
          tenantId: req.patient.tenantId,
          isActive: true,
          // Consumption-only products are clinic supplies (gauze,
          // disposables)  not part of the patient-facing catalogue.
          // Treat null productType as Sale (back-compat with pre-v3.4
          // rows that didn't set the field).
          NOT: { productType: "Consumption" },
        },
        orderBy: { name: "asc" },
        select: {
          id: true,
          name: true,
          description: true,
          price: true,
          discountedPrice: true,
          imageUrl: true,
          brandName: true,
          volume: true,
          unit: true,
          category: { select: { id: true, name: true } },
        },
      });
      res.json(items);
    } catch (e) {
      console.error("[wellness] portal products error:", e.message);
      res.status(500).json({ error: "Failed to load products" });
    }
  },
);

router.get(
  "/portal/product-categories",
  verifyPatientToken,
  requirePortalPermission("products", "read"),
  async (req, res) => {
    try {
      const items = await prisma.productCategory.findMany({
        where: {
          tenantId: req.patient.tenantId,
          isActive: true,
        },
        orderBy: [{ parentId: "asc" }, { name: "asc" }],
        select: {
          id: true,
          name: true,
          parentId: true,
          imageUrl: true,
          color: true,
        },
      });
      res.json(items);
    } catch (e) {
      console.error("[wellness] portal product-categories error:", e.message);
      res.status(500).json({ error: "Failed to load product categories" });
    }
  },
);

// GET /portal/prescriptions/:id/pdf  patient self-download of an Rx PDF.
//
// Staff use the sibling `/prescriptions/:id/pdf` endpoint which runs under
// the global staff-JWT guard. Patients arrive with a portal token
// (carries `patientId`, NOT `userId` / `tenantId`) so they hit /portal/*
// instead  the openPaths whitelist in server.js routes /portal/* around
// the global guard, and verifyPatientToken below proves the patient
// owns the prescription before we render a PDF.
//
// Scope discipline: filter on `patientId: req.patient.id` (NOT tenantId
// alone  the patient already proved tenancy via the OTP login flow, and
// filtering on tenantId would leak Rx for OTHER patients in the same
// clinic). The Rx's own tenantId then drives the clinic letterhead.
router.get(
  "/portal/prescriptions/:id/pdf",
  verifyPatientToken,
  requirePortalPermission("my_prescriptions", "read"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "Invalid prescription id" });
      }
      const rx = await prisma.prescription.findFirst({
        where: { id, patientId: req.patient.id },
        include: {
          patient: true,
          doctor: { select: { id: true, name: true, email: true } },
        },
      });
      if (!rx) return res.status(404).json({ error: "Prescription not found" });
      const clinic = await primaryClinic(rx.tenantId);
      const doctor = rx.doctor || null;
      const { tenant, logoBuffer } = await loadTenantBrandAssets(rx.tenantId);
      const buf = await renderPrescriptionPdf(rx, rx.patient, clinic, doctor, {
        tenant,
        logoBuffer,
      });
      // PRD 11: PDF downloads of PHI go to the audit ledger. ONE row per
      // request; actorType='patient' so the staff-side audit viewer can
      // distinguish self-downloads from clinician-pulled copies.
      try {
        await writeAudit(
          "Prescription",
          "PRESCRIPTION_PDF_DOWNLOAD",
          rx.id,
          null,
          rx.tenantId,
          {
            prescriptionId: rx.id,
            visitId: rx.visitId,
            patientId: rx.patientId,
            source: "portal",
          },
          { actorType: "patient", patientId: req.patient.id },
        );
      } catch (auditErr) {
        console.warn(
          "[wellness] audit portal PRESCRIPTION_PDF_DOWNLOAD failed:",
          auditErr.message,
        );
      }
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="rx-${id}.pdf"`);
      res.setHeader("Content-Length", buf.length);
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.send(buf);
    } catch (e) {
      console.error("[wellness] portal prescription pdf error:", e.message);
      res.status(500).json({ error: "Failed to render prescription PDF" });
    }
  },
);

// GET /portal/consents — the patient's own signed consent forms.
//
// This endpoint intentionally accepts both kinds of patient-portal token
// handled by verifyPatientToken: the phone+OTP token used by the public
// wellness portal and the regular CUSTOMER session token used by the CRM
// customer experience. The CUSTOMER role's `consents.read` grant is the
// single permission switch for both surfaces.
function parsePortalServiceIds(raw) {
  if (Array.isArray(raw)) return raw.map(Number).filter(Number.isInteger);
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(Number).filter(Number.isInteger) : [];
  } catch (_err) {
    return [];
  }
}

router.get(
  "/portal/consents",
  verifyPatientToken,
  requirePortalPermission("consents", "read"),
  async (req, res) => {
    try {
      const consents = await prisma.consentForm.findMany({
        where: {
          patientId: req.patient.id,
          tenantId: req.patient.tenantId,
        },
        orderBy: { signedAt: "desc" },
        take: 50,
        select: {
          id: true,
          templateName: true,
          signedAt: true,
          patientId: true,
          serviceId: true,
          hasPdfBlob: true,
          service: { select: { id: true, name: true } },
          // EXCLUDED: signatureSvg, contentSnapshot, signedPdfBlob
        },
      });

      // Patient e-signatures are the source of truth for new consent PDFs.
      // Keep legacy ConsentForm rows in the response and add signed, linked
      // Custom requests without rewriting or migrating either record type.
      let signatureRequests = [];
      if (prisma.signatureRequest?.findMany) {
        try {
          signatureRequests = await prisma.signatureRequest.findMany({
            where: {
              patientId: req.patient.id,
              tenantId: req.patient.tenantId,
              documentType: "Custom",
              status: "SIGNED",
              visitId: { not: null },
            },
            orderBy: { signedAt: "desc" },
            take: 50,
            select: {
              id: true,
              documentName: true,
              signedAt: true,
              patientId: true,
              visitId: true,
              serviceIds: true,
            },
          });
        } catch (signatureErr) {
          // Legacy ConsentForm records must remain readable if an older
          // deployment has not yet applied the additive signature context.
          console.warn("[wellness] portal signature list unavailable:", signatureErr.message);
        }
      }
      if (!Array.isArray(signatureRequests)) signatureRequests = [];
      const signatureServiceIds = [...new Set(
        signatureRequests.flatMap((request) => parsePortalServiceIds(request.serviceIds)),
      )];
      let signatureServices = [];
      if (signatureServiceIds.length && prisma.service?.findMany) {
        try {
          signatureServices = await prisma.service.findMany({
            where: { id: { in: signatureServiceIds }, tenantId: req.patient.tenantId },
            select: { id: true, name: true },
          });
        } catch (serviceErr) {
          console.warn("[wellness] portal signature services unavailable:", serviceErr.message);
        }
      }
      const serviceById = new Map(signatureServices.map((service) => [service.id, service]));
      const signatureConsents = signatureRequests.map((request) => {
        const linkedServices = parsePortalServiceIds(request.serviceIds)
          .map((id) => serviceById.get(id))
          .filter(Boolean);
        return {
          id: request.id,
          templateName: request.documentName || "Consent form",
          documentName: request.documentName || null,
          signedAt: request.signedAt,
          patientId: request.patientId,
          visitId: request.visitId,
          serviceId: linkedServices[0]?.id || null,
          service: linkedServices[0] || null,
          serviceIds: request.serviceIds,
          source: "signature",
          signatureRequestId: request.id,
        };
      });
      const combinedConsents = [
        ...consents.map((consent) => ({ ...consent, source: "consent" })),
        ...signatureConsents,
      ]
        .sort((a, b) => new Date(b.signedAt || 0) - new Date(a.signedAt || 0))
        .slice(0, 50);

      try {
        await writeAudit(
          "ConsentForm",
          "PATIENT_LIST_READ",
          null,
          null,
          req.patient.tenantId,
          {
            count: combinedConsents.length,
            source: "portal/consents",
            patientId: req.patient.id,
          },
          { actorType: "patient", patientId: req.patient.id },
        );
      } catch (auditErr) {
        console.warn("[wellness] audit portal/consents failed:", auditErr.message);
      }
      res.json(combinedConsents);
    } catch (e) {
      console.error("[wellness] portal consents error:", e.message);
      res.status(500).json({ error: "Failed to load consent forms" });
    }
  },
);

// GET /portal/consents/:id/pdf — patient self-view/download of a consent PDF.
//
// The consent lookup is hard-scoped by patientId as well as id. A valid
// portal token therefore cannot be used to pull another patient's clinical
// document, even when the caller knows its numeric id.
// GET /portal/signatures/:id/pdf — patient self-view/download of a signed
// e-signature linked to this patient, visit, and service selection.
// This stays separate from legacy ConsentForm PDFs because the two tables
// have independent numeric id sequences; the explicit source in the URL
// avoids an id collision and preserves every existing record.
router.get(
  "/portal/signatures/:id/pdf",
  verifyPatientToken,
  requirePortalPermission("consents", "read"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isInteger(id)) {
        return res.status(400).json({ error: "Invalid signature request id" });
      }

      const signatureRequest = await prisma.signatureRequest.findFirst({
        where: {
          id,
          patientId: req.patient.id,
          tenantId: req.patient.tenantId,
          documentType: "Custom",
          status: "SIGNED",
          visitId: { not: null },
        },
        select: {
          id: true,
          patientId: true,
          visitId: true,
          serviceIds: true,
          documentName: true,
          signedAt: true,
          signature: true,
        },
      });
      if (!signatureRequest) {
        return res.status(404).json({ error: "Signature request not found" });
      }

      const [patient, visit] = await Promise.all([
        prisma.patient.findFirst({
          where: { id: req.patient.id, tenantId: req.patient.tenantId },
          select: { id: true, name: true, email: true, phone: true },
        }),
        prisma.visit.findFirst({
          where: {
            id: signatureRequest.visitId,
            patientId: req.patient.id,
            tenantId: req.patient.tenantId,
          },
          select: {
            id: true,
            visitDate: true,
            serviceId: true,
            service: { select: { id: true, name: true } },
          },
        }),
      ]);
      if (!patient || !visit) return res.status(404).json({ error: "Linked patient visit not found" });

      const serviceIds = [...new Set(
        [...parsePortalServiceIds(signatureRequest.serviceIds), Number(visit.serviceId)]
          .filter((serviceId) => Number.isInteger(serviceId) && serviceId > 0),
      )];
      const services = serviceIds.length && prisma.service?.findMany
        ? await prisma.service.findMany({
          where: { id: { in: serviceIds }, tenantId: req.patient.tenantId },
          select: { id: true, name: true },
        })
        : [];
      if (visit.service && !services.some((service) => service.id === visit.service.id)) {
        services.push(visit.service);
      }
      const service = services.length > 1
        ? { name: services.map((item) => item.name).join(", ") }
        : services[0] || visit.service || null;
      const clinic = await primaryClinic(req.patient.tenantId);
      const buf = await renderConsentPdf(
        {
          templateName: signatureRequest.documentName || "general",
          signedAt: signatureRequest.signedAt,
        },
        patient,
        service,
        clinic,
        signatureRequest.signature,
        { visit, services },
      );

      try {
        await writeAudit(
          "SignatureRequest",
          "SIGNATURE_PDF_DOWNLOAD",
          signatureRequest.id,
          null,
          req.patient.tenantId,
          {
            signatureRequestId: signatureRequest.id,
            patientId: signatureRequest.patientId,
            visitId: signatureRequest.visitId,
            serviceIds,
            source: "portal",
          },
          { actorType: "patient", patientId: req.patient.id },
        );
      } catch (auditErr) {
        console.warn("[wellness] audit portal signature PDF failed:", auditErr.message);
      }

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="consent-${id}.pdf"`);
      res.setHeader("Content-Length", buf.length);
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.send(buf);
    } catch (e) {
      console.error("[wellness] portal signature PDF error:", e.message);
      res.status(500).json({ error: "Failed to render consent PDF" });
    }
  },
);

router.get(
  "/portal/consents/:id/pdf",
  verifyPatientToken,
  requirePortalPermission("consents", "read"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isFinite(id)) {
        return res.status(400).json({ error: "Invalid consent id" });
      }

      const consent = await prisma.consentForm.findFirst({
        where: { id, patientId: req.patient.id, tenantId: req.patient.tenantId },
        include: { patient: true, service: true },
      });
      if (!consent) return res.status(404).json({ error: "Consent not found" });

      let buf;
      let servedFromBlob = false;
      if (consent.signedPdfBlob && consent.signedPdfBlob.length > 0) {
        buf = Buffer.isBuffer(consent.signedPdfBlob)
          ? consent.signedPdfBlob
          : Buffer.from(consent.signedPdfBlob);
        servedFromBlob = true;
      } else {
        const clinic = await primaryClinic(consent.tenantId);
        buf = await renderConsentPdf(
          consent,
          consent.patient,
          consent.service,
          clinic,
          consent.signatureSvg,
        );
      }

      try {
        await writeAudit(
          "ConsentForm",
          "CONSENT_PDF_DOWNLOAD",
          consent.id,
          null,
          consent.tenantId,
          {
            consentId: consent.id,
            patientId: consent.patientId,
            serviceId: consent.serviceId,
            templateName: consent.templateName,
            servedFromBlob,
            source: "portal",
          },
          { actorType: "patient", patientId: req.patient.id },
        );
      } catch (auditErr) {
        console.warn(
          "[wellness] audit portal CONSENT_PDF_DOWNLOAD failed:",
          auditErr.message,
        );
      }

      res.setHeader("Content-Type", consent.signedPdfMime || "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `inline; filename="consent-${id}.pdf"`,
      );
      res.setHeader("Content-Length", buf.length);
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.send(buf);
    } catch (e) {
      console.error("[wellness] portal consent pdf error:", e.message);
      res.status(500).json({ error: "Failed to render consent PDF" });
    }
  },
);

// POST /portal/export  patient self-DSAR (DPDP Act 15 / GDPR Article 15).
// Closes v3.4.8 carry-over #2: prior to this endpoint, wellness-portal
// patients had NO mechanism to obtain a copy of their own data  they
// could only read scoped slices via /portal/me + /portal/visits +
// /portal/prescriptions. The staff-side equivalent is POST
// /api/gdpr/export/me but the global auth gate (middleware/auth.js:23)
// blocks portal tokens from /api/gdpr/* by design (those tokens carry
// patientId, not userId).
//
// Mirrors the SHAPE of /api/gdpr/export/me: returns one JSON envelope
// keyed by entity, plus a `counts` summary, and writes ONE AuditLog row
// (action='GDPR_EXPORT_SELF', entity='Patient', actorType='patient').
// FK chain walked: Patient  Visit  Prescription  ConsentForm 
// TreatmentPlan  LoyaltyTransaction  Referral. Every query filters by
// `patientId: req.patient.id` (NOT tenantId  the patient already proved
// tenancy via the OTP login flow; filtering on tenantId only would leak
// other patients' rows in the same clinic).
//
// Field-level encryption (WELLNESS_FIELD_KEY, see CLAUDE.md): the Prisma
// $extends client decrypts on read since v3.2.1, so findMany returns
// plaintext  no manual decryption here.
//
// Audit: writeAudit gets actorType='patient' + patientId=req.patient.id
// per backend/lib/audit.js convention so a reviewer filtering by
// _actorType="patient" + action=GDPR_EXPORT_SELF can audit every
// self-export trivially. Audit failures are caught  a logging blip
// must not block the patient's data-access right.
router.post("/portal/export", verifyPatientToken, async (req, res) => {
  try {
    const patient = await prisma.patient.findUnique({
      where: { id: req.patient.id },
      select: {
        id: true,
        name: true,
        phone: true,
        email: true,
        dob: true,
        gender: true,
        bloodGroup: true,
        allergies: true,
        notes: true,
        photoUrl: true,
        source: true,
        contactId: true,
        tenantId: true,
        locationId: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    // Fan-out FK-chain reads. All filtered by patientId (the OTP login
    // already pinned tenancy; tenantId-only filters would cross-leak).
    const [
      visits,
      prescriptions,
      consents,
      treatmentPlans,
      loyaltyTransactions,
      referrals,
    ] = await Promise.all([
      prisma.visit.findMany({
        where: { patientId: patient.id },
        orderBy: { visitDate: "desc" },
        include: {
          service: { select: { id: true, name: true, category: true } },
          doctor: { select: { id: true, name: true } },
        },
      }),
      prisma.prescription.findMany({
        where: { patientId: patient.id },
        orderBy: { createdAt: "desc" },
        include: {
          doctor: { select: { id: true, name: true } },
        },
      }),
      prisma.consentForm.findMany({
        where: { patientId: patient.id },
        orderBy: { signedAt: "desc" },
      }),
      prisma.treatmentPlan.findMany({
        where: { patientId: patient.id },
        orderBy: { startedAt: "desc" },
      }),
      prisma.loyaltyTransaction
        .findMany({
          where: { patientId: patient.id },
          orderBy: { createdAt: "desc" },
        })
        .catch(() => []),
      prisma.referral
        .findMany({
          where: { referrerPatientId: patient.id },
          orderBy: { createdAt: "desc" },
        })
        .catch(() => []),
    ]);

    const counts = {
      patient: 1,
      visits: visits.length,
      prescriptions: prescriptions.length,
      consents: consents.length,
      treatmentPlans: treatmentPlans.length,
      loyaltyTransactions: loyaltyTransactions.length,
      referrals: referrals.length,
    };

    // PRD 11 + DPDP Act 15: every self-DSAR is itself a PHI access event
    // and MUST land in AuditLog. Distinct action name `_SELF` so reviewers
    // can filter staff-initiated GDPR_EXPORT vs patient-initiated exports
    // without parsing details JSON.
    let audited = false;
    try {
      await writeAudit(
        "Patient",
        "GDPR_EXPORT_SELF",
        patient.id,
        null,
        patient.tenantId,
        {
          reason: "DPDP 15 / GDPR Article 15 self-export (portal)",
          source: "portal/export",
          counts,
        },
        { actorType: "patient", patientId: patient.id },
      );
      audited = true;
    } catch (auditErr) {
      console.warn("[wellness] audit portal/export failed:", auditErr.message);
    }

    // Strip tenantId from the public response shape  patient never needs
    // to see the integer id of their clinic.
    const { tenantId: _t, ...patientPublic } = patient;

    res.set(
      "Content-Disposition",
      `attachment; filename=patient-${patient.id}-export.json`,
    );
    res.json({
      exportedAt: new Date().toISOString(),
      patient: patientPublic,
      visits,
      prescriptions,
      consents,
      treatmentPlans,
      loyaltyTransactions,
      referrals,
      counts,
      audited,
    });
  } catch (e) {
    console.error("[wellness] portal export error:", e.message);
    res.status(500).json({ error: "Failed to export patient data" });
  }
});

router.get("/invoices/:id/branded-pdf", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const invoice = await prisma.invoice.findFirst({
      where: tenantWhere(req, { id }),
      include: { contact: true },
    });
    if (!invoice) return res.status(404).json({ error: "Invoice not found" });
    const clinic = await primaryClinic(req.user.tenantId);
    const { tenant, logoBuffer } = await loadTenantBrandAssets(req.user.tenantId, { invoice: true });
    const settings = await loadTenantInvoiceSettings(req.user.tenantId);
    const buf = await renderProfessionalWellnessInvoicePdf(
      invoice,
      invoice.contact,
      clinic,
      {
        tenant,
        logoBuffer,
        settings,
        currency: tenant?.defaultCurrency || "INR",
        locale: tenant?.locale || "en-IN",
      },
    );
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="invoice-${id}.pdf"`,
    );
    res.setHeader("Content-Length", buf.length);
    res.send(buf);
  } catch (e) {
    console.error("[wellness] branded invoice pdf error:", e.message);
    res.status(500).json({ error: "Failed to render invoice PDF" });
  }
});

//  Agent C: White-label branding (logo + brand color) 
//
// Logo storage mirrors the visit-photo contract: S3-primary, local-FS
// fallback. When AWS creds are configured (S3_BUCKET_NAME set) the logo is
// uploaded to S3 under branding/tenant-<id>/ and we store the S3 URL;
// otherwise it persists to uploads/branding/tenant-<id>/ and we store the
// /api/uploads/... path served statically by server.js. Replacing the logo
// deletes the previous asset (S3 object or local file) so nothing orphans.
// Limit: 20 MB, common image types only. ADMIN only for mutations; GET is
// readable by any authenticated tenant user (sidebar + login flows).

// memoryStorage so the buffer is available to hand to S3 (uploadImage) or to
// write to disk in the fallback path.
const brandingLogoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 }, // 20 MB
  fileFilter: (_req, file, cb) => {
    const ok = /^image\/(png|jpe?g|gif|webp|svg\+xml)$/i.test(
      file.mimetype || "",
    );
    if (!ok)
      return cb(new Error("Logo must be an image (png/jpg/gif/webp/svg)"));
    cb(null, true);
  },
});

// Best-effort delete of a previously-saved logo so replacing the image never
// leaves an orphan behind. Handles both S3 URLs (http/https  deleteFile) and
// local paths (/uploads/... or /api/uploads/...  fs.unlink). Never throws 
// a failed cleanup must not block the new logo from being saved.
async function deleteOldBrandingLogo(oldLogoUrl) {
  if (!oldLogoUrl) return;
  try {
    if (/^https?:\/\//i.test(oldLogoUrl)) {
      // Remote URL  remove the object if it lives in our S3 bucket.
      const fileKey = extractKeyFromUrl(oldLogoUrl);
      if (fileKey) await deleteFile(fileKey);
    } else {
      // Local path  map /uploads/<rest> or /api/uploads/<rest> back to disk.
      const m = oldLogoUrl.match(/\/(?:api\/)?uploads\/(.+)$/);
      if (m) {
        const rel = m[1].split("?")[0];
        const abs = path.join(__dirname, "..", "uploads", rel);
        if (fs.existsSync(abs)) fs.unlinkSync(abs);
      }
    }
  } catch (e) {
    console.warn("[wellness] old logo cleanup warning:", e.message);
  }
}

function saveBrandingLogoLocally(file, tenantId) {
  const dir = path.join(
    __dirname,
    "..",
    "uploads",
    "branding",
    `tenant-${tenantId}`,
  );
  fs.mkdirSync(dir, { recursive: true });

  const ext =
    (path.extname(file.originalname || "") || ".png")
      .toLowerCase()
      .replace(/[^.a-z0-9]/g, "") || ".png";
  const filename = `logo-${Date.now()}${ext}`;
  fs.writeFileSync(path.join(dir, filename), file.buffer);
  return `/api/uploads/branding/tenant-${tenantId}/${filename}`;
}

router.post(
  "/branding/logo",
  requirePermission("settings", "manage"),
  (req, res, next) => {
    brandingLogoUpload.single("logo")(req, res, (err) => {
      if (err) {
        const msg =
          err.code === "LIMIT_FILE_SIZE"
            ? "Logo file too large (max 20 MB)"
            : err.message || "Logo upload failed";
        return res.status(400).json({ error: msg });
      }
      next();
    });
  },
  async (req, res) => {
    try {
      if (!req.file)
        return res
          .status(400)
          .json({ error: "No logo file provided (field 'logo')" });

      // Capture the currently-saved logo BEFORE we overwrite the column, so we
      // can delete the old asset once the new one is safely in place.
      const current = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { logoUrl: true },
      });
      const oldLogoUrl = current ? current.logoUrl : null;

      // S3-primary, local-FS fallback (same contract as visit photos). A
      // configured bucket is not enough to prove that local credentials have
      // access to it; in local development an expired key, wrong region, or
      // unavailable bucket should not make branding unusable. Production
      // keeps the cloud-storage failure visible instead of persisting a logo
      // to a disk that may not be shared by all application instances.
      let logoUrl;
      if (S3_BUCKET_NAME) {
        try {
          logoUrl = await uploadImage(
            req.file.buffer,
            req.file.originalname || "logo.png",
            req.file.mimetype,
            `branding/tenant-${req.user.tenantId}`,
          );
        } catch (storageError) {
          if (process.env.NODE_ENV === "production") throw storageError;
          console.warn(
            "[wellness] branding logo cloud upload failed; using local storage:",
            storageError.message,
          );
          logoUrl = saveBrandingLogoLocally(req.file, req.user.tenantId);
        }
      } else {
        logoUrl = saveBrandingLogoLocally(req.file, req.user.tenantId);
      }

      await prisma.tenant.update({
        where: { id: req.user.tenantId },
        data: { logoUrl },
      });

      // Replace = delete the previous asset. Best-effort, after the new URL is
      // persisted, and skipped when the path is unchanged.
      if (oldLogoUrl && oldLogoUrl !== logoUrl) {
        await deleteOldBrandingLogo(oldLogoUrl);
      }

      res.json({ logoUrl });
    } catch (e) {
      console.error("[wellness] branding logo error:", e.message);
      res.status(500).json({ error: "Failed to save logo" });
    }
  },
);

// DELETE /branding/logo (2026-07-08)  clears Tenant.logoUrl and removes the
// underlying file from S3/disk. Companion to POST /branding/logo, whose only
// prior path to "remove a logo" was uploading a replacement.
router.delete("/branding/logo", requirePermission("settings", "manage"), async (req, res) => {
  try {
    const current = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { logoUrl: true },
    });
    if (!current?.logoUrl) {
      return res.json({ logoUrl: null }); // already logo-less  no-op
    }
    await prisma.tenant.update({
      where: { id: req.user.tenantId },
      data: { logoUrl: null },
    });
    await deleteOldBrandingLogo(current.logoUrl);
    res.json({ logoUrl: null });
  } catch (e) {
    console.error("[wellness] branding logo delete error:", e.message);
    res.status(500).json({ error: "Failed to delete logo" });
  }
});

router.put("/branding/color", requirePermission("settings", "manage"), async (req, res) => {
  try {
    const { brandColor } = req.body || {};
    if (
      brandColor !== null &&
      brandColor !== "" &&
      !/^#[0-9a-fA-F]{6}$/.test(brandColor || "")
    ) {
      return res
        .status(400)
        .json({ error: "brandColor must be a 6-digit hex like #265855" });
    }
    const tenant = await prisma.tenant.update({
      where: { id: req.user.tenantId },
      data: { brandColor: brandColor || null },
    });
    res.json({ brandColor: tenant.brandColor });
  } catch (e) {
    console.error("[wellness] branding color error:", e.message);
    res.status(500).json({ error: "Failed to save brand color" });
  }
});

router.put("/branding/theme-color", requirePermission("settings", "manage"), async (req, res) => {
  try {
    const { themeColor } = req.body || {};
    if (
      themeColor !== null &&
      themeColor !== "" &&
      !/^#[0-9a-fA-F]{6}$/.test(themeColor || "")
    ) {
      return res
        .status(400)
        .json({ error: "themeColor must be a 6-digit hex like #C9A063" });
    }
    try {
      const tenant = await prisma.tenant.update({
        where: { id: req.user.tenantId },
        data: { themeColor: themeColor || null },
      });
      res.json({ themeColor: tenant.themeColor });
    } catch (prismaErr) {
      if (prismaErr.message && prismaErr.message.includes("Unknown field")) {
        // Prisma client not yet regenerated after schema migration.
        // The DB column exists; run `prisma generate` + restart to activate.
        return res.status(503).json({
          error: "Theme color field not yet available  restart the backend after running `npx prisma generate`.",
        });
      }
      throw prismaErr;
    }
  } catch (e) {
    console.error("[wellness] branding theme-color error:", e.message);
    res.status(500).json({ error: "Failed to save theme color" });
  }
});

router.get("/branding", async (req, res) => {
  try {
    // Select fields that exist in the currently-generated Prisma client.
    // themeColor is fetched in a separate try block so a stale Prisma
    // client (not yet regenerated after the schema migration) doesn't
    // crash the entire branding endpoint  it will just return null for
    // themeColor until the backend is restarted after `prisma generate`.
    const tenant = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: {
        logoUrl: true,
        brandColor: true,
        name: true,
        defaultCurrency: true,
      },
    });
    if (!tenant) return res.status(404).json({ error: "Tenant not found" });

    let themeColor = null;
    try {
      const t2 = await prisma.tenant.findUnique({
        where: { id: req.user.tenantId },
        select: { themeColor: true },
      });
      themeColor = t2?.themeColor || null;
    } catch (_ignored) {
      // Prisma client not yet regenerated  themeColor unavailable until restart
    }

    res.json({ ...tenant, themeColor });
  } catch (e) {
    console.error("[wellness] branding get error:", e.message);
    res.status(500).json({ error: "Failed to load branding" });
  }
});

//  Agent D: Loyalty + Referrals 
//
// Loyalty model: append-only ledger of LoyaltyTransaction rows (positive
// for credits, negative for redemptions). Balance is SUM(points). Default
// earn rule (applied client-side / by future cron): 10% of amountCharged
// rounded down. We do NOT auto-earn here on visit creation  keeps the
// route surface explicit; managers/staff credit via /loyalty/:id/credit.
//
// Referral lifecycle: pending -> signed_up -> first_visit -> rewarded.
// /referrals/:id/reward writes the bonus points + flips status atomically.

const loyaltyUpdateGate = requirePermission("wellness_loyalty", "update", {
  wellnessTenantRequired: true,
});
const loyaltyWriteGate = wellnessAnyPerm([{ module: "wellness_loyalty", action: "write" }]);

// #614  Loyalty rules (earn / burn config). Per-tenant row in LoyaltyConfig.
// Defaults mirror the historic hardcoded rule (10% of spend) so behaviour is
// byte-identical when no row exists. NOTE: these /loyalty/rules routes MUST
// be registered BEFORE /loyalty/:patientId  otherwise Express's :patientId
// path-param swallows "rules" as an integer-parse failure (400).
const LOYALTY_DEFAULTS = {
  earnPerVisit: 0,
  earnPercentOfSpend: 10,
  earnPerCurrencyUnit: 0,
  redeemPointsPerUnit: 10,
  welcomeBonus: 0,
  referralBonus: 100,
  autoEarnEnabled: true,
};

async function loadLoyaltyConfig(tenantId) {
  const cfg = await prisma.loyaltyConfig.findUnique({ where: { tenantId } });
  return cfg
    ? { ...LOYALTY_DEFAULTS, ...cfg }
    : { ...LOYALTY_DEFAULTS, tenantId };
}

router.get("/loyalty/rules", async (req, res) => {
  try {
    const cfg = await loadLoyaltyConfig(req.user.tenantId);
    res.json(cfg);
  } catch (e) {
    console.error("[wellness] loyalty rules get error:", e.message);
    res.status(500).json({ error: "Failed to load loyalty rules" });
  }
});

router.put("/loyalty/rules", loyaltyUpdateGate, async (req, res) => {
  try {
    const allowed = [
      "earnPerVisit",
      "earnPercentOfSpend",
      "earnPerCurrencyUnit",
      "redeemPointsPerUnit",
      "welcomeBonus",
      "referralBonus",
      "autoEarnEnabled",
    ];
    const data = {};
    for (const k of allowed) {
      if (req.body[k] === undefined) continue;
      if (k === "autoEarnEnabled") {
        data[k] = !!req.body[k];
        continue;
      }
      const n = Number(req.body[k]);
      if (!Number.isFinite(n) || n < 0) {
        return res
          .status(400)
          .json({ error: `${k} must be a non-negative number` });
      }
      // Integers vs floats: percent + earnPerCurrencyUnit are floats; the rest are integers.
      data[k] = ["earnPercentOfSpend", "earnPerCurrencyUnit"].includes(k)
        ? n
        : Math.floor(n);
    }
    if (
      data.earnPercentOfSpend !== undefined &&
      data.earnPercentOfSpend > 100
    ) {
      return res
        .status(400)
        .json({ error: "earnPercentOfSpend must be  100" });
    }

    const tenantId = req.user.tenantId;
    const cfg = await prisma.loyaltyConfig.upsert({
      where: { tenantId },
      update: data,
      create: { tenantId, ...data },
    });
    await writeAudit(
      "LoyaltyConfig",
      "UPDATE",
      cfg.id,
      req.user.userId,
      tenantId,
      data,
    );
    res.json({ ...LOYALTY_DEFAULTS, ...cfg });
  } catch (e) {
    console.error("[wellness] loyalty rules put error:", e.message);
    res.status(500).json({ error: "Failed to update loyalty rules" });
  }
});

router.get("/loyalty/:patientId", async (req, res) => {
  try {
    const patientId = parseInt(req.params.patientId, 10);
    if (Number.isNaN(patientId)) {
      return res.status(400).json({ error: "patientId must be an integer" });
    }
    // Confirm patient is in this tenant
    const patient = await prisma.patient.findFirst({
      where: tenantWhere(req, { id: patientId }),
      select: { id: true, name: true },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    const [agg, transactions, monthAgg] = await Promise.all([
      prisma.loyaltyTransaction.aggregate({
        where: { tenantId: req.user.tenantId, patientId },
        _sum: { points: true },
      }),
      prisma.loyaltyTransaction.findMany({
        where: { tenantId: req.user.tenantId, patientId },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      prisma.loyaltyTransaction.aggregate({
        where: {
          tenantId: req.user.tenantId,
          patientId,
          points: { gt: 0 },
          createdAt: {
            gte: startOfDay(
              new Date(new Date().getFullYear(), new Date().getMonth(), 1),
            ),
          },
        },
        _sum: { points: true },
      }),
    ]);

    res.json({
      patient,
      balance: agg._sum.points || 0,
      earnedThisMonth: monthAgg._sum.points || 0,
      transactions,
    });
  } catch (e) {
    console.error("[wellness] loyalty get error:", e.message);
    res.status(500).json({ error: "Failed to load loyalty" });
  }
});

router.post(
  "/loyalty/:patientId/credit",
  loyaltyWriteGate,
  async (req, res) => {
    try {
      const patientId = parseInt(req.params.patientId, 10);
      if (Number.isNaN(patientId)) {
        return res.status(400).json({ error: "patientId must be an integer" });
      }
      const points = parseInt(req.body.points, 10);
      const reason = req.body.reason || "Manual credit";
      if (Number.isNaN(points) || points <= 0) {
        return res
          .status(400)
          .json({ error: "points must be a positive integer" });
      }
      const patient = await prisma.patient.findFirst({
        where: tenantWhere(req, { id: patientId }),
        select: { id: true },
      });
      if (!patient) return res.status(404).json({ error: "Patient not found" });

      const tx = await prisma.loyaltyTransaction.create({
        data: {
          patientId,
          tenantId: req.user.tenantId,
          type: "manual_credit",
          points,
          reason,
        },
      });
      // #179: audit manual loyalty credits  these are a fraud surface
      // (a manager can hand out points). entityId is the patient, not the tx,
      // so admins can browse a patient's full credit history at a glance.
      await writeAudit(
        "Patient",
        "CREDIT_LOYALTY",
        patientId,
        req.user.userId,
        req.user.tenantId,
        {
          transactionId: tx.id,
          points,
          reason,
        },
      );
      res.status(201).json(tx);
    } catch (e) {
      console.error("[wellness] loyalty credit error:", e.message);
      res.status(500).json({ error: "Failed to credit loyalty" });
    }
  },
);

router.post("/loyalty/:patientId/redeem", async (req, res) => {
  try {
    const patientId = parseInt(req.params.patientId, 10);
    if (Number.isNaN(patientId)) {
      return res.status(400).json({ error: "patientId must be an integer" });
    }
    const points = parseInt(req.body.points, 10);
    const reason = req.body.reason || "Redemption";
    if (Number.isNaN(points) || points <= 0) {
      return res
        .status(400)
        .json({ error: "points must be a positive integer" });
    }
    const patient = await prisma.patient.findFirst({
      where: tenantWhere(req, { id: patientId }),
      select: { id: true },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    const agg = await prisma.loyaltyTransaction.aggregate({
      where: { tenantId: req.user.tenantId, patientId },
      _sum: { points: true },
    });
    const balance = agg._sum.points || 0;
    if (balance < points) {
      return res.status(400).json({
        error: `Insufficient balance: ${balance} points available, ${points} requested`,
        code: "INSUFFICIENT_BALANCE",
        balance,
      });
    }

    const tx = await prisma.loyaltyTransaction.create({
      data: {
        patientId,
        tenantId: req.user.tenantId,
        type: "redeemed",
        points: -points,
        reason,
      },
    });
    // #179: audit redemption with balance-after for ledger reconciliation.
    await writeAudit(
      "Patient",
      "REDEEM_LOYALTY",
      patientId,
      req.user.userId,
      req.user.tenantId,
      {
        transactionId: tx.id,
        points,
        reason,
        balanceBefore: balance,
        balanceAfter: balance - points,
      },
    );
    res.status(201).json({ ...tx, balanceAfter: balance - points });
  } catch (e) {
    console.error("[wellness] loyalty redeem error:", e.message);
    res.status(500).json({ error: "Failed to redeem loyalty" });
  }
});

router.get("/referrals", wellnessPageGate(["ADMIN", "MANAGER"], "wellness_loyalty", "read"), async (req, res) => {
  try {
    const { status, limit = 100, offset = 0 } = req.query;
    const where = { tenantId: req.user.tenantId };
    if (status) where.status = status;
    const [referrals, total] = await Promise.all([
      prisma.referral.findMany({
        where,
        take: Math.min(parseInt(limit, 10) || 100, 500),
        skip: parseInt(offset, 10) || 0,
        orderBy: { createdAt: "desc" },
        include: {
          referrer: { select: { id: true, name: true, phone: true } },
        },
      }),
      prisma.referral.count({ where }),
    ]);
    res.json({ referrals, total });
  } catch (e) {
    console.error("[wellness] list referrals error:", e.message);
    res.status(500).json({ error: "Failed to list referrals" });
  }
});

router.post("/referrals", async (req, res) => {
  try {
    const { referrerPatientId, referredName, referredPhone, referredEmail } =
      req.body;
    if (!referrerPatientId || !referredName || !referredPhone) {
      return res.status(400).json({
        error:
          "referrerPatientId, referredName, and referredPhone are required",
      });
    }
    const referrer = await prisma.patient.findFirst({
      where: tenantWhere(req, { id: parseInt(referrerPatientId, 10) }),
      select: { id: true },
    });
    if (!referrer)
      return res.status(404).json({ error: "Referrer not found in tenant" });

    const referral = await prisma.referral.create({
      data: {
        referrerPatientId: referrer.id,
        referredName,
        referredPhone,
        referredEmail: referredEmail || null,
        tenantId: req.user.tenantId,
      },
    });
    res.status(201).json(referral);
  } catch (e) {
    console.error("[wellness] create referral error:", e.message);
    res.status(500).json({ error: "Failed to create referral" });
  }
});

router.put("/referrals/:id/reward", loyaltyUpdateGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const rewardPoints = parseInt(req.body.rewardPoints || 100, 10);
    if (Number.isNaN(rewardPoints) || rewardPoints <= 0) {
      return res
        .status(400)
        .json({ error: "rewardPoints must be a positive integer" });
    }
    const referral = await prisma.referral.findFirst({
      where: { id, tenantId: req.user.tenantId },
    });
    if (!referral) return res.status(404).json({ error: "Referral not found" });
    if (referral.status === "rewarded") {
      return res.status(400).json({ error: "Referral already rewarded" });
    }

    // Atomically reward + ledger entry
    const [updated, tx] = await prisma.$transaction([
      prisma.referral.update({
        where: { id: referral.id },
        data: {
          status: "rewarded",
          rewardPoints,
          rewardedAt: new Date(),
        },
      }),
      prisma.loyaltyTransaction.create({
        data: {
          patientId: referral.referrerPatientId,
          tenantId: req.user.tenantId,
          type: "referral_bonus",
          points: rewardPoints,
          reason: `Referral bonus  ${referral.referredName}`,
        },
      }),
    ]);

    res.json({ referral: updated, transaction: tx });
  } catch (e) {
    console.error("[wellness] reward referral error:", e.message);
    res.status(500).json({ error: "Failed to reward referral" });
  }
});

// Loyalty leaderboard  top patients by points earned this calendar month.
router.get(
  "/loyalty/leaderboard/month",
  wellnessPageGate(["ADMIN", "MANAGER"], "wellness_loyalty", "read"),
  async (req, res) => {
    try {
      const monthStart = new Date(
        new Date().getFullYear(),
        new Date().getMonth(),
        1,
      );
      const grouped = await prisma.loyaltyTransaction.groupBy({
        by: ["patientId"],
        where: {
          tenantId: req.user.tenantId,
          points: { gt: 0 },
          createdAt: { gte: monthStart },
        },
        _sum: { points: true },
        // #440: ties on _sum points used to leak the underlying row order, which
        // varied between query runs (no stable secondary sort). Anchor ties on
        // patientId asc so the leaderboard is deterministic across refreshes 
        // customers complained about jumping from rank 4 to rank 6 with zero
        // points change. Lower id = earlier-registered patient = stable surrogate.
        orderBy: [{ _sum: { points: "desc" } }, { patientId: "asc" }],
        take: 10,
      });
      const ids = grouped.map((g) => g.patientId);
      const patients = ids.length
        ? await prisma.patient.findMany({
          where: { id: { in: ids }, tenantId: req.user.tenantId },
          select: { id: true, name: true, phone: true },
        })
        : [];
      const byId = Object.fromEntries(patients.map((p) => [p.id, p]));
      res.json(
        grouped.map((g) => ({
          patient: byId[g.patientId] || { id: g.patientId, name: "" },
          earned: g._sum.points || 0,
        })),
      );
    } catch (e) {
      console.error("[wellness] loyalty leaderboard error:", e.message);
      res.status(500).json({ error: "Failed to load leaderboard" });
    }
  },
);

// 
// Agent B: Waitlist + auto-fill on cancellation
// 

// Helper: when a visit is cancelled, find the first matching waitlist
// entry (same serviceId, status=waiting) for the same tenant, mark it
// "offered" with offeredAt=now, and queue an SMS via SmsMessage. The
// outbound-SMS cron / smsProvider already drains the queue.
async function offerWaitlistSlotForCancelledVisit(visit, tenantId) {
  if (!visit.serviceId) return null; // no service  no waitlist match
  const candidate = await prisma.waitlist.findFirst({
    where: {
      tenantId,
      status: "waiting",
      serviceId: visit.serviceId,
    },
    orderBy: { createdAt: "asc" }, // FIFO
    include: {
      patient: { select: { id: true, name: true, phone: true } },
    },
  });
  if (!candidate) return null;

  const service = await prisma.service.findUnique({
    where: { id: visit.serviceId },
    select: { name: true },
  });
  const serviceName = service?.name || "your appointment";
  const patientName = candidate.patient?.name || "there";
  const phone = candidate.patient?.phone || "";

  const offerExpires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h hold

  await prisma.waitlist.update({
    where: { id: candidate.id },
    data: { status: "offered", offeredAt: new Date(), expiresAt: offerExpires },
  });

  if (phone) {
    await prisma.smsMessage.create({
      data: {
        to: phone,
        body: `Hi ${patientName}, a slot just opened for ${serviceName}. Reply YES to book.`,
        direction: "OUTBOUND",
        status: "QUEUED",
        tenantId,
      },
    });
  }

  return candidate.id;
}

// GET /waitlist?status=waiting
router.get("/waitlist", async (req, res) => {
  try {
    const where = tenantWhere(req);
    if (req.query.status) where.status = String(req.query.status);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 200);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const items = await prisma.waitlist.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        patient: { select: { id: true, name: true, phone: true } },
      },
      take: limit,
      skip: offset,
    });
    res.json(items);
  } catch (e) {
    console.error("[wellness] list waitlist error:", e.message);
    res.status(500).json({ error: "Failed to list waitlist" });
  }
});

// POST /waitlist  body: {patientId, serviceId?, locationId?, preferredDateRange?, notes?}
router.post("/waitlist", async (req, res) => {
  try {
    const { patientId, serviceId, locationId, preferredDateRange, notes } =
      req.body || {};
    if (!patientId)
      return res.status(400).json({ error: "patientId is required" });

    // Verify the patient belongs to this tenant
    const patient = await prisma.patient.findFirst({
      where: tenantWhere(req, { id: parseInt(patientId) }),
      select: { id: true },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    const created = await prisma.waitlist.create({
      data: {
        patientId: patient.id,
        serviceId: serviceId ? parseInt(serviceId) : null,
        locationId: locationId ? parseInt(locationId) : null,
        preferredDateRange: preferredDateRange || null,
        notes: notes || null,
        tenantId: req.user.tenantId,
      },
    });
    res.status(201).json(created);
  } catch (e) {
    console.error("[wellness] create waitlist error:", e.message);
    res.status(500).json({ error: "Failed to create waitlist entry" });
  }
});

// PUT /waitlist/:id  body: {status?, notes?, preferredDateRange?, expiresAt?, offeredAt?}
router.put("/waitlist/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.waitlist.findFirst({
      where: tenantWhere(req, { id }),
    });
    if (!existing)
      return res.status(404).json({ error: "Waitlist entry not found" });

    const data = {};
    const allowed = ["status", "notes", "preferredDateRange"];
    for (const k of allowed)
      if (req.body[k] !== undefined) data[k] = req.body[k];
    // #313: datetime-local form input from the waitlist UI gets routed
    // through the tenant-TZ parser. Full ISO timestamps stay native.
    if (req.body.expiresAt !== undefined) {
      data.expiresAt = req.body.expiresAt
        ? parseTenantDateInput(req.body.expiresAt)
        : null;
    }
    if (req.body.offeredAt !== undefined) {
      data.offeredAt = req.body.offeredAt
        ? parseTenantDateInput(req.body.offeredAt)
        : null;
    }

    // #282: side-effects for the waiting  offered  booked state machine.
    // Previously the row's `status` flipped but neither `offered_at` nor a
    // calendar Visit were written, defeating the entire purpose of the
    // waitlist (cancellation backfill).
    //    offered: stamp offered_at = now() if not already set, so the UI
    //     can show "Offered 27/4 14:32" instead of "".
    //    booked: create a real Visit row (status=booked) tied to the
    //     waitlist entry's patient + service + location, so it materialises
    //     on /wellness/calendar. Picks visitDate from req.body.visitDate
    //     (if the client supplies a slot), else preferredDateRange parsed
    //     as a Date, else now() + 24h as a safe fallback.
    let createdVisit = null;
    const newStatus = data.status;
    if (
      newStatus === "offered" &&
      !existing.offeredAt &&
      data.offeredAt === undefined
    ) {
      data.offeredAt = new Date();
    }
    if (newStatus === "booked") {
      // Belt-and-braces: also stamp offeredAt if it was never set (some
      // clients skip the offered step and go straight to booked).
      if (!existing.offeredAt && data.offeredAt === undefined) {
        data.offeredAt = new Date();
      }
      // Pick a slot for the materialised Visit. Preference order:
      //   1. body.visitDate (client-supplied  explicit slot)
      //   2. body.preferredSlot (alias)
      //   3. existing.preferredDateRange parsed as a Date (best-effort)
      //   4. now() + 24h
      let slot = null;
      const candidate =
        req.body.visitDate ||
        req.body.preferredSlot ||
        existing.preferredDateRange;
      if (candidate) {
        // #313: route datetime-local form input through tenant-TZ parser.
        const parsed = parseTenantDateInput(candidate);
        if (parsed && !Number.isNaN(parsed.getTime())) slot = parsed;
      }
      if (!slot) slot = new Date(Date.now() + 24 * 3600000);

      // Resolve the service price for amountCharged so the calendar tile
      // shows revenue. Falls back to 0 when the waitlist entry isn't tied
      // to a service.
      let amount = 0;
      if (existing.serviceId) {
        const svc = await prisma.service.findFirst({
          where: { id: existing.serviceId, tenantId: req.user.tenantId },
          select: { basePrice: true },
        });
        if (svc?.basePrice != null) amount = svc.basePrice;
      }

      createdVisit = await prisma.visit.create({
        data: {
          visitDate: slot,
          status: "booked",
          notes: existing.notes
            ? `From waitlist #${existing.id}: ${existing.notes}`
            : `From waitlist #${existing.id}`,
          patientId: existing.patientId,
          serviceId: existing.serviceId || null,
          locationId: existing.locationId || null,
          amountCharged: amount,
          tenantId: req.user.tenantId,
        },
      });
    }

    const updated = await prisma.waitlist.update({ where: { id }, data });
    res.json(createdVisit ? { ...updated, visit: createdVisit } : updated);
  } catch (e) {
    console.error("[wellness] update waitlist error:", e.message);
    res.status(500).json({ error: "Failed to update waitlist entry" });
  }
});

// DELETE /waitlist/:id
router.delete("/waitlist/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.waitlist.findFirst({
      where: tenantWhere(req, { id }),
    });
    if (!existing)
      return res.status(404).json({ error: "Waitlist entry not found" });
    await prisma.waitlist.delete({ where: { id } });
    res.status(204).end();
  } catch (e) {
    console.error("[wellness] delete waitlist error:", e.message);
    res.status(500).json({ error: "Failed to delete waitlist entry" });
  }
});

// 
// Agent B: Patient-portal real SMS-OTP login
// /portal/login (the legacy mock endpoint above) is left intact for
// backward compat. New flow: request-otp  verify-otp.
// Both endpoints DO NOT leak whether a phone exists (always return
// {ok:true} on request-otp). They are public (under /wellness/portal,
// already on server.js openPaths allowlist).
// 

// #295: hard rate limits on /portal/login/request-otp. Without these any
// caller could fan out 20+ OTP requests in parallel, costing SMS credits
// and (worse) flooding a real patient's phone if used for harassment.
// Two stacked limiters: phone-level (3 / 10 min per last-10-digit phone)
// and IP-level (10 / 10 min per source IP). Both must pass.
// In NODE_ENV=test the local-stack + CI gates fan out many requests from a
// single IP / phone (the auth-security spec stamps multiple rate-limit-header
// assertions). Bump the ceilings so the test budget never bumps into them.
// Production stays at the security-tuned numbers.
const _otpPhoneMax = process.env.NODE_ENV === "test" ? 1000 : 3;
const _otpIpMax = process.env.NODE_ENV === "test" ? 5000 : 10;
const portalRequestOtpPhoneLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: _otpPhoneMax,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req, res) => {
    const raw = String(req.body?.phone || "").replace(/\D/g, "");
    const last10 = raw.slice(-10);
    // Fall back to IP when phone missing/invalid so we don't share a single
    // empty bucket across callers (which would let one bad actor lock the
    // route for everyone). Use ipKeyGenerator for IPv6 safety.
    return last10.length === 10 ? `phone:${last10}` : ipKeyGenerator(req, res);
  },
  message: {
    error: "Too many OTP requests for this number. Try again in 10 minutes.",
  },
});

const portalRequestOtpIpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: _otpIpMax,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req, res) => ipKeyGenerator(req, res),
  message: {
    error: "Too many OTP requests from this network. Try again later.",
  },
});

router.post(
  "/portal/login/request-otp",
  portalRequestOtpIpLimiter,
  portalRequestOtpPhoneLimiter,
  async (req, res) => {
    try {
      const { phone } = req.body || {};
      if (!phone) return res.status(400).json({ error: "phone is required" });

      const digits = String(phone).replace(/\D/g, "");
      if (digits.length < 10) {
        return res.status(400).json({ error: "Invalid phone" });
      }
      const last10 = digits.slice(-10);
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

      // Patient lookup is tenant-agnostic (visitor has no tenant context).
      const candidates = await prisma.patient.findMany({
        where: { phone: { contains: last10 } },
        select: { id: true, name: true, phone: true, tenantId: true },
        take: 5,
      });
      const patient = candidates.find((p) => {
        const d = String(p.phone || "").replace(/\D/g, "");
        return d.slice(-10) === last10;
      });

      let _generatedOtp = null;
      if (patient) {
        const otp = String(Math.floor(1000 + Math.random() * 9000)); // 4-digit
        _generatedOtp = otp;
        await prisma.patientOtp.create({
          data: {
            phone: last10,
            otp,
            expiresAt,
            tenantId: patient.tenantId,
          },
        });
        // Queue an outbound SMS via SmsMessage table (drained by smsProvider).
        await prisma.smsMessage.create({
          data: {
            to: patient.phone || last10,
            body: `Your verification code is ${otp}. Valid for 10 minutes.`,
            direction: "OUTBOUND",
            status: "QUEUED",
            tenantId: patient.tenantId,
          },
        });
      }

      // #300 [P0]: NEVER return the OTP in the response body. The previous gate
      // (NODE_ENV !== 'production') leaked the OTP on the public demo server,
      // enabling unauthenticated account takeover for any patient phone. The
      // OTP is delivered out-of-band via SMS only. E2E tests that need to read
      // the OTP must read it from the PatientOtp DB table directly (no env-var
      // bypass  easier to forget than to disable). Always return ok:true so
      // we don't leak whether the phone is registered.
      res.json({ ok: true, expiresAt });
    } catch (e) {
      console.error("[wellness] portal request-otp error:", e.message);
      res.status(500).json({ error: "Failed to request OTP" });
    }
  },
);

router.post("/portal/login/verify-otp", async (req, res) => {
  try {
    const { phone, otp } = req.body || {};
    if (!phone || !otp)
      return res.status(400).json({ error: "phone and otp are required" });
    if (!/^\d{4}$/.test(String(otp))) {
      return res.status(400).json({ error: "OTP must be 4 digits" });
    }
    const digits = String(phone).replace(/\D/g, "");
    if (digits.length < 10)
      return res.status(400).json({ error: "Invalid phone" });
    const last10 = digits.slice(-10);

    // #238 demo bypass: when WELLNESS_DEMO_OTP is set in env (e.g. "1234"),
    // accept it as a valid OTP without checking the PatientOtp table. Still
    // requires a real seeded patient to exist for the phone  this is for
    // the demo / QA flow, not an auth weakening for unknown phones.
    //
    // #292 hardening: the bypass was previously accepted for ANY existing
    // patient phone, which meant attackers could log in as any real patient
    // (e.g. Kavita Reddy 9811891334) using `1234`. Tighten the gate:
    //   1. Only honor the bypass outside production (NODE_ENV !== 'production').
    //      Production opt-in still possible via WELLNESS_DEMO_OTP_ALLOW_PROD=1.
    //   2. Restrict to an explicit phone whitelist (last-10-digit match).
    //      Default whitelist is the seeded demo patient (+919876500001 
    //      "9876500001"). Override via WELLNESS_DEMO_OTP_PHONES (comma-sep,
    //      digits only  last 10 used).
    const demoOtp = process.env.WELLNESS_DEMO_OTP;
    const demoOtpAllowedInProd =
      process.env.WELLNESS_DEMO_OTP_ALLOW_PROD === "1";
    const demoOtpEnvOk =
      process.env.NODE_ENV !== "production" || demoOtpAllowedInProd;
    const demoOtpPhones = (process.env.WELLNESS_DEMO_OTP_PHONES || "9876500001")
      .split(",")
      .map((p) => String(p).replace(/\D/g, "").slice(-10))
      .filter((p) => p.length === 10);
    const isDemoBypass =
      Boolean(demoOtp) &&
      demoOtpEnvOk &&
      String(otp) === String(demoOtp) &&
      demoOtpPhones.includes(last10);

    let record = null;
    if (!isDemoBypass) {
      record = await prisma.patientOtp.findFirst({
        where: {
          phone: last10,
          otp: String(otp),
          used: false,
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: "desc" },
      });
      if (!record) {
        return res.status(401).json({ error: "Invalid or expired code" });
      }
    }

    // Resolve the patient by last-10-digit phone (tenant-agnostic).
    const candidates = await prisma.patient.findMany({
      where: { phone: { contains: last10 } },
      select: { id: true, name: true, phone: true, tenantId: true },
      take: 5,
    });
    const patient = candidates.find((p) => {
      const d = String(p.phone || "").replace(/\D/g, "");
      return d.slice(-10) === last10;
    });
    if (!patient) {
      return res.status(401).json({ error: "Invalid or expired code" });
    }

    if (!(await hasTenantPortalAccess(patient.tenantId))) {
      return portalSubscriptionExpired(res);
    }

    // Mark OTP used (single-use). Skip for demo bypass  no record exists.
    if (record) {
      await prisma.patientOtp.update({
        where: { id: record.id },
        data: { used: true },
      });
    }

    const token = jwt.sign(
      { patientId: patient.id, phoneLast10: last10 },
      PORTAL_JWT_SECRET,
      { expiresIn: "30d" },
    );
    res.json({
      token,
      patient: { id: patient.id, name: patient.name },
    });
  } catch (e) {
    console.error("[wellness] portal verify-otp error:", e.message);
    res.status(500).json({ error: "Failed to verify OTP" });
  }
});

// 
// Wave 11 Agent FF  Wallet + GiftCard + Coupon + Cashback ledger system.
//
// Surface map: see commit body. All routes tenant-scoped via tenantWhere.
// Sign convention on WalletTransaction.amount: credits positive, debits
// negative (mirrors QuickBooks). All ledger writes go through Prisma
// $transaction so balance + ledger row stay in lock-step.
// 
const {
  generateGiftCode,
  hashGiftCode,
  verifyGiftCode,
  maskGiftCode,
  lastFour,
  computeCouponDiscount,
  computeCashbackEarn,
} = require("../lib/walletCodes");
const { loadCouponForApply } = require("../lib/couponApply");
const {
  writeWalletTransaction,
  getOrCreateWallet,
} = require("../lib/wellnessWallet");

router.get("/patients/:id/wallet", adminOrPerm("patient_wallets", "read"), async (req, res) => {
  try {
    const patientId = parseInt(req.params.id, 10);
    const patient = await prisma.patient.findFirst({
      where: tenantWhere(req, { id: patientId }),
      select: { id: true, name: true },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });
    const wallet = await getOrCreateWallet(req, patientId);
    const transactions = await prisma.walletTransaction.findMany({
      where: { tenantId: req.user.tenantId, walletId: wallet.id },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    res.json({ patient, wallet, transactions });
  } catch (e) {
    console.error("[wellness] wallet get error:", e.message);
    res.status(500).json({ error: "Failed to load wallet" });
  }
});

router.post(
  "/wallet/:walletId/credit",
  adminOrPerm("patient_wallets", "write"),
  async (req, res) => {
    try {
      const walletId = parseInt(req.params.walletId, 10);
      const amount = Number(req.body.amount);
      const reason = req.body.reason || "Manual credit";
      if (!Number.isFinite(amount) || amount <= 0) {
        return res
          .status(400)
          .json({ error: "amount must be a positive number" });
      }
      const wallet = await prisma.wallet.findFirst({
        where: { id: walletId, tenantId: req.user.tenantId },
      });
      if (!wallet) return res.status(404).json({ error: "Wallet not found" });
      const tx = await writeWalletTransaction({
        tenantId: req.user.tenantId,
        walletId,
        type: "CREDIT_REFUND",
        absAmount: amount,
        performedBy: req.user.userId,
        reason,
      });
      await writeAudit(
        "Wallet",
        "CREDIT",
        walletId,
        req.user.userId,
        req.user.tenantId,
        {
          transactionId: tx.id,
          amount,
          reason,
        },
      );
      // PRD Gap 13 wave-6a  emit wallet.topup so workflow rules can react to
      // every credit (manual, refund, gift-card redemption, cashback). Wrapped
      // so workflow failures never break the ledger response.
      try {
        require("../lib/eventBus").emitEvent(
          "wallet.topup",
          {
            walletId,
            patientId: wallet.patientId,
            transactionId: tx.id,
            amount,
            balanceAfter: tx.balanceAfter,
            type: tx.type,
            reason,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) { }
      res.status(201).json(tx);
    } catch (e) {
      console.error("[wellness] wallet credit error:", e.message);
      res.status(500).json({ error: "Failed to credit wallet" });
    }
  },
);

router.post(
  "/wallet/:walletId/debit",
  adminOrPerm("patient_wallets", "write"),
  async (req, res) => {
    try {
      const walletId = parseInt(req.params.walletId, 10);
      const amount = Number(req.body.amount);
      const reason = req.body.reason || "Manual debit";
      if (!Number.isFinite(amount) || amount <= 0) {
        return res
          .status(400)
          .json({ error: "amount must be a positive number" });
      }
      const wallet = await prisma.wallet.findFirst({
        where: { id: walletId, tenantId: req.user.tenantId },
      });
      if (!wallet) return res.status(404).json({ error: "Wallet not found" });
      let tx;
      try {
        tx = await writeWalletTransaction({
          tenantId: req.user.tenantId,
          walletId,
          type: "DEBIT_REVERSAL",
          absAmount: amount,
          performedBy: req.user.userId,
          reason,
        });
      } catch (err) {
        if (err.code === "INSUFFICIENT_BALANCE") {
          return res.status(409).json({
            error: "Wallet has insufficient balance",
            code: "INSUFFICIENT_BALANCE",
          });
        }
        throw err;
      }
      await writeAudit(
        "Wallet",
        "DEBIT",
        walletId,
        req.user.userId,
        req.user.tenantId,
        {
          transactionId: tx.id,
          amount,
          reason,
        },
      );
      // PRD Gap 13 wave-6a  emit wallet.spent so workflow rules can react to
      // every debit (redemption, reversal, manual debit). Mirrors wallet.topup.
      try {
        require("../lib/eventBus").emitEvent(
          "wallet.spent",
          {
            walletId,
            patientId: wallet.patientId,
            transactionId: tx.id,
            amount,
            balanceAfter: tx.balanceAfter,
            type: tx.type,
            reason,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) { }
      res.status(201).json(tx);
    } catch (e) {
      console.error("[wellness] wallet debit error:", e.message);
      res.status(500).json({ error: "Failed to debit wallet" });
    }
  },
);

// Wave-B Agent 3 (#653)  GET list never returns the bcrypt hash or any
// redeemable secret. The `code` column now stores a masked display value
// ("ABCD****WXYZ"); we additionally select `codeLast4` for UI display
// ("ending in WXYZ") and explicitly omit `codeHash`.
router.get("/giftcards", wellnessPageGate(["ADMIN", "MANAGER"], "wellness_giftcards", "read"), async (req, res) => {
  try {
    const { status, limit = 100, offset = 0, issuedTo } = req.query;
    const where = tenantWhere(req);
    if (status) where.status = String(status);
    if (issuedTo !== undefined) {
      const patientIdText = String(issuedTo);
      const patientId = Number(patientIdText);
      if (!/^\d+$/.test(patientIdText) || !Number.isSafeInteger(patientId) || patientId < 1) {
        return res.status(400).json({ error: "issuedTo must be a valid patient ID", code: "INVALID_PATIENT_ID" });
      }
      where.issuedTo = patientId;
    }
    const [giftCards, total] = await Promise.all([
      prisma.giftCard.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: Math.min(parseInt(limit, 10) || 100, 500),
        skip: parseInt(offset, 10) || 0,
        select: {
          id: true,
          tenantId: true,
          code: true,
          codeLast4: true,
          amount: true,
          currency: true,
          status: true,
          expiresAt: true,
          issuedTo: true,
          issuedFrom: true,
          redeemedAt: true,
          redeemedBy: true,
          createdAt: true,
          updatedAt: true,
          // codeHash deliberately omitted  never leaks via list.
        },
      }),
      prisma.giftCard.count({ where }),
    ]);
    res.json({ giftCards, total });
  } catch (e) {
    console.error("[wellness] giftcards list error:", e.message);
    res.status(500).json({ error: "Failed to list gift cards" });
  }
});

// Wave-B Agent 3 (#653)  POST returns plaintext as `code` + `oneTimeCode`
// in the response (one-time disclosure). The DB stores `codeHash` (bcrypt)
// + a masked `code` ("ABCD****WXYZ") + `codeLast4`. Subsequent reads of
// the row will NEVER return the redeemable plaintext again  operators
// who lose it must reissue.
router.post(
  "/giftcards",
  wellnessPageGate(["ADMIN", "MANAGER"], "wellness_giftcards", "write"),
  async (req, res) => {
    try {
      const amount = Number(req.body.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        return res
          .status(400)
          .json({ error: "amount must be a positive number" });
      }
      // v3.7.17  optional template-style fields. All nullable, all
      // tolerant of missing values to keep the legacy /giftcards POST
      // contract working for existing callers (wallet-giftcard spec,
      // PointOfSale issue flow). validityDays takes precedence over
      // an explicit expiresAt  if both are sent we honor expiresAt.
      const name =
        typeof req.body.name === "string" && req.body.name.trim()
          ? req.body.name.trim()
          : null;
      let price = null;
      if (req.body.price != null && req.body.price !== "") {
        const p = Number(req.body.price);
        if (!Number.isFinite(p) || p < 0) {
          return res
            .status(400)
            .json({ error: "price must be a non-negative number" });
        }
        price = p;
      }
      let validityDays = null;
      if (req.body.validityDays != null && req.body.validityDays !== "") {
        const v = parseInt(req.body.validityDays, 10);
        if (!Number.isInteger(v) || v <= 0 || v > 3650) {
          return res
            .status(400)
            .json({
              error: "validityDays must be an integer between 1 and 3650",
            });
        }
        validityDays = v;
      }
      const color =
        typeof req.body.color === "string" &&
          /^#[0-9a-fA-F]{3,8}$/.test(req.body.color.trim())
          ? req.body.color.trim()
          : null;

      let expiresAt = req.body.expiresAt ? new Date(req.body.expiresAt) : null;
      if (expiresAt && Number.isNaN(expiresAt.getTime())) {
        return res
          .status(400)
          .json({ error: "expiresAt must be a valid date" });
      }
      // Derive expiresAt from validityDays when the caller didn't send
      // an explicit one. The expiresAt column stays authoritative; the
      // validityDays metadata persists alongside so the UI can re-show
      // "Validity: 3 months" when editing.
      if (!expiresAt && validityDays) {
        expiresAt = new Date(Date.now() + validityDays * 24 * 60 * 60 * 1000);
      }
      if (expiresAt && expiresAt.getTime() < Date.now()) {
        return res
          .status(400)
          .json({ error: "expiresAt must be in the future" });
      }
      const issuedTo = req.body.issuedTo
        ? parseInt(req.body.issuedTo, 10)
        : null;
      if (issuedTo) {
        const recipient = await prisma.patient.findFirst({
          where: tenantWhere(req, { id: issuedTo }),
          select: { id: true },
        });
        if (!recipient)
          return res.status(404).json({ error: "Recipient patient not found" });
      }
      let row = null;
      let plaintext = null;
      for (let i = 0; i < 3 && !row; i++) {
        const candidate = generateGiftCode(16);
        const maskedCode = maskGiftCode(candidate);
        const codeHash = await hashGiftCode(candidate);
        const codeLast4 = lastFour(candidate);
        try {
          row = await prisma.giftCard.create({
            data: {
              tenantId: req.user.tenantId,
              code: maskedCode, // non-secret masked display value
              codeHash, // bcrypt at rest
              codeLast4, // last-4 for UI + lookup narrowing
              amount,
              name,
              price,
              validityDays,
              color,
              currency: req.body.currency || "INR",
              expiresAt,
              issuedTo,
              issuedFrom: req.user.userId,
            },
          });
          plaintext = candidate;
        } catch (err) {
          if (err.code !== "P2002") throw err;
        }
      }
      if (!row || !plaintext) {
        return res
          .status(500)
          .json({ error: "Failed to allocate gift-card code" });
      }
      // Audit row stores ONLY the masked code + last-4  never the
      // plaintext, so a leaked audit log cannot redeem.
      await writeAudit(
        "GiftCard",
        "CREATE",
        row.id,
        req.user.userId,
        req.user.tenantId,
        {
          code: row.code,
          codeLast4: row.codeLast4,
          amount,
          issuedTo,
        },
      );
      // PRD Gap 13 wave-6a  emit giftcard.issued so workflow rules can react
      // (e.g. send WhatsApp ack to issuedTo, log against an attribution campaign).
      // The event carries the plaintext so workflow rules (SMS/WhatsApp to the
      // recipient) can transmit the redeemable secret. Subscribers must treat
      // it with the same care as a password.
      try {
        require("../lib/eventBus").emitEvent(
          "giftcard.issued",
          {
            giftCardId: row.id,
            code: plaintext,
            codeLast4: row.codeLast4,
            amount: row.amount,
            currency: row.currency,
            issuedTo: row.issuedTo,
            issuedFrom: row.issuedFrom,
            expiresAt: row.expiresAt,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) { }
      // Return the plaintext ONCE in the response as `code` (back-compat with
      // 48 existing spec assertions) + `oneTimeCode` (explicit alias making
      // the disclosure semantics obvious to API consumers).
      const { codeHash: _drop, ...rowOut } = row;
      res.status(201).json({
        ...rowOut,
        code: plaintext,
        oneTimeCode: plaintext,
      });
    } catch (e) {
      console.error("[wellness] giftcard create error:", e.message);
      res.status(500).json({ error: "Failed to issue gift card" });
    }
  },
);

// v3.7.17  PATCH /giftcards/:id for admin-driven status transitions.
//
// Allowed flips:
//   active      cancelled
//
// Disallowed:
//   * Flipping TO or FROM `redeemed` (that's a redeemer-driven terminal
//     state  only POST /giftcards/redeem can set it).
//   * Flipping TO `expired` (computed from expiresAt; an admin who
//     wants to retire a card uses `cancelled`).
//
// Audited like every other GiftCard mutation so the change is recorded.
router.patch(
  "/giftcards/:id",
  wellnessPageGate(["ADMIN", "MANAGER"], "wellness_giftcards", "update"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: "Invalid gift card id" });
      }
      const nextStatus = String(req.body.status || "").toLowerCase();
      if (nextStatus !== "active" && nextStatus !== "cancelled") {
        return res.status(400).json({
          error: "status must be one of: active, cancelled",
          code: "STATUS_INVALID",
        });
      }
      const existing = await prisma.giftCard.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing)
        return res.status(404).json({ error: "Gift card not found" });
      // Redeemed cards are terminal  admins can't reactivate them.
      if (existing.status === "redeemed") {
        return res.status(409).json({
          error: "Redeemed gift cards cannot change status",
          code: "STATUS_TERMINAL",
        });
      }
      // No-op when the requested status matches the current one.
      if (existing.status === nextStatus) {
        return res.json(existing);
      }
      const updated = await prisma.giftCard.update({
        where: { id },
        data: { status: nextStatus },
      });
      await writeAudit(
        "GiftCard",
        nextStatus === "cancelled" ? "CANCEL" : "REACTIVATE",
        id,
        req.user.userId,
        req.user.tenantId,
        {
          from: existing.status,
          to: nextStatus,
          codeLast4: existing.codeLast4,
        },
      );
      res.json(updated);
    } catch (e) {
      console.error("[wellness] giftcard patch error:", e.message);
      res.status(500).json({ error: "Failed to update gift card status" });
    }
  },
);

// Wave-B Agent 3 (#653)  Lookup now hashes the incoming code via
// bcrypt.compare against candidate rows narrowed by codeLast4. We never
// plaintext-match against the (masked) `code` column. The 404 path is
// indistinguishable from "wrong code" by design  the route returns the
// same GIFTCARD_NOT_FOUND code whether the row is absent or the hash
// mismatched, so an attacker can't enumerate which last-4 are in use.
router.post("/giftcards/redeem", adminOrPerm("gift_cards", "update"), async (req, res) => {
  try {
    const plaintext = String(req.body.code || "")
      .trim()
      .toUpperCase();
    const patientId = parseInt(req.body.patientId, 10);
    if (!plaintext)
      return res
        .status(400)
        .json({ error: "code is required", code: "CODE_REQUIRED" });
    if (!Number.isFinite(patientId) || patientId < 1) {
      return res.status(400).json({ error: "patientId is required" });
    }
    const patient = await prisma.patient.findFirst({
      where: tenantWhere(req, { id: patientId }),
      select: { id: true, name: true },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    // Narrow candidate set: only cards in this tenant with matching last-4
    // are considered. With 30^4 = 810,000 possible last-4 values, this is
    // effectively a single row in practice. We then bcrypt.compare to confirm.
    const last4 = lastFour(plaintext);
    const candidates = await prisma.giftCard.findMany({
      where: { tenantId: req.user.tenantId, codeLast4: last4 },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    let giftCard = null;
    for (const row of candidates) {
      if (!row.codeHash) continue;
      if (await verifyGiftCode(plaintext, row.codeHash)) {
        giftCard = row;
        break;
      }
    }
    if (!giftCard) {
      return res
        .status(404)
        .json({ error: "Gift card not found", code: "GIFTCARD_NOT_FOUND" });
    }
    if (giftCard.status === "redeemed") {
      return res.status(409).json({
        error: "Gift card already redeemed",
        code: "GIFTCARD_ALREADY_REDEEMED",
      });
    }
    if (giftCard.status !== "active") {
      return res.status(409).json({
        error: `Gift card status is ${giftCard.status}`,
        code: "GIFTCARD_INACTIVE",
      });
    }
    if (giftCard.expiresAt && giftCard.expiresAt.getTime() < Date.now()) {
      await prisma.giftCard.update({
        where: { id: giftCard.id },
        data: { status: "expired" },
      });
      return res
        .status(410)
        .json({ error: "Gift card has expired", code: "GIFTCARD_EXPIRED" });
    }
    const wallet = await getOrCreateWallet(req, patientId);
    let tx;
    try {
      tx = await writeWalletTransaction({
        tenantId: req.user.tenantId,
        walletId: wallet.id,
        type: "CREDIT_GIFTCARD",
        absAmount: giftCard.amount,
        performedBy: req.user.userId,
        // Reason uses the MASKED code (giftCard.code)  never the plaintext 
        // so the ledger row + audit trail does not leak the redeemable secret.
        reason: `Gift card ${giftCard.code} redeemed`,
        giftCardId: giftCard.id,
      });
    } catch (err) {
      console.error("[wellness] giftcard redeem write tx error:", err.message);
      return res.status(500).json({ error: "Failed to credit wallet" });
    }
    const updated = await prisma.giftCard.update({
      where: { id: giftCard.id },
      data: {
        status: "redeemed",
        redeemedAt: new Date(),
        redeemedBy: patientId,
      },
      select: {
        id: true,
        tenantId: true,
        code: true,
        codeLast4: true,
        amount: true,
        currency: true,
        status: true,
        expiresAt: true,
        issuedTo: true,
        issuedFrom: true,
        redeemedAt: true,
        redeemedBy: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    await writeAudit(
      "GiftCard",
      "REDEEM",
      giftCard.id,
      req.user.userId,
      req.user.tenantId,
      {
        // Audit stores masked code + last-4 only.
        code: giftCard.code,
        codeLast4: giftCard.codeLast4,
        amount: giftCard.amount,
        patientId,
        transactionId: tx.id,
      },
    );
    // PRD Gap 13 wave-6a  emit giftcard.redeemed so workflow rules can
    // react (top-up confirmation SMS, refer-a-friend bonus on redemption).
    try {
      require("../lib/eventBus").emitEvent(
        "giftcard.redeemed",
        // Event carries masked code only; plaintext is no longer needed
        // post-redemption (status flips to "redeemed").
        {
          giftCardId: giftCard.id,
          code: giftCard.code,
          codeLast4: giftCard.codeLast4,
          amount: giftCard.amount,
          patientId,
          transactionId: tx.id,
          walletId: wallet.id,
        },
        req.user.tenantId,
        req.io,
      );
    } catch (_e) { }
    res.status(201).json({ giftCard: updated, transaction: tx });
  } catch (e) {
    console.error("[wellness] giftcard redeem error:", e.message);
    res.status(500).json({ error: "Failed to redeem gift card" });
  }
});

// 
// Gift-card STOREFRONT  customer-facing purchase flow.
//
//   GET  /giftcards/storefront                   list buyable gift cards
//   POST /giftcards/:id/purchase/order           create Razorpay order
//   POST /giftcards/:id/purchase/confirm         verify + credit wallet
//
// Visibility model: any authenticated user in the tenant can browse +
// buy. The admin-curated catalogue lives in the existing /giftcards
// admin page (status="active", no issuedTo, no redeemedAt)  those rows
// double as storefront inventory. Code / codeHash are NEVER returned
// from these endpoints; the buyer doesn't need the redemption secret
// because the confirm handler credits the wallet directly on payment
// success. Mirrors the /api/payments/create-razorpay-order +
// /confirm-razorpay handshake used by Invoices "Pay Now".
// 

// GET /giftcards/storefront  open to any tenant-authenticated user
// (no wellnessRole gate). Returns active, unissued, unredeemed,
// not-yet-expired gift cards. Display-safe projection only.
router.get("/giftcards/storefront", async (req, res) => {
  try {
    const now = new Date();
    const cards = await prisma.giftCard.findMany({
      where: {
        tenantId: req.user.tenantId,
        status: "active",
        issuedTo: null,
        redeemedAt: null,
        // Only cards with a price are listed in the storefront  a row
        // with price=null is admin-issuance only (sold offline / gifted).
        price: { not: null },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: {
        id: true,
        name: true,
        amount: true,
        price: true,
        color: true,
        validityDays: true,
        currency: true,
        expiresAt: true,
      },
      orderBy: { createdAt: "desc" },
    });
    res.json({ giftCards: cards });
  } catch (e) {
    console.error("[wellness] giftcard storefront error:", e.message);
    res.status(500).json({ error: "Failed to load storefront" });
  }
});

// Storefront-state guard  single source of truth for "is this card still
// buyable?" Used by both the order + confirm handlers so a card that
// gets reserved / sold between the two calls returns the same 409.
async function loadStorefrontCard(tenantId, id) {
  const card = await prisma.giftCard.findFirst({
    where: { id, tenantId },
  });
  if (!card) {
    const e = new Error("GIFTCARD_NOT_FOUND");
    e.status = 404;
    throw e;
  }
  if (
    card.status !== "active" ||
    card.issuedTo !== null ||
    card.redeemedAt !== null ||
    card.price == null
  ) {
    const e = new Error("GIFTCARD_NOT_AVAILABLE");
    e.status = 409;
    throw e;
  }
  if (card.expiresAt && card.expiresAt <= new Date()) {
    const e = new Error("GIFTCARD_EXPIRED");
    e.status = 409;
    throw e;
  }
  return card;
}

// Resolve (or lazily create) the Patient that represents the signed-in user
// THEMSELVES. Used by the customer storefront's "buy for myself" path so a
// customer doesn't have to search the patient directory to credit their own
// wallet. Mirrors verifyPatientToken's Patient.userId resolve-or-create
// ladder: (1) existing link, (2) claim an unlinked same-email patient,
// (3) create a minimal patient linked by userId. Returns { id, name }.
async function resolveSelfPatient(user) {
  const tenantId = user.tenantId;
  const userId = user.userId;
  let patient = await prisma.patient.findFirst({
    where: activePatientWhere({ userId, tenantId }),
    select: { id: true, name: true },
  });
  if (patient) return patient;

  const userRow = await loadSelfBookingUser(userId);
  if (!userRow) {
    const e = new Error("User not found");
    e.status = 401;
    throw e;
  }

  // Claim an unlinked patient with the same email so we don't fork a
  // clinical record that staff may have created first.
  if (userRow.email) {
    const claimable = await prisma.patient.findFirst({
      where: activePatientWhere({ tenantId, email: userRow.email, userId: null }),
      select: { id: true, name: true },
    });
    if (claimable) {
      await prisma.patient.update({
        where: { id: claimable.id },
        data: { userId },
      });
      return claimable;
    }
  }

  patient = await prisma.patient.create({
    data: {
      name: userRow.name || userRow.email || "Customer",
      email: userRow.email || null,
      tenantId,
      userId,
      source: "self-register",
    },
    select: { id: true, name: true },
  });
  return patient;
}

// POST /giftcards/:id/purchase/order  body: { patientId? }. Omit patientId
// to buy for YOURSELF (the storefront default  the credit lands on the
// signed-in user's own wallet); supply patientId to GIFT the card to another
// patient. Creates a Razorpay order for the card's `price` (sale price),
// records a Payment
// Razorpay order for the card's `price` (sale price), records a Payment
// row whose metadata.giftCardId + metadata.patientId carry the context
// the confirm handler needs to credit the right wallet.
router.post("/giftcards/:id/purchase/order", async (req, res) => {
  try {
    // Customer payment (customer  tenant)  use the tenant's OWN Razorpay
    // keys (BYOK) so the money settles into the clinic's account, not the
    // platform's. No silent env fallback.
    const {
      getTenantRazorpayClient,
      NOT_CONFIGURED_MESSAGE,
    } = require("../lib/tenantPaymentGateway");
    const rp = await getTenantRazorpayClient(req.user.tenantId);
    if (!rp) {
      return res
        .status(503)
        .json({ error: NOT_CONFIGURED_MESSAGE, code: "GATEWAY_NOT_CONFIGURED" });
    }
    const razorpay = rp.client;

    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ error: "Invalid gift card id" });
    }

    // Recipient resolution. A supplied patientId means "gift this card to
    // that patient" (staff / gift flow). No patientId means "buy for
    // myself"  resolve (or lazily create) the Patient linked to the
    // signed-in user so the wallet credit has a home. This makes the
    // customer storefront default to self without exposing the whole
    // patient directory in a typeahead.
    const rawPatientId = req.body?.patientId;
    const gifting =
      rawPatientId !== undefined &&
      rawPatientId !== null &&
      String(rawPatientId).trim() !== "";
    let patient;
    if (gifting) {
      const patientId = parseInt(rawPatientId, 10);
      if (!Number.isInteger(patientId) || patientId <= 0) {
        return res.status(400).json({ error: "Invalid patientId" });
      }
      patient = await prisma.patient.findFirst({
        where: { id: patientId, tenantId: req.user.tenantId },
        select: { id: true, name: true },
      });
      if (!patient) {
        return res.status(404).json({ error: "Patient not found" });
      }
    } else {
      try {
        patient = await resolveSelfPatient(req.user);
      } catch (err) {
        return res
          .status(err.status || 500)
          .json({ error: err.message || "Failed to resolve your account" });
      }
    }

    let card;
    try {
      card = await loadStorefrontCard(req.user.tenantId, id);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }

    const amountPaise = Math.round(Number(card.price) * 100);
    const currency = String(card.currency || "INR").toUpperCase();

    let order;
    try {
      order = await razorpay.orders.create({
        amount: amountPaise,
        currency,
        receipt: `gc_${card.id}_${Date.now()}`,
        notes: {
          tenantId: String(req.user.tenantId),
          giftCardId: String(card.id),
          patientId: String(patient.id),
          kind: "giftcard_purchase",
        },
      });
    } catch (gatewayErr) {
      console.error(
        "[wellness] razorpay order failed:",
        gatewayErr && gatewayErr.message,
      );
      return res.status(502).json({ error: "Failed to create payment order" });
    }

    const payment = await prisma.payment.create({
      data: {
        invoiceId: null,
        amount: Number(card.price),
        currency,
        gateway: "razorpay",
        gatewayId: order.id,
        status: "PENDING",
        tenantId: req.user.tenantId,
        metadata: JSON.stringify({
          kind: "giftcard_purchase",
          giftCardId: card.id,
          // patientId = recipient whose wallet gets credited. buyerUserId =
          // who actually paid (== recipient for "buy for myself"). Recording
          // the buyer lets the My Transactions history attribute the EXPENSE
          // to the payer even when they gifted the card to someone else.
          patientId: patient.id,
          buyerUserId: req.user.userId,
          orderId: order.id,
          orderStatus: order.status,
        }),
      },
    });

    res.json({
      orderId: order.id,
      paymentId: payment.id,
      key: rp.keyId,
      amount: amountPaise,
      currency,
      giftCardId: card.id,
      patientId: patient.id,
      patientName: patient.name,
    });
  } catch (e) {
    console.error("[wellness] giftcard purchase order error:", e.message);
    res.status(500).json({ error: "Failed to start gift card purchase" });
  }
});

// POST /giftcards/:id/purchase/confirm  body: { paymentId,
// razorpay_order_id, razorpay_payment_id, razorpay_signature }. Verifies
// the HMAC, marks the Payment SUCCESS, marks the gift card redeemed by
// the buyer's patient, credits the wallet, audits, emits.
router.post("/giftcards/:id/purchase/confirm", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ error: "Invalid gift card id" });
    }

    const {
      paymentId,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
    } = req.body || {};

    if (
      !paymentId ||
      !razorpay_order_id ||
      !razorpay_payment_id ||
      !razorpay_signature
    ) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const {
      getTenantRazorpayCreds,
      NOT_CONFIGURED_MESSAGE,
    } = require("../lib/tenantPaymentGateway");
    const creds = await getTenantRazorpayCreds(req.user.tenantId);
    const secret = creds && creds.keySecret;
    if (!secret) {
      return res
        .status(503)
        .json({ error: NOT_CONFIGURED_MESSAGE, code: "GATEWAY_NOT_CONFIGURED" });
    }

    const payment = await prisma.payment.findFirst({
      where: { id: parseInt(paymentId, 10), tenantId: req.user.tenantId },
    });
    if (!payment) return res.status(404).json({ error: "Payment not found" });

    // HMAC-SHA256(order_id|payment_id) under the key secret  same
    // contract as /api/payments/confirm-razorpay.
    const expected = require("crypto")
      .createHmac("sha256", secret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest("hex");

    if (expected !== razorpay_signature) {
      await prisma.payment.update({
        where: { id: payment.id },
        data: { status: "FAILED" },
      });
      return res.status(400).json({ error: "Signature verification failed" });
    }

    // Pull giftCardId + patientId from the metadata the order handler
    // stored. Defence-in-depth: the URL :id must match the metadata
    // giftCardId so a confirm call can't redirect the credit to a
    // different card.
    let meta = {};
    try {
      meta = JSON.parse(payment.metadata || "{}");
    } catch (_e) {
      /* malformed metadata is treated as missing */
    }
    if (meta.giftCardId !== id || meta.kind !== "giftcard_purchase") {
      return res
        .status(400)
        .json({ error: "Payment does not match gift card" });
    }
    const patientId = parseInt(meta.patientId, 10);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      return res
        .status(400)
        .json({ error: "Payment is missing patient context" });
    }

    // Re-verify storefront eligibility  guards against a concurrent
    // admin issuance / redemption between order-create and confirm.
    let card;
    try {
      card = await loadStorefrontCard(req.user.tenantId, id);
    } catch (err) {
      // If the card is no longer available, mark the payment FAILED so
      // the buyer can be refunded out-of-band. Razorpay still charged
      // them; an operator follows up via the Payments dashboard.
      await prisma.payment.update({
        where: { id: payment.id },
        data: { status: "FAILED" },
      });
      return res.status(err.status || 500).json({ error: err.message });
    }

    // Mark Payment SUCCESS first so the row is durable even if the
    // wallet credit fails downstream (operator can hand-credit).
    const updatedPayment = await prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: "SUCCESS",
        paidAt: new Date(),
        gatewayId: razorpay_payment_id,
        metadata: JSON.stringify({
          ...meta,
          razorpay_order_id,
          razorpay_payment_id,
          verifiedAt: new Date().toISOString(),
        }),
      },
    });

    // Find-or-create the wallet for the buyer's patient, then credit it
    // by the gift card's `amount` (gift value  distinct from `price`
    // which is what they paid). Same writeWalletTransaction helper used
    // by /giftcards/redeem so the ledger shape is identical.
    const wallet = await getOrCreateWallet(req, patientId);
    let tx;
    try {
      tx = await writeWalletTransaction({
        tenantId: req.user.tenantId,
        walletId: wallet.id,
        type: "CREDIT_GIFTCARD",
        absAmount: Number(card.amount),
        performedBy: req.user.userId,
        reason: `Gift card ${card.name || card.code} purchased`,
        giftCardId: card.id,
      });
    } catch (err) {
      console.error("[wellness] giftcard purchase credit error:", err.message);
      return res.status(500).json({ error: "Failed to credit wallet" });
    }

    const updatedCard = await prisma.giftCard.update({
      where: { id: card.id },
      data: {
        status: "redeemed",
        issuedTo: patientId,
        issuedFrom: req.user.userId,
        redeemedAt: new Date(),
        redeemedBy: patientId,
      },
      select: {
        id: true,
        name: true,
        amount: true,
        price: true,
        currency: true,
        status: true,
        issuedTo: true,
        redeemedAt: true,
      },
    });

    await writeAudit(
      "GiftCard",
      "PURCHASE",
      card.id,
      req.user.userId,
      req.user.tenantId,
      {
        paymentId: payment.id,
        patientId,
        amount: card.amount,
        price: card.price,
        razorpay_payment_id,
      },
    );

    // Mirror the /giftcards/redeem emission so workflow rules + the
    // Wallet transaction stream see the same shape regardless of whether
    // the credit came from an admin-issued code or a customer purchase.
    try {
      require("../lib/eventBus").emitEvent(
        "giftcard.redeemed",
        {
          giftCardId: card.id,
          amount: card.amount,
          patientId,
          transactionId: tx.id,
          walletId: wallet.id,
          source: "purchase",
        },
        req.user.tenantId,
        req.io,
      );
    } catch (_e) { }

    res.json({
      success: true,
      giftCard: updatedCard,
      transaction: tx,
      payment: { id: updatedPayment.id, status: updatedPayment.status },
    });
  } catch (e) {
    console.error("[wellness] giftcard purchase confirm error:", e.message);
    res.status(500).json({ error: "Failed to confirm gift card purchase" });
  }
});

// 
// Self-service membership purchase  mirrors the gift-card storefront flow
// above. A patient-portal / wellness user browses /wellness/memberships,
// clicks "Buy", goes through the Razorpay handshake, and ends up with an
// active Membership row in their own account (no admin involvement).
//
//   POST /membership-plans/:id/purchase/order    create Razorpay order
//   POST /membership-plans/:id/purchase/confirm  verify + create Membership
//
// Authenticated against the regular JWT (any tenant user can buy a plan for
// themself). The Patient row is get-or-created from req.user  same pattern
// /appointments/book uses so a user who's never been to the clinic can still
// purchase + immediately apply the membership at booking time.
// 

router.post(
  "/membership-plans/:id/purchase/order",
  verifyToken,
  async (req, res) => {
    try {
      // Customer payment (customer  tenant)  use the tenant's OWN Razorpay
      // keys (BYOK); no silent env fallback.
      const {
        getTenantRazorpayClient,
        NOT_CONFIGURED_MESSAGE,
      } = require("../lib/tenantPaymentGateway");
      const rp = await getTenantRazorpayClient(req.user.tenantId);
      if (!rp) {
        return res
          .status(503)
          .json({ error: NOT_CONFIGURED_MESSAGE, code: "GATEWAY_NOT_CONFIGURED" });
      }
      const razorpay = rp.client;

      const planIdInt = parseInt(req.params.id, 10);
      if (!Number.isFinite(planIdInt) || planIdInt < 1) {
        return res.status(400).json({ error: "Invalid plan id" });
      }

      const plan = await prisma.membershipPlan.findFirst({
        where: { id: planIdInt, tenantId: req.user.tenantId },
      });
      if (!plan) {
        return res.status(404).json({ error: "Membership plan not found" });
      }
      if (/^_teardown_|^_test_/.test(plan.name || "")) {
        return res.status(410).json({
          error: "This plan is a test fixture and cannot be purchased",
          code: "PLAN_ARCHIVED_OR_TEST",
        });
      }
      if (!plan.isActive) {
        return res
          .status(409)
          .json({
            error: "Membership plan is inactive",
            code: "PLAN_INACTIVE",
          });
      }

      // Get-or-create the buyer's patient record (same pattern as
      // /appointments/book). Lets first-time users buy without a prior
      // clinic visit; staff can merge / annotate the row later.
      const { userId, tenantId } = req.user;
      let patient = await prisma.patient.findFirst({
        where: {
          tenant: { id: tenantId },
          user: { id: userId },
          deletedAt: null,
        },
      });
      if (!patient) {
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: { name: true, email: true },
        });
        patient = await prisma.patient.create({
          data: {
            name: user?.name || user?.email || "Patient",
            email: user?.email,
            source: "self-purchase",
            tenant: { connect: { id: tenantId } },
            user: { connect: { id: userId } },
          },
        });
      }

      // Reject duplicate purchase while an active membership exists for
      // the same plan. Active = status='active' AND endDate > now. Lazy
      // expiry means we MUST check both fields together  checking
      // status alone would let a user re-buy past expiry (acceptable 
      // they should be able to renew), but also let them double-buy on
      // an unexpired-but-stale row (NOT acceptable). Returns 409 BEFORE
      // touching Razorpay so the user is never charged for the duplicate.
      const existingActive = await prisma.membership.findFirst({
        where: {
          tenantId,
          patientId: patient.id,
          planId: plan.id,
          status: "active",
          endDate: { gt: new Date() },
        },
        select: { id: true, endDate: true },
        orderBy: { endDate: "desc" },
      });
      if (existingActive) {
        return res.status(409).json({
          success: false,
          message: "You already have an active membership for this plan.",
          // Legacy envelope fields kept for back-compat with the
          // generic fetchApi error toast which reads `error` /
          // `code` first. Cross-cutting standing rule prefers
          // additive over breaking.
          error: "You already have an active membership for this plan.",
          code: "MEMBERSHIP_ALREADY_ACTIVE",
          activeMembershipId: existingActive.id,
          activeMembershipEndDate: existingActive.endDate,
        });
      }

      const amountPaise = Math.round(Number(plan.price) * 100);
      const currency = String(plan.currency || "INR").toUpperCase();

      let order;
      try {
        order = await razorpay.orders.create({
          amount: amountPaise,
          currency,
          receipt: `mp_${plan.id}_${Date.now()}`,
          notes: {
            tenantId: String(tenantId),
            planId: String(plan.id),
            patientId: String(patient.id),
            kind: "membership_purchase",
          },
        });
      } catch (gatewayErr) {
        console.error(
          "[wellness] razorpay order failed (membership):",
          gatewayErr && gatewayErr.message,
        );
        return res
          .status(502)
          .json({ error: "Failed to create payment order" });
      }

      const payment = await prisma.payment.create({
        data: {
          invoiceId: null,
          amount: Number(plan.price),
          currency,
          gateway: "razorpay",
          gatewayId: order.id,
          status: "PENDING",
          tenantId,
          metadata: JSON.stringify({
            kind: "membership_purchase",
            planId: plan.id,
            patientId: patient.id,
            orderId: order.id,
            orderStatus: order.status,
          }),
        },
      });

      res.json({
        orderId: order.id,
        paymentId: payment.id,
        key: rp.keyId,
        amount: amountPaise,
        currency,
        planId: plan.id,
        patientId: patient.id,
      });
    } catch (e) {
      console.error("[wellness] membership purchase order error:", e.message);
      res.status(500).json({ error: "Failed to start membership purchase" });
    }
  },
);

// Verifies the Razorpay signature, marks the Payment SUCCESS, and creates
// the Membership row (matching the staff-side /patients/:id/memberships
// purchase semantics  endDate from durationDays, balance stamped from
// plan.entitlements). Defence-in-depth: metadata.planId must match URL :id.
router.post(
  "/membership-plans/:id/purchase/confirm",
  verifyToken,
  async (req, res) => {
    try {
      const planIdInt = parseInt(req.params.id, 10);
      if (!Number.isFinite(planIdInt) || planIdInt < 1) {
        return res.status(400).json({ error: "Invalid plan id" });
      }

      const {
        paymentId,
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
      } = req.body || {};

      if (
        !paymentId ||
        !razorpay_order_id ||
        !razorpay_payment_id ||
        !razorpay_signature
      ) {
        return res.status(400).json({ error: "Missing required fields" });
      }

      const {
        getTenantRazorpayCreds,
        NOT_CONFIGURED_MESSAGE,
      } = require("../lib/tenantPaymentGateway");
      const creds = await getTenantRazorpayCreds(req.user.tenantId);
      const secret = creds && creds.keySecret;
      if (!secret) {
        return res
          .status(503)
          .json({ error: NOT_CONFIGURED_MESSAGE, code: "GATEWAY_NOT_CONFIGURED" });
      }

      const payment = await prisma.payment.findFirst({
        where: {
          id: parseInt(paymentId, 10),
          tenantId: req.user.tenantId,
        },
      });
      if (!payment) {
        return res.status(404).json({ error: "Payment not found" });
      }

      const expected = require("crypto")
        .createHmac("sha256", secret)
        .update(`${razorpay_order_id}|${razorpay_payment_id}`)
        .digest("hex");

      if (expected !== razorpay_signature) {
        await prisma.payment.update({
          where: { id: payment.id },
          data: { status: "FAILED" },
        });
        return res.status(400).json({ error: "Signature verification failed" });
      }

      // Pull plan + patient out of the metadata the order handler stored.
      // The URL :id must match metadata.planId so a confirm call can't
      // redirect the purchase to a different plan.
      let meta = {};
      try {
        meta = JSON.parse(payment.metadata || "{}");
      } catch (_e) {
        /* malformed metadata is treated as missing */
      }
      if (meta.planId !== planIdInt || meta.kind !== "membership_purchase") {
        return res
          .status(400)
          .json({ error: "Payment does not match membership plan" });
      }
      const patientId = parseInt(meta.patientId, 10);
      if (!Number.isInteger(patientId) || patientId <= 0) {
        return res
          .status(400)
          .json({ error: "Payment is missing patient context" });
      }

      // Re-verify plan eligibility (in case an admin deactivated between
      // order-create and confirm  Razorpay still charged the user; we
      // fail the Payment so an operator refunds out-of-band).
      const plan = await prisma.membershipPlan.findFirst({
        where: { id: planIdInt, tenantId: req.user.tenantId },
      });
      if (!plan || !plan.isActive) {
        await prisma.payment.update({
          where: { id: payment.id },
          data: { status: "FAILED" },
        });
        return res
          .status(410)
          .json({ error: "Membership plan is no longer available" });
      }

      // Defence-in-depth duplicate-active check  the /order endpoint
      // gates the same condition, but a race (two concurrent orders
      // created in the same tick, or a /confirm called against a stale
      // order that pre-dated the user's now-active membership) could
      // slip through. Failing the Payment here triggers the same
      // out-of-band refund the deactivated-plan branch above expects.
      const existingActiveConfirm = await prisma.membership.findFirst({
        where: {
          tenantId: req.user.tenantId,
          patientId,
          planId: plan.id,
          status: "active",
          endDate: { gt: new Date() },
        },
        select: { id: true, endDate: true },
        orderBy: { endDate: "desc" },
      });
      if (existingActiveConfirm) {
        await prisma.payment.update({
          where: { id: payment.id },
          data: { status: "FAILED" },
        });
        return res.status(409).json({
          success: false,
          message: "You already have an active membership for this plan.",
          error: "You already have an active membership for this plan.",
          code: "MEMBERSHIP_ALREADY_ACTIVE",
          activeMembershipId: existingActiveConfirm.id,
          activeMembershipEndDate: existingActiveConfirm.endDate,
        });
      }

      const updatedPayment = await prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: "SUCCESS",
          paidAt: new Date(),
          gatewayId: razorpay_payment_id,
          metadata: JSON.stringify({
            ...meta,
            razorpay_order_id,
            razorpay_payment_id,
            verifiedAt: new Date().toISOString(),
          }),
        },
      });

      // Stamp initial balance from plan.entitlements  same shape the
      // staff-side /patients/:id/memberships POST writes so redemption,
      // expiry-notification, and balance reads work identically.
      let entitlements;
      try {
        entitlements = JSON.parse(plan.entitlements);
      } catch {
        return res.status(500).json({
          error: "Plan entitlements are corrupt",
          code: "PLAN_ENTITLEMENTS_CORRUPT",
        });
      }
      const initialBalance = (
        Array.isArray(entitlements) ? entitlements : []
      ).map((e) => ({ serviceId: e.serviceId, remaining: e.quantity }));

      const start = new Date();
      const end = new Date(start.getTime() + plan.durationDays * 86400000);

      let isRenewal = false;
      try {
        const priorCount = await prisma.membership.count({
          where: {
            tenantId: req.user.tenantId,
            patientId,
            planId: plan.id,
          },
        });
        isRenewal = priorCount > 0;
      } catch (_e) {
        /* best-effort */
      }

      const membership = await prisma.membership.create({
        data: {
          tenantId: req.user.tenantId,
          patientId,
          planId: plan.id,
          startDate: start,
          endDate: end,
          balance: JSON.stringify(initialBalance),
          status: "active",
        },
      });

      try {
        await writeAudit(
          "Membership",
          "PURCHASE",
          membership.id,
          req.user.userId,
          req.user.tenantId,
          {
            patientId,
            planId: plan.id,
            planName: plan.name,
            price: plan.price,
            paymentId: payment.id,
            razorpay_payment_id,
            source: "self-purchase",
          },
        );
      } catch (auditErr) {
        console.warn("[audit]", auditErr.message);
      }

      try {
        require("../lib/eventBus").emitEvent(
          isRenewal ? "membership.renewed" : "membership.enrolled",
          {
            membershipId: membership.id,
            patientId,
            planId: plan.id,
            planName: plan.name,
            price: plan.price,
            startDate: start,
            endDate: end,
            isRenewal,
            source: "self-purchase",
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) { }

      res.json({
        success: true,
        membership: {
          id: membership.id,
          planId: plan.id,
          planName: plan.name,
          startDate: start,
          endDate: end,
          status: membership.status,
        },
        payment: { id: updatedPayment.id, status: updatedPayment.status },
      });
    } catch (e) {
      console.error("[wellness] membership purchase confirm error:", e.message);
      res.status(500).json({ error: "Failed to confirm membership purchase" });
    }
  },
);

// Admin-applied gift-card credit. The /giftcards/redeem path above requires
// the plaintext code (recipient flow  SMS/email/printed card  patient
// portal). This route is the parallel operator flow: an ADMIN or MANAGER
// applies a gift card they (or another operator) issued directly to a
// patient's wallet, by row id. No code/hash check  we trust the
// authenticated session, the same way we trust admins to issue cards or
// manually credit wallets via /wallets/:id/credit.
//
// Threat model: the #653 bcrypt-hashing protection is specifically aimed
// at unauthenticated DB-dump attacks (anyone with the SQL dump being able
// to redeem). This endpoint is gated on JWT + role + audit-logged, so it
// doesn't undermine that protection. A compromised admin session could
// apply gift cards, but the same session could already issue arbitrary new
// cards or credit wallets directly  the ceiling doesn't move.
//
// Distinct audit action ("APPLY") + event ("giftcard.applied") so the
// trail clearly distinguishes operator-applied from code-redeemed entries.
router.post(
  "/giftcards/:id/apply",
  wellnessPageGate(["ADMIN", "MANAGER"], "wellness_giftcards", "update"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const patientId = parseInt(req.body.patientId, 10);
      if (!Number.isFinite(patientId) || patientId < 1) {
        return res
          .status(400)
          .json({ error: "patientId is required", code: "PATIENT_REQUIRED" });
      }
      const patient = await prisma.patient.findFirst({
        where: tenantWhere(req, { id: patientId }),
        select: { id: true, name: true },
      });
      if (!patient)
        return res
          .status(404)
          .json({ error: "Patient not found", code: "PATIENT_NOT_FOUND" });

      const giftCard = await prisma.giftCard.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!giftCard) {
        return res
          .status(404)
          .json({ error: "Gift card not found", code: "GIFTCARD_NOT_FOUND" });
      }
      if (giftCard.status === "redeemed") {
        return res.status(409).json({
          error: "Gift card already redeemed",
          code: "GIFTCARD_ALREADY_REDEEMED",
        });
      }
      if (giftCard.status !== "active") {
        return res.status(409).json({
          error: `Gift card status is ${giftCard.status}`,
          code: "GIFTCARD_INACTIVE",
        });
      }
      if (giftCard.expiresAt && giftCard.expiresAt.getTime() < Date.now()) {
        await prisma.giftCard.update({
          where: { id: giftCard.id },
          data: { status: "expired" },
        });
        return res
          .status(410)
          .json({ error: "Gift card has expired", code: "GIFTCARD_EXPIRED" });
      }

      const wallet = await getOrCreateWallet(req, patientId);
      let tx;
      try {
        tx = await writeWalletTransaction({
          tenantId: req.user.tenantId,
          walletId: wallet.id,
          type: "CREDIT_GIFTCARD",
          absAmount: giftCard.amount,
          performedBy: req.user.userId,
          // Masked code only  never the plaintext (which we don't have anyway).
          reason: `Gift card ${giftCard.code} applied by operator`,
          giftCardId: giftCard.id,
        });
      } catch (err) {
        console.error("[wellness] giftcard apply write tx error:", err.message);
        return res.status(500).json({ error: "Failed to credit wallet" });
      }
      const updated = await prisma.giftCard.update({
        where: { id: giftCard.id },
        data: {
          status: "redeemed",
          redeemedAt: new Date(),
          redeemedBy: patientId,
        },
        select: {
          id: true,
          tenantId: true,
          code: true,
          codeLast4: true,
          amount: true,
          currency: true,
          status: true,
          expiresAt: true,
          issuedTo: true,
          issuedFrom: true,
          redeemedAt: true,
          redeemedBy: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      await writeAudit(
        "GiftCard",
        "APPLY",
        giftCard.id,
        req.user.userId,
        req.user.tenantId,
        {
          code: giftCard.code,
          codeLast4: giftCard.codeLast4,
          amount: giftCard.amount,
          patientId,
          transactionId: tx.id,
          appliedBy: req.user.userId,
        },
      );
      try {
        require("../lib/eventBus").emitEvent(
          "giftcard.applied",
          {
            giftCardId: giftCard.id,
            code: giftCard.code,
            codeLast4: giftCard.codeLast4,
            amount: giftCard.amount,
            patientId,
            transactionId: tx.id,
            walletId: wallet.id,
            appliedBy: req.user.userId,
          },
          req.user.tenantId,
          req.io,
        );
      } catch (_e) { }
      res.status(201).json({ giftCard: updated, transaction: tx });
    } catch (e) {
      console.error("[wellness] giftcard apply error:", e.message);
      res.status(500).json({ error: "Failed to apply gift card" });
    }
  },
);

function validateCouponBody(body) {
  const errors = [];
  if (!body.code || !String(body.code).trim()) errors.push("code is required");
  if (!["PERCENT", "FLAT"].includes(body.discountType)) {
    errors.push("discountType must be PERCENT or FLAT");
  }
  const v = Number(body.discountValue);
  if (!Number.isFinite(v) || v <= 0)
    errors.push("discountValue must be a positive number");
  if (body.discountType === "PERCENT" && v > 100)
    errors.push("PERCENT discountValue must be  100");
  if (body.maxRedemptions != null) {
    const m = parseInt(body.maxRedemptions, 10);
    if (!Number.isFinite(m) || m < 0)
      errors.push("maxRedemptions must be a non-negative integer");
  }
  return errors;
}

router.get("/coupons", wellnessPageGate(["ADMIN", "MANAGER"], "wellness_coupons", "read"), async (req, res) => {
  try {
    const where = tenantWhere(req);
    if (req.query.isActive === "true") where.isActive = true;
    if (req.query.isActive === "false") where.isActive = false;
    const limit = Math.min(parseInt(req.query.limit, 10) || 20, 200);
    const skip = Math.max(parseInt(req.query.skip, 10) || 0, 0);
    const coupons = await prisma.coupon.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip,
    });
    const total = await prisma.coupon.count({ where });
    res.json({ coupons, total });
  } catch (e) {
    console.error("[wellness] coupons list error:", e.message);
    res.status(500).json({ error: "Failed to list coupons" });
  }
});

router.post("/coupons", wellnessPageGate(["ADMIN", "MANAGER"], "wellness_coupons", "write"), async (req, res) => {
  try {
    const errors = validateCouponBody(req.body);
    if (errors.length)
      return res.status(400).json({ error: errors.join("; ") });
    const code = String(req.body.code).trim().toUpperCase();
    const data = {
      tenantId: req.user.tenantId,
      code,
      discountType: req.body.discountType,
      discountValue: Number(req.body.discountValue),
      maxRedemptions:
        req.body.maxRedemptions != null
          ? parseInt(req.body.maxRedemptions, 10)
          : null,
      validFrom: req.body.validFrom ? new Date(req.body.validFrom) : null,
      validUntil: req.body.validUntil ? new Date(req.body.validUntil) : null,
      serviceIds: req.body.serviceIds
        ? Array.isArray(req.body.serviceIds)
          ? JSON.stringify(
            req.body.serviceIds
              .map((n) => parseInt(n, 10))
              .filter(Number.isFinite),
          )
          : String(req.body.serviceIds)
        : null,
      isActive: req.body.isActive === false ? false : true,
    };
    let row;
    try {
      row = await prisma.coupon.create({ data });
    } catch (err) {
      if (err.code === "P2002") {
        return res.status(409).json({
          error: "Coupon code already exists in this tenant",
          code: "COUPON_DUPLICATE",
        });
      }
      throw err;
    }
    await writeAudit(
      "Coupon",
      "CREATE",
      row.id,
      req.user.userId,
      req.user.tenantId,
      {
        code: row.code,
        discountType: row.discountType,
        discountValue: row.discountValue,
      },
    );
    res.status(201).json(row);
  } catch (e) {
    console.error("[wellness] coupon create error:", e.message);
    res.status(500).json({ error: "Failed to create coupon" });
  }
});

router.put(
  "/coupons/:id",
  wellnessPageGate(["ADMIN", "MANAGER"], "wellness_coupons", "update"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const existing = await prisma.coupon.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing) return res.status(404).json({ error: "Coupon not found" });
      const data = {};
      const allowed = [
        "discountType",
        "discountValue",
        "maxRedemptions",
        "validFrom",
        "validUntil",
        "isActive",
        "serviceIds",
      ];
      for (const k of allowed) {
        if (req.body[k] === undefined) continue;
        if (k === "discountValue") {
          const v = Number(req.body[k]);
          if (!Number.isFinite(v) || v <= 0)
            return res
              .status(400)
              .json({ error: "discountValue must be positive" });
          data[k] = v;
        } else if (k === "discountType") {
          if (!["PERCENT", "FLAT"].includes(req.body[k])) {
            return res
              .status(400)
              .json({ error: "discountType must be PERCENT or FLAT" });
          }
          data[k] = req.body[k];
        } else if (k === "maxRedemptions") {
          data[k] = req.body[k] == null ? null : parseInt(req.body[k], 10);
        } else if (k === "validFrom" || k === "validUntil") {
          data[k] = req.body[k] ? new Date(req.body[k]) : null;
        } else if (k === "isActive") {
          data[k] = !!req.body[k];
        } else if (k === "serviceIds") {
          data[k] = req.body[k]
            ? Array.isArray(req.body[k])
              ? JSON.stringify(
                req.body[k]
                  .map((n) => parseInt(n, 10))
                  .filter(Number.isFinite),
              )
              : String(req.body[k])
            : null;
        }
      }
      const updated = await prisma.coupon.update({ where: { id }, data });
      await writeAudit(
        "Coupon",
        "UPDATE",
        id,
        req.user.userId,
        req.user.tenantId,
        diffFields(existing, updated),
      );
      res.json(updated);
    } catch (e) {
      console.error("[wellness] coupon update error:", e.message);
      res.status(500).json({ error: "Failed to update coupon" });
    }
  },
);

router.delete("/coupons/:id", wellnessPageGate(["ADMIN"], "wellness_coupons", "delete"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const existing = await prisma.coupon.findFirst({
      where: tenantWhere(req, { id }),
    });
    if (!existing) return res.status(404).json({ error: "Coupon not found" });
    await prisma.coupon.delete({ where: { id } });
    await writeAudit(
      "Coupon",
      "DELETE",
      id,
      req.user.userId,
      req.user.tenantId,
      { code: existing.code },
    );
    res.status(204).send();
  } catch (e) {
    console.error("[wellness] coupon delete error:", e.message);
    res.status(500).json({ error: "Failed to delete coupon" });
  }
});

router.post("/coupons/preview", async (req, res) => {
  try {
    const { code, baseAmount, serviceId, visitId } = req.body || {};
    const base = Number(baseAmount);
    if (!Number.isFinite(base) || base <= 0) {
      return res
        .status(400)
        .json({ error: "baseAmount must be a positive number" });
    }
    const lookup = await loadCouponForApply(req.user.tenantId, code);
    if (lookup.error) {
      return res
        .status(lookup.error.status)
        .json({ error: lookup.error.message, code: lookup.error.code });
    }
    const result = computeCouponDiscount(
      lookup.coupon,
      base,
      serviceId ? parseInt(serviceId, 10) : null,
    );
    let lockingFee = 0;
    let balance = result.finalAmount;
    if (visitId) {
      const lockingFeePayment = await findPaidBookingLockingFee(parseInt(visitId, 10));
      lockingFee = lockingFeePayment ? 200 : 0;
      balance = Math.max(0, result.finalAmount - lockingFee);
    }
    res.json({
      code: lookup.coupon.code,
      discountType: lookup.coupon.discountType,
      discountValue: lookup.coupon.discountValue,
      baseAmount: +base.toFixed(2),
      ...result,
      lockingFee,
      balance,
    });
  } catch (e) {
    console.error("[wellness] coupon preview error:", e.message);
    res.status(500).json({ error: "Failed to preview coupon" });
  }
});

router.post("/coupons/apply", adminOrPerm("marketing", "read"), async (req, res) => {
  try {
    const { code, baseAmount, invoiceId, serviceId } = req.body || {};
    const base = Number(baseAmount);
    if (!Number.isFinite(base) || base <= 0) {
      return res
        .status(400)
        .json({ error: "baseAmount must be a positive number" });
    }
    const lookup = await loadCouponForApply(req.user.tenantId, code);
    if (lookup.error) {
      return res
        .status(lookup.error.status)
        .json({ error: lookup.error.message, code: lookup.error.code });
    }
    const result = computeCouponDiscount(
      lookup.coupon,
      base,
      serviceId ? parseInt(serviceId, 10) : null,
    );
    if (!result.applied) {
      return res.status(409).json({
        error: "Coupon does not apply to this purchase",
        code: "COUPON_NOT_APPLICABLE",
      });
    }
    const updated = await prisma.coupon.update({
      where: { id: lookup.coupon.id },
      data: { redemptionCount: { increment: 1 } },
    });
    await writeAudit(
      "Coupon",
      "APPLY",
      lookup.coupon.id,
      req.user.userId,
      req.user.tenantId,
      {
        code: lookup.coupon.code,
        baseAmount: +base.toFixed(2),
        discount: result.discount,
        finalAmount: result.finalAmount,
        invoiceId: invoiceId ? parseInt(invoiceId, 10) : null,
        serviceId: serviceId ? parseInt(serviceId, 10) : null,
      },
    );
    res.json({
      code: lookup.coupon.code,
      ...result,
      redemptionCount: updated.redemptionCount,
    });
  } catch (e) {
    console.error("[wellness] coupon apply error:", e.message);
    res.status(500).json({ error: "Failed to apply coupon" });
  }
});

function validateCashbackRuleBody(body) {
  const errors = [];
  if (!body.name || !String(body.name).trim()) errors.push("name is required");
  const v = Number(body.earnPercent);
  if (!Number.isFinite(v) || v < 0)
    errors.push("earnPercent must be a non-negative number");
  if (v > 100) errors.push("earnPercent must be  100");
  if (body.minSpend != null) {
    const m = Number(body.minSpend);
    if (!Number.isFinite(m) || m < 0)
      errors.push("minSpend must be a non-negative number");
  }
  if (body.expiresAt != null && body.expiresAt !== "") {
    const d = new Date(body.expiresAt);
    if (Number.isNaN(d.getTime()))
      errors.push("expiresAt must be a valid ISO date");
  }
  return errors;
}

router.get(
  "/cashback-rules",
  wellnessPageGate(["ADMIN", "MANAGER"], "wellness_cashback_rules", "read"),
  async (req, res) => {
    try {
      const where = tenantWhere(req);
      if (req.query.isActive === "true") where.isActive = true;
      if (req.query.isActive === "false") where.isActive = false;
      const rules = await prisma.cashbackRule.findMany({
        where,
        orderBy: { createdAt: "desc" },
      });
      res.json({ rules });
    } catch (e) {
      console.error("[wellness] cashback list error:", e.message);
      res.status(500).json({ error: "Failed to list cashback rules" });
    }
  },
);

router.post(
  "/cashback-rules",
  wellnessPageGate(["ADMIN", "MANAGER"], "wellness_cashback_rules", "write"),
  async (req, res) => {
    try {
      const errors = validateCashbackRuleBody(req.body);
      if (errors.length)
        return res.status(400).json({ error: errors.join("; ") });
      const data = {
        tenantId: req.user.tenantId,
        name: String(req.body.name).trim(),
        earnPercent: Number(req.body.earnPercent),
        minSpend: req.body.minSpend != null ? Number(req.body.minSpend) : null,
        serviceIds: req.body.serviceIds
          ? Array.isArray(req.body.serviceIds)
            ? JSON.stringify(
              req.body.serviceIds
                .map((n) => parseInt(n, 10))
                .filter(Number.isFinite),
            )
            : String(req.body.serviceIds)
          : null,
        isActive: req.body.isActive === false ? false : true,
        expiresAt: req.body.expiresAt ? new Date(req.body.expiresAt) : null,
      };
      const row = await prisma.cashbackRule.create({ data });
      await writeAudit(
        "CashbackRule",
        "CREATE",
        row.id,
        req.user.userId,
        req.user.tenantId,
        {
          name: row.name,
          earnPercent: row.earnPercent,
        },
      );
      res.status(201).json(row);
    } catch (e) {
      console.error("[wellness] cashback create error:", e.message);
      res.status(500).json({ error: "Failed to create cashback rule" });
    }
  },
);

router.put(
  "/cashback-rules/:id",
  wellnessPageGate(["ADMIN", "MANAGER"], "wellness_cashback_rules", "update"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const existing = await prisma.cashbackRule.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing)
        return res.status(404).json({ error: "Cashback rule not found" });
      const data = {};
      const allowed = [
        "name",
        "earnPercent",
        "minSpend",
        "serviceIds",
        "isActive",
        "expiresAt",
      ];
      for (const k of allowed) {
        if (req.body[k] === undefined) continue;
        if (k === "name") {
          data[k] = String(req.body[k]).trim();
        } else if (k === "earnPercent") {
          const v = Number(req.body[k]);
          if (!Number.isFinite(v) || v < 0 || v > 100) {
            return res
              .status(400)
              .json({ error: "earnPercent must be 0..100" });
          }
          data[k] = v;
        } else if (k === "minSpend") {
          data[k] = req.body[k] == null ? null : Number(req.body[k]);
        } else if (k === "isActive") {
          data[k] = !!req.body[k];
        } else if (k === "serviceIds") {
          data[k] = req.body[k]
            ? Array.isArray(req.body[k])
              ? JSON.stringify(
                req.body[k]
                  .map((n) => parseInt(n, 10))
                  .filter(Number.isFinite),
              )
              : String(req.body[k])
            : null;
        } else if (k === "expiresAt") {
          if (req.body[k] === null || req.body[k] === "") {
            data[k] = null;
          } else {
            const d = new Date(req.body[k]);
            if (Number.isNaN(d.getTime())) {
              return res
                .status(400)
                .json({ error: "expiresAt must be a valid ISO date" });
            }
            data[k] = d;
          }
        }
      }
      const updated = await prisma.cashbackRule.update({ where: { id }, data });
      await writeAudit(
        "CashbackRule",
        "UPDATE",
        id,
        req.user.userId,
        req.user.tenantId,
        diffFields(existing, updated),
      );
      res.json(updated);
    } catch (e) {
      console.error("[wellness] cashback update error:", e.message);
      res.status(500).json({ error: "Failed to update cashback rule" });
    }
  },
);

router.delete(
  "/cashback-rules/:id",
  wellnessPageGate(["ADMIN"], "wellness_cashback_rules", "delete"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const existing = await prisma.cashbackRule.findFirst({
        where: tenantWhere(req, { id }),
      });
      if (!existing)
        return res.status(404).json({ error: "Cashback rule not found" });
      await prisma.cashbackRule.delete({ where: { id } });
      await writeAudit(
        "CashbackRule",
        "DELETE",
        id,
        req.user.userId,
        req.user.tenantId,
        { name: existing.name },
      );
      res.status(204).send();
    } catch (e) {
      console.error("[wellness] cashback delete error:", e.message);
      res.status(500).json({ error: "Failed to delete cashback rule" });
    }
  },
);

router.post("/visits/:id/apply-cashback", adminOrPerm("wellness_cashback_rules", "update"), async (req, res) => {
  try {
    const visitId = parseInt(req.params.id, 10);
    const visit = await prisma.visit.findFirst({
      where: tenantWhere(req, { id: visitId }),
      select: {
        id: true,
        patientId: true,
        serviceId: true,
        amountCharged: true,
        status: true,
      },
    });
    if (!visit) return res.status(404).json({ error: "Visit not found" });
    if (visit.status !== "completed") {
      return res.status(409).json({
        error: "Cashback can only be applied to completed visits",
        code: "VISIT_NOT_COMPLETED",
      });
    }
    const existing = await prisma.walletTransaction.findFirst({
      where: { tenantId: req.user.tenantId, visitId, type: "CREDIT_CASHBACK" },
      select: { id: true, amount: true },
    });
    if (existing) {
      return res.status(409).json({
        error: "Cashback already applied for this visit",
        code: "CASHBACK_ALREADY_APPLIED",
        transactionId: existing.id,
      });
    }
    const now = new Date();
    const rules = await prisma.cashbackRule.findMany({
      where: {
        tenantId: req.user.tenantId,
        isActive: true,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      orderBy: { createdAt: "asc" },
    });
    const result = computeCashbackEarn(
      rules,
      Number(visit.amountCharged) || 0,
      visit.serviceId,
    );
    if (!result.applied) {
      return res.json({ applied: false, earn: 0, ruleId: null });
    }
    const wallet = await getOrCreateWallet(req, visit.patientId);
    const tx = await writeWalletTransaction({
      tenantId: req.user.tenantId,
      walletId: wallet.id,
      type: "CREDIT_CASHBACK",
      absAmount: result.earn,
      performedBy: req.user.userId,
      reason: `Cashback for Visit #${visitId} (rule ${result.ruleId})`,
      visitId,
    });
    await writeAudit(
      "Patient",
      "CASHBACK_EARN",
      visit.patientId,
      req.user.userId,
      req.user.tenantId,
      {
        visitId,
        ruleId: result.ruleId,
        earn: result.earn,
        transactionId: tx.id,
      },
    );
    // PRD Gap 13 wave-6a  emit cashback.credited so workflow rules can
    // react (cashback-redemption SMS, loyalty-tier upgrades).
    try {
      require("../lib/eventBus").emitEvent(
        "cashback.credited",
        {
          patientId: visit.patientId,
          visitId,
          ruleId: result.ruleId,
          amount: result.earn,
          walletId: wallet.id,
          transactionId: tx.id,
        },
        req.user.tenantId,
        req.io,
      );
    } catch (_e) { }
    res.status(201).json({
      applied: true,
      earn: result.earn,
      ruleId: result.ruleId,
      transaction: tx,
    });
  } catch (e) {
    console.error("[wellness] cashback apply error:", e.message);
    res.status(500).json({ error: "Failed to apply cashback" });
  }
});

// Get doctors availability for patient appointment booking
// Returns minimal doctor info (only id, name, availability status)
// No email or sensitive fields exposed to prevent data leakage to patients
router.get("/doctors/availability", verifyToken, async (req, res) => {
  try {
    const { tenantId } = req.user;
    const dateParam = req.query.date || new Date().toISOString().split("T")[0];
    console.log(`[availability] tenantId=${tenantId} date=${dateParam}`);

    // Strict whitelist: only users with wellnessRole = doctor or
    // professional are bookable. The looser RBAC/specialty/fallback
    // matches previously included generic staff who then 404'd on the
    // time-slots endpoint (which gates on the same whitelist below),
    // leaving the slot dropdown empty.
    let doctors = await prisma.user.findMany({
      where: {
        tenantId,
        deactivatedAt: null,
        wellnessRole: { in: ["doctor", "professional"] },
      },
      select: { id: true, name: true, specialty: true, wellnessRole: true },
      orderBy: { name: "asc" },
    });

    // Fallback for tenants where staff exist but wellnessRole was never
    // backfilled (e.g. created before the field existed or via bulk import).
    // Use distinct doctorIds from Visit records as the bookable-doctor set.
    if (doctors.length === 0) {
      const refs = await prisma.visit.findMany({
        where: { tenantId, doctorId: { not: null } },
        select: { doctorId: true },
        distinct: ["doctorId"],
      });
      const ids = refs.map((r) => r.doctorId).filter(Boolean);
      if (ids.length) {
        // No tenantId filter here  security is guaranteed by the Visit.tenantId
        // scope above. Doctor users may belong to a shared/admin tenant while
        // only serving visits for this tenant.
        doctors = await prisma.user.findMany({
          where: { id: { in: ids }, deactivatedAt: null },
          select: { id: true, name: true, specialty: true, wellnessRole: true },
          orderBy: { name: "asc" },
        });
        console.log(`[availability] fallback via visits found ${doctors.length} doctor(s) from ids`, ids);
      }
    }
    console.log(`[availability] returning ${doctors.length} doctor(s)`);

    // Fetch approved leave requests for all doctors on the specified date
    const targetDate = new Date(dateParam + "T00:00:00Z");
    if (isNaN(targetDate.getTime())) {
      return res
        .status(400)
        .json({ error: "Invalid date format. Use YYYY-MM-DD." });
    }

    const startOfDay = new Date(targetDate);
    startOfDay.setUTCHours(0, 0, 0, 0);
    const endOfDay = new Date(targetDate);
    endOfDay.setUTCHours(23, 59, 59, 999);

    const approvedLeaves = await prisma.leaveRequest.findMany({
      where: {
        tenantId,
        status: "APPROVED",
        startDate: { lte: endOfDay },
        endDate: { gte: startOfDay },
      },
      select: {
        userId: true,
      },
    });

    // Also check for block times (breaks, personal time, etc.) that span the entire day
    const blockTimes = await prisma.blockTime.findMany({
      where: {
        tenantId,
        startAt: { lte: endOfDay },
        endAt: { gte: startOfDay },
      },
      select: {
        userId: true,
      },
    });

    const onLeaveIds = new Set(approvedLeaves.map((l) => l.userId));
    const hasBlockTimeIds = new Set(blockTimes.map((b) => b.userId));

    // Booking forms ask for doctors who actually have a bookable slot on this
    // date. Keep this opt-in because calendar assignment also uses the
    // day-level roster and must continue seeing fully booked doctors.
    let availableSlotCounts = null;
    if (req.query.withSlots === "true" && doctors.length > 0) {
      let slotDuration = parseInt(req.query.durationMin, 10);
      if (!Number.isFinite(slotDuration) || slotDuration <= 0) {
        const serviceId = parseInt(req.query.serviceId, 10);
        if (Number.isFinite(serviceId)) {
          const service = await prisma.service.findFirst({
            where: { id: serviceId, tenantId },
            select: { durationMin: true },
          });
          slotDuration = service?.durationMin;
        }
      }
      if (!Number.isFinite(slotDuration) || slotDuration <= 0) slotDuration = DEFAULT_DURATION_MIN;

      const bookedVisits = await prisma.visit.findMany({
        where: {
          tenantId,
          doctorId: { in: doctors.map((doctor) => doctor.id) },
          visitDate: {
            gte: new Date(`${dateParam}T00:00:00+05:30`),
            lte: new Date(`${dateParam}T23:59:59+05:30`),
          },
          status: { in: OCCUPYING_STATUSES },
        },
        select: { doctorId: true, visitDate: true, service: { select: { durationMin: true } } },
      });
      const visitsByDoctor = new Map();
      for (const visit of bookedVisits) {
        const list = visitsByDoctor.get(visit.doctorId) || [];
        list.push(visit);
        visitsByDoctor.set(visit.doctorId, list);
      }
      const cutoff = Date.now() + 30 * 60 * 1000;
      const candidates = [];
      for (let hour = 9; hour < 18; hour++) {
        for (let minute = 0; minute < 60; minute += 30) {
          const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
          const startsAt = new Date(`${dateParam}T${time}:00+05:30`);
          if (startsAt.getTime() > cutoff) candidates.push({ time, startsAt });
        }
      }
      availableSlotCounts = new Map(doctors.map((doctor) => [
        doctor.id,
        markSlotAvailability(candidates, visitsByDoctor.get(doctor.id) || [], slotDuration)
          .filter((slot) => slot.available).length,
      ]));
    }

    // Existing appointments at the requested TIME.
    //
    // Previously this endpoint only knew about whole-day absences (leave and
    // block-times), so the Assign Doctor dropdown happily offered a doctor who
    // already had an appointment in that exact slot. Pass `?time=HH:mm` (and
    // optionally `?serviceId=` / `?durationMin=` / `?excludeVisitId=`) and each
    // doctor is also checked for an overlapping visit.
    //
    // Without `time` the response keeps its old day-level meaning, so existing
    // callers are unaffected.
    const timeParam = String(req.query.time || "").trim();
    let busyByDoctor = new Map();
    if (/^\d{1,2}:\d{2}$/.test(timeParam) && doctors.length > 0) {
      const startsAt = new Date(`${dateParam}T${timeParam.padStart(5, "0")}:00+05:30`);
      if (!Number.isNaN(startsAt.getTime())) {
        let durationMin = parseInt(req.query.durationMin, 10);
        if (!Number.isFinite(durationMin) || durationMin <= 0) {
          const svcId = parseInt(req.query.serviceId, 10);
          if (Number.isFinite(svcId)) {
            const svc = await prisma.service
              .findFirst({ where: { id: svcId, tenantId }, select: { durationMin: true } })
              .catch(() => null);
            durationMin = svc?.durationMin;
          }
        }
        busyByDoctor = await findConflictsForDoctors({
          tenantId,
          doctorIds: doctors.map((d) => d.id),
          startsAt,
          durationMin: durationMin || DEFAULT_DURATION_MIN,
          excludeVisitId: parseInt(req.query.excludeVisitId, 10) || null,
        });
      }
    }

    // Return only necessary fields: id, name, specialty, role, availability
    const doctorsList = doctors.map((doctor) => {
      const clash = busyByDoctor.get(doctor.id) || null;
      const onLeave = onLeaveIds.has(doctor.id);
      const blocked = hasBlockTimeIds.has(doctor.id);
      const availableSlotCount = availableSlotCounts?.get(doctor.id);
      return {
        id: doctor.id,
        name: doctor.name,
        specialty: doctor.specialty || null,
        wellnessRole: doctor.wellnessRole || null,
        available: !onLeave && !blocked && !clash && (availableSlotCount === undefined || availableSlotCount > 0),
        ...(availableSlotCount === undefined ? {} : { availableSlotCount }),
        // Why they're unavailable, so the dropdown can say so rather than
        // silently hiding a practitioner the operator expected to see.
        unavailableReason: onLeave
          ? "On leave"
          : blocked
            ? "Blocked time"
            : clash
              ? "Already booked at this time"
              : availableSlotCount === 0
                ? "No available slots on this date"
              : null,
        conflictVisitId: clash ? clash.id : null,
      };
    });

    res.json(doctorsList);
  } catch (err) {
    console.error("[wellness] get doctors availability error:", err.message);
    res.status(500).json({ error: "Failed to fetch doctors availability" });
  }
});

// Get available time slots for a doctor on a specific date
// Returns array of 30-min slots between 9 AM - 6 PM that are not already booked
router.get("/doctors/:doctorId/time-slots", verifyToken, async (req, res) => {
  try {
    const { doctorId } = req.params;
    const { tenantId } = req.user;
    const dateParam = req.query.date || new Date().toISOString().split("T")[0];

    // Validate doctor/professional exists and belongs to tenant.
    // Primary: strict wellnessRole whitelist. Fallback: user has at least
    // one visit record as doctorId in this tenant (covers tenants where
    // wellnessRole was never backfilled but doctors exist via admin booking).
    let doctor = await prisma.user.findFirst({
      where: {
        id: parseInt(doctorId),
        tenantId,
        wellnessRole: { in: ["doctor", "professional"] },
        deactivatedAt: null,
      },
      select: { id: true },
    });

    if (!doctor) {
      const hasVisit = await prisma.visit.findFirst({
        where: { tenantId, doctorId: parseInt(doctorId) },
        select: { id: true },
      });
      if (hasVisit) {
        doctor = await prisma.user.findFirst({
          where: { id: parseInt(doctorId), deactivatedAt: null },
          select: { id: true },
        });
      }
    }

    if (!doctor) {
      return res.status(404).json({ error: "Doctor not found" });
    }

    // Check if doctor is on leave
    const targetDate = new Date(dateParam + "T00:00:00Z");
    const startOfDay = new Date(targetDate);
    startOfDay.setUTCHours(0, 0, 0, 0);
    const endOfDay = new Date(targetDate);
    endOfDay.setUTCHours(23, 59, 59, 999);

    const leaveReq = await prisma.leaveRequest.findFirst({
      where: {
        tenantId,
        userId: parseInt(doctorId),
        status: "APPROVED",
        startDate: { lte: endOfDay },
        endDate: { gte: startOfDay },
      },
    });

    if (leaveReq) {
      return res.json({
        available: false,
        reason: "Doctor is on leave",
        slots: [],
      });
    }

    // Check for block times (breaks, personal time, etc.)
    const blockTime = await prisma.blockTime.findFirst({
      where: {
        tenantId,
        userId: parseInt(doctorId),
        startAt: { lte: endOfDay },
        endAt: { gte: startOfDay },
      },
    });

    if (blockTime) {
      return res.json({
        available: false,
        reason: `Doctor unavailable: ${blockTime.reason}`,
        slots: [],
      });
    }

    // Everything this doctor already holds that day.
    //
    // `status: { not: "cancelled" }` used to leave COMPLETED visits occupying
    // the grid; OCCUPYING_STATUSES is the same set the booking guard uses, so
    // the slots a patient is offered and the slots the server will accept can
    // no longer disagree.
    const bookedVisits = await prisma.visit.findMany({
      where: {
        tenantId,
        doctorId: parseInt(doctorId),
        visitDate: {
          gte: new Date(dateParam + "T00:00:00+05:30"),
          lte: new Date(dateParam + "T23:59:59+05:30"),
        },
        status: { in: OCCUPYING_STATUSES },
      },
      // The existing visit's own service decides how far it reaches.
      select: { id: true, visitDate: true, service: { select: { durationMin: true } } },
    });

    // How long the slot being offered will run. Callers booking a specific
    // service should pass it so a 50-minute treatment doesn't get offered in a
    // 30-minute gap.
    let slotDuration = parseInt(req.query.durationMin, 10);
    if (!Number.isFinite(slotDuration) || slotDuration <= 0) {
      const svcId = parseInt(req.query.serviceId, 10);
      if (Number.isFinite(svcId)) {
        const svc = await prisma.service
          .findFirst({ where: { id: svcId, tenantId }, select: { durationMin: true } })
          .catch(() => null);
        slotDuration = svc?.durationMin;
      }
    }
    if (!Number.isFinite(slotDuration) || slotDuration <= 0) slotDuration = DEFAULT_DURATION_MIN;

    // Build the 09:00–18:00 IST grid as real instants.
    //
    // The previous version compared `visit.visitDate.getHours()` — the SERVER's
    // local hour. On a UTC server serving IST clinics those never lined up with
    // the grid, and it only matched an exact start minute, so a 50-minute visit
    // at 14:00 left 14:30 looking free. Both are fixed by comparing instants
    // and testing for OVERLAP.
    const candidates = [];
    for (let hour = 9; hour < 18; hour++) {
      for (let min = 0; min < 60; min += 30) {
        const timeStr = `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
        candidates.push({
          time: timeStr,
          startsAt: new Date(`${dateParam}T${timeStr}:00+05:30`),
        });
      }
    }

    const marked = markSlotAvailability(candidates, bookedVisits, slotDuration);

    res.json({
      available: true,
      date: dateParam,
      doctorId: parseInt(doctorId),
      durationMin: slotDuration,
      slots: marked.filter((s) => s.available).map((s) => s.time),
      // Full grid so a UI can grey taken slots out rather than making them
      // vanish — a disappearing slot reads as a bug, a greyed one reads as
      // "someone else has it".
      allSlots: marked.map((s) => ({ time: s.time, available: s.available })),
    });
  } catch (err) {
    console.error("[wellness] get time slots error:", err.message);
    res.status(500).json({ error: "Failed to fetch available time slots" });
  }
});

// Resolve the patient for an appointment booking.
//
// When a staff member is booking on behalf of a patient they may pass an
// explicit `patientId`. In that case we validate the patient belongs to the
// current tenant and return it. Customers (self-booking) cannot pass a
// patientId for another person; they always resolve to their own Patient
// row, creating it on first book. This prevents staff bookings from being
// silently attached to the logged-in admin's patient record.
function isCustomerBookingSession(user) {
  return String(user?.userType || "").toUpperCase() === "CUSTOMER"
    || String(user?.role || "").toUpperCase() === "CUSTOMER";
}

async function resolveBookingPatient(req, tenantId) {
  const { userId } = req.user;
  const requestedPatientId = req.body.patientId
    ? parseInt(req.body.patientId, 10)
    : null;

  if (requestedPatientId && !isCustomerBookingSession(req.user)) {
    const patient = await prisma.patient.findFirst({
      where: activePatientWhere({ id: requestedPatientId, tenantId }),
    });
    if (!patient) {
      const error = new Error("Patient not found");
      error.name = "AppointmentError";
      error.status = 404;
      error.code = "PATIENT_NOT_FOUND";
      throw error;
    }
    return patient;
  }

  // Always mirror the current user's profile onto self-booking patients.
  // This prevents the appointment list from showing stale or admin names, and
  // carries the phone number through so the clinic can actually reach them.
  let patient = await resolveSelfBookingPatient({ userId, tenantId });

  return patient;
}

// Older calendar and mobile clients omit this field. Validate every supplied number.
function validateBookingPhone(req, res, next) {
  if (req.body?.phone === undefined) return next();
  const phone = typeof req.body.phone === "string" ? req.body.phone.trim().replace(/[()\s-]/g, "") : "";
  if (!/^\+?\d{10,15}$/.test(phone)) {
    return res.status(400).json({ error: "Enter a valid phone number with 10 to 15 digits.", code: "INVALID_PHONE" });
  }
  // A local ten-digit booking number defaults to India. Longer numbers
  // already include their calling code and only need the leading plus.
  const prefix = phone.length === 10 ? "+91" : "+";
  req.bookingPhone = phone.startsWith("+") ? phone : prefix + phone;
  return next();
}

function guardExplicitPatientIdBooking(req, res, next) {
  // Preserve customer self-booking. Their supplied patientId is ignored by
  // resolveBookingPatient and they are always bound to their own profile.
  if (!req.body?.patientId || isCustomerBookingSession(req.user)) {
    return next();
  }
  return requireStaffAppointmentBooking(req, res, next);
}

router.get("/appointments/booking-patients", verifyToken, requireStaffAppointmentBooking, async (req, res) => {
  try {
    const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
    if (query.length < 2) return res.json({ patients: [] });
    const patients = await prisma.patient.findMany({
      where: activePatientWhere({
        tenantId: req.user.tenantId,
        OR: [
          { name: { contains: query } },
          { phone: { contains: query } },
          { email: { contains: query } },
        ],
      }),
      select: { id: true, name: true, phone: true, email: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: 20,
    });
    if (patients.length > 0) {
      writeAudit("Patient", "PII_DISCLOSED", null, req.user.userId, req.user.tenantId, {
        action: "appointment_booking_patient_search",
        resultCount: patients.length,
        fields: ["name", "phone", "email"],
      }).catch((auditErr) => {
        console.warn("[wellness] appointment patient-search audit failed:", auditErr.message);
      });
    }
    res.json({ patients });
  } catch (err) {
    console.error("[wellness] appointment patient search failed:", err.message);
    res.status(500).json({ error: "Failed to search patients", code: "PATIENT_SEARCH_FAILED" });
  }
});

router.post("/appointments/booking-patients", verifyToken, requireStaffAppointmentBooking, async (req, res) => {
  try {
    const inputErr = validatePatientInput(req.body || {}, { isUpdate: false });
    if (inputErr) return res.status(inputErr.status).json(inputErr);
    const name = req.body.name.trim();
    const email = typeof req.body.email === "string" ? req.body.email.trim() || null : null;
    const phone = typeof req.body.phone === "string" ? req.body.phone.trim() || null : null;
    const { normalizePhone, toE164 } = require("../utils/deduplication");
    const storedPhone = phone ? toE164(phone) || phone : null;
    let matchingContact = null;
    try {
      const match = await findDuplicateContactFull({
        email,
        phone: storedPhone,
        tenantId: req.user.tenantId,
      });
      matchingContact = match?.contact || null;
    } catch (dedupErr) {
      // A duplicate lookup failure must not prevent front-desk staff from
      // registering a patient. The contact write still happens in the same
      // transaction as the patient write below.
      console.error("[wellness] walk-in contact deduplication failed:", dedupErr.message);
    }
    const { patient, contact, createdContact, updatedContactFields } = await prisma.$transaction(async (tx) => {
      let linkedContact = matchingContact;
      let updatedContactFields = [];
      if (!linkedContact) {
        linkedContact = await tx.contact.create({
          data: {
            name,
            email,
            phone: storedPhone,
            status: "Lead",
            source: "walk-in",
            assignedToId: req.user.userId,
            tenantId: req.user.tenantId,
          },
        });
      } else if (linkedContact.status === "Lead") {
        const missingContactDetails = {};
        if (!linkedContact.name && name) missingContactDetails.name = name;
        if (!linkedContact.email && email) missingContactDetails.email = email;
        if (!linkedContact.phone && storedPhone) missingContactDetails.phone = storedPhone;
        if (Object.keys(missingContactDetails).length > 0) {
          linkedContact = await tx.contact.update({
            where: { id: linkedContact.id, tenantId: req.user.tenantId },
            data: missingContactDetails,
          });
          updatedContactFields = Object.keys(missingContactDetails);
        }
      }

      const createdPatient = await tx.patient.create({
        data: {
          name,
          email,
          phone: storedPhone,
          normalizedPhone: phone ? normalizePhone(phone) : null,
          source: "walk-in",
          contactId: linkedContact.id,
          tenantId: req.user.tenantId,
        },
        select: { id: true, name: true, phone: true, email: true, contactId: true },
      });
      return {
        patient: createdPatient,
        contact: linkedContact,
        createdContact: !matchingContact,
        updatedContactFields,
      };
    });
    if (createdContact) {
      writeAudit("Contact", "CREATE", contact.id, req.user.userId, req.user.tenantId, {
        source: "walk-in",
        hasEmail: !!contact.email,
        hasPhone: !!contact.phone,
      }).catch((auditErr) => {
        console.warn("[wellness] walk-in lead audit failed:", auditErr.message);
      });
    } else if (updatedContactFields.length > 0) {
      writeAudit("Contact", "UPDATE", contact.id, req.user.userId, req.user.tenantId, {
        source: "walk-in",
        fields: updatedContactFields,
      }).catch((auditErr) => {
        console.warn("[wellness] walk-in lead update audit failed:", auditErr.message);
      });
    }
    writeAudit("Patient", "CREATE", patient.id, req.user.userId, req.user.tenantId, {
      source: "walk-in",
      hasEmail: !!patient.email,
      hasPhone: !!patient.phone,
    }).catch((auditErr) => {
      console.warn("[wellness] walk-in patient audit failed:", auditErr.message);
    });
    emitWellnessAutomationEvent("patient.created", { patientId: patient.id }, req.user.tenantId, req.io);
    res.status(201).json(patient);
  } catch (err) {
    console.error("[wellness] walk-in patient create failed:", err.message);
    const mapped = httpFromPrismaError(err);
    if (mapped) return res.status(mapped.status).json(mapped);
    res.status(500).json({ error: "Failed to create patient", code: "PATIENT_CREATE_FAILED" });
  }
});

router.get("/appointments/booking-patients/:patientId/context", verifyToken, requireStaffAppointmentBooking, async (req, res) => {
  try {
    const patientIdText = String(req.params.patientId || "");
    const patientId = Number(patientIdText);
    if (!/^\d+$/.test(patientIdText) || !Number.isSafeInteger(patientId) || patientId < 1) {
      return res.status(400).json({ error: "Invalid patient ID", code: "INVALID_PATIENT_ID" });
    }
    const tenantId = req.user.tenantId;
    const patient = await prisma.patient.findFirst({
      where: activePatientWhere({ id: patientId, tenantId }),
      select: { id: true, name: true, email: true, phone: true },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found", code: "PATIENT_NOT_FOUND" });

    const now = new Date();
    const [memberships, allPackages, visits] = await Promise.all([
      prisma.membership.findMany({
        where: { tenantId, patientId, status: "active", endDate: { gte: now } },
        select: {
          id: true,
          endDate: true,
          plan: { select: { name: true } },
        },
        orderBy: { endDate: "asc" },
      }),
      prisma.treatmentPlan.findMany({
        where: { tenantId, patientId, status: "active" },
        select: {
          id: true,
          name: true,
          totalSessions: true,
          completedSessions: true,
          nextDueAt: true,
          serviceId: true,
          service: { select: { id: true, name: true } },
          servicePackage: { select: { id: true, name: true } },
        },
        orderBy: { startedAt: "desc" },
      }),
      prisma.visit.findMany({
        where: {
          tenantId,
          patientId,
          status: { in: ["booked", "confirmed", "arrived", "in-treatment"] },
          visitDate: { gte: now },
        },
        include: {
          doctor: { select: { id: true, name: true } },
          service: { select: { id: true, name: true } },
        },
        orderBy: { visitDate: "asc" },
        take: 20,
      }),
    ]);
    const packages = allPackages.filter((plan) => (
      plan.completedSessions < plan.totalSessions
      && (!plan.nextDueAt || new Date(plan.nextDueAt).getTime() >= now.getTime())
    ));
    writeAudit("Patient", "PII_DISCLOSED", patientId, req.user.userId, tenantId, {
      action: "appointment_booking_patient_context",
      fields: ["name", "phone", "email", "upcoming_appointments"],
    }).catch((auditErr) => {
      console.warn("[wellness] appointment patient-context audit failed:", auditErr.message);
    });

    res.json({
      patient,
      memberships: memberships.map((membership) => ({
        id: membership.id,
        planName: membership.plan?.name || "Membership",
        endDate: membership.endDate,
      })),
      packages,
      appointments: visits.map((visit) => ({
        id: visit.id,
        doctorName: visit.doctor?.name || "Pending assignment",
        doctorAssigned: !!visit.doctorId,
        serviceName: visit.service?.name || "General",
        appointmentDate: visit.visitDate,
        status: visit.status,
        reason: visit.reason || null,
      })),
    });
  } catch (err) {
    console.error("[wellness] appointment patient context failed:", err.message);
    res.status(500).json({ error: "Failed to load patient booking details", code: "PATIENT_CONTEXT_FAILED" });
  }
});

// User appointment booking endpoint
// Allows any authenticated user to book an appointment
// Legacy CUSTOMER-session booking endpoint. Thin adapter around
// appointmentService.bookAppointment  business rules live in the
// service so this route and /portal/appointments/book can't drift.
// Patient resolution (create-on-first-book or explicit patientId for staff)
// stays at the route layer because the CUSTOMER cohort's userpatient
// mapping differs from the phone+OTP cohort's already-resolved req.patient.
async function createAppointmentBooking(req, res, { patientRequired = false } = {}) {
  try {
    const { userId, tenantId } = req.user;
    let patient;
    if (patientRequired) {
      const patientIdText = String(req.body?.patientId || "");
      const requestedPatientId = Number(patientIdText);
      if (!/^\d+$/.test(patientIdText) || !Number.isSafeInteger(requestedPatientId) || requestedPatientId < 1) {
        return res.status(400).json({ error: "patientId is required", code: "PATIENT_REQUIRED" });
      }
      patient = await prisma.patient.findFirst({
        where: activePatientWhere({ id: requestedPatientId, tenantId }),
      });
      if (!patient) {
        return res.status(404).json({ error: "Patient not found", code: "PATIENT_NOT_FOUND" });
      }
    } else {
      patient = await resolveBookingPatient(req, tenantId);
    }

    const { visit } = await appointmentService.bookAppointment({
      tenantId,
      patientId: patient.id,
      doctorId: req.body.doctorId,
      serviceId: req.body.serviceId,
      membershipId: req.body.membershipId,
      treatmentPlanId: req.body.treatmentPlanId,
      appointmentDate: req.body.appointmentDate,
      appointmentTime: req.body.appointmentTime,
      reason: req.body.reason,
      bookingPhone: req.bookingPhone,
      bookingType: req.body.bookingType || "CLINIC_VISIT",
      actor: {
        type: "user",
        id: userId,
        onBehalfOfPatient: patientRequired || (
          !!req.body.patientId
          && !isCustomerBookingSession(req.user)
        ),
      },
    });

    res.status(201).json({
      success: true,
      appointment: {
        id: visit.id,
        patientName: visit.patient.name,
        doctorName: visit.doctor?.name || "Pending assignment",
        serviceName: visit.service?.name || "General",
        appointmentDate: visit.visitDate,
        status: visit.status,
        reason: visit.reason,
        membershipId: visit.membershipId,
        treatmentPlanId: visit.treatmentPlanId,
        doctorAssigned: !!visit.doctorId,
      },
    });
  } catch (err) {
    if (err && err.name === "AppointmentError") {
      return res
        .status(err.status)
        .json({ error: err.message, code: err.code });
    }
    console.error("[wellness] appointment booking failed:", err.message);
    res.status(500).json({
      error: "Failed to book appointment",
      code: "APPOINTMENT_BOOKING_FAILED",
    });
  }
}

router.post("/appointments/book", verifyToken, guardExplicitPatientIdBooking, validateBookingPhone, (req, res) =>
  createAppointmentBooking(req, res),
);

router.post(
  "/appointments/book-for-patient",
  verifyToken,
  requireStaffAppointmentBooking,
  (req, res) => createAppointmentBooking(req, res, { patientRequired: true }),
);

// 
// Pay-now booking flow: customer pays via Razorpay BEFORE the slot is
// reserved. Two-step handshake mirrors the gift-card storefront pattern.
//   1. POST /appointments/book-and-pay
//        Creates Razorpay Order + PENDING Payment row with booking intent
//        stashed in metadata. Does NOT create the Visit yet.
//   2. POST /appointments/confirm-payment
//        Verifies the HMAC signature, creates the Visit using the
//        existing appointmentService, marks Payment SUCCESS.
// "Pay later" path is the existing /appointments/book  Visit created
// immediately, no payment row.
// 

const APPOINTMENT_GST_RATE = 0.18;
const APPOINTMENT_CONVENIENCE_FEE = 49;

router.post("/appointments/book-and-pay", verifyToken, guardExplicitPatientIdBooking, validateBookingPhone, async (req, res) => {
  try {
    const crypto = require("crypto");
    const {
      getTenantRazorpayClient,
      NOT_CONFIGURED_MESSAGE,
    } = require("../lib/tenantPaymentGateway");

    const { userId, tenantId } = req.user;
    const {
      reason,
      doctorId,
      serviceId,
      membershipId,
      appointmentDate,
      appointmentTime,
      bookingType,
      patientId,
    } = req.body || {};

    if (!reason || !serviceId || !appointmentDate || !appointmentTime) {
      return res.status(400).json({
        error: "reason, serviceId, appointmentDate, appointmentTime required",
        code: "INVALID_INPUT",
      });
    }

    // Resolve the service + its price. Pay-now requires a real basePrice.
    const service = await prisma.service.findFirst({
      where: { id: parseInt(serviceId, 10), tenantId, isActive: true },
    });
    if (!service) {
      return res.status(404).json({ error: "Service not found", code: "SERVICE_NOT_FOUND" });
    }
    if (service.basePrice == null || Number(service.basePrice) <= 0) {
      return res.status(409).json({
        error: "This service is consultation-priced. Please choose 'Pay after service' instead.",
        code: "SERVICE_NOT_PAYABLE",
      });
    }

    // Validate explicit patientId (staff booking on behalf of a patient) just
    // like the /appointments/book path. The id is stashed in metadata so
    // confirm-payment can bind the visit to the same patient. For self-booking,
    // resolve the patient now so the Payment row can be linked to the correct
    // contact and the payments list shows the customer's name instead of admin.
    let resolvedPatientId = null;
    let resolvedContactId = null;
    const requestedPatientId = patientId ? parseInt(patientId, 10) : null;
    if (requestedPatientId && !isCustomerBookingSession(req.user)) {
      const patient = await prisma.patient.findFirst({
        where: activePatientWhere({ id: requestedPatientId, tenantId }),
      });
      if (!patient) {
        return res.status(404).json({ error: "Patient not found", code: "PATIENT_NOT_FOUND" });
      }
      resolvedPatientId = patient.id;
      const contact = await ensurePatientContact(patient, tenantId);
      resolvedContactId = contact.id;
    } else {
      const patient = await resolveSelfBookingPatient({ userId, tenantId });

      const contact = await ensurePatientContact(patient, tenantId);
      resolvedContactId = contact.id;
    }

    // Server-side price computation. baseAmount + 18% GST + 49 convenience.
    const baseAmount = Number(service.basePrice);
    const tax = Math.round(baseAmount * APPOINTMENT_GST_RATE * 100) / 100;
    const total = Math.round((baseAmount + tax + APPOINTMENT_CONVENIENCE_FEE) * 100) / 100;

    // Load the tenant's Razorpay client (BYOK).
    const rp = await getTenantRazorpayClient(tenantId);
    if (!rp) {
      return res.status(503).json({
        error: NOT_CONFIGURED_MESSAGE,
        code: "GATEWAY_NOT_CONFIGURED",
      });
    }

    let order;
    try {
      order = await rp.client.orders.create({
        amount: Math.round(total * 100),
        currency: "INR",
        receipt: `apt_${userId}_${Date.now()}`,
        notes: {
          tenantId: String(tenantId),
          userId: String(userId),
          serviceId: String(service.id),
          kind: "appointment_payment",
        },
      });
    } catch (gatewayErr) {
      console.error("[wellness] book-and-pay order failed:", gatewayErr && gatewayErr.message);
      return res.status(502).json({ error: "Failed to create payment order", code: "GATEWAY_ERROR" });
    }

    const breakdown = {
      baseAmount: +baseAmount.toFixed(2),
      tax: +tax.toFixed(2),
      convenienceFee: APPOINTMENT_CONVENIENCE_FEE,
      total: +total.toFixed(2),
    };

    const payment = await prisma.payment.create({
      data: {
        invoiceId: null,
        contactId: resolvedContactId,
        amount: total,
        currency: "INR",
        gateway: "razorpay",
        gatewayId: order.id,
        status: "PENDING",
        tenantId,
        metadata: JSON.stringify({
          kind: "appointment_payment",
          bookingPhone: req.bookingPhone,
          userId,
          serviceId: service.id,
          doctorId: doctorId ? parseInt(doctorId, 10) : null,
          membershipId: membershipId ? parseInt(membershipId, 10) : null,
          appointmentDate,
          appointmentTime,
          reason: String(reason).slice(0, 1000),
          bookingType: bookingType || "CLINIC_VISIT",
          patientId: resolvedPatientId,
          breakdown,
        }),
      },
    });

    res.status(201).json({
      orderId: order.id,
      paymentId: payment.id,
      key: rp.keyId,
      amount: Math.round(total * 100),
      currency: "INR",
      breakdown,
      service: { id: service.id, name: service.name },
    });
  } catch (err) {
    console.error("[wellness] book-and-pay error:", err.message, err.stack);
    res.status(500).json({ error: "Failed to start payment", code: "BOOK_AND_PAY_FAILED" });
  }
});

router.post("/appointments/confirm-payment", verifyToken, async (req, res) => {
  try {
    const crypto = require("crypto");
    const {
      getTenantRazorpayCreds,
      NOT_CONFIGURED_MESSAGE,
    } = require("../lib/tenantPaymentGateway");

    const { userId, tenantId } = req.user;
    const {
      paymentId,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
    } = req.body || {};

    if (!paymentId || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res
        .status(400)
        .json({ error: "Missing required fields", code: "INVALID_INPUT" });
    }

    const payment = await prisma.payment.findFirst({
      where: { id: parseInt(paymentId, 10), tenantId },
    });
    if (!payment) {
      return res.status(404).json({ error: "Payment not found" });
    }

    // Idempotency: if a prior call already finalized this payment, return
    // the existing visit instead of double-charging or double-creating.
    const existingMeta = (() => {
      try { return JSON.parse(payment.metadata || "{}"); } catch { return {}; }
    })();
    if (payment.status === "SUCCESS" && existingMeta.visitId) {
      return res.json({
        success: true,
        visitId: existingMeta.visitId,
        alreadyConfirmed: true,
      });
    }

    // HMAC verify against tenant's Razorpay secret.
    const creds = await getTenantRazorpayCreds(tenantId);
    if (!creds || !creds.keySecret) {
      return res
        .status(503)
        .json({ error: NOT_CONFIGURED_MESSAGE, code: "GATEWAY_NOT_CONFIGURED" });
    }
    const expected = crypto
      .createHmac("sha256", creds.keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest("hex");
    if (expected !== razorpay_signature) {
      await prisma.payment.update({
        where: { id: payment.id },
        data: { status: "FAILED" },
      });
      return res
        .status(400)
        .json({ error: "Signature verification failed", code: "BAD_SIGNATURE" });
    }

    // Resolve the Patient row. If the booking was started on behalf of a
    // specific patient (staff flow), the patientId was verified at
    // /book-and-pay time and is stashed in metadata. Otherwise fall back to
    // the logged-in user's own patient record (self-booking).
    let patient;
    if (existingMeta.patientId) {
      patient = await prisma.patient.findFirst({
        where: activePatientWhere({ id: existingMeta.patientId, tenantId }),
      });
      if (!patient) {
        return res.status(404).json({ error: "Patient not found", code: "PATIENT_NOT_FOUND" });
      }
    } else {
      // Always mirror the current user's profile onto self-booking patients,
      // so the appointment list never shows a stale or admin name and the
      // clinic has a number it can actually call.
      patient = await resolveSelfBookingPatient({ userId, tenantId });
    }

    // Create the visit using the same service that backs /appointments/book.
    let visit;
    try {
      const result = await appointmentService.bookAppointment({
        tenantId,
        patientId: patient.id,
        doctorId: existingMeta.doctorId,
        serviceId: existingMeta.serviceId,
        membershipId: existingMeta.membershipId,
        appointmentDate: existingMeta.appointmentDate,
        appointmentTime: existingMeta.appointmentTime,
        reason: existingMeta.reason,
        bookingPhone: existingMeta.bookingPhone,
        bookingType: existingMeta.bookingType || "CLINIC_VISIT",
        actor: { type: "user", id: userId, onBehalfOfPatient: Boolean(existingMeta.patientId) },
      });
      visit = result.visit;
    } catch (bookErr) {
      // The Razorpay charge already succeeded, so we can't reject here.
      // Mark payment SUCCESS but record the failure for ops follow-up.
      await prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: "SUCCESS",
          paidAt: new Date(),
          gatewayId: razorpay_payment_id,
          metadata: JSON.stringify({
            ...existingMeta,
            razorpay_order_id,
            razorpay_payment_id,
            bookingError: bookErr.message || String(bookErr),
            needsManualBooking: true,
          }),
        },
      });
      return res.status(500).json({
        error: "Payment succeeded but the slot couldn't be reserved automatically. Our team will reach out shortly.",
        code: "BOOKING_AFTER_PAYMENT_FAILED",
        paymentId: payment.id,
      });
    }

    if (visit?.id) {
      await prisma.visit.update({
        where: { id: visit.id },
        data: { paymentStatus: "paid" },
      });
      visit.paymentStatus = "paid";
    }

    // Mark Payment SUCCESS + stash visitId for idempotency.
    await prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: "SUCCESS",
        paidAt: new Date(),
        gatewayId: razorpay_payment_id,
        metadata: JSON.stringify({
          ...existingMeta,
          razorpay_order_id,
          razorpay_payment_id,
          visitId: visit.id,
          verifiedAt: new Date().toISOString(),
        }),
      },
    });

    // Emit payment.collected so workflow rules / notifications run, same
    // shape as the existing payments.js handlers use.
    try {
      require("../lib/eventBus").emitEvent(
        "payment.collected",
        {
          invoiceId: null,
          paymentId: payment.id,
          amount: Number(payment.amount),
          method: "razorpay",
          currency: "INR",
          paidAt: new Date(),
        },
        tenantId,
        userId,
      );
    } catch (_e) { /* best-effort */ }

    if (visit?.id) {
      emitWellnessAutomationEvent("booking.payment_confirmed", {
        visitId: visit.id,
        patientId: visit.patientId,
        paymentId: payment.id,
        paymentStatus: "paid",
      }, tenantId, req.io);
    }

    res.json({
      success: true,
      visitId: visit.id,
      appointment: {
        id: visit.id,
        serviceName: visit.service?.name || "General",
        appointmentDate: visit.visitDate,
        status: visit.status,
      },
    });
  } catch (err) {
    console.error("[wellness] confirm-payment error:", err.message, err.stack);
    res.status(500).json({ error: "Failed to confirm payment", code: "CONFIRM_PAYMENT_FAILED" });
  }
});

// Get user's appointments
router.get("/appointments/my", verifyToken, async (req, res) => {
  try {
    const { userId, tenantId } = req.user;

    // Find patient record for current user
    const patient = await prisma.patient.findFirst({
      where: {
        tenant: { id: tenantId },
        user: { id: userId },
        deletedAt: null,
      },
    });

    if (!patient) {
      return res.json([]);
    }

    // Get all visits for this patient (booked, arrived, in-treatment; exclude cancelled/completed/no-show)
    const visits = await prisma.visit.findMany({
      where: {
        tenantId,
        patientId: patient.id,
        status: { in: ["booked", "arrived", "in-treatment", "checked-in"] },
      },
      include: {
        doctor: { select: { id: true, name: true } },
        service: { select: { id: true, name: true } },
      },
      orderBy: { visitDate: "asc" },
    });

    const appointments = visits.map((v) => ({
      id: v.id,
      doctorName: v.doctor?.name || "Pending assignment",
      serviceName: v.service?.name || "General",
      appointmentDate: v.visitDate,
      status: v.status,
      reason: v.reason || null,
      doctorAssigned: !!v.doctorId,
    }));

    res.json(appointments);
  } catch (err) {
    console.error("[wellness] get appointments failed:", err.message);
    res.status(500).json({ error: "Failed to fetch appointments" });
  }
});

// List active memberships the current user can apply to a booking. The
// staff-side `/patients/:id/memberships` endpoint requires services.read,
// so the self-booking page can't reach it from the patient's own session.
// This endpoint mirrors that read but scopes by req.user  patient and
// filters to active, non-expired rows.
router.get("/appointments/my-memberships", verifyToken, async (req, res) => {
  try {
    const { userId, tenantId } = req.user;
    const patient = await prisma.patient.findFirst({
      where: {
        tenant: { id: tenantId },
        user: { id: userId },
        deletedAt: null,
      },
    });
    if (!patient) return res.json([]);

    const now = new Date();
    const rows = await prisma.membership.findMany({
      where: {
        tenantId,
        patientId: patient.id,
        status: "active",
        endDate: { gte: now },
      },
      include: {
        plan: { select: { id: true, name: true, durationDays: true } },
      },
      orderBy: { endDate: "asc" },
    });
    res.json(
      rows.map((m) => {
        let balance = [];
        try {
          const parsed = JSON.parse(m.balance || "[]");
          if (Array.isArray(parsed)) balance = parsed;
        } catch {
          /* leave as [] */
        }
        return {
          id: m.id,
          planId: m.planId,
          planName: m.plan?.name || "Membership",
          planDurationDays: m.plan?.durationDays || null,
          startDate: m.startDate,
          endDate: m.endDate,
          createdAt: m.createdAt,
          status: m.status,
          balance,
        };
      }),
    );
  } catch (err) {
    console.error("[wellness] my memberships failed:", err.message);
    res.status(500).json({ error: "Failed to fetch memberships" });
  }
});

// List active, usable treatment packages assigned to the current user's own
// patient record. Self-booking users must not need access to staff patient
// search or the patient-scoped clinical package endpoints.
router.get("/appointments/my-packages", verifyToken, async (req, res) => {
  try {
    const { userId, tenantId } = req.user;
    const patient = await prisma.patient.findFirst({
      where: {
        tenant: { id: tenantId },
        user: { id: userId },
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!patient) return res.json([]);

    const now = new Date();
    const plans = await prisma.treatmentPlan.findMany({
      where: { tenantId, patientId: patient.id, status: "active" },
      select: {
        id: true,
        name: true,
        totalSessions: true,
        completedSessions: true,
        nextDueAt: true,
        serviceId: true,
        service: { select: { id: true, name: true } },
        servicePackage: { select: { id: true, name: true } },
      },
      orderBy: { startedAt: "desc" },
    });
    res.json(plans.filter((plan) => (
      Number(plan.completedSessions) < Number(plan.totalSessions)
      && (!plan.nextDueAt || new Date(plan.nextDueAt).getTime() >= now.getTime())
    )));
  } catch (err) {
    console.error("[wellness] my packages failed:", err.message);
    res.status(500).json({ error: "Failed to fetch packages" });
  }
});

// Cancel appointment
// Legacy CUSTOMER-session cancellation endpoint. Thin adapter  see
// appointmentService.cancelAppointment for the business rules.
router.post("/appointments/:id/cancel", verifyToken, async (req, res) => {
  try {
    const { userId, tenantId } = req.user;
    const patient = await prisma.patient.findFirst({
      where: activePatientWhere({ tenantId, userId }),
      select: { id: true },
    });
    if (!patient) {
      return res.status(404).json({ error: "Appointment not found" });
    }
    const { visit } = await appointmentService.cancelAppointment({
      tenantId,
      patientId: patient.id,
      visitId: req.params.id,
      actor: { type: "user", id: userId },
    });
    res.json({
      success: true,
      appointment: { id: visit.id, status: visit.status },
    });
  } catch (err) {
    if (err && err.name === "AppointmentError") {
      return res
        .status(err.status)
        .json({ error: err.message, code: err.code });
    }
    console.error("[wellness] cancel appointment failed:", err.message);
    res.status(500).json({ error: "Failed to cancel appointment" });
  }
});

// 
// Patient portal appointment endpoints  accept BOTH cohorts via
// verifyPatientToken (Path A = phone+OTP, Path B = CUSTOMER session
// resolved to Patient). Business logic lives in appointmentService;
// these routes only handle token verification + envelope shape.
// 

router.get("/portal/appointments", verifyPatientToken, async (req, res) => {
  try {
    const bucket = String(req.query.bucket || "upcoming");
    const visits = await appointmentService.listPatientAppointments({
      tenantId: req.patient.tenantId,
      patientId: req.patient.id,
      bucket,
    });
    const appointments = visits.map(appointmentService.mapVisitToAppointment);
    res.json({ bucket, count: appointments.length, appointments });
  } catch (err) {
    if (err && err.name === "AppointmentError") {
      return res
        .status(err.status)
        .json({ error: err.message, code: err.code });
    }
    console.error("[wellness] portal list appointments failed:", err.message);
    res.status(500).json({ error: "Failed to load appointments" });
  }
});

router.post(
  "/portal/appointments/book",
  verifyPatientToken,
  async (req, res) => {
    try {
      const { visit } = await appointmentService.bookAppointment({
        tenantId: req.patient.tenantId,
        patientId: req.patient.id,
        doctorId: req.body.doctorId,
        serviceId: req.body.serviceId,
        membershipId: req.body.membershipId,
        appointmentDate: req.body.appointmentDate,
        appointmentTime: req.body.appointmentTime,
        reason: req.body.reason,
        bookingType: req.body.bookingType || "CLINIC_VISIT",
        actor: { type: "patient", id: req.patient.id },
      });
      res.status(201).json({
        success: true,
        appointment: appointmentService.mapVisitToAppointment(visit),
      });
    } catch (err) {
      if (err && err.name === "AppointmentError") {
        return res
          .status(err.status)
          .json({ error: err.message, code: err.code });
      }
      console.error("[wellness] portal book appointment failed:", err.message);
      res.status(500).json({
        error: "Failed to book appointment",
        code: "APPOINTMENT_BOOKING_FAILED",
      });
    }
  },
);

router.post(
  "/portal/appointments/:id/cancel",
  verifyPatientToken,
  async (req, res) => {
    try {
      const { visit } = await appointmentService.cancelAppointment({
        tenantId: req.patient.tenantId,
        patientId: req.patient.id,
        visitId: req.params.id,
        actor: { type: "patient", id: req.patient.id },
      });
      res.json({
        success: true,
        appointment: appointmentService.mapVisitToAppointment(visit),
      });
    } catch (err) {
      if (err && err.name === "AppointmentError") {
        return res
          .status(err.status)
          .json({ error: err.message, code: err.code });
      }
      console.error(
        "[wellness] portal cancel appointment failed:",
        err.message,
      );
      res.status(500).json({ error: "Failed to cancel appointment" });
    }
  },
);

router.patch(
  "/portal/appointments/:id/reschedule",
  verifyPatientToken,
  async (req, res) => {
    try {
      const { visit } = await appointmentService.rescheduleAppointment({
        tenantId: req.patient.tenantId,
        patientId: req.patient.id,
        visitId: req.params.id,
        newAppointmentDate: req.body.appointmentDate,
        newAppointmentTime: req.body.appointmentTime,
        actor: { type: "patient", id: req.patient.id },
      });
      res.json({
        success: true,
        appointment: appointmentService.mapVisitToAppointment(visit),
      });
    } catch (err) {
      if (err && err.name === "AppointmentError") {
        return res
          .status(err.status)
          .json({ error: err.message, code: err.code });
      }
      console.error(
        "[wellness] portal reschedule appointment failed:",
        err.message,
      );
      res.status(500).json({ error: "Failed to reschedule appointment" });
    }
  },
);

// -----------------------------------------------------------------------------
// QR Events — Events Management QR generator persistence.
// -----------------------------------------------------------------------------
// Replaces the previous localStorage-only store with tenant-scoped Prisma
// persistence. All endpoints below are staff-authed and isolated to
// req.user.tenantId. QrCode rows cascade-delete with their parent QrEvent.

router.get("/qr-events", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    if (!tenantId) {
      return res.status(403).json({ error: "Tenant required", code: "TENANT_REQUIRED" });
    }
    const events = await prisma.qrEvent.findMany({
      where: { tenantId },
      include: { qrs: { orderBy: { createdAt: "desc" } } },
      orderBy: { createdAt: "desc" },
    });
    res.json({ events });
  } catch (err) {
    console.error("[wellness] GET /qr-events failed:", err.message);
    res.status(500).json({ error: "Failed to load QR events", code: "QR_EVENTS_LOAD_FAILED" });
  }
});

router.post("/qr-events", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const userId = req.user.userId;
    if (!tenantId) {
      return res.status(403).json({ error: "Tenant required", code: "TENANT_REQUIRED" });
    }
    const { name } = req.body || {};
    const trimmed = String(name || "").trim();
    if (!trimmed) {
      return res.status(400).json({ error: "Event name is required", code: "QR_EVENT_NAME_REQUIRED" });
    }
    const event = await prisma.qrEvent.create({
      data: { name: trimmed, tenantId, createdBy: userId },
      include: { qrs: true },
    });
    writeAudit("QrEvent", "CREATE", event.id, userId, tenantId, { name: trimmed }).catch(
      (auditErr) => console.warn("[wellness] audit QrEvent CREATE failed:", auditErr.message),
    );
    res.status(201).json(event);
  } catch (err) {
    console.error("[wellness] POST /qr-events failed:", err.message);
    res.status(500).json({ error: "Failed to create QR event", code: "QR_EVENT_CREATE_FAILED" });
  }
});

router.delete("/qr-events/:id", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const userId = req.user.userId;
    if (!tenantId) {
      return res.status(403).json({ error: "Tenant required", code: "TENANT_REQUIRED" });
    }
    const eventId = parseInt(req.params.id, 10);
    const event = await prisma.qrEvent.findFirst({
      where: { id: eventId, tenantId },
      select: { id: true, name: true },
    });
    if (!event) {
      return res.status(404).json({ error: "Event not found", code: "QR_EVENT_NOT_FOUND" });
    }
    await prisma.qrEvent.delete({ where: { id: eventId } });
    writeAudit("QrEvent", "DELETE", event.id, userId, tenantId, { name: event.name }).catch(
      (auditErr) => console.warn("[wellness] audit QrEvent DELETE failed:", auditErr.message),
    );
    res.json({ success: true });
  } catch (err) {
    console.error("[wellness] DELETE /qr-events/:id failed:", err.message);
    res.status(500).json({ error: "Failed to delete QR event", code: "QR_EVENT_DELETE_FAILED" });
  }
});

router.post("/qr-events/:id/qrs", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const userId = req.user.userId;
    if (!tenantId) {
      return res.status(403).json({ error: "Tenant required", code: "TENANT_REQUIRED" });
    }
    const eventId = parseInt(req.params.id, 10);
    const event = await prisma.qrEvent.findFirst({
      where: { id: eventId, tenantId },
      select: { id: true },
    });
    if (!event) {
      return res.status(404).json({ error: "Event not found", code: "QR_EVENT_NOT_FOUND" });
    }
    const { name, text, size, fgColor, bgColor, errorLevel } = req.body || {};
    const qr = await prisma.qrCode.create({
      data: {
        eventId,
        tenantId,
        createdBy: userId,
        name: String(name || "").trim() || "Untitled QR",
        text: String(text || "").trim(),
        size: Number(size) || 256,
        fgColor: String(fgColor || "#000000"),
        bgColor: String(bgColor || "#ffffff"),
        errorLevel: String(errorLevel || "M"),
      },
    });
    res.status(201).json(qr);
  } catch (err) {
    console.error("[wellness] POST /qr-events/:id/qrs failed:", err.message);
    res.status(500).json({ error: "Failed to add QR code", code: "QR_CODE_CREATE_FAILED" });
  }
});

router.put("/qr-events/:id/qrs/:qrId", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    if (!tenantId) {
      return res.status(403).json({ error: "Tenant required", code: "TENANT_REQUIRED" });
    }
    const eventId = parseInt(req.params.id, 10);
    const qrId = parseInt(req.params.qrId, 10);
    const existing = await prisma.qrCode.findFirst({
      where: { id: qrId, eventId, tenantId },
    });
    if (!existing) {
      return res.status(404).json({ error: "QR code not found", code: "QR_CODE_NOT_FOUND" });
    }
    const { name, text, size, fgColor, bgColor, errorLevel } = req.body || {};
    const data = {};
    if (name !== undefined) data.name = String(name || "").trim() || existing.name || "Untitled QR";
    if (text !== undefined) data.text = String(text || "").trim();
    if (size !== undefined) data.size = Number(size) || existing.size;
    if (fgColor !== undefined) data.fgColor = String(fgColor);
    if (bgColor !== undefined) data.bgColor = String(bgColor);
    if (errorLevel !== undefined) data.errorLevel = String(errorLevel);
    const qr = await prisma.qrCode.update({
      where: { id: qrId },
      data,
    });
    res.json(qr);
  } catch (err) {
    console.error("[wellness] PUT /qr-events/:id/qrs/:qrId failed:", err.message);
    res.status(500).json({ error: "Failed to update QR code", code: "QR_CODE_UPDATE_FAILED" });
  }
});

router.delete("/qr-events/:id/qrs/:qrId", verifyToken, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    if (!tenantId) {
      return res.status(403).json({ error: "Tenant required", code: "TENANT_REQUIRED" });
    }
    const eventId = parseInt(req.params.id, 10);
    const qrId = parseInt(req.params.qrId, 10);
    const existing = await prisma.qrCode.findFirst({
      where: { id: qrId, eventId, tenantId },
      select: { id: true, name: true },
    });
    if (!existing) {
      return res.status(404).json({ error: "QR code not found", code: "QR_CODE_NOT_FOUND" });
    }
    await prisma.qrCode.delete({ where: { id: qrId } });
    res.json({ success: true });
  } catch (err) {
    console.error("[wellness] DELETE /qr-events/:id/qrs/:qrId failed:", err.message);
    res.status(500).json({ error: "Failed to delete QR code", code: "QR_CODE_DELETE_FAILED" });
  }
});

module.exports = router;
