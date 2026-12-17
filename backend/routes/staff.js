const express = require("express");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { requirePermission, userHasPermission } = require("../middleware/requirePermission");
const {
  roleOrWellnessPermission,
  roleOrWellnessPermissionForSharedRoute,
} = require("../middleware/wellnessPermissionGate");
const commissionProfileGate = (action) => roleOrWellnessPermission(
  ["ADMIN"],
  [{ module: "wellness_commission_profiles", action }],
);
const { writeAudit } = require("../lib/audit");
const { calculateCommission } = require("../lib/commissionCalculation");
// #714 (HIGH): server-side validation for Staff edit. Pre-fix PUT /:id
// allowed empty name and an arbitrary "not-an-email" string for email.
// `ensureEmail` + `ensureStringLength` are the shared helpers used by
// other routes; reusing them keeps the error-code contract uniform.
const { ensureEmail, ensureStringLength } = require("../lib/validators");
// #682 PII masking — staff directory leaks internal user IDs + full names
// to non-admin viewers. Helpers gate the role check + mask the row shape.
const {
  shouldMaskForViewer,
  maskUserId,
  auditDisclosureDetails,
} = require("../lib/piiMask");

const router = express.Router();
const prisma = require("../lib/prisma");
const emailSender = require("../lib/emailSender");
// Wellness-role catalog lookup. Wellness tenants validate wellnessRole
// against their per-tenant WellnessRoleType catalog (admins can add
// custom roles like "nurse" from Settings). Generic tenants fall back
// to the legacy whitelist below — they never use wellnessRole in
// practice but the historical contract returned 400 on unknown values,
// which we preserve for back-compat.
const { isCatalogedKey } = require("../lib/wellnessRoleTypes");
const { parseSubBrandScope } = require("../lib/rbacScope");
const {
  syncWellnessRoleFromRbacRoles,
  syncRbacRoleFromWellnessRole,
} = require("../lib/wellnessRoleSync");

const VALID_ROLES = ["ADMIN", "MANAGER", "USER"];
// Legacy whitelist — used only when the caller's tenant is non-wellness.
// Wellness tenants consult the WellnessRoleType catalog instead.

const ADMIN_LIMIT = 3;

async function tenantAdminLimitReached(tenantId, vertical) {
  const count = await prisma.user.count({
    where: { role: "ADMIN", tenantId, deactivatedAt: null },
  });
  return count >= (["generic", "travel"].includes(vertical) ? ADMIN_LIMIT : 1);
}

function adminLimitError(res, vertical) {
  if (["generic", "travel"].includes(vertical)) {
    return res.status(409).json({
      error: `This organization allows a maximum of ${ADMIN_LIMIT} active Admin users.`,
      code: "ADMIN_LIMIT_REACHED",
    });
  }
  return res.status(409).json({
    error: "This organisation already has an Admin. Only one Admin is allowed per organisation.",
    code: "SINGLE_ADMIN_LIMIT",
  });
}
// PRD_WELLNESS_RBAC DD-5.1: "cashier" added as a valid POS sales role.
const LEGACY_WELLNESS_ROLES = [
  "doctor",
  "professional",
  "telecaller",
  "helper",
  "stylist",
  "cashier",
];

// Resolve the caller's tenant vertical so we know which validator to run.
// Cached on req.user for the request lifetime (matches the pattern in
// middleware/wellnessRole.js's resolveTenantVertical).
async function getCallerVertical(req) {
  if (req.user?.vertical) return req.user.vertical;
  if (!req.user?.tenantId) return "generic";
  try {
    const t = await prisma.tenant.findUnique({
      where: { id: req.user.tenantId },
      select: { vertical: true },
    });
    const v = t?.vertical || "generic";
    req.user.vertical = v;
    return v;
  } catch (_e) {
    return "generic";
  }
}

function parseOptionalRelationId(value, fieldName) {
  if (value === undefined) return { supplied: false };
  if (value === null || value === "") return { supplied: true, value: null };
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return {
      supplied: true,
      error: { status: 400, error: `${fieldName} must be a positive integer or null.`, code: `INVALID_${fieldName.toUpperCase()}` },
    };
  }
  return { supplied: true, value: parsed };
}

async function resolveGenericStaffReferences({ tenantId, targetUserId, reportingToId, defaultPipelineId }) {
  const reporting = parseOptionalRelationId(reportingToId, "reportingToId");
  if (reporting.error) return reporting.error;
  const pipeline = parseOptionalRelationId(defaultPipelineId, "defaultPipelineId");
  if (pipeline.error) return pipeline.error;

  if (reporting.supplied && reporting.value !== null) {
    if (reporting.value === targetUserId) {
      return { status: 400, error: "A staff member cannot report to themselves.", code: "INVALID_REPORTING_MANAGER" };
    }
    const manager = await prisma.user.findFirst({
      where: {
        id: reporting.value,
        tenantId,
        userType: { in: ["STAFF", "OWNER"] },
        deactivatedAt: null,
      },
      select: { id: true },
    });
    if (!manager) {
      return { status: 404, error: "Reporting manager not found in this organization.", code: "REPORTING_MANAGER_NOT_FOUND" };
    }
  }

  if (pipeline.supplied && pipeline.value !== null) {
    const foundPipeline = await prisma.pipeline.findFirst({
      where: { id: pipeline.value, tenantId },
      select: { id: true },
    });
    if (!foundPipeline) {
      return { status: 404, error: "Default pipeline not found in this organization.", code: "DEFAULT_PIPELINE_NOT_FOUND" };
    }
  }

  return {
    reportingToId: reporting,
    defaultPipelineId: pipeline,
  };
}

// Travel-only sub-brand access (Q25). The 4 canonical sub-brand ids — kept in
// sync with middleware/travelGuards.VALID_SUB_BRANDS + the frontend
// utils/travelSubBrand.SUB_BRAND_IDS. A travel admin scopes a manager/staff to
// one or more brands; an empty/absent selection means "all brands" (null), the
// backward-compatible default. NEVER applied to generic/wellness tenants.
const TRAVEL_SUB_BRANDS = ["tmc", "rfu", "travelstall", "visasure"];

// Normalize a request-body subBrandAccess into { set, value }:
//   set=false  → field absent → leave the column untouched
//   value=null → full access (all brands)
//   value=JSON → explicit allow-list (deduped, filtered to known ids)
function normalizeSubBrandAccess(raw) {
  if (raw === undefined) return { set: false };
  if (raw === null) return { set: true, value: null };
  let arr = raw;
  if (typeof raw === "string") {
    try { arr = JSON.parse(raw); } catch { arr = null; }
  }
  if (!Array.isArray(arr)) return { set: true, value: null };
  const filtered = [...new Set(arr.filter((s) => TRAVEL_SUB_BRANDS.includes(s)))];
  return { set: true, value: filtered.length ? JSON.stringify(filtered) : null };
}

// Returns null when wellnessRole is valid (or absent), or an error
// envelope when it isn't. Wellness tenants check the per-tenant catalog;
// generic tenants check the legacy whitelist.
async function validateWellnessRole(req, value) {
  if (value === undefined || value === null || value === "") return null;
  const vertical = await getCallerVertical(req);
  if (vertical === "wellness") {
    const ok = await isCatalogedKey(req.user.tenantId, value);
    if (!ok) {
      return {
        status: 400,
        error:
          "Unknown wellness role for this tenant. Add it under Settings → Wellness Role Types first.",
        code: "ROLE_NOT_IN_CATALOG",
      };
    }
    return null;
  }
  if (!LEGACY_WELLNESS_ROLES.includes(value)) {
    return {
      status: 400,
      error: `Invalid wellness role. Must be one of: ${LEGACY_WELLNESS_ROLES.join(", ")}`,
      code: "INVALID_WELLNESS_ROLE",
    };
  }
  return null;
}

function formatLocalDateInput(date) {
  const d = date instanceof Date ? date : new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function addMonthsToDateInput(dateInput, months) {
  const d = new Date(`${dateInput}T00:00:00`);
  d.setMonth(d.getMonth() + months);
  return formatLocalDateInput(d);
}

function getGoalWindowBounds() {
  const today = new Date();
  const currentMonthStart = formatLocalDateInput(
    new Date(today.getFullYear(), today.getMonth(), 1),
  );
  return {
    currentMonthStart,
    maxWindowEnd: addMonthsToDateInput(currentMonthStart, 12),
  };
}

function toDateInputKey(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "string") return value.slice(0, 10);
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return formatLocalDateInput(d);
}

// Module-scoped reset / invite token stores. Mirrors the pattern in
// routes/auth.js's `resetTokens` Map — in-memory, 1-hour TTL, hex-32 key.
// In a multi-instance deploy these would move to Redis; the demo box runs
// a single backend so a Map suffices.
const adminResetTokens = new Map(); // token -> { userId, expiresAt }
const inviteTokens = new Map(); // token -> { userId, expiresAt }

// CRITICAL: admin-issued reset/invite links land on /reset-password, which is
// consumed by POST /api/auth/reset-password — and that endpoint reads from the
// PasswordResetToken DB table (see routes/auth.js consumeResetToken), NOT these
// module-local Maps. So a token must be written to the SHARED DB table or the
// link is "invalid/expired" forever. We persist to the DB (raw SQL — no Prisma
// regenerate needed) AND keep the Map write for the existing __testHooks.
async function persistAdminToken(token, userId, expiresAt, memMap) {
  if (memMap) memMap.set(token, { userId, expiresAt: expiresAt.getTime() });
  try {
    await prisma.$executeRawUnsafe(
      "INSERT INTO `PasswordResetToken` (`token`, `userId`, `expiresAt`) VALUES (?, ?, ?)",
      token, userId, expiresAt,
    );
  } catch (e) {
    console.warn(`[staff] reset/invite token DB persist failed (memory fallback only): ${e.message}`);
  }
}

// Reset/invite links MUST point at the FRONTEND SPA, never the auth-guarded
// API — strip a trailing slash + a stray "/api" suffix from a misconfigured
// FRONTEND_URL (same fix as routes/auth.js).
function resolveFrontendBase(req) {
  return (process.env.FRONTEND_URL || `https://${req.headers.host || "crm.globusdemos.com"}`)
    .replace(/\/+$/, "")
    .replace(/\/api$/i, "");
}

// SendGrid wrapper — fire-and-forget, never throws. Mirrors the contract in
// routes/auth.js sendPasswordResetEmail (kept local instead of importing so
// the two modules stay independently testable; promoting both into a shared
// lib/sendgrid.js is a separate cleanup tracked in TODOS).
async function sendEmail(toEmail, subject, plainText, html, options = {}) {
  let vertical = options.tenantId ? "" : options.vertical;
  if (options.tenantId) {
    try {
      const tenant = await prisma.tenant.findUnique({
        where: { id: options.tenantId },
        select: { vertical: true },
      });
      vertical = tenant?.vertical || "";
    } catch (_error) {
      // Do not select a tenant provider if the tenant's vertical is unknown.
    }
  }
  if (["travel", "wellness"].includes(String(vertical || "").toLowerCase())) {
    return emailSender.sendEmail({
      tenantId: options.tenantId,
      to: toEmail,
      subject,
      text: plainText,
      html: html || `<p>${plainText.replace(/\n/g, "<br>")}</p>`,
    });
  }
  const SENDGRID_API_KEY = process.env.SENDGRID_API_KEY || "";
  const FROM_EMAIL =
    process.env.SENDGRID_FROM_EMAIL || "noreply@crm.globusdemos.com";
  if (!SENDGRID_API_KEY) {
    console.log(
      `[staff] SendGrid not configured — would send to ${toEmail}: ${subject}\n${plainText}`,
    );
    return;
  }
  try {
    const payload = {
      personalizations: [{ to: [{ email: toEmail }] }],
      from: { email: FROM_EMAIL },
      subject,
      content: [
        { type: "text/plain", value: plainText },
        {
          type: "text/html",
          value: html || `<p>${plainText.replace(/\n/g, "<br>")}</p>`,
        },
      ],
    };
    const response = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SENDGRID_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      console.error(`[staff] SendGrid error ${response.status}: ${text}`);
    }
  } catch (err) {
    console.error("[staff] SendGrid send failed:", err.message);
  }
}

// GET / — list users in current tenant (exclude password)
//
// #682: low-trust viewers (USER role / wellness telecaller / helper) see
// MASKED staff details — internal user IDs hashed to a 3-digit tail, names
// shown as "F. Last", emails masked to "x****@domain". ADMIN / MANAGER see
// full directory (operational ground truth — they manage the team).
// Doctors / professionals on the wellness vertical see full directory
// (they need to identify peers for referrals / handovers).
function parseWellnessStaffFields(body) {
  const data = {};
  if (body.mobileNumber !== undefined) {
    if (body.mobileNumber !== null && typeof body.mobileNumber !== "string") {
      return { error: { status: 400, error: "Mobile number must be a string.", code: "INVALID_PHONE" } };
    }
    const phone = String(body.mobileNumber || "").trim();
    if (phone.length > 50) {
      return { error: { status: 400, error: "Mobile number must be 50 characters or fewer.", code: "INVALID_PHONE" } };
    }
    data.phone = phone || null;
  }
  if (body.monthlySalary !== undefined) {
    if (body.monthlySalary === null || body.monthlySalary === "") {
      data.monthlySalary = null;
    } else {
      const salary = Number(body.monthlySalary);
      if (!Number.isFinite(salary) || salary < 0 || salary > 10000000) {
        return { error: { status: 400, error: "Monthly salary must be between 0 and 10000000.", code: "INVALID_SALARY" } };
      }
      data.monthlySalary = salary;
    }
  }
  if (body.dateOfJoining !== undefined) {
    if (body.dateOfJoining === null || body.dateOfJoining === "") {
      data.dateOfJoining = null;
    } else {
      const value = String(body.dateOfJoining).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return { error: { status: 400, error: "Joining date must use YYYY-MM-DD.", code: "INVALID_JOINING_DATE" } };
      }
      const date = new Date(`${value}T00:00:00.000Z`);
      if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
        return { error: { status: 400, error: "Joining date is invalid.", code: "INVALID_JOINING_DATE" } };
      }
      data.dateOfJoining = date;
    }
  }
  return { data };
}

router.get("/", async (req, res) => {
  try {
    const vertical = await getCallerVertical(req);
    const isTravel = vertical === "travel";
    const isGeneric = vertical === "generic";
    const isWellness = vertical === "wellness";
    const canManageStaffData = await userHasPermission(req.user, "staff", "manage");
    // #920 slice 15 — PII reduction via opt-in slim shape. When the caller
    // passes ?fields=summary, GET /api/staff returns only the minimal set
    // needed by dropdown / picker UIs (id, name, email, role, wellnessRole,
    // tenantId, createdAt, deactivatedAt). Sensitive fields that the FULL
    // shape never returned anyway (password, twoFactorSecret, backupCodes,
    // ssoProvider/googleId/microsoftId, emailSignature, trial dates, etc.)
    // remain absent in BOTH branches because the full shape already used an
    // explicit `select`. The slim branch drops commissionProfileId — that's
    // the only field a picker / dropdown caller doesn't need. ADDITIVE: when
    // ?fields is absent or any other value, the existing full select is used
    // so no existing consumer (Staff.jsx directory, Contacts/Leads/Quotas/
    // CommissionProfiles/RevenueGoals/SharedInbox/LeadRouting/Territories +
    // wellness Calendar/Holidays/PatientDetail/WorkingHoursEditor + travel
    // WebCheckinQueue + AttendanceCalendar dropdowns) needs to change.
    // PII masking (#682) still applies on the slim shape so low-trust
    // viewers (USER role / wellness telecaller / helper) keep getting
    // masked names + emails + hashed ids.
    const isSummary = req.query.fields === "summary";
    const fullSelect = {
      id: true,
      email: true,
      name: true,
      role: true,
      ...(isGeneric ? { userType: true } : {}),
      // #221: include wellnessRole so the wellness UI can filter for doctors,
      // professionals, telecallers, helpers. The Log Visit form's Doctor
      // dropdown was empty because this field wasn't returned and the
      // frontend filter `u.wellnessRole === 'doctor'` matched nothing.
      // Wellness-only. Travel staff use RBAC roles and sub-brand access;
      // don't leak the shared clinic field into their staff records.
      ...(isTravel ? {} : { wellnessRole: true }),
      // Travel-only (Q25): which sub-brand(s) this staff member is scoped to.
      // Do not query or expose this field for generic / wellness tenants.
      ...(isTravel ? { subBrandAccess: true } : {}),
      // PRD Gap §1.5 — assigned commission profile (FK, nullable). Frontend
      // dropdown reads this to show the current assignment.
      commissionProfileId: true,
      createdAt: true,
      // #618 — surface deactivatedAt so the directory can flag inactive rows
      // (UI renders an "Inactive" badge; the row stays in the list so an
      // admin can re-activate it instead of having to soul-search the audit log).
      deactivatedAt: true,
      ...(isGeneric ? {
        jobTitle: true,
        workNumber: true,
        phone: true,
        reportingToId: true,
        defaultPipelineId: true,
        teamMemberships: { select: { team: { select: { id: true, name: true } } } },
      } : {}),
      ...(isWellness && canManageStaffData ? {
        phone: true,
        monthlySalary: true,
        dateOfJoining: true,
      } : {}),
      // Per-row primary RBAC role assignment so the Staff page can
      // display + edit the new Custom roles (DOCTOR / NURSE / etc.)
      // without a per-row roundtrip. Includes nested Role for the
      // display badge. Single-role-per-user enforced upstream, so
      // findFirst with desc order is deterministic.
      userRoles: {
        where: {
          role: {
            OR: [{ tenantId: req.user.tenantId }, { tenantId: null }],
          },
        },
        take: 1,
        orderBy: { assignedAt: "desc" },
        select: {
          roleId: true,
          role: {
            select: {
              id: true,
              key: true,
              name: true,
              landingPath: true,
              dataScope: true,
              ...(isTravel ? { subBrandScopeJson: true } : {}),
            },
          },
        },
      },
    };
    const slimSelect = {
      id: true,
      email: true,
      name: true,
      role: true,
      ...(isTravel ? {} : { wellnessRole: true }),
      tenantId: true,
      createdAt: true,
      deactivatedAt: true,
    };
    // Staff directory = EMPLOYEES only. Restrict to the explicit staff-side
    // user types so assignment pickers never surface tenant customers or any
    // other non-staff account shapes. OWNER stays included because those rows
    // are valid internal operators for directory / assignment purposes.
    const users = await prisma.user.findMany({
      where: {
        tenantId: req.user.tenantId,
        userType: { in: ["STAFF", "OWNER"] },
        role: { not: "CUSTOMER" },
      },
      select: isSummary ? slimSelect : fullSelect,
      orderBy: { createdAt: "desc" },
    });
    if (isGeneric && !isSummary) {
      const territories = await prisma.territory.findMany({
        where: { tenantId: req.user.tenantId },
        select: { id: true, name: true, assignedUserIds: true },
      });
      for (const user of users) {
        user.territories = territories
          .filter((territory) => {
            try { return (JSON.parse(territory.assignedUserIds || "[]") || []).map(Number).includes(user.id); } catch { return false; }
          })
          .map(({ id, name }) => ({ id, name }));
      }
    }

    // Flatten userRoles[0] → primaryRole on each row so the frontend can
    // render `member.primaryRole?.key` without poking at the join shape.
    for (const u of users) {
      u.primaryRole =
        u.userRoles && u.userRoles[0] && u.userRoles[0].role
          ? {
              id: u.userRoles[0].role.id,
              key: u.userRoles[0].role.key,
              name: u.userRoles[0].role.name,
              landingPath: u.userRoles[0].role.landingPath || null,
              dataScope: u.userRoles[0].role.dataScope || "ALL",
              ...(isTravel
                ? { subBrandScope: parseSubBrandScope(u.userRoles[0].role.subBrandScopeJson) }
                : {}),
            }
          : null;
      delete u.userRoles;
      if (isTravel) delete u.wellnessRole;
    }
    // #682: apply PII masking + audit emission.
    const mustMask = isWellness
      ? !canManageStaffData
      : shouldMaskForViewer(req);
    let out;
    if (mustMask) {
      // Replace numeric ids with a 3-digit hashed token so the UI can still
      // render row keys without revealing the autoincrement (which gives away
      // signup order + total count). Also mask name + email.
      out = users.map((u) => ({
        ...u,
        id: maskUserId(u.id),
        name: u.name
          ? u.name.split(/\s+/)[0][0] +
            ". " +
            u.name.split(/\s+/).slice(1).join(" ")
          : u.name,
        email: u.email
          ? u.email[0] + "****@" + (u.email.split("@")[1] || "")
          : u.email,
      }));
    } else {
      out = users;
      if (users.length > 0) {
        writeAudit(
          "User",
          "PII_DISCLOSED",
          null,
          req.user.userId,
          req.user.tenantId,
          auditDisclosureDetails(req, "staff_list", users, {
            fields: ["id", "name", "email"],
          }),
        ).catch((e) =>
          console.warn("[staff] audit User PII_DISCLOSED failed:", e.message),
        );
      }
    }
    res.json(out);
  } catch (_err) {
    res.status(500).json({ error: "Failed to fetch staff." });
  }
});

// POST / — admin-driven staff creation. The "Add Staff" button in the Staff
// Directory opens a modal that POSTs here. Unlike /auth/signup (which creates
// a NEW tenant), this endpoint creates a user inside the requesting admin's
// existing tenant — the canonical way for a clinic / org admin to onboard a
// colleague. The new user's role is whatever the admin selected, so the
// role-aware Dashboard (frontend/src/pages/Dashboard.jsx) automatically
// renders the correct landing view on their first login.
router.post("/", requirePermission("staff", "write"), async (req, res) => {
  try {
    const { name, email, password, role, wellnessRole, rbacRoleId, subBrandAccess, jobTitle, workNumber, mobileNumber, monthlySalary, dateOfJoining, reportingToId, defaultPipelineId } =
      req.body || {};

    // Basic field presence + shape checks. Mirror auth.js/signup so the
    // error envelope is uniform across signup and admin-create paths.
    if (!name || typeof name !== "string" || name.trim().length === 0) {
      return res.status(400).json({ error: "Name is required." });
    }
    if (
      !email ||
      typeof email !== "string" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      return res.status(400).json({ error: "A valid work email is required." });
    }
    const vertical = await getCallerVertical(req);
    const wellnessFields = vertical === "wellness"
      ? parseWellnessStaffFields({ mobileNumber, monthlySalary, dateOfJoining })
      : { data: {} };
    if (wellnessFields.error) {
      return res.status(wellnessFields.error.status).json({
        error: wellnessFields.error.error,
        code: wellnessFields.error.code,
      });
    }
    const isGenericImport = req.query.import === "1" && vertical === "generic";
    const resolvedPassword = isGenericImport ? crypto.randomBytes(18).toString("base64url") : password;
    if (!resolvedPassword || typeof resolvedPassword !== "string" || resolvedPassword.length < 6) {
      return res
        .status(400)
        .json({ error: "Password must be at least 6 characters." });
    }
    if (!role || !VALID_ROLES.includes(role)) {
      return res
        .status(400)
        .json({
          error: `Invalid role. Must be one of: ${VALID_ROLES.join(", ")}`,
        });
    }
    const wrErr = await validateWellnessRole(req, wellnessRole);
    if (wrErr)
      return res
        .status(wrErr.status)
        .json({ error: wrErr.error, code: wrErr.code });

    // Optional rbacRoleId: pre-validate before we create the user, so a bad
    // role id doesn't leave a half-created user behind. Must be an integer
    // pointing at a Role row in THIS tenant with userType='STAFF' (CUSTOMER
    // roles can't be assigned to staff via this endpoint).
    let rbacRole = null;
    if (rbacRoleId !== undefined && rbacRoleId !== null && rbacRoleId !== "") {
      const roleIdNum = parseInt(rbacRoleId, 10);
      if (!Number.isInteger(roleIdNum) || roleIdNum <= 0) {
        return res.status(400).json({ error: "Invalid rbacRoleId." });
      }
      rbacRole = await prisma.role.findFirst({
        where: { id: roleIdNum, tenantId: req.user.tenantId, isActive: true },
      });
      if (!rbacRole) {
        return res
          .status(404)
          .json({ error: "Role not found in this tenant." });
      }
      if (rbacRole.userType && rbacRole.userType !== "STAFF") {
        return res
          .status(400)
          .json({ error: "Cannot assign a CUSTOMER role to a staff member." });
      }
    }

    // Older create flows only submit the legacy access tier (USER/MANAGER/
    // ADMIN). Resolve that tier to the tenant's canonical RBAC role whenever
    // an explicit rbacRoleId was not supplied, so the new account actually
    // receives the permissions shown in Roles & Permissions. CSV imports use
    // the same path and therefore retain their immediate role assignment.
    if (!rbacRole) {
      rbacRole = await prisma.role.findFirst({
        where: { tenantId: req.user.tenantId, key: role, userType: 'STAFF', isActive: true },
      });
      if (!rbacRole && isGenericImport) {
        return res.status(409).json({
          error: `The ${role} permission role is not configured for this organization.`,
          code: 'IMPORT_ROLE_NOT_CONFIGURED',
        });
      }
    }

    // Email is composite-unique with tenantId (@@unique([email, tenantId])
    // on schema.prisma:546) — not a standalone @unique. The bare findUnique
    // throws PrismaClientValidationError under the current schema. Scope
    // the dup check to THIS admin's tenant via findFirst so the same email
    // can legitimately exist in other tenants.
    const existing = await prisma.user.findFirst({
      where: { email: email.toLowerCase(), tenantId: req.user.tenantId },
    });
    if (existing) {
      return res
        .status(409)
        .json({ error: "A user with that email already exists." });
    }

    const passwordHash = await bcrypt.hash(resolvedPassword, 10);

    // Travel-only: scope the new staff member to one or more sub-brands. Ignored
    // entirely for generic/wellness tenants (they never send it, and we gate on
    // vertical anyway), so this is additive and can't affect those verticals.
    const sba = vertical === "travel" ? normalizeSubBrandAccess(subBrandAccess) : { set: false };
    if (role === "ADMIN" && await tenantAdminLimitReached(req.user.tenantId, vertical)) {
      return adminLimitError(res, vertical);
    }
    const references = vertical === "generic"
      ? await resolveGenericStaffReferences({ tenantId: req.user.tenantId, reportingToId, defaultPipelineId })
      : null;
    if (references?.status) {
      return res.status(references.status).json({ error: references.error, code: references.code });
    }

    // Atomic: create user + the UserRole junction in one transaction. If
    // either fails, the entire create rolls back. Avoids "user created
    // but role assignment failed" half-state that requires manual cleanup.
    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          name: name.trim(),
          email: email.toLowerCase(),
          password: passwordHash,
          role,
          ...(vertical === "generic" ? {
            jobTitle: jobTitle ? String(jobTitle).trim() : null,
            workNumber: workNumber ? String(workNumber).trim() : null,
            phone: mobileNumber ? String(mobileNumber).trim() : null,
            ...(references.reportingToId.supplied ? { reportingToId: references.reportingToId.value } : {}),
            ...(references.defaultPipelineId.supplied ? { defaultPipelineId: references.defaultPipelineId.value } : {}),
          } : {}),
          ...(vertical === "wellness" ? wellnessFields.data : {}),
          wellnessRole: wellnessRole || null,
          tenantId: req.user.tenantId,
          ...(sba.set ? { subBrandAccess: sba.value } : {}),
        },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          wellnessRole: true,
          subBrandAccess: true,
          commissionProfileId: true,
          createdAt: true,
          deactivatedAt: true,
        },
      });
      if (rbacRole) {
        await tx.userRole.create({
          data: {
            userId: user.id,
            roleId: rbacRole.id,
            assignedById: req.user.userId,
          },
        });
      }
      // Fallback derivation: if the caller didn't supply an explicit
      // wellnessRole (e.g. the Staff Add modal's wellnessRoleType catalog
      // fetch hadn't returned yet, so deriveWellnessRole returned null),
      // derive it from the just-assigned RBAC role. No-op for
      // generic/travel tenants and no-op when wellnessRole already set.
      const synced = await syncWellnessRoleFromRbacRoles(tx, {
        userId: user.id,
        tenantId: req.user.tenantId,
        onlyIfEmpty: true,
      });
      if (synced && synced !== user.wellnessRole) user.wellnessRole = synced;

      // Reverse derivation: if the resulting wellnessRole maps to a
      // matching clinical RBAC role (DOCTOR / NURSE / TELECALLER) and
      // the user is still on USER / CUSTOMER, promote them. Heals the
      // "admin set wellnessRole=doctor via the form but only picked the
      // USER permission role → user appears in picker but has no
      // clinical permissions" case. No-op for ADMIN / MANAGER (won't
      // override an explicit privileged role) and for catalog-only keys
      // like 'professional' (no matching RBAC role to promote to).
      const promoted = await syncRbacRoleFromWellnessRole(tx, {
        userId: user.id,
        tenantId: req.user.tenantId,
      });
      if (promoted) {
        const promotedRole = await tx.role.findFirst({
          where: { tenantId: req.user.tenantId, key: promoted },
          select: { id: true, key: true, name: true, landingPath: true },
        });
        if (promotedRole) {
          user.__promotedRole = promotedRole;
        }
      }
      return user;
    });

    await writeAudit(
      "User",
      "CREATE",
      created.id,
      req.user.userId,
      req.user.tenantId,
      {
        targetEmail: created.email,
        role: created.role,
        wellnessRole: created.wellnessRole || null,
        rbacRoleId: rbacRole ? rbacRole.id : null,
        rbacRoleKey: rbacRole ? rbacRole.key : null,
      },
    ).catch((e) =>
      console.warn("[staff] audit User CREATE failed:", e.message),
    );

    let inviteSent = false;
    if (isGenericImport) {
      const token = crypto.randomBytes(32).toString('hex');
      await persistAdminToken(
        token,
        created.id,
        new Date(Date.now() + 24 * 3600000),
        inviteTokens,
      );
      const frontendBase = resolveFrontendBase(req);
      const inviteUrl = `${frontendBase}/reset-password?token=${encodeURIComponent(token)}`;
      await sendEmail(
        created.email,
        "You're invited to Globussoft CRM",
        `You've been invited to access Globussoft CRM. Set your password within 24 hours:\n\n${inviteUrl}`,
        `<p>You've been invited to access Globussoft CRM.</p><p><a href="${inviteUrl}">Set your password</a> within 24 hours.</p>`,
        { tenantId: req.user.tenantId, vertical: req.user.vertical },
      );
      inviteSent = true;
    }

    // If the reverse sync promoted the user to a clinical RBAC role,
    // echo THAT role (not the originally-picked one) so the frontend
    // row state matches DB state without a refetch. Strip the internal
    // marker before serialising.
    const { __promotedRole, ...createdClean } = created;
    const echoedRole = __promotedRole || rbacRole;
    res.status(201).json({
      ...createdClean,
      // Echo the assignment so the frontend can update its row state
      // without a refetch.
      primaryRole: echoedRole
        ? {
            id: echoedRole.id,
            key: echoedRole.key,
            name: echoedRole.name,
            landingPath: echoedRole.landingPath || null,
          }
        : null,
      ...(isGenericImport ? { inviteSent } : {}),
    });
  } catch (err) {
    if (err && err.code === "P2002") {
      return res
        .status(409)
        .json({ error: "A user with that email already exists." });
    }
    console.error("[staff] POST / failed:", err);
    res.status(500).json({ error: "Failed to create staff member." });
  }
});

// PUT /:id/role — update user role (ADMIN only)
router.put("/:id/role", requirePermission("staff", "update"), async (req, res) => {
  try {
    const { role } = req.body;

    if (!role || !VALID_ROLES.includes(role)) {
      return res
        .status(400)
        .json({
          error: `Invalid role. Must be one of: ${VALID_ROLES.join(", ")}`,
        });
    }

    const userId = parseInt(req.params.id, 10);

    // Prevent self-demotion
    if (req.user.userId === userId && role !== "ADMIN") {
      return res.status(400).json({ error: "Cannot change your own role." });
    }

    const target = await prisma.user.findFirst({
      where: { id: userId, tenantId: req.user.tenantId },
    });
    if (!target) return res.status(404).json({ error: "User not found." });
    const vertical = await getCallerVertical(req);
    if (role === "ADMIN" && target.role !== "ADMIN" && await tenantAdminLimitReached(req.user.tenantId, vertical)) {
      return adminLimitError(res, vertical);
    }

    const user = await prisma.user.update({
      where: { id: target.id },
      data: { role },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        createdAt: true,
      },
    });
    res.json(user);
  } catch (err) {
    if (err.code === "P2025") {
      return res.status(404).json({ error: "User not found." });
    }
    res.status(500).json({ error: "Failed to update role." });
  }
});

// PUT /:id — edit user fields (ADMIN only). #618 — Settings Staff Directory
// row-edit. Allows changing name, email, role, wellnessRole. Email uniqueness
// is enforced by Prisma's @unique constraint; we surface a 409 on collision.
router.put("/:id", requirePermission("staff", "update"), async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "Invalid user id." });
    }

    const target = await prisma.user.findFirst({
      where: { id: userId, tenantId: req.user.tenantId },
    });
    if (!target) return res.status(404).json({ error: "User not found." });

    const { name, email, password, role, wellnessRole, commissionProfileId, rbacRoleId, subBrandAccess, jobTitle, workNumber, mobileNumber, monthlySalary, dateOfJoining, reportingToId, defaultPipelineId } =
      req.body || {};
    const data = {};
    const changed = {};
    const vertical = await getCallerVertical(req);
    if (vertical === "wellness") {
      const wellnessFields = parseWellnessStaffFields({ mobileNumber, monthlySalary, dateOfJoining });
      if (wellnessFields.error) {
        return res.status(wellnessFields.error.status).json({
          error: wellnessFields.error.error,
          code: wellnessFields.error.code,
        });
      }
      Object.assign(data, wellnessFields.data);
      const hrFields = Object.keys(wellnessFields.data).filter((field) => field !== "phone");
      if (hrFields.length) changed.hrFieldsUpdated = hrFields;
    }
    if (vertical === "generic") {
      const references = await resolveGenericStaffReferences({
        tenantId: req.user.tenantId,
        targetUserId: target.id,
        reportingToId,
        defaultPipelineId,
      });
      if (references.status) {
        return res.status(references.status).json({ error: references.error, code: references.code });
      }
      if (jobTitle !== undefined) data.jobTitle = jobTitle ? String(jobTitle).trim() : null;
      if (workNumber !== undefined) data.workNumber = workNumber ? String(workNumber).trim() : null;
      if (mobileNumber !== undefined) data.phone = mobileNumber ? String(mobileNumber).trim() : null;
      if (references.reportingToId.supplied) data.reportingToId = references.reportingToId.value;
      if (references.defaultPipelineId.supplied) data.defaultPipelineId = references.defaultPipelineId.value;
    }
    // rbacRoleId handled outside the User.update because it lives on the
    // UserRole junction table. Validate up-front so we don't mutate User
    // and then fail the junction write.
    let nextRbacRoleId = undefined; // undefined = no change requested
    let validatedRbacRole = null;
    if (rbacRoleId !== undefined) {
      if (rbacRoleId === null || rbacRoleId === "") {
        nextRbacRoleId = null; // explicit clear
      } else {
        const roleIdNum = parseInt(rbacRoleId, 10);
        if (!Number.isInteger(roleIdNum) || roleIdNum <= 0) {
          return res.status(400).json({ error: "Invalid rbacRoleId." });
        }
        validatedRbacRole = await prisma.role.findFirst({
          where: { id: roleIdNum, tenantId: req.user.tenantId },
        });
        if (!validatedRbacRole) {
          return res
            .status(404)
            .json({ error: "Role not found in this tenant." });
        }
        if (
          validatedRbacRole.userType &&
          validatedRbacRole.userType !== "STAFF"
        ) {
          return res
            .status(400)
            .json({
              error: "Cannot assign a CUSTOMER role to a staff member.",
            });
        }
        nextRbacRoleId = roleIdNum;
      }
    }

    // #714 (HIGH): server-side validation. Name is REQUIRED when included
    // (no clearing-to-empty), email must look like an email when included.
    // Pre-fix the trim()-falsy path persisted `null` into User.name, and
    // any non-empty string was accepted as email — pen-test reproduced
    // with `not-email` and the row was silently corrupted.
    if (name !== undefined) {
      const nameErr = ensureStringLength(name, {
        field: "name",
        min: 1,
        max: 200,
        required: true,
        trim: true,
      });
      if (nameErr) return res.status(nameErr.status).json(nameErr);
      const trimmed = String(name).trim();
      if (trimmed !== target.name) {
        data.name = trimmed;
        changed.name = { from: target.name, to: data.name };
      }
    }
    if (email !== undefined) {
      const emailErr = ensureEmail(email, { required: true });
      if (emailErr) return res.status(emailErr.status).json(emailErr);
      const trimmed = String(email).trim();
      if (trimmed !== target.email) {
        data.email = trimmed;
        changed.email = { from: target.email, to: data.email };
      }
    }
    if (password !== undefined) {
      if (password === null || password === '') {
        return res.status(400).json({ error: "Password must be at least 6 characters." });
      }
      if (typeof password !== "string" || password.length < 6) {
        return res.status(400).json({ error: "Password must be at least 6 characters." });
      }
      data.password = await bcrypt.hash(password, 10);
      changed.password = { updated: true };
    }
    if (role !== undefined) {
      if (!VALID_ROLES.includes(role)) {
        return res
          .status(400)
          .json({
            error: `Invalid role. Must be one of: ${VALID_ROLES.join(", ")}`,
          });
      }
      if (role === "ADMIN" && target.role !== "ADMIN" && await tenantAdminLimitReached(req.user.tenantId, vertical)) {
        return adminLimitError(res, vertical);
      }
      // Prevent self-demotion (mirror PUT /:id/role guard)
      if (
        req.user.userId === userId &&
        role !== "ADMIN" &&
        target.role === "ADMIN"
      ) {
        return res.status(400).json({ error: "Cannot change your own role." });
      }
      if (role !== target.role) {
        data.role = role;
        changed.role = { from: target.role, to: role };
      }
    }
    if (wellnessRole !== undefined) {
      if (wellnessRole !== null) {
        const wrErr = await validateWellnessRole(req, wellnessRole);
        if (wrErr)
          return res
            .status(wrErr.status)
            .json({ error: wrErr.error, code: wrErr.code });
      }
      if (wellnessRole !== target.wellnessRole) {
        data.wellnessRole = wellnessRole;
        changed.wellnessRole = { from: target.wellnessRole, to: wellnessRole };
      }
    }
    // PRD Gap §1.5 — assign / clear a commission profile.
    if (commissionProfileId !== undefined) {
      const next =
        commissionProfileId == null || commissionProfileId === ""
          ? null
          : parseInt(commissionProfileId, 10);
      if (next !== null && (!Number.isInteger(next) || next <= 0)) {
        return res.status(400).json({ error: "Invalid commissionProfileId." });
      }
      if (next !== null) {
        // Verify the profile belongs to the same tenant.
        const profile = await prisma.commissionProfile.findFirst({
          where: { id: next, tenantId: req.user.tenantId },
        });
        if (!profile)
          return res
            .status(404)
            .json({ error: "Commission profile not found." });
      }
      if (next !== target.commissionProfileId) {
        data.commissionProfileId = next;
        changed.commissionProfileId = {
          from: target.commissionProfileId,
          to: next,
        };
      }
    }
    // Travel-only (Q25): re-scope this staff member's sub-brand access. Gated on
    // the tenant vertical so a stray field can never alter generic/wellness rows.
    if (subBrandAccess !== undefined) {
      if (vertical === "travel") {
        const sba = normalizeSubBrandAccess(subBrandAccess);
        if (sba.set && sba.value !== target.subBrandAccess) {
          data.subBrandAccess = sba.value;
          changed.subBrandAccess = { from: target.subBrandAccess, to: sba.value };
        }
      }
    }

    // rbacRoleId is the only field that lives outside the User table, so
    // it's handled separately. Snapshot whether the RBAC role actually
    // changed so we can audit + skip-no-op without an extra UserRole read.
    const currentRbacRow =
      nextRbacRoleId !== undefined
        ? await prisma.userRole.findFirst({
            where: { userId: target.id },
            orderBy: { assignedAt: "desc" },
          })
        : null;
    const currentRbacRoleId = currentRbacRow ? currentRbacRow.roleId : null;
    const rbacRoleChanged =
      nextRbacRoleId !== undefined && nextRbacRoleId !== currentRbacRoleId;

    if (Object.keys(data).length === 0 && !rbacRoleChanged) {
      // No-op edit — return current row without writing audit.
      return res.json({
        id: target.id,
        email: target.email,
        name: target.name,
        role: target.role,
        wellnessRole: target.wellnessRole,
        commissionProfileId: target.commissionProfileId,
        createdAt: target.createdAt,
        deactivatedAt: target.deactivatedAt,
      });
    }

    let user;
    try {
      // Wrap the User.update + UserRole swap in a transaction so a failure
      // on either half rolls back. Single-role-per-user is application-
      // enforced: deleteMany existing rows then create the new one.
      user = await prisma.$transaction(async (tx) => {
        const updated =
          Object.keys(data).length === 0
            ? target
            : await tx.user.update({
                where: { id: target.id },
                data,
                select: {
                  id: true,
                  email: true,
                  name: true,
                  role: true,
                  wellnessRole: true,
                  commissionProfileId: true,
                  createdAt: true,
                  deactivatedAt: true,
                },
              });

        if (rbacRoleChanged) {
          await tx.userRole.deleteMany({ where: { userId: target.id } });
          if (nextRbacRoleId !== null) {
            await tx.userRole.create({
              data: {
                userId: target.id,
                roleId: nextRbacRoleId,
                assignedById: req.user.userId,
              },
            });
          }
          changed.rbacRoleId = { from: currentRbacRoleId, to: nextRbacRoleId };
        }

        // Fallback derivation when the body didn't carry an explicit
        // wellnessRole and the RBAC role just changed (e.g. the Staff
        // Edit modal's catalog fetch raced the save, so the frontend
        // posted wellnessRole=null). Pre-fix: the Doctor RBAC role was
        // applied but wellnessRole stayed null → user was promoted in
        // Roles & Permissions but never appeared in the bookable doctors
        // dropdown. Restricted to onlyIfEmpty so an admin who explicitly
        // set wellnessRole via the form keeps their choice.
        if (rbacRoleChanged && wellnessRole == null) {
          const synced = await syncWellnessRoleFromRbacRoles(tx, {
            userId: target.id,
            tenantId: req.user.tenantId,
            onlyIfEmpty: true,
          });
          if (synced !== updated.wellnessRole) {
            updated.wellnessRole = synced;
            changed.wellnessRole = {
              from: target.wellnessRole,
              to: synced,
              derived: true,
            };
          }
        }

        // Reverse derivation: if the user's final wellnessRole maps to a
        // matching clinical RBAC role (DOCTOR / NURSE / TELECALLER) and
        // they're still on USER / CUSTOMER, promote them so the clinical
        // permission grants follow the clinical tag. Won't override
        // ADMIN / MANAGER. Fires on EITHER side of the change: admin set
        // wellnessRole='doctor' explicitly OR the forward sync derived
        // it above — either way the RBAC role should converge.
        const promoted = await syncRbacRoleFromWellnessRole(tx, {
          userId: target.id,
          tenantId: req.user.tenantId,
        });
        if (promoted) {
          const promotedRole = await tx.role.findFirst({
            where: { tenantId: req.user.tenantId, key: promoted },
            select: { id: true, key: true, name: true, landingPath: true },
          });
          if (promotedRole) {
            updated.__promotedRole = promotedRole;
            changed.rbacRoleId = {
              from: changed.rbacRoleId?.from ?? currentRbacRoleId,
              to: promotedRole.id,
              derived: true,
            };
          }
        }

        return updated;
      });
    } catch (err) {
      if (err.code === "P2002") {
        return res.status(409).json({ error: "Email already in use." });
      }
      throw err;
    }

    await writeAudit(
      "User",
      "EDIT",
      user.id,
      req.user.userId,
      req.user.tenantId,
      {
        targetUserId: user.id,
        targetEmail: user.email,
        changed,
      },
    );

    // Echo the resolved RBAC role on the response so the staff list can
    // update its row state without a refetch. If the reverse sync
    // promoted the user (e.g. wellnessRole=doctor → DOCTOR role), echo
    // THAT role so the row reflects the actual final state.
    const { __promotedRole, ...userClean } = user;
    const echoedRbacRole = (() => {
      if (__promotedRole) return __promotedRole;
      if (nextRbacRoleId === undefined) {
        // RBAC role not part of this PUT — surface the current assignment
        // from the snapshot read above.
        return currentRbacRow && validatedRbacRole === null
          ? { id: currentRbacRoleId }
          : null;
      }
      if (validatedRbacRole) {
        return {
          id: validatedRbacRole.id,
          key: validatedRbacRole.key,
          name: validatedRbacRole.name,
          landingPath: validatedRbacRole.landingPath || null,
        };
      }
      return null; // explicit clear
    })();

    res.json({ ...userClean, primaryRole: echoedRbacRole });
  } catch (err) {
    if (err.code === "P2025") {
      return res.status(404).json({ error: "User not found." });
    }
    res.status(500).json({ error: "Failed to update user." });
  }
});

// PATCH /:id — currently only the deactivate / reactivate toggle. #618 —
// reversible alternative to DELETE. Body: `{ active: false }` sets
// deactivatedAt = now(); `{ active: true }` clears it.
router.patch("/:id", requirePermission("staff", "update"), async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "Invalid user id." });
    }

    if (req.user.userId === userId) {
      return res
        .status(400)
        .json({ error: "Cannot deactivate your own account." });
    }

    const { active } = req.body || {};
    if (typeof active !== "boolean") {
      return res
        .status(400)
        .json({ error: "Body must include { active: boolean }." });
    }

    const target = await prisma.user.findFirst({
      where: { id: userId, tenantId: req.user.tenantId },
    });
    if (!target) return res.status(404).json({ error: "User not found." });

    const user = await prisma.user.update({
      where: { id: target.id },
      data: { deactivatedAt: active ? null : new Date(), sessionVersion: { increment: 1 } },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        wellnessRole: true,
        commissionProfileId: true,
        createdAt: true,
        deactivatedAt: true,
        sessionVersion: true,
      },
    });

    await writeAudit(
      "User",
      active ? "REACTIVATE" : "DEACTIVATE",
      user.id,
      req.user.userId,
      req.user.tenantId,
      {
        targetUserId: user.id,
        targetEmail: user.email,
      },
    );

    res.json(user);
  } catch (err) {
    if (err.code === "P2025") {
      return res.status(404).json({ error: "User not found." });
    }
    res.status(500).json({ error: "Failed to update user." });
  }
});

// POST /:id/reset-password — admin-triggered password reset. Generates a
// 1-hour token, emails the link to the user, writes an audit row. Token
// itself is NEVER returned in the response (#526 hardening — same shape as
// /api/auth/forgot-password). Returns 200 + a tokenIssued boolean so the UI
// can confirm.
router.post("/:id/reset-password", requirePermission("staff", "update"), async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "Invalid user id." });
    }

    const target = await prisma.user.findFirst({
      where: { id: userId, tenantId: req.user.tenantId },
    });
    if (!target) return res.status(404).json({ error: "User not found." });

    const token = crypto.randomBytes(32).toString("hex");
    await prisma.user.update({
      where: { id: target.id },
      data: { sessionVersion: { increment: 1 } },
    });
    // Persist to the SHARED DB store (consumed by /api/auth/reset-password) +
    // keep the legacy Map for __testHooks.
    await persistAdminToken(token, target.id, new Date(Date.now() + 3600000), adminResetTokens);

    const frontendBase = resolveFrontendBase(req);
    const resetUrl = `${frontendBase}/reset-password?token=${encodeURIComponent(token)}`;

    // Fire-and-forget — never block the admin's UI on SendGrid latency.
    sendEmail(
      target.email,
      "Your Globussoft CRM password has been reset",
      `An admin has triggered a password reset for your account. Click this link (valid 1 hour) to choose a new password:\n\n${resetUrl}\n\nIf you weren't expecting this, contact your administrator.`,
      `<p>An admin has triggered a password reset for your account.</p><p><a href="${resetUrl}">Choose a new password</a> (valid 1 hour).</p>`,
      { tenantId: req.user.tenantId, vertical: req.user.vertical },
    ).catch(() => {});

    await writeAudit(
      "User",
      "PASSWORD_RESET",
      target.id,
      req.user.userId,
      req.user.tenantId,
      {
        targetUserId: target.id,
        targetEmail: target.email,
        via: "admin-trigger",
      },
    );

    res.json({
      status: "ok",
      code: "PASSWORD_RESET_LINK_SENT",
      tokenIssued: true,
    });
  } catch (_err) {
    res.status(500).json({ error: "Failed to issue password reset." });
  }
});

// POST /:id/resend-invite — re-send the welcome invite email. Same shape as
// reset-password but a different audit action and a different email body.
// Useful when the original invite landed in spam / was deleted before the
// user enrolled.
router.post("/:id/resend-invite", requirePermission("staff", "update"), async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: "Invalid user id." });
    }

    const target = await prisma.user.findFirst({
      where: { id: userId, tenantId: req.user.tenantId },
    });
    if (!target) return res.status(404).json({ error: "User not found." });

    const token = crypto.randomBytes(32).toString("hex");
    await persistAdminToken(token, target.id, new Date(Date.now() + 24 * 3600000), inviteTokens);

    const frontendBase = resolveFrontendBase(req);
    const inviteUrl = `${frontendBase}/reset-password?token=${encodeURIComponent(token)}`;

    sendEmail(
      target.email,
      "You're invited to Globussoft CRM",
      `You've been invited to access Globussoft CRM. Click this link to set your password and sign in (valid 24 hours):\n\n${inviteUrl}\n\nIf you weren't expecting this, you can safely ignore this email.`,
      `<p>You've been invited to access Globussoft CRM.</p><p><a href="${inviteUrl}">Set your password</a> to get started (valid 24 hours).</p>`,
      { tenantId: req.user.tenantId, vertical: req.user.vertical },
    ).catch(() => {});

    await writeAudit(
      "User",
      "INVITE_RESEND",
      target.id,
      req.user.userId,
      req.user.tenantId,
      {
        targetUserId: target.id,
        targetEmail: target.email,
      },
    );

    res.json({ status: "ok", code: "INVITE_RESENT" });
  } catch (_err) {
    res.status(500).json({ error: "Failed to resend invite." });
  }
});

// DELETE /:id — delete user (ADMIN only)
router.delete("/:id", requirePermission("staff", "delete"), async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);

    // Prevent self-deletion
    if (req.user.userId === userId) {
      return res.status(400).json({ error: "Cannot delete your own account." });
    }

    const target = await prisma.user.findFirst({
      where: { id: userId, tenantId: req.user.tenantId },
    });
    if (!target) return res.status(404).json({ error: "User not found." });

    // #323: refuse to delete the tenant OWNER. The owner is the sole user with
    // userType=OWNER (set during signup); managers/admins must not be able to
    // remove them, regardless of RBAC role.
    if (target.userType === "OWNER") {
      return res
        .status(403)
        .json({
          error: "Cannot delete the tenant owner.",
          code: "OWNER_PROTECTED",
        });
    }

    await prisma.user.delete({
      where: { id: target.id },
    });
    res.status(204).end(); // #550: DELETE → 204 No Content
  } catch (err) {
    if (err.code === "P2025") {
      return res.status(404).json({ error: "User not found." });
    }
    res.status(500).json({ error: "Failed to delete user." });
  }
});

// ───────────────────────────────────────────────────────────────────
// PRD Gap §1.5 — Commission profiles
//
// Tenant-scoped commission rule sets. Mounted under /api/staff/commission-
// profiles. ADMIN-only (mirrors the staff edit/delete endpoints — payroll
// rules are sensitive). The User.commissionProfileId FK is set via the
// PUT /api/staff/:id endpoint above (we extended its data block to accept
// `commissionProfileId`); CRUD here only manages the profile rows.
// ───────────────────────────────────────────────────────────────────

const VALID_COMMISSION_BASIS = [
  "PER_SERVICE",
  "PER_PRODUCT",
  "REVENUE_PERCENT",
  "FLAT_PER_INVOICE",
];
const VALID_COMMISSION_PERIOD = ["MONTHLY", "QUARTERLY", "YEARLY"];

function validateCommissionRate({ basis = "REVENUE_PERCENT", percentage, flatAmount }) {
  const hasPercentage = percentage !== undefined && percentage !== null && percentage !== "";
  const hasFlat = flatAmount !== undefined && flatAmount !== null && flatAmount !== "";
  if (hasPercentage && hasFlat) return "Set either percentage or flatAmount, not both";
  if (basis === "REVENUE_PERCENT" && !hasPercentage) return "REVENUE_PERCENT requires percentage";
  if (basis === "FLAT_PER_INVOICE" && !hasFlat) return "FLAT_PER_INVOICE requires flatAmount";
  if (!hasPercentage && !hasFlat) return "either percentage or flatAmount must be set";
  return null;
}

function validateCommissionBody(body, { partial = false } = {}) {
  const errors = [];
  if (!partial || body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim())
      errors.push("name is required");
  }
  if (
    body.basis !== undefined &&
    !VALID_COMMISSION_BASIS.includes(body.basis)
  ) {
    errors.push(`basis must be one of: ${VALID_COMMISSION_BASIS.join(", ")}`);
  }
  // percentage / flatAmount: at least one is required on create. Validate ranges.
  const pct = body.percentage;
  const flat = body.flatAmount;
  if (pct !== undefined && pct !== null) {
    const n = Number(pct);
    if (!Number.isFinite(n) || n < 0 || n > 100)
      errors.push("percentage must be 0..100");
  }
  if (flat !== undefined && flat !== null) {
    const n = Number(flat);
    if (!Number.isFinite(n) || n < 0) errors.push("flatAmount must be >= 0");
  }
  if (
    !partial &&
    (pct == null || pct === "") &&
    (flat == null || flat === "")
  ) {
    errors.push("either percentage or flatAmount must be set");
  }
  if (!partial) {
    const rateError = validateCommissionRate(body);
    if (rateError && !errors.includes(rateError)) errors.push(rateError);
  }
  if (
    body.period !== undefined &&
    body.period !== null &&
    body.period !== "" &&
    !VALID_COMMISSION_PERIOD.includes(body.period)
  ) {
    errors.push(`period must be one of: ${VALID_COMMISSION_PERIOD.join(", ")}`);
  }
  const hasPeriodStart = body.periodStart !== undefined && body.periodStart !== null && body.periodStart !== "";
  const hasPeriodEnd = body.periodEnd !== undefined && body.periodEnd !== null && body.periodEnd !== "";
  if (hasPeriodStart) {
    const d = new Date(body.periodStart);
    if (Number.isNaN(d.getTime())) errors.push("periodStart must be a valid date");
  }
  if (hasPeriodEnd) {
    const d = new Date(body.periodEnd);
    if (Number.isNaN(d.getTime())) errors.push("periodEnd must be a valid date");
  }
  if ((hasPeriodStart || hasPeriodEnd) && !(hasPeriodStart && hasPeriodEnd)) {
    errors.push("periodStart and periodEnd must both be set");
  }
  if (hasPeriodStart && hasPeriodEnd) {
    const start = new Date(body.periodStart);
    const end = new Date(body.periodEnd);
    if (start.getTime() >= end.getTime()) {
      errors.push("periodStart must be before periodEnd");
    }
  }
  const { currentMonthStart, maxWindowEnd } = getGoalWindowBounds();
  if (hasPeriodStart) {
    const startKey = toDateInputKey(body.periodStart);
    if (startKey && startKey < currentMonthStart) {
      errors.push("periodStart cannot be before the current month");
    }
    if (startKey && startKey > maxWindowEnd) {
      errors.push("periodStart cannot be more than one year from the current month");
    }
  }
  if (hasPeriodEnd) {
    const endKey = toDateInputKey(body.periodEnd);
    if (endKey && endKey < currentMonthStart) {
      errors.push("periodEnd cannot be before the current month");
    }
    if (endKey && endKey > maxWindowEnd) {
      errors.push("periodEnd cannot be more than one year from the current month");
    }
  }
  return errors;
}

// GET /commission-profiles — list (admin only)
router.get("/commission-profiles", commissionProfileGate("read"), async (req, res) => {
  try {
    const rows = await prisma.commissionProfile.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
    });
    res.json(rows);
  } catch (err) {
    console.error("[staff][commission-profiles][list]", err);
    res.status(500).json({ error: "Failed to fetch commission profiles." });
  }
});

// POST /commission-profiles — create (admin only)
router.post("/commission-profiles", commissionProfileGate("write"), async (req, res) => {
  try {
    const errors = validateCommissionBody(req.body || {}, { partial: false });
    if (errors.length)
      return res.status(400).json({ error: errors.join("; ") });

    const { name, percentage, flatAmount, basis, period, periodStart, periodEnd, appliesToCategory, appliesToProduct, isActive } =
      req.body;
    const row = await prisma.commissionProfile.create({
      data: {
        tenantId: req.user.tenantId,
        name: String(name).trim(),
        percentage:
          percentage == null || percentage === "" ? null : String(percentage),
        flatAmount:
          flatAmount == null || flatAmount === "" ? null : String(flatAmount),
        basis: basis || "REVENUE_PERCENT",
        period: period || null,
        periodStart: periodStart ? new Date(periodStart) : null,
        periodEnd: periodEnd ? new Date(periodEnd) : null,
        appliesToCategory: appliesToCategory || null,
        appliesToProduct: appliesToProduct || null,
        isActive: isActive === false ? false : true,
      },
    });
    await writeAudit(
      "CommissionProfile",
      "CREATE",
      row.id,
      req.user.userId,
      req.user.tenantId,
      {
        name: row.name,
        basis: row.basis,
      },
    );
    res.status(201).json(row);
  } catch (err) {
    if (err.code === "P2002")
      return res
        .status(409)
        .json({ error: "A commission profile with that name already exists." });
    console.error("[staff][commission-profiles][create]", err);
    res.status(500).json({ error: "Failed to create commission profile." });
  }
});

// PUT /commission-profiles/:id — update (admin only)
router.put(
  "/commission-profiles/:id",
  commissionProfileGate("update"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isInteger(id) || id <= 0)
        return res.status(400).json({ error: "Invalid id." });
      const existing = await prisma.commissionProfile.findFirst({
        where: { id, tenantId: req.user.tenantId },
      });
      if (!existing)
        return res.status(404).json({ error: "Commission profile not found." });

      const errors = validateCommissionBody(req.body || {}, { partial: true });
      const rateError = validateCommissionRate({ ...existing, ...req.body });
      if (rateError) errors.push(rateError);
      if (errors.length)
        return res.status(400).json({ error: errors.join("; ") });

      const {
        name,
        percentage,
        flatAmount,
        basis,
        period,
        periodStart,
        periodEnd,
        appliesToCategory,
        appliesToProduct,
        isActive,
      } = req.body || {};
      const data = {};
      if (name !== undefined) data.name = String(name).trim();
      if (percentage !== undefined)
        data.percentage =
          percentage == null || percentage === "" ? null : String(percentage);
      if (flatAmount !== undefined)
        data.flatAmount =
          flatAmount == null || flatAmount === "" ? null : String(flatAmount);
      if (basis !== undefined) data.basis = basis;
      if (period !== undefined) data.period = period || null;
      if (periodStart !== undefined)
        data.periodStart = periodStart ? new Date(periodStart) : null;
      if (periodEnd !== undefined)
        data.periodEnd = periodEnd ? new Date(periodEnd) : null;
      if (appliesToCategory !== undefined)
        data.appliesToCategory = appliesToCategory || null;
      if (appliesToProduct !== undefined)
        data.appliesToProduct = appliesToProduct || null;
      if (isActive !== undefined) data.isActive = Boolean(isActive);

      const row = await prisma.commissionProfile.update({
        where: { id },
        data,
      });
      await writeAudit(
        "CommissionProfile",
        "UPDATE",
        row.id,
        req.user.userId,
        req.user.tenantId,
        { id },
      );
      res.json(row);
    } catch (err) {
      if (err.code === "P2002")
        return res
          .status(409)
          .json({
            error: "A commission profile with that name already exists.",
          });
      if (err.code === "P2025")
        return res.status(404).json({ error: "Commission profile not found." });
      console.error("[staff][commission-profiles][update]", err);
      res.status(500).json({ error: "Failed to update commission profile." });
    }
  },
);

// DELETE /commission-profiles/:id — delete (admin only). Cascading FK
// nulls User.commissionProfileId on every assigned user (SetNull).
router.delete(
  "/commission-profiles/:id",
  commissionProfileGate("delete"),
  async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isInteger(id) || id <= 0)
        return res.status(400).json({ error: "Invalid id." });
      const existing = await prisma.commissionProfile.findFirst({
        where: { id, tenantId: req.user.tenantId },
      });
      if (!existing)
        return res.status(404).json({ error: "Commission profile not found." });

      await prisma.commissionProfile.delete({ where: { id } });
      await writeAudit(
        "CommissionProfile",
        "DELETE",
        id,
        req.user.userId,
        req.user.tenantId,
        { name: existing.name },
      );
      res.status(204).end();
    } catch (err) {
      if (err.code === "P2025")
        return res.status(404).json({ error: "Commission profile not found." });
      console.error("[staff][commission-profiles][delete]", err);
      res.status(500).json({ error: "Failed to delete commission profile." });
    }
  },
);

// ───────────────────────────────────────────────────────────────────
// PRD Gap §1.6 — Staff revenue goals
//
// Per-user, per-period revenue target. Distinct from generic Quota.
// achievedAmount is computed on GET as SUM(Sale.total) over the period
// where Sale.cashierId = userId AND Sale.status = 'COMPLETED'. The
// stored achievedAmount column is kept for cron / payroll consumers
// that don't want to re-aggregate; we update it on read so it's
// always fresh enough for the dashboard widget.
// ───────────────────────────────────────────────────────────────────

const VALID_GOAL_PERIOD = ["MONTHLY", "QUARTERLY", "YEARLY"];
const VALID_GOAL_SCOPE = ["ALL", "SERVICE", "PRODUCT", "MEMBERSHIP"];

function validateGoalBody(body, { partial = false } = {}) {
  const errors = [];
  const { currentMonthStart, maxWindowEnd } = getGoalWindowBounds();
  // PRD Gap §1.6 follow-up: stripDangerous deletes req.body.userId, so we
  // accept `targetUserId` (non-stripped name per the CLAUDE.md standing rule).
  // Legacy `userId` in body would silently be dropped — caller must use
  // targetUserId. The ESLint no-restricted-syntax rule enforces this on
  // future writes; the helper here is the runtime backstop.
  const inputUserId =
    body.targetUserId !== undefined ? body.targetUserId : body.userId;
  if (!partial || inputUserId !== undefined) {
    const uid = parseInt(inputUserId, 10);
    if (!Number.isInteger(uid) || uid <= 0)
      errors.push("targetUserId is required (positive integer)");
  }
  if (body.period !== undefined && !VALID_GOAL_PERIOD.includes(body.period)) {
    errors.push(`period must be one of: ${VALID_GOAL_PERIOD.join(", ")}`);
  }
  if (body.scope !== undefined && !VALID_GOAL_SCOPE.includes(body.scope)) {
    errors.push(`scope must be one of: ${VALID_GOAL_SCOPE.join(", ")}`);
  }
  if (!partial || body.targetAmount !== undefined) {
    const n = Number(body.targetAmount);
    if (!Number.isFinite(n) || n < 0) errors.push("targetAmount must be >= 0");
  }
  if (!partial || body.periodStart !== undefined) {
    const startKey = toDateInputKey(body.periodStart);
    if (!startKey) errors.push("periodStart must be a valid date");
    else {
      if (startKey < currentMonthStart) {
        errors.push("periodStart cannot be before the current month");
      }
      if (startKey > maxWindowEnd) {
        errors.push("periodStart cannot be more than one year from the current month");
      }
    }
  }
  if (!partial || body.periodEnd !== undefined) {
    const endKey = toDateInputKey(body.periodEnd);
    if (!endKey) errors.push("periodEnd must be a valid date");
    else {
      if (endKey < currentMonthStart) {
        errors.push("periodEnd cannot be before the current month");
      }
      if (endKey > maxWindowEnd) {
        errors.push("periodEnd cannot be more than one year from the current month");
      }
    }
  }
  if ((!partial || body.periodStart !== undefined) && (!partial || body.periodEnd !== undefined) && body.periodStart && body.periodEnd) {
    const startKey = toDateInputKey(body.periodStart);
    const endKey = toDateInputKey(body.periodEnd);
    if (startKey && endKey && startKey >= endKey) {
      errors.push("periodStart must be before periodEnd");
    }
  }
  return errors;
}

// Compute SUM(Sale.total) + SUM(visit-linked Payment.amount) for a userId in
// [periodStart, periodEnd]. Returns a Number; 0 on empty/error so the UI
// can render "₹0 / ₹50,000".
//
// Payment path: a successful online payment tied to an invoice whose visit
// was diagnosed by this staff member counts as service revenue, so the goal
// bar fills when patients pay for that doctor's appointments.
async function computeAchievedAmount(
  tenantId,
  userId,
  periodStart,
  periodEnd,
  scope,
  _scopeFilter,
) {
  try {
    let achieved = 0;
    const where = {
      tenantId,
      cashierId: userId,
      status: "COMPLETED",
      createdAt: { gte: periodStart, lt: periodEnd },
    };
    // For scope filtering, we'd join on SaleLineItem; ALL is the common case.
    // SERVICE / PRODUCT / MEMBERSHIP narrow via lineItems.lineType match.
    if (scope && scope !== "ALL") {
      // Aggregate over SaleLineItem joined to Sale by sale.cashierId etc.
      const rows = await prisma.saleLineItem.findMany({
        where: {
          tenantId,
          lineType: scope,
          sale: where,
        },
        select: { lineTotal: true },
      });
      achieved = rows.reduce((acc, r) => acc + Number(r.lineTotal || 0), 0);
    } else {
      const agg = await prisma.sale.aggregate({
        where,
        _sum: { total: true },
      });
      achieved = Number(agg._sum.total || 0);
    }

    // Add successful visit-linked payments for ALL and SERVICE goals.
    // Wellness-visit payments are service revenue, so they count toward the
    // diagnosing doctor's achievement.
    if (!scope || scope === "ALL" || scope === "SERVICE") {
      try {
        const invoices = await prisma.invoice.findMany({
          where: {
            tenantId,
            visit: { doctorId: userId },
          },
          select: { id: true },
        });
        const invoiceIds = invoices.map((i) => i.id).filter(Boolean);
        if (invoiceIds.length > 0) {
          const paymentAgg = await prisma.payment.aggregate({
            where: {
              tenantId,
              invoiceId: { in: invoiceIds },
              status: "SUCCESS",
              paidAt: { gte: periodStart, lt: periodEnd },
            },
            _sum: { amount: true },
          });
          achieved += Number(paymentAgg._sum.amount || 0);
        }
      } catch (err) {
        console.error("[staff][revenue-goals][computeAchievedPayments]", err);
      }
    }

    return achieved;
  } catch (err) {
    console.error("[staff][revenue-goals][computeAchieved]", err);
    return 0;
  }
}

// Live aggregation for Commission Profiles → Historical Data. Assigned active
// profiles define commission periods; revenue goals still supply historical
// periods for staff without a profile. The estimate uses POS + successful
// visit payments and is never stored as a payroll disbursement.
async function computeCommissionDataForPeriod(
  tenantId,
  user,
  periodStart,
  periodEnd,
  profile = null,
) {
  const userId = user.id;
  const employeeName = user.name || user.email || "Unknown";

  let serviceRevenue = 0;
  let productRevenue = 0;
  let packageRevenue = 0;
  let membershipRevenue = 0;
  let giftcardRevenue = 0;
  let discount = 0;
  let eligibleServiceRevenue = 0;
  let eligibleProductRevenue = 0;
  let eligibleServiceCount = 0;
  let eligibleProductCount = 0;
  let invoiceCount = 0;
  let commissionUnavailable = false;

  try {
    const sales = await prisma.sale.findMany({
      where: {
        tenantId,
        cashierId: userId,
        status: "COMPLETED",
        createdAt: { gte: periodStart, lt: periodEnd },
      },
      include: { lineItems: true },
    });
    invoiceCount = sales.length;

    let serviceCategories = new Map();
    if (profile?.basis === "PER_SERVICE" && profile.appliesToCategory) {
      const serviceIds = [...new Set(sales.flatMap((sale) =>
        (sale.lineItems || []).filter((item) => item.lineType === "SERVICE").map((item) => item.refId),
      ))];
      if (serviceIds.length) {
        try {
          const services = await prisma.service.findMany({
            where: { tenantId, id: { in: serviceIds } },
            select: { id: true, category: true },
          });
          serviceCategories = new Map(services.map((service) => [service.id, service.category]));
          if (serviceIds.some((id) => !serviceCategories.has(id))) commissionUnavailable = true;
        } catch (error) {
          console.error("[staff][commission-data][serviceCategory]", error);
          commissionUnavailable = true;
        }
      }
    }

    for (const sale of sales) {
      // Sale.discountTotal includes line discounts, while lineTotal has already
      // had those deducted. Subtract only the remaining order discount here.
      const lineDiscounts = (sale.lineItems || []).reduce((sum, item) => sum + Number(item.lineDiscount || 0), 0);
      const orderDiscount = Math.max(0, Number(sale.discountTotal || 0) - lineDiscounts);
      discount += orderDiscount;
      const saleGross = (sale.lineItems || []).reduce((sum, item) => sum + Number(item.lineTotal || 0), 0);
      let serviceBase = 0;
      let productBase = 0;
      for (const item of sale.lineItems || []) {
        const amount = Number(item.lineTotal || 0);
        switch (item.lineType) {
          case "SERVICE":
            serviceRevenue += amount;
            if (!profile?.appliesToCategory || serviceCategories.get(item.refId) === profile.appliesToCategory) {
              serviceBase += amount;
              eligibleServiceCount += Number(item.quantity || 1);
            }
            break;
          case "PRODUCT":
            productRevenue += amount;
            if (!profile?.appliesToProduct || item.name === profile.appliesToProduct) {
              productBase += amount;
              eligibleProductCount += Number(item.quantity || 1);
            }
            break;
          case "PACKAGE":
            packageRevenue += amount;
            break;
          case "MEMBERSHIP":
            membershipRevenue += amount;
            break;
          case "GIFTCARD":
            giftcardRevenue += amount;
            break;
          default:
            break;
        }
      }
      // POS line totals already include line discounts. Allocate any sale-level
      // discount proportionally so percentage commission uses paid revenue.
      const discountRate = saleGross > 0 ? Math.min(1, orderDiscount / saleGross) : 0;
      eligibleServiceRevenue += serviceBase * (1 - discountRate);
      eligibleProductRevenue += productBase * (1 - discountRate);
    }
  } catch (err) {
    console.error("[staff][commission-data][saleAgg]", err);
    throw err;
  }

  // Successful visit-linked payments count as service revenue for the doctor
  // who diagnosed the visit — same rule as revenue goals.
  try {
    const needsServiceCategory = profile?.basis === "PER_SERVICE" && !!profile.appliesToCategory;
    const invoices = await prisma.invoice.findMany({
      where: { tenantId, visit: { doctorId: userId } },
      select: needsServiceCategory
        ? { id: true, visit: { select: { service: { select: { category: true } } } } }
        : { id: true },
    });
    if (needsServiceCategory && invoices.some((invoice) => !invoice.visit?.service)) {
      commissionUnavailable = true;
    }
    const invoiceIds = invoices.map((i) => i.id).filter(Boolean);
    if (invoiceIds.length > 0) {
      const paymentAgg = await prisma.payment.aggregate({
        where: {
          tenantId,
          invoiceId: { in: invoiceIds },
          status: "SUCCESS",
          paidAt: { gte: periodStart, lt: periodEnd },
        },
        _sum: { amount: true },
      });
      const paymentRevenue = Number(paymentAgg._sum.amount || 0);
      serviceRevenue += paymentRevenue;
      if (profile?.basis === "PER_SERVICE") {
        if (needsServiceCategory) {
          const matchingIds = invoices.filter((invoice) => invoice.visit?.service?.category === profile.appliesToCategory).map((invoice) => invoice.id);
          if (matchingIds.length) {
            const matchingAgg = await prisma.payment.aggregate({
              where: { tenantId, invoiceId: { in: matchingIds }, status: "SUCCESS", paidAt: { gte: periodStart, lt: periodEnd } },
              _sum: { amount: true },
            });
            eligibleServiceRevenue += Number(matchingAgg._sum.amount || 0);
          }
        } else {
          eligibleServiceRevenue += paymentRevenue;
        }
      }
      if ((profile?.basis === "PER_SERVICE" && profile.flatAmount != null) || profile?.basis === "FLAT_PER_INVOICE") {
        const countedIds = needsServiceCategory
          ? invoices.filter((invoice) => invoice.visit?.service?.category === profile.appliesToCategory).map((invoice) => invoice.id)
          : invoiceIds;
        if (countedIds.length) {
          const paidInvoices = await prisma.payment.findMany({
            where: { tenantId, invoiceId: { in: countedIds }, status: "SUCCESS", paidAt: { gte: periodStart, lt: periodEnd } },
            distinct: ["invoiceId"],
            select: { invoiceId: true },
          });
          invoiceCount += paidInvoices.length;
          if (profile?.basis === "PER_SERVICE") eligibleServiceCount += paidInvoices.length;
        }
      }
    }
  } catch (err) {
    console.error("[staff][commission-data][paymentAgg]", err);
    throw err;
  }

  const totalSales =
    serviceRevenue +
    productRevenue +
    packageRevenue +
    membershipRevenue +
    giftcardRevenue;
  const netSales = totalSales - discount;
  const calculated = commissionUnavailable ? null : calculateCommission(profile, {
    netSales,
    serviceRevenue: eligibleServiceRevenue,
    productRevenue: eligibleProductRevenue,
    serviceCount: eligibleServiceCount,
    productCount: eligibleProductCount,
    invoiceCount,
  });

  return {
    employeeName,
    periodStart,
    periodEnd,
    serviceRevenue,
    productRevenue,
    packageRevenue,
    membershipRevenue,
    giftcardRevenue,
    totalSales,
    discount,
    netSales,
    commissionProfile: profile ? { id: profile.id, name: profile.name, basis: profile.basis } : null,
    commissionableAmount: calculated?.commissionableAmount ?? null,
    commission: calculated?.commission ?? null,
  };
}

const revenueGoalReadGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN", "MANAGER", "USER"],
  [{ module: "wellness_revenue_goals", action: "read" }],
);
const revenueGoalWriteGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN"],
  [{ module: "wellness_revenue_goals", action: "write" }],
);
const revenueGoalUpdateGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN"],
  [{ module: "wellness_revenue_goals", action: "update" }],
);
const revenueGoalDeleteGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN"],
  [{ module: "wellness_revenue_goals", action: "delete" }],
);

// A Wellness role with goals.read can review all staff goals. Other roles
// keep the legacy self-only view outside Wellness.
router.get("/revenue-goals", revenueGoalReadGate, async (req, res) => {
  try {
    const vertical = await getCallerVertical(req);
    const isPrivileged = vertical === "wellness"
      ? await userHasPermission(req.user, "wellness_revenue_goals", "read")
      : req.user.role === "ADMIN" || req.user.role === "MANAGER";
    const where = { tenantId: req.user.tenantId };
    if (!isPrivileged) where.userId = req.user.userId;
    if (req.query.userId) {
      const filterUid = parseInt(req.query.userId, 10);
      if (!isPrivileged && filterUid !== req.user.userId) {
        return res
          .status(403)
          .json({ error: "Cannot read other users' revenue goals." });
      }
      where.userId = filterUid;
    }
    const rows = await prisma.staffRevenueGoal.findMany({
      where,
      orderBy: [{ periodStart: "desc" }, { id: "desc" }],
      include: {
        user: {
          select: { id: true, name: true, email: true, wellnessRole: true },
        },
      },
    });

    // Refresh achievedAmount on read.
    const out = await Promise.all(
      rows.map(async (g) => {
        const achieved = await computeAchievedAmount(
          req.user.tenantId,
          g.userId,
          g.periodStart,
          g.periodEnd,
          g.scope,
          g.scopeFilter,
        );
        // Best-effort write-back; don't fail the read if it errors.
        prisma.staffRevenueGoal
          .update({
            where: { id: g.id },
            data: { achievedAmount: String(achieved) },
          })
          .catch(() => {});
        return { ...g, achievedAmount: achieved };
      }),
    );
    res.json(out);
  } catch (err) {
    console.error("[staff][revenue-goals][list]", err);
    res.status(500).json({ error: "Failed to fetch revenue goals." });
  }
});

// POST /revenue-goals — create (permission controlled in Wellness).
router.post("/revenue-goals", revenueGoalWriteGate, async (req, res) => {
  try {
    const errors = validateGoalBody(req.body || {}, { partial: false });
    if (errors.length)
      return res.status(400).json({ error: errors.join("; ") });

    const {
      targetUserId,
      period,
      periodStart,
      periodEnd,
      targetAmount,
      scope,
      scopeFilter,
      notes,
    } = req.body;
    // PRD Gap §1.6 follow-up: prefer targetUserId (non-stripped name).
    // eslint-disable-next-line no-restricted-syntax
    const resolvedUserId = targetUserId !== undefined ? targetUserId : req.body.userId;
    // Verify user belongs to this tenant.
    const target = await prisma.user.findFirst({
      where: { id: parseInt(resolvedUserId, 10), tenantId: req.user.tenantId },
    });
    if (!target)
      return res
        .status(404)
        .json({ error: "Target user not found in this tenant." });

    const row = await prisma.staffRevenueGoal.create({
      data: {
        tenantId: req.user.tenantId,
        userId: target.id,
        period: period || "MONTHLY",
        periodStart: new Date(periodStart),
        periodEnd: new Date(periodEnd),
        targetAmount: String(targetAmount),
        scope: scope || "ALL",
        scopeFilter: scopeFilter || null,
        notes: notes || null,
      },
    });
    await writeAudit(
      "StaffRevenueGoal",
      "CREATE",
      row.id,
      req.user.userId,
      req.user.tenantId,
      {
        targetUserId: target.id,
        period: row.period,
        target: targetAmount,
      },
    );
    res.status(201).json(row);
  } catch (err) {
    if (err.code === "P2002")
      return res
        .status(409)
        .json({
          error: "A goal already exists for this user / period / start.",
        });
    console.error("[staff][revenue-goals][create]", err);
    res.status(500).json({ error: "Failed to create revenue goal." });
  }
});

// PUT /revenue-goals/:id — update (permission controlled in Wellness).
router.put("/revenue-goals/:id", revenueGoalUpdateGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0)
      return res.status(400).json({ error: "Invalid id." });
    const existing = await prisma.staffRevenueGoal.findFirst({
      where: { id, tenantId: req.user.tenantId },
    });
    if (!existing)
      return res.status(404).json({ error: "Revenue goal not found." });

    const errors = validateGoalBody(req.body || {}, { partial: true });
    if (errors.length)
      return res.status(400).json({ error: errors.join("; ") });

    const {
      period,
      periodStart,
      periodEnd,
      targetAmount,
      scope,
      scopeFilter,
      notes,
    } = req.body || {};
    const data = {};
    if (period !== undefined) data.period = period;
    if (periodStart !== undefined) data.periodStart = new Date(periodStart);
    if (periodEnd !== undefined) data.periodEnd = new Date(periodEnd);
    if (targetAmount !== undefined) data.targetAmount = String(targetAmount);
    if (scope !== undefined) data.scope = scope;
    if (scopeFilter !== undefined) data.scopeFilter = scopeFilter || null;
    if (notes !== undefined) data.notes = notes || null;

    const row = await prisma.staffRevenueGoal.update({ where: { id }, data });
    await writeAudit(
      "StaffRevenueGoal",
      "UPDATE",
      row.id,
      req.user.userId,
      req.user.tenantId,
      { id },
    );
    res.json(row);
  } catch (err) {
    if (err.code === "P2025")
      return res.status(404).json({ error: "Revenue goal not found." });
    console.error("[staff][revenue-goals][update]", err);
    res.status(500).json({ error: "Failed to update revenue goal." });
  }
});

// DELETE /revenue-goals/:id — delete (permission controlled in Wellness).
router.delete("/revenue-goals/:id", revenueGoalDeleteGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0)
      return res.status(400).json({ error: "Invalid id." });
    const existing = await prisma.staffRevenueGoal.findFirst({
      where: { id, tenantId: req.user.tenantId },
    });
    if (!existing)
      return res.status(404).json({ error: "Revenue goal not found." });

    await prisma.staffRevenueGoal.delete({ where: { id } });
    await writeAudit(
      "StaffRevenueGoal",
      "DELETE",
      id,
      req.user.userId,
      req.user.tenantId,
      {
        targetUserId: existing.userId,
        period: existing.period,
      },
    );
    res.status(204).end();
  } catch (err) {
    if (err.code === "P2025")
      return res.status(404).json({ error: "Revenue goal not found." });
    console.error("[staff][revenue-goals][delete]", err);
    res.status(500).json({ error: "Failed to delete revenue goal." });
  }
});

// ─────────────────────────────────────────────────────────────────────
// Commission Data — Historical payroll/commission records
// ─────────────────────────────────────────────────────────────────────

function commissionProfilePeriods(profile) {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const start = profile.periodStart ? new Date(profile.periodStart) : monthStart;
  const end = profile.periodEnd ? new Date(profile.periodEnd) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end) return [];
  const months = profile.period === "YEARLY" ? 12 : profile.period === "QUARTERLY" ? 3 : 1;
  const periods = [];
  let cursor = start;
  // Profile creation limits validity to one year; cap legacy rows as well.
  while (cursor < end && cursor <= now && periods.length < 12) {
    const targetMonth = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + months, 1));
    const lastDay = new Date(Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth() + 1, 0)).getUTCDate();
    const next = new Date(Date.UTC(
      targetMonth.getUTCFullYear(),
      targetMonth.getUTCMonth(),
      Math.min(cursor.getUTCDate(), lastDay),
      cursor.getUTCHours(),
      cursor.getUTCMinutes(),
      cursor.getUTCSeconds(),
      cursor.getUTCMilliseconds(),
    ));
    if (next <= cursor) break;
    periods.push({ start: cursor, end: next < end ? next : end });
    cursor = next;
  }
  return periods;
}

// GET /commission-data — list all commission records (admin only)
router.get("/commission-data", commissionProfileGate("read"), async (req, res) => {
  try {
    const { startDate, endDate, employeeName } = req.query;
    const goalWhere = { tenantId: req.user.tenantId };

    if (startDate || endDate) {
      goalWhere.periodStart = {};
      if (startDate) goalWhere.periodStart.gte = new Date(startDate);
      if (endDate) goalWhere.periodStart.lte = new Date(endDate);
    }

    // Keep existing goal periods for staff without an active assigned profile.
    // Profiled staff get periods from their rule, so a revenue goal is optional.
    const goals = await prisma.staffRevenueGoal.findMany({
      where: goalWhere,
      include: {
        user: { select: { id: true, email: true, name: true } },
      },
      orderBy: [{ periodStart: "desc" }, { id: "desc" }],
    });

    const assignedStaff = await prisma.user.findMany({
      where: { tenantId: req.user.tenantId, deactivatedAt: null, commissionProfileId: { not: null } },
      select: { id: true, name: true, email: true, commissionProfile: true },
    });
    const profilePeriods = assignedStaff.flatMap((user) => {
      const profile = user.commissionProfile;
      if (!profile || profile.isActive === false || profile.tenantId !== req.user.tenantId) return [];
      return commissionProfilePeriods(profile)
        .filter(({ start }) => (!startDate || start >= new Date(startDate)) && (!endDate || start <= new Date(endDate)))
        .map((period) => ({ user, profile, ...period }));
    });
    const profiledUserIds = new Set(profilePeriods.map(({ user }) => user.id));

    const records = await Promise.all(
      [
        ...profilePeriods.map(async ({ user, profile, start, end }) => {
          const computed = await computeCommissionDataForPeriod(req.user.tenantId, user, start, end, profile);
          return { id: `profile-${user.id}-${start.toISOString()}`, ...computed, user };
        }),
        ...goals.filter((goal) => !profiledUserIds.has(goal.userId)).map(async (g) => {
        const computed = await computeCommissionDataForPeriod(
          req.user.tenantId,
          g.user,
          g.periodStart,
          g.periodEnd,
        );
        return {
          id: g.id,
          ...computed,
          user: g.user,
        };
        }),
      ],
    );

    records.sort((a, b) => new Date(b.periodStart) - new Date(a.periodStart) || a.employeeName.localeCompare(b.employeeName));

    const filtered = employeeName
      ? records.filter((r) =>
          r.employeeName.toLowerCase().includes(employeeName.toLowerCase()),
        )
      : records;

    res.json(filtered);
  } catch (err) {
    console.error("[staff][commission-data][list]", err);
    res.status(500).json({ error: "Failed to fetch commission data." });
  }
});

// GET /commission-data/:id — get single commission record
router.get("/commission-data/:id", commissionProfileGate("read"), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0)
      return res.status(400).json({ error: "Invalid id." });

    const record = await prisma.commissionData.findFirst({
      where: { id, tenantId: req.user.tenantId },
      include: { user: { select: { id: true, email: true, name: true } } },
    });

    if (!record)
      return res.status(404).json({ error: "Commission record not found." });
    res.json(record);
  } catch (err) {
    console.error("[staff][commission-data][detail]", err);
    res.status(500).json({ error: "Failed to fetch commission record." });
  }
});

// GET /commission-data/summary/by-employee — aggregate by employee
router.get(
  "/commission-data/summary/by-employee",
  commissionProfileGate("read"),
  async (req, res) => {
    try {
      const records = await prisma.commissionData.findMany({
        where: { tenantId: req.user.tenantId },
        select: {
          employeeName: true,
          serviceRevenue: true,
          productRevenue: true,
          packageRevenue: true,
          membershipRevenue: true,
          totalSales: true,
        },
      });

      const summary = {};
      records.forEach((r) => {
        if (!summary[r.employeeName]) {
          summary[r.employeeName] = {
            employeeName: r.employeeName,
            serviceRevenue: 0,
            productRevenue: 0,
            packageRevenue: 0,
            membershipRevenue: 0,
            totalSales: 0,
            recordCount: 0,
          };
        }
        summary[r.employeeName].serviceRevenue +=
          parseFloat(r.serviceRevenue) || 0;
        summary[r.employeeName].productRevenue +=
          parseFloat(r.productRevenue) || 0;
        summary[r.employeeName].packageRevenue +=
          parseFloat(r.packageRevenue) || 0;
        summary[r.employeeName].membershipRevenue +=
          parseFloat(r.membershipRevenue) || 0;
        summary[r.employeeName].totalSales += parseFloat(r.totalSales) || 0;
        summary[r.employeeName].recordCount += 1;
      });

      const rows = Object.values(summary).sort(
        (a, b) => b.totalSales - a.totalSales,
      );
      res.json(rows);
    } catch (err) {
      console.error("[staff][commission-data][summary]", err);
      res.status(500).json({ error: "Failed to compute commission summary." });
    }
  },
);

module.exports = router;
// Test hooks — exported only for backend/test/routes/staff.test.js.
module.exports.__testHooks = { adminResetTokens, inviteTokens };
module.exports.__internals = { computeAchievedAmount };
