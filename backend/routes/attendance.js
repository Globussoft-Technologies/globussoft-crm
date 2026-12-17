// Wave 2 Agent JJ -- Staff Attendance + Biometric webhook (Google Doc audit, 8 May 2026).
//
// Surfaces:
//   POST /api/attendance/clock-in                -- self-service Punch In
//   POST /api/attendance/clock-out               -- self-service Punch Out
//   GET  /api/attendance/me?from&to              -- own attendance history
//   GET  /api/attendance/staff/:userId?from&to   -- manager/admin: another user's history
//   GET  /api/attendance/summary?from&to&userId  -- manager/admin: aggregate stats
//   GET  /api/attendance/export?from&to&format   -- manager/admin: CSV / XLSX of the list view
//   GET  /api/attendance/import-template?format  -- admin: starter CSV / XLSX
//   GET  /api/attendance/import-meta             -- admin: column contract + size caps
//   POST /api/attendance/import                  -- admin: CSV / XLSX upload, upsert by (user, date)
//   POST /api/attendance/biometric/webhook       -- X-API-Key auth via BiometricDevice.apiKey
//   GET  /api/attendance/devices                 -- admin: list registered biometric devices
//   POST /api/attendance/devices                 -- admin: register a new device
//   PUT  /api/attendance/devices/:id             -- admin: edit (name/isActive)
//   DELETE /api/attendance/devices/:id           -- admin: deregister
//
// /summary response shape (extended for #802 + #804 — additive, back-compat):
//   {
//     totalRows, present, halfDay, late, absent, holiday, totalMinutes,
//     early,         // #802 — clock-in strictly before (start - tolerance)
//     onTime,        // #802 — clock-in within ±tolerance of scheduled start
//     policy: { shiftStartHour, shiftStartMinute, onTimeToleranceMin, timezone },
//     byUser: { [userId]: { userId, days, minutes, present, halfDay,
//                            late, absent, leaves, early?, onTime? } }
//   }
// `leaves` is the count of APPROVED LeaveRequest rows overlapping the
// period for the user (the LeaveRequest model exists in schema.prisma).
//
// Security:
//   - All routes except /biometric/webhook require verifyToken (mounted under /api).
//   - Manager-only routes use verifyRole(["ADMIN", "MANAGER"]).
//   - Biometric webhook is the only OPEN path -- it auths via X-API-Key matched
//     against BiometricDevice.apiKey. The route is added to server.js openPaths so
//     the global JWT guard skips it. This is the same pattern used by /sms/webhook.
//
// Tenant scope: every query filters by req.user.tenantId. The biometric webhook
// derives tenantId from the matched BiometricDevice row (cross-tenant device
// keys are impossible because @@unique([apiKey]) makes the key globally unique).

const express = require("express");
const multer = require("multer");
const prisma = require("../lib/prisma");
const crypto = require("crypto");
const { verifyToken } = require("../middleware/auth");
const {
  roleOrWellnessPermissionForSharedRoute,
} = require("../middleware/wellnessPermissionGate");
const { writeAudit } = require("../lib/audit");
// CSV / XLSX import-export for the Attendance dashboard toolbar — same
// helper pair routes/embassy_rules.js uses (RFC4180 + formula-injection
// sanitising on the way out, tolerant parsing on the way in).
const { serializeRows, parseCsv, setCsvDownloadHeaders } = require("../lib/csvHelpers");
const { parseXlsxBuffer, toXlsxBuffer } = require("../lib/csvIO");
// #665: shared inverted-date-range guard — see lib/validateDateRange.js. Pre-this
// the three history endpoints (/me /staff/:id /summary) silently returned empty
// rows when the operator passed to < from.
const { validateDateRange } = require("../lib/validateDateRange");
const { parseDateTimeLocalInTZ, formatInTenantTZ } = require("../lib/datetime");
const { KEYS, getSetting } = require("../lib/tenantSettings");
// Geo-tagged attendance (wellness only) — see lib/attendanceGeofence.js for
// the full design rationale (multi-location, unenforced-when-unassigned,
// accuracy threshold, per-Location radius).
const { evaluatePunchGeofence } = require("../lib/attendanceGeofence");

const router = express.Router();

// /api/attendance is shared by Wellness, Travel, and Generic tenants. Keep
// the legacy role policy outside Wellness, but use the Wellness permission
// cards for Wellness staff so custom roles receive the access they were
// granted in Roles & Permissions.
const attendanceSelfReadGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN", "MANAGER", "USER"],
  [
    { module: "wellness_attendance", action: "read" },
    { module: "attendance", action: "read" },
  ],
);
const attendanceSelfWriteGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN", "MANAGER", "USER"],
  [
    { module: "wellness_attendance", action: "write" },
    { module: "attendance", action: "write" },
    { module: "attendance", action: "manage" },
  ],
);
const attendanceTeamReadGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN", "MANAGER"],
  [
    { module: "wellness_attendance_dashboard", action: "read" },
    { module: "attendance", action: "manage" },
  ],
);
const attendanceRegularizationReadGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN", "MANAGER"],
  [
    { module: "wellness_attendance_regularization", action: "read" },
    { module: "attendance", action: "manage" },
  ],
);
const attendanceRegularizationManageGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN"],
  [
    { module: "wellness_attendance_regularization", action: "manage" },
    { module: "attendance", action: "manage" },
  ],
);
// Keep bulk import and biometric-device configuration in the legacy admin
// capability. My Attendance write access only permits the user's own punches.
const attendanceWriteGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN"],
  [{ module: "attendance", action: "manage" }],
);
const attendanceManageGate = roleOrWellnessPermissionForSharedRoute(
  ["ADMIN"],
  [{ module: "attendance", action: "manage" }],
);

// Resolve the punching user's tenant vertical + effective geofence set in
// one round trip. Returns { vertical, assignedLocations } — the name is a
// holdover from before standalone zones existed; the array can now hold a
// mix of clinic Locations AND GeofenceZones (both normalized to the same
// {id, name, latitude, longitude, geofenceRadiusM} shape), because
// evaluatePunchGeofence/checkWithinAnyRadius only ever cares about that
// shape, not which table a point came from.
//
// Resolution order (product decision — see GeofenceZone's schema comment
// in prisma/schema.prisma for the full rationale):
//   1. SPECIFIC assignments — this user's UserLocation rows (clinics) UNION
//      their UserGeofenceZone rows (standalone zones). If either exists,
//      the punch is enforced against ANY ONE of them, exactly like today's
//      multi-clinic behaviour. Nothing here changed for a user who only
//      ever had clinic assignments.
//   2. GLOBAL fallback — only reached when #1 is completely empty. The
//      tenant's one GeofenceZone with isGlobal=true, if any is set.
//      Assigning a specific clinic or zone to this user later makes them
//      skip this branch on their very next punch — "the latest specific
//      assignment overrides the global one" needs no extra code, it's just
//      #1 no longer being empty.
//   3. Unenforced — no specific assignment AND no global zone. Same
//      fail-open behaviour this function has always had.
//
// [] = not enforced, same contract evaluatePunchGeofence has always had.
async function resolveGeofenceContext(tenantId, userId) {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { vertical: true } });
  const vertical = tenant ? tenant.vertical : null;
  if (vertical !== "wellness") return { vertical, assignedLocations: [] };

  // userId is always req.user.userId (the caller's own JWT-derived id, never
  // attacker-supplied) so this can't leak another user's assignments — the
  // tenantId filter on both queries is defense-in-depth against a join row
  // ever pointing at a Location/Zone outside the caller's own tenant.
  const [locationRows, zoneRows] = await Promise.all([
    prisma.userLocation.findMany({
      where: { userId, location: { tenantId } },
      select: { location: { select: { id: true, name: true, latitude: true, longitude: true, geofenceRadiusM: true } } },
    }),
    prisma.userGeofenceZone.findMany({
      where: { userId, zone: { tenantId, isActive: true } },
      select: { zone: { select: { id: true, name: true, latitude: true, longitude: true, radiusM: true } } },
    }),
  ]);

  const specific = [
    ...locationRows.map((r) => r.location),
    // Zone ids and Location ids are separate autoincrement sequences, so a
    // zone id CAN collide with a location id here. That's harmless today —
    // nothing downstream reads evaluatePunchGeofence's matchedLocationId —
    // but if a future caller starts persisting it, disambiguate by source
    // (e.g. a "zone:" id prefix) before trusting it as a Location FK.
    ...zoneRows.map((r) => ({
      id: r.zone.id,
      name: r.zone.name,
      latitude: r.zone.latitude,
      longitude: r.zone.longitude,
      geofenceRadiusM: r.zone.radiusM,
    })),
  ];
  if (specific.length > 0) return { vertical, assignedLocations: specific };

  const globalZone = await prisma.geofenceZone.findFirst({
    where: { tenantId, isGlobal: true, isActive: true },
    select: { id: true, name: true, latitude: true, longitude: true, radiusM: true },
  });
  if (!globalZone) return { vertical, assignedLocations: [] };

  return {
    vertical,
    assignedLocations: [{
      id: globalZone.id,
      name: globalZone.name,
      latitude: globalZone.latitude,
      longitude: globalZone.longitude,
      geofenceRadiusM: globalZone.radiusM,
    }],
  };
}

function summarizeGeofenceAssignment(vertical, assignedLocations) {
  const usableLocations = (assignedLocations || []).filter(
    (loc) => typeof loc?.latitude === "number" && typeof loc?.longitude === "number"
  );
  return {
    enabled: vertical === "wellness" && usableLocations.length > 0,
    assignedCount: (assignedLocations || []).length,
    usableCount: usableLocations.length,
    locations: usableLocations.map((loc) => ({
      id: loc.id,
      name: loc.name,
      geofenceRadiusM: typeof loc.geofenceRadiusM === "number" ? loc.geofenceRadiusM : null,
    })),
  };
}

// Body coords are sent as strings/numbers by fetch/JSON — coerce once here
// so lib/attendanceGeofence.js can assume real numbers or undefined.
function parseCoords(body) {
  const lat = Number(body && body.latitude);
  const lng = Number(body && body.longitude);
  const acc = Number(body && body.accuracy);
  return {
    latitude: Number.isFinite(lat) ? lat : undefined,
    longitude: Number.isFinite(lng) ? lng : undefined,
    accuracy: Number.isFinite(acc) ? acc : undefined,
  };
}

// Standard tenant-where helper -- mirrors the pattern used by routes/wellness.js
// and routes/inventory.js. Routes that need cross-tenant lookups (the biometric
// webhook) build their where-clauses manually.
const tenantWhere = (req, extra = {}) => ({ tenantId: req.user.tenantId, ...extra });

// Anchor a JS Date to 00:00 UTC of its calendar day. Used for the
// Attendance.date column so two different clock-in timestamps within the same
// shift day collapse onto a single attendance row (the @@unique constraint
// dedupes via tenantId+userId+date).
function anchorDay(d) {
  const dt = d instanceof Date ? d : new Date(d);
  return new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()));
}

function anchorDayInTimezone(value, timezone) {
  const date = value instanceof Date ? value : new Date(value);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const partMap = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return new Date(Date.UTC(
    Number(partMap.year),
    Number(partMap.month) - 1,
    Number(partMap.day),
  ));
}

async function resolveAttendanceTimezone(tenantId) {
  let country = "";
  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { country: true },
    });
    country = String(tenant?.country || "").toUpperCase();
  } catch (_error) {}

  const fallback = country === "IN" ? "Asia/Kolkata" : "UTC";
  let configured = fallback;
  try {
    configured = await getSetting(tenantId, KEYS.ATTENDANCE_TIMEZONE, {
      coerce: String,
      fallback,
    });
  } catch (_error) {}

  try {
    new Intl.DateTimeFormat("en-US", { timeZone: configured }).format(new Date());
    return configured;
  } catch (_error) {
    return fallback;
  }
}

function scheduledShiftInstant(row, hour, minute, timezone) {
  const date = row.date instanceof Date ? row.date : new Date(row.date);
  const dateKey = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
  return parseDateTimeLocalInTZ(
    `${dateKey}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    timezone,
  );
}

// Validate ISO date strings on inbound query params. Returns Date or null.
function parseISO(s) {
  if (!s) return null;
  const dt = new Date(s);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

// #802 — Early / On-Time derivation for the /summary aggregator.
//
// No ShiftPolicy model exists yet, so we apply a tenant-wide local-time
// default scheduled-start (09:00) and a tolerance window. The constants are
// env-overridable so demo / production operators can tune them without a
// schema migration:
//   - ATTENDANCE_SHIFT_START_HOUR (0-23, default 9)        -- the scheduled
//     clock-in hour in the tenant's attendance timezone.
//   - ATTENDANCE_SHIFT_START_MINUTE (0-59, default 0)
//   - ATTENDANCE_ON_TIME_TOLERANCE_MIN (default 15)        -- a clock-in
//     within ±tolerance of the scheduled start counts as ON_TIME. Earlier
//     than (start - tolerance) counts as EARLY. Later than (start +
//     tolerance) counts as AFTER / late.
//
// These three counters (`early`, `onTime`) are derived purely from
// clockInAt — they're orthogonal to the Attendance.status enum and don't
// need schema changes. Rows with no clockInAt (ABSENT / HOLIDAY) contribute
// to neither bucket.
const SHIFT_START_HOUR = (() => {
  const v = parseInt(process.env.ATTENDANCE_SHIFT_START_HOUR, 10);
  return Number.isFinite(v) && v >= 0 && v <= 23 ? v : 9;
})();
const SHIFT_START_MINUTE = (() => {
  const v = parseInt(process.env.ATTENDANCE_SHIFT_START_MINUTE, 10);
  return Number.isFinite(v) && v >= 0 && v <= 59 ? v : 0;
})();
const ON_TIME_TOLERANCE_MIN = (() => {
  const v = parseInt(process.env.ATTENDANCE_ON_TIME_TOLERANCE_MIN, 10);
  return Number.isFinite(v) && v >= 0 ? v : 15;
})();

// Shift-end policy — mirrors the start-side constants so /summary can compute
// Early / On-Time / Late Departure KPIs from clockOutAt. Defaults to 18:00 in
// the tenant's attendance timezone. Operators can tune via ATTENDANCE_SHIFT_END_HOUR / _MINUTE.
const SHIFT_END_HOUR = (() => {
  const v = parseInt(process.env.ATTENDANCE_SHIFT_END_HOUR, 10);
  return Number.isFinite(v) && v >= 0 && v <= 23 ? v : 18;
})();
const SHIFT_END_MINUTE = (() => {
  const v = parseInt(process.env.ATTENDANCE_SHIFT_END_MINUTE, 10);
  return Number.isFinite(v) && v >= 0 && v <= 59 ? v : 0;
})();

// Returns "EARLY" | "ON_TIME" | "AFTER" | null. null means the row has no
// clockInAt (ABSENT / HOLIDAY / un-punched-in).
function classifyPunctuality(row, timezone = "UTC") {
  if (!row || !row.clockInAt) return null;
  const scheduled = scheduledShiftInstant(row, SHIFT_START_HOUR, SHIFT_START_MINUTE, timezone);
  if (Number.isNaN(scheduled.getTime())) return null;
  const clockIn = row.clockInAt instanceof Date ? row.clockInAt : new Date(row.clockInAt);
  const deltaMin = (clockIn.getTime() - scheduled.getTime()) / 60000;
  if (deltaMin < -ON_TIME_TOLERANCE_MIN) return "EARLY";
  if (deltaMin <= ON_TIME_TOLERANCE_MIN) return "ON_TIME";
  return "AFTER";
}

// Mirror of classifyPunctuality for the clock-out side. Returns
// "EARLY" | "ON_TIME" | "LATE" | null. null means no clockOutAt yet.
//   EARLY    — left before (shiftEnd - tolerance) — left early
//   ON_TIME  — within ±tolerance of shiftEnd
//   LATE     — left after (shiftEnd + tolerance) — worked overtime / late departure
function classifyDeparture(row, timezone = "UTC") {
  if (!row || !row.clockOutAt) return null;
  const scheduled = scheduledShiftInstant(row, SHIFT_END_HOUR, SHIFT_END_MINUTE, timezone);
  if (Number.isNaN(scheduled.getTime())) return null;
  const clockOut = row.clockOutAt instanceof Date ? row.clockOutAt : new Date(row.clockOutAt);
  const deltaMin = (clockOut.getTime() - scheduled.getTime()) / 60000;
  if (deltaMin < -ON_TIME_TOLERANCE_MIN) return "EARLY";
  if (deltaMin <= ON_TIME_TOLERANCE_MIN) return "ON_TIME";
  return "LATE";
}

// ==============================================================
// Self-service: clock-in / clock-out
// ==============================================================

router.post("/clock-in", verifyToken, attendanceSelfWriteGate, async (req, res) => {
  try {
    const now = new Date();
    const userId = req.user.userId;
    const tenantId = req.user.tenantId;
    const timezone = await resolveAttendanceTimezone(tenantId);
    const day = anchorDayInTimezone(now, timezone);

    // Look for an existing row for today. If present, refuse a duplicate
    // clock-in (the user already started a shift). This is the most common
    // operator mistake and surfaces a stable code so the SPA can show a
    // useful toast instead of "Server error".
    const existing = await prisma.attendance.findUnique({
      where: { tenantId_userId_date: { tenantId, userId, date: day } },
    });
    if (existing && existing.clockInAt) {
      return res.status(409).json({
        error: "Already clocked in for today",
        code: "ALREADY_CLOCKED_IN",
        attendance: existing,
      });
    }

    // Geo-tagged attendance (wellness only) — see lib/attendanceGeofence.js.
    // Not enforced for non-wellness tenants or users with no assigned clinic.
    const coords = parseCoords(req.body);
    const { vertical, assignedLocations } = await resolveGeofenceContext(tenantId, userId);
    const geofence = evaluatePunchGeofence({ vertical, assignedLocations, coords });
    if (geofence.enforced && !geofence.ok) {
      return res.status(403).json({ error: geofence.error, code: geofence.code });
    }

    const data = {
      tenantId,
      userId,
      date: day,
      clockInAt: now,
      clockInLocationId: req.body.locationId ? parseInt(req.body.locationId) : null,
      clockInLat: coords.latitude ?? null,
      clockInLng: coords.longitude ?? null,
      clockInAccuracyM: coords.accuracy != null ? Math.round(coords.accuracy) : null,
      source: "MANUAL",
    };

    let row;
    if (existing) {
      // Edge case: clockOutAt was set but clockInAt is null (shouldn't happen
      // through this flow, but the schema permits it). Update in place.
      row = await prisma.attendance.update({
        where: { id: existing.id },
        data: {
          clockInAt: now,
          clockInLocationId: data.clockInLocationId,
          clockInLat: data.clockInLat,
          clockInLng: data.clockInLng,
          clockInAccuracyM: data.clockInAccuracyM,
          source: "MANUAL",
        },
      });
    } else {
      row = await prisma.attendance.create({ data });
    }

    await writeAudit("Attendance", "CLOCK_IN", row.id, userId, tenantId, {
      clockInAt: now.toISOString(),
      source: "MANUAL",
    });
    // PRD Gap §13 wave-6a — emit attendance.checked_in so workflow rules can
    // react (Slack ping for late arrivals, daily standup notification trigger).
    // Wrapped: workflow failures must NEVER fail the punch-in flow.
    try {
      require("../lib/eventBus").emitEvent(
        "attendance.checked_in",
        {
          attendanceId: row.id,
          userId,
          date: row.date,
          clockInAt: row.clockInAt,
          source: "MANUAL",
          locationId: row.clockInLocationId,
        },
        tenantId,
        req.io
      );
    } catch (_e) {}

    res.status(201).json(row);
  } catch (e) {
    console.error("[attendance] clock-in error:", e.message);
    res.status(500).json({ error: "Failed to clock in" });
  }
});

router.post("/clock-out", verifyToken, attendanceSelfWriteGate, async (req, res) => {
  try {
    const now = new Date();
    const userId = req.user.userId;
    const tenantId = req.user.tenantId;
    const timezone = await resolveAttendanceTimezone(tenantId);
    const day = anchorDayInTimezone(now, timezone);

    const existing = await prisma.attendance.findUnique({
      where: { tenantId_userId_date: { tenantId, userId, date: day } },
    });

    if (!existing || !existing.clockInAt) {
      return res.status(409).json({
        error: "No open clock-in for today. Punch In first.",
        code: "NO_OPEN_CLOCK_IN",
      });
    }
    if (existing.clockOutAt) {
      return res.status(409).json({
        error: "Already clocked out for today",
        code: "ALREADY_CLOCKED_OUT",
        attendance: existing,
      });
    }

    // Geo-tagged attendance (wellness only) — see lib/attendanceGeofence.js.
    const coords = parseCoords(req.body);
    const { vertical, assignedLocations } = await resolveGeofenceContext(tenantId, userId);
    const geofence = evaluatePunchGeofence({ vertical, assignedLocations, coords });
    if (geofence.enforced && !geofence.ok) {
      return res.status(403).json({ error: geofence.error, code: geofence.code });
    }

    const totalMinutes = Math.max(0, Math.round((now.getTime() - existing.clockInAt.getTime()) / 60000));

    const row = await prisma.attendance.update({
      where: { id: existing.id },
      data: {
        clockOutAt: now,
        clockOutLocationId: req.body.locationId ? parseInt(req.body.locationId) : null,
        clockOutLat: coords.latitude ?? null,
        clockOutLng: coords.longitude ?? null,
        clockOutAccuracyM: coords.accuracy != null ? Math.round(coords.accuracy) : null,
        totalMinutes,
        // Status semantics:
        //   - HALF_DAY if shift was shorter than 4 hours (240 minutes)
        //   - PRESENT otherwise (LATE flagged separately via cron when grace
        //     window violated; we don't compute LATE inline because the policy
        //     start-time is operator config that doesn't yet exist).
        status: totalMinutes < 240 ? "HALF_DAY" : "PRESENT",
      },
    });

    await writeAudit("Attendance", "CLOCK_OUT", row.id, userId, tenantId, {
      clockOutAt: now.toISOString(),
      totalMinutes,
    });
    // PRD Gap §13 wave-6a — emit attendance.checked_out so workflow rules can
    // react (auto-create timesheet adjustment if HALF_DAY, notify manager on
    // overtime threshold). Wrapped: workflow failures don't block punch-out.
    try {
      require("../lib/eventBus").emitEvent(
        "attendance.checked_out",
        {
          attendanceId: row.id,
          userId,
          date: row.date,
          clockInAt: row.clockInAt,
          clockOutAt: row.clockOutAt,
          totalMinutes,
          status: row.status,
          source: "MANUAL",
          locationId: row.clockOutLocationId,
        },
        tenantId,
        req.io
      );
    } catch (_e) {}

    res.json(row);
  } catch (e) {
    console.error("[attendance] clock-out error:", e.message);
    res.status(500).json({ error: "Failed to clock out" });
  }
});

// ============================================================== 
// Wellness attendance regularisation: employee request + manager review
// ============================================================== 

async function requireWellnessAttendance(req, res) {
  const tenant = await prisma.tenant.findUnique({
    where: { id: req.user.tenantId },
    select: { vertical: true },
  });
  if (tenant?.vertical === "wellness") return true;
  res.status(404).json({
    error: "Attendance regularisation is only available for wellness tenants",
    code: "ATTENDANCE_REGULARIZATION_NOT_AVAILABLE",
  });
  return false;
}

function parseRegularizationBody(body, timezone) {
  const date = typeof body?.date === "string" ? body.date.trim() : "";
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  const requestedCheckInAt = typeof body?.requestedCheckInAt === "string"
    ? body.requestedCheckInAt.trim()
    : "";
  const requestedCheckOutAt = typeof body?.requestedCheckOutAt === "string"
    ? body.requestedCheckOutAt.trim()
    : "";
  const dateMatch = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const dateValue = dateMatch ? new Date(`${date}T00:00:00.000Z`) : new Date(NaN);
  const checkInFormat = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(requestedCheckInAt);
  const checkOutFormat = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(requestedCheckOutAt);
  const checkInAt = checkInFormat ? parseDateTimeLocalInTZ(requestedCheckInAt, timezone) : new Date(NaN);
  const checkOutAt = checkOutFormat ? parseDateTimeLocalInTZ(requestedCheckOutAt, timezone) : new Date(NaN);
  const localToday = formatInTenantTZ(new Date(), timezone, "yyyy-MM-dd");
  const dateIsValid = dateMatch && !Number.isNaN(dateValue.getTime()) && dateValue.toISOString().slice(0, 10) === date;
  const checkInIsValid = checkInFormat
    && !Number.isNaN(checkInAt.getTime())
    && formatInTenantTZ(checkInAt, timezone, "yyyy-MM-dd HH:mm") === requestedCheckInAt.replace("T", " ");
  const checkOutIsValid = checkOutFormat
    && !Number.isNaN(checkOutAt.getTime())
    && formatInTenantTZ(checkOutAt, timezone, "yyyy-MM-dd HH:mm") === requestedCheckOutAt.replace("T", " ");

  if (!dateIsValid || date > localToday) {
    return { error: "Choose a valid attendance date that is today or earlier" };
  }
  if (!reason || reason.length > 500) {
    return { error: "Enter a reason of up to 500 characters" };
  }
  if (!checkInIsValid || !checkOutIsValid) {
    return { error: "Enter valid requested check-in and check-out date and times" };
  }
  if (formatInTenantTZ(checkInAt, timezone, "yyyy-MM-dd") !== date) {
    return { error: "Requested check-in must fall on the selected attendance date" };
  }
  if (checkOutAt.getTime() <= checkInAt.getTime()) {
    return { error: "Requested check-out must be later than requested check-in" };
  }

  return {
    value: {
      date: anchorDay(dateValue),
      requestedCheckInAt: checkInAt,
      requestedCheckOutAt: checkOutAt,
      reason,
    },
  };
}

router.get("/regularization-requests/me", verifyToken, attendanceSelfReadGate, async (req, res) => {
  try {
    if (!(await requireWellnessAttendance(req, res))) return;
    const requests = await prisma.attendanceRegularizationRequest.findMany({
      where: tenantWhere(req, { userId: req.user.userId }),
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    res.json(requests);
  } catch (e) {
    console.error("[attendance] regularization history error:", e.message);
    res.status(500).json({ error: "Failed to load attendance regularisation requests", code: "ATTENDANCE_REGULARIZATION_LIST_FAILED" });
  }
});

router.post("/regularization-requests", verifyToken, attendanceSelfWriteGate, async (req, res) => {
  try {
    if (!(await requireWellnessAttendance(req, res))) return;
    const timezone = await resolveAttendanceTimezone(req.user.tenantId);
    const parsed = parseRegularizationBody(req.body, timezone);
    if (parsed.error) {
      return res.status(400).json({ error: parsed.error, code: "INVALID_ATTENDANCE_REGULARIZATION" });
    }

    const existing = await prisma.attendanceRegularizationRequest.findFirst({
      where: tenantWhere(req, {
        userId: req.user.userId,
        date: parsed.value.date,
        status: "PENDING",
      }),
      select: { id: true },
    });
    if (existing) {
      return res.status(409).json({
        error: "A regularisation request is already pending for this date",
        code: "ATTENDANCE_REGULARIZATION_ALREADY_PENDING",
      });
    }

    const created = await prisma.attendanceRegularizationRequest.create({
      data: {
        ...parsed.value,
        tenantId: req.user.tenantId,
        userId: req.user.userId,
        status: "PENDING",
      },
    });
    await writeAudit("AttendanceRegularizationRequest", "SUBMITTED", created.id, req.user.userId, req.user.tenantId, {
      date: parsed.value.date.toISOString().slice(0, 10),
      requestedCheckInAt: parsed.value.requestedCheckInAt.toISOString(),
      requestedCheckOutAt: parsed.value.requestedCheckOutAt.toISOString(),
    });
    res.status(201).json(created);
  } catch (e) {
    console.error("[attendance] regularization submit error:", e.message);
    res.status(500).json({ error: "Failed to submit attendance regularisation request", code: "ATTENDANCE_REGULARIZATION_SUBMIT_FAILED" });
  }
});

router.get("/regularization-requests", verifyToken, attendanceRegularizationReadGate, async (req, res) => {
  try {
    if (!(await requireWellnessAttendance(req, res))) return;
    const status = String(req.query.status || "PENDING").toUpperCase();
    if (!["PENDING", "APPROVED", "REJECTED", "ALL"].includes(status)) {
      return res.status(400).json({ error: "Invalid request status filter", code: "INVALID_REGULARIZATION_STATUS" });
    }
    const requests = await prisma.attendanceRegularizationRequest.findMany({
      where: tenantWhere(req, status === "ALL" ? {} : { status }),
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: [{ status: "asc" }, { createdAt: "asc" }],
      take: 100,
    });
    res.json(requests);
  } catch (e) {
    console.error("[attendance] regularization review list error:", e.message);
    res.status(500).json({ error: "Failed to load attendance regularisation requests", code: "ATTENDANCE_REGULARIZATION_LIST_FAILED" });
  }
});

router.patch("/regularization-requests/:requestId", verifyToken, attendanceRegularizationManageGate, async (req, res) => {
  try {
    if (!(await requireWellnessAttendance(req, res))) return;
    const requestId = Number.parseInt(req.params.requestId, 10);
    if (!Number.isInteger(requestId) || requestId <= 0) {
      return res.status(400).json({ error: "Invalid request id", code: "INVALID_REGULARIZATION_REQUEST_ID" });
    }
    const decision = String(req.body?.decision || "").toUpperCase();
    if (!["APPROVE", "REJECT"].includes(decision)) {
      return res.status(400).json({ error: "Decision must be APPROVE or REJECT", code: "INVALID_REGULARIZATION_DECISION" });
    }
    const reviewNote = typeof req.body?.reviewNote === "string" ? req.body.reviewNote.trim() : "";
    if (!reviewNote) {
      return res.status(400).json({ error: "Enter a reason for this approval or rejection", code: "REGULARIZATION_REVIEW_REASON_REQUIRED" });
    }
    if (reviewNote.length > 500) {
      return res.status(400).json({ error: "Review note must be 500 characters or fewer", code: "INVALID_REGULARIZATION_REVIEW_NOTE" });
    }
    const timezone = await resolveAttendanceTimezone(req.user.tenantId);
    const reviewedAt = new Date();
    const nextStatus = decision === "APPROVE" ? "APPROVED" : "REJECTED";
    const result = await prisma.$transaction(async (tx) => {
      const pending = await tx.attendanceRegularizationRequest.findFirst({
        where: tenantWhere(req, { id: requestId }),
      });
      if (!pending) return { missing: true };
      if (pending.status !== "PENDING") return { conflict: true };
      if (decision === "APPROVE" && pending.userId === req.user.userId) return { selfApproval: true };

      let attendance = null;
      if (decision === "APPROVE") {
        const requestedCheckInAt = new Date(pending.requestedCheckInAt);
        const requestedCheckOutAt = new Date(pending.requestedCheckOutAt);
        const date = anchorDayInTimezone(requestedCheckInAt, timezone);
        const totalMinutes = Math.max(0, Math.round((requestedCheckOutAt.getTime() - requestedCheckInAt.getTime()) / 60000));
        const attendanceData = {
          clockInAt: requestedCheckInAt,
          clockOutAt: requestedCheckOutAt,
          totalMinutes,
          status: totalMinutes < 240 ? "HALF_DAY" : "PRESENT",
          source: "REGULARIZATION",
        };
        const current = await tx.attendance.findUnique({
          where: { tenantId_userId_date: { tenantId: req.user.tenantId, userId: pending.userId, date } },
        });
        attendance = current
          ? await tx.attendance.update({ where: { id: current.id }, data: attendanceData })
          : await tx.attendance.create({ data: { tenantId: req.user.tenantId, userId: pending.userId, date, ...attendanceData } });
      }

      const claimed = await tx.attendanceRegularizationRequest.updateMany({
        where: tenantWhere(req, { id: requestId, status: "PENDING" }),
        data: {
          status: nextStatus,
          reviewerId: req.user.userId,
          reviewedAt,
          reviewNote: reviewNote || null,
        },
      });
      if (claimed.count !== 1) throw Object.assign(new Error("Request was already reviewed"), { code: "REGULARIZATION_REVIEW_CONFLICT" });

      return {
        request: { ...pending, status: nextStatus, reviewerId: req.user.userId, reviewedAt, reviewNote: reviewNote || null },
        attendance,
      };
    });

    if (result.missing) return res.status(404).json({ error: "Regularisation request not found", code: "REGULARIZATION_REQUEST_NOT_FOUND" });
    if (result.conflict) return res.status(409).json({ error: "This request has already been reviewed", code: "REGULARIZATION_REQUEST_ALREADY_REVIEWED" });
    if (result.selfApproval) return res.status(403).json({ error: "You cannot approve your own attendance request", code: "SELF_APPROVAL_NOT_ALLOWED" });
    await writeAudit("AttendanceRegularizationRequest", nextStatus, requestId, req.user.userId, req.user.tenantId, {
      attendanceId: result.attendance?.id || null,
      requestUserId: result.request.userId,
      date: result.request.date,
      reviewNote: reviewNote || null,
    });
    res.json(result);
  } catch (e) {
    if (e.code === "REGULARIZATION_REVIEW_CONFLICT") {
      return res.status(409).json({ error: "This request has already been reviewed", code: "REGULARIZATION_REQUEST_ALREADY_REVIEWED" });
    }
    console.error("[attendance] regularization review error:", e.message);
    res.status(500).json({ error: "Failed to review attendance regularisation request", code: "ATTENDANCE_REGULARIZATION_REVIEW_FAILED" });
  }
});

// ==============================================================
// History: own + staff
// ==============================================================

router.get("/me", verifyToken, attendanceSelfReadGate, async (req, res) => {
  try {
    // #665: reject inverted / invalid date ranges with a 400 instead of silently
    // returning an empty result.
    const dv = validateDateRange({ from: req.query.from, to: req.query.to });
    if (dv.error) return res.status(dv.error.status).json(dv.error);

    const from = parseISO(req.query.from);
    const to = parseISO(req.query.to);
    const where = tenantWhere(req, { userId: req.user.userId });
    if (from && to) where.date = { gte: from, lte: to };
    else if (from) where.date = { gte: from };
    else if (to) where.date = { lte: to };

    const rows = await prisma.attendance.findMany({
      where,
      orderBy: { date: "desc" },
      take: 365,
    });
    res.json(rows);
  } catch (e) {
    console.error("[attendance] me history error:", e.message);
    res.status(500).json({ error: "Failed to load attendance history" });
  }
});

router.get("/context", verifyToken, attendanceSelfWriteGate, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const userId = req.user.userId;
    const { vertical, assignedLocations } = await resolveGeofenceContext(tenantId, userId);
    const attendanceTimezone = await resolveAttendanceTimezone(tenantId);
    res.json({
      vertical,
      attendanceTimezone,
      attendanceDate: formatInTenantTZ(new Date(), attendanceTimezone, "yyyy-MM-dd"),
      geofence: summarizeGeofenceAssignment(vertical, assignedLocations),
    });
  } catch (e) {
    console.error("[attendance] context error:", e.message);
    res.status(500).json({ error: "Failed to load attendance context" });
  }
});

router.get("/staff/:userId", verifyToken, attendanceTeamReadGate, async (req, res) => {
  try {
    const userId = parseInt(req.params.userId);
    if (!Number.isFinite(userId)) {
      return res.status(400).json({ error: "userId must be a number", code: "INVALID_USER_ID" });
    }

    // Ensure target user belongs to caller's tenant. Without this an admin in
    // tenant A could read attendance rows for a userId belonging to tenant B
    // (the userId existed; the rows would just be empty -- but the leak is
    // existence-of-user metadata).
    const targetUser = await prisma.user.findFirst({
      where: { id: userId, tenantId: req.user.tenantId },
      select: { id: true, name: true, email: true },
    });
    if (!targetUser) {
      return res.status(404).json({ error: "User not found in this tenant", code: "USER_NOT_FOUND" });
    }

    // #665: reject inverted / invalid date ranges.
    const dv = validateDateRange({ from: req.query.from, to: req.query.to });
    if (dv.error) return res.status(dv.error.status).json(dv.error);

    const from = parseISO(req.query.from);
    const to = parseISO(req.query.to);
    const where = { tenantId: req.user.tenantId, userId };
    if (from && to) where.date = { gte: from, lte: to };
    else if (from) where.date = { gte: from };
    else if (to) where.date = { lte: to };

    const rows = await prisma.attendance.findMany({
      where,
      orderBy: { date: "desc" },
      take: 365,
    });
    res.json({ user: targetUser, attendance: rows });
  } catch (e) {
    console.error("[attendance] staff history error:", e.message);
    res.status(500).json({ error: "Failed to load staff attendance" });
  }
});

router.get("/summary", verifyToken, attendanceTeamReadGate, async (req, res) => {
  try {
    // #665: reject inverted / invalid date ranges (this endpoint already requires
    // both from + to, but the existing DATE_RANGE_REQUIRED check below catches
    // the absent case; INVERTED_DATE_RANGE is the new behaviour for reversed input).
    const dv = validateDateRange({ from: req.query.from, to: req.query.to });
    if (dv.error) return res.status(dv.error.status).json(dv.error);

    const from = parseISO(req.query.from);
    const to = parseISO(req.query.to);
    if (!from || !to) {
      return res.status(400).json({
        error: "from and to query params are required (ISO dates)",
        code: "DATE_RANGE_REQUIRED",
      });
    }
    const where = { tenantId: req.user.tenantId, date: { gte: from, lte: to } };
    if (req.query.userId) {
      const uid = parseInt(req.query.userId);
      if (Number.isFinite(uid)) where.userId = uid;
    }

    const rows = await prisma.attendance.findMany({ where });
    const attendanceTimezone = await resolveAttendanceTimezone(req.user.tenantId);

    // #804 — fetch approved leave-requests overlapping the period so the
    // per-user breakdown can surface a leaves count. Filter to APPROVED only
    // (PENDING / REJECTED don't count against the staff member's payroll).
    // Overlap rule: leave.startDate <= period.to AND leave.endDate >= period.from
    // (any leave that intersects the period at all). We don't try to clip the
    // count to days-inside-the-period — `days` on LeaveRequest is authoritative
    // for the request as a whole, and the count we surface is "number of
    // approved leave-requests overlapping the period," matching how the
    // payroll-CSV row consumer wants to enumerate them. If the operator wants
    // day-clipped sums later, that's an additive field, not a breaking change.
    const leaveWhere = {
      tenantId: req.user.tenantId,
      status: "APPROVED",
      startDate: { lte: to },
      endDate: { gte: from },
    };
    if (req.query.userId) {
      const uid = parseInt(req.query.userId);
      if (Number.isFinite(uid)) leaveWhere.userId = uid;
    }
    let leaves = [];
    try {
      leaves = await prisma.leaveRequest.findMany({
        where: leaveWhere,
        select: { userId: true, days: true },
      });
    } catch (_e) {
      // LeaveRequest model exists in schema but if the table is missing in a
      // tenant-stripped environment, fall back to empty rather than 500.
      leaves = [];
    }

    // #802 — punctuality buckets derived from clockInAt vs a tenant-local
    // scheduled-start (env-tunable). Independent of Attendance.status — a
    // PRESENT row can be EARLY, ON_TIME, or neither; an ABSENT row (no
    // clockInAt) is classified as null and contributes to neither counter.
    let earlyCount = 0;
    let onTimeCount = 0;
    let lateArrivalCount = 0;
    // Departure-side mirror: Early / On-Time / Late Departure (from clockOutAt).
    let earlyDepartureCount = 0;
    let onTimeDepartureCount = 0;
    let lateDepartureCount = 0;
    const punctualityByUser = new Map(); // userId -> { early, onTime, earlyDeparture, onTimeDeparture, lateDeparture }
    for (const r of rows) {
      const bucket = classifyPunctuality(r, attendanceTimezone);
      if (bucket === "EARLY") earlyCount += 1;
      else if (bucket === "ON_TIME") onTimeCount += 1;
      const isLateArrival = bucket === "AFTER" || r.status === "LATE";
      if (isLateArrival) lateArrivalCount += 1;
      const dep = classifyDeparture(r, attendanceTimezone);
      if (dep === "EARLY") earlyDepartureCount += 1;
      else if (dep === "ON_TIME") onTimeDepartureCount += 1;
      else if (dep === "LATE") lateDepartureCount += 1;
      if (bucket || dep || isLateArrival) {
        const k = r.userId;
        const acc = punctualityByUser.get(k) || { early: 0, onTime: 0, late: 0, earlyDeparture: 0, onTimeDeparture: 0, lateDeparture: 0 };
        if (bucket === "EARLY") acc.early += 1;
        else if (bucket === "ON_TIME") acc.onTime += 1;
        if (isLateArrival) acc.late += 1;
        if (dep === "EARLY") acc.earlyDeparture += 1;
        else if (dep === "ON_TIME") acc.onTimeDeparture += 1;
        else if (dep === "LATE") acc.lateDeparture += 1;
        punctualityByUser.set(k, acc);
      }
    }

    const summary = {
      totalRows: rows.length,
      present: rows.filter((r) => r.status === "PRESENT").length,
      halfDay: rows.filter((r) => r.status === "HALF_DAY").length,
      late: lateArrivalCount,
      absent: rows.filter((r) => r.status === "ABSENT").length,
      holiday: rows.filter((r) => r.status === "HOLIDAY").length,
      // #802 — Early / On-Time KPI tiles. Derived from clockInAt; see
      // classifyPunctuality + the SHIFT_START_HOUR/_MINUTE/_TOLERANCE
      // env-tunable constants at the top of this file.
      early: earlyCount,
      onTime: onTimeCount,
      // Departure-side KPIs (Early / On-Time / Late Departure). Mirror the
      // arrival counters but derived from clockOutAt vs SHIFT_END_HOUR/_MINUTE.
      earlyDeparture: earlyDepartureCount,
      onTimeDeparture: onTimeDepartureCount,
      lateDeparture: lateDepartureCount,
      totalMinutes: rows.reduce((acc, r) => acc + (r.totalMinutes || 0), 0),
      // #802 — surface the policy values used so a frontend tooltip can
      // explain why a particular row was bucketed the way it was. Cheap
      // additive metadata — clients that don't read these are unaffected.
      policy: {
        shiftStartHour: SHIFT_START_HOUR,
        shiftStartMinute: SHIFT_START_MINUTE,
        shiftEndHour: SHIFT_END_HOUR,
        shiftEndMinute: SHIFT_END_MINUTE,
        onTimeToleranceMin: ON_TIME_TOLERANCE_MIN,
        timezone: attendanceTimezone,
      },
      byUser: {},
    };
    for (const r of rows) {
      const k = String(r.userId);
      if (!summary.byUser[k]) summary.byUser[k] = {
        userId: r.userId,
        days: 0,
        minutes: 0,
        present: 0,
        halfDay: 0,
        // #804 — additive per-user counters for the payroll CSV.
        late: 0,
        absent: 0,
        leaves: 0,
      };
      summary.byUser[k].days += 1;
      summary.byUser[k].minutes += r.totalMinutes || 0;
      if (r.status === "PRESENT") summary.byUser[k].present += 1;
      if (r.status === "HALF_DAY") summary.byUser[k].halfDay += 1;
      if (r.status === "ABSENT") summary.byUser[k].absent += 1;
    }
    // #804 — overlay approved leaves onto the per-user buckets. A user with
    // an approved leave but no attendance row in the period still gets a row
    // in byUser (so payroll CSV emits them with leaves > 0). days/minutes
    // remain 0 for these synthetic rows — leaves are NOT counted as days
    // present.
    for (const lr of leaves) {
      const k = String(lr.userId);
      if (!summary.byUser[k]) summary.byUser[k] = {
        userId: lr.userId,
        days: 0,
        minutes: 0,
        present: 0,
        halfDay: 0,
        late: 0,
        absent: 0,
        leaves: 0,
      };
      summary.byUser[k].leaves += 1;
    }
    // #802 — overlay per-user punctuality counters (early / onTime) so the
    // payroll-CSV consumer (and any future per-user KPI grid) gets the same
    // breakdown the top-level counters surface.
    for (const [userId, p] of punctualityByUser.entries()) {
      const k = String(userId);
      if (!summary.byUser[k]) summary.byUser[k] = {
        userId,
        days: 0,
        minutes: 0,
        present: 0,
        halfDay: 0,
        late: 0,
        absent: 0,
        leaves: 0,
      };
      summary.byUser[k].early = p.early;
      summary.byUser[k].onTime = p.onTime;
      summary.byUser[k].late = p.late;
      summary.byUser[k].earlyDeparture = p.earlyDeparture;
      summary.byUser[k].onTimeDeparture = p.onTimeDeparture;
      summary.byUser[k].lateDeparture = p.lateDeparture;
    }

    const summaryUserIds = [...new Set(
      Object.values(summary.byUser).map((row) => row.userId).filter(Number.isFinite),
    )];
    if (summaryUserIds.length > 0) {
      const staffUsers = await prisma.user.findMany({
        where: { tenantId: req.user.tenantId, id: { in: summaryUserIds } },
        select: { id: true, name: true, email: true },
      });
      const staffById = new Map(staffUsers.map((user) => [user.id, user]));
      for (const row of Object.values(summary.byUser)) {
        const staff = staffById.get(row.userId);
        row.name = staff?.name || null;
        row.email = staff?.email || null;
      }
    }
    res.json(summary);
  } catch (e) {
    console.error("[attendance] summary error:", e.message);
    res.status(500).json({ error: "Failed to compute attendance summary" });
  }
});

// ==============================================================
// Admin / Manager: all-staff list + per-row edit/delete
// ==============================================================

// GET /api/attendance/list?from&to&userId — all-staff rows joined with the
// employee name + arrival/departure punctuality labels (derived server-side
// so the UI doesn't have to re-implement classifyPunctuality / classifyDeparture).
// Used by the Attendance Dashboard table.
router.get("/list", verifyToken, attendanceTeamReadGate, async (req, res) => {
  try {
    const dv = validateDateRange({ from: req.query.from, to: req.query.to });
    if (dv.error) return res.status(dv.error.status).json(dv.error);

    const from = parseISO(req.query.from);
    const to = parseISO(req.query.to);
    const where = { tenantId: req.user.tenantId };
    if (from && to) where.date = { gte: from, lte: to };
    else if (from) where.date = { gte: from };
    else if (to) where.date = { lte: to };
    if (req.query.userId) {
      const uid = parseInt(req.query.userId);
      if (Number.isFinite(uid)) where.userId = uid;
    }

    const rows = await prisma.attendance.findMany({
      where,
      orderBy: [{ date: "desc" }, { clockInAt: "desc" }],
      take: 500,
      include: { user: { select: { id: true, name: true, email: true } } },
    });
    const attendanceTimezone = await resolveAttendanceTimezone(req.user.tenantId);

    // Decorate each row with the punctuality + departure label + recorded-via
    // channel so the table can render without re-deriving anything.
    const items = rows.map((r) => ({
      ...r,
      arrivalStatus: classifyPunctuality(r, attendanceTimezone),     // "EARLY" | "ON_TIME" | "AFTER" | null
      departureStatus: classifyDeparture(r, attendanceTimezone),     // "EARLY" | "ON_TIME" | "LATE" | null
      // `source` on the row reflects the LAST write. We surface a coarse
      // "recordedVia" for both legs based on which leg has a location ID
      // attached — biometric punches carry locationId from the device, manual
      // UI punches don't. Best-effort signal for the table column.
      checkInRecordedVia: r.clockInLocationId ? "biometric" : "manual",
      checkOutRecordedVia: r.clockOutLocationId ? "biometric" : "manual",
    }));

    res.json({ items, count: items.length });
  } catch (e) {
    console.error("[attendance] list error:", e.message);
    res.status(500).json({ error: "Failed to list attendance rows" });
  }
});

// ==============================================================
// GET /api/attendance/by-month — HRMS polish (merged from staging_crm).
//
// Tenant-wide monthly rollup of Attendance entries. Sibling to /summary
// (a single point-in-time aggregate over an ISO date window); /by-month
// is the per-month time series that powers the HR dashboard's
// attendance-trend chart without N round-trips per month.
//
// UTC YYYY-MM bucketing, JS-side aggregation over a light findMany
// projection, "unknown" bucket for null/invalid createdAt (excluded when
// ?from / ?to is set, kept otherwise so count surface stays accurate),
// pagination AFTER aggregation + sort + filter, NO audit row written.
//
// Declared BEFORE the /:id family below so :id="by-month" cannot reach
// them. Same convention as /summary.
// ==============================================================
router.get("/by-month", verifyToken, attendanceTeamReadGate, async (req, res) => {
  try {
    const take = Math.min(parseInt(req.query.limit, 10) || 12, 60);
    const skip = parseInt(req.query.offset, 10) || 0;
    const orderByRaw = req.query.orderBy ? String(req.query.orderBy) : "month:asc";

    // YYYY-MM validation — mirrors /suppliers/by-month slice 24.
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
    ]);
    const orderBy = VALID_ORDER_BY.has(orderByRaw) ? orderByRaw : "month:asc";

    // Tenant-scoped where + optional per-user narrowing.
    const where = { tenantId: req.user.tenantId };
    if (req.query.userId) {
      const uid = parseInt(req.query.userId, 10);
      if (Number.isFinite(uid)) where.userId = uid;
    }

    // Light projection — status + totalMinutes + createdAt is enough for
    // the bucket totals. No relation pulls.
    const rows = await prisma.attendance.findMany({
      where,
      select: { status: true, totalMinutes: true, createdAt: true },
    });

    // Half-up round to 2dp — matches sibling /by-month aggregators.
    const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

    // Aggregate per-UTC-month. Map "YYYY-MM" → bucket. Null/invalid
    // createdAt rows land in "unknown".
    const byMonth = new Map();
    for (const r of rows) {
      let monthKey = "unknown";
      if (r.createdAt) {
        const dt = r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt);
        if (!Number.isNaN(dt.getTime())) {
          const yyyy = dt.getUTCFullYear();
          const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
          monthKey = `${yyyy}-${mm}`;
        }
      }

      let bucket = byMonth.get(monthKey);
      if (!bucket) {
        bucket = {
          month: monthKey,
          count: 0,
          byStatus: {},
          totalMinutes: 0,
          lateCount: 0,
        };
        byMonth.set(monthKey, bucket);
      }
      bucket.count += 1;
      const status = r.status || "PRESENT";
      bucket.byStatus[status] = (bucket.byStatus[status] || 0) + 1;
      const mins = Number(r.totalMinutes);
      if (Number.isFinite(mins)) bucket.totalMinutes += mins;
      if (status === "LATE") bucket.lateCount += 1;
    }

    let months = [...byMonth.values()];

    // Apply ?from / ?to bucket filter. "unknown" excluded when either
    // bound is set (no comparable token); kept otherwise so the count
    // surface remains complete. Mirrors slice 24.
    if (fromRaw !== null) {
      months = months.filter((r) => r.month !== "unknown" && r.month >= fromRaw);
    }
    if (toRaw !== null) {
      months = months.filter((r) => r.month !== "unknown" && r.month <= toRaw);
    }

    // Sort. "month" sorts lexicographically on YYYY-MM (also
    // chronological). "unknown" sorts last in asc / first in desc
    // (lexicographically > "9999-12").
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

    // Convert totalMinutes -> totalHoursWorked (half-up 2dp) for the
    // wire shape. We aggregate in minutes (integer-safe) and convert
    // once at the boundary so floating-point drift can't accumulate
    // across buckets.
    const totalBuckets = months.length;
    const projected = months.slice(skip, skip + take).map((b) => ({
      month: b.month,
      count: b.count,
      byStatus: b.byStatus,
      totalHoursWorked: round2(b.totalMinutes / 60),
      lateCount: b.lateCount,
    }));

    res.json({
      total: totalBuckets,
      rows: projected,
    });
  } catch (e) {
    console.error("[attendance] by-month error:", e.message);
    res.status(500).json({ error: "Failed to compute monthly attendance rollup" });
  }
});

// ==============================================================
// CSV / XLSX import + export (Attendance dashboard toolbar).
//
//   GET  /api/attendance/import-meta       column contract + size caps
//   GET  /api/attendance/import-template   downloadable starter file
//   GET  /api/attendance/export            the current filtered view
//   POST /api/attendance/import            multipart upload, synchronous
//
// Wired to the shared frontend <CsvImportExportToolbar> through its
// `endpoints` override — the same escape hatch routes/embassy_rules.js uses.
// We deliberately do NOT register an entity in the /api/wellness/csv/:entity
// registry: verifyWellnessRole rejects non-wellness tenants, and this page is
// also mounted at /travel/attendance. These four routes keep attendance.js's
// own vertical-agnostic verifyRole gates instead:
//   - export : ADMIN | MANAGER — the same read gate as /list and /summary
//   - import : ADMIN only — an import can overwrite existing rows, so it is
//              gated exactly like PUT / DELETE /:id
//
// Declared BEFORE the /:id family below for the same reason /summary and
// /by-month are: a literal path segment must never fall through to :id.
//
// Import semantics (also surfaced to the operator via /import-meta):
//   - the natural key is (employee, date) — the same @@unique([tenantId,
//     userId, date]) tuple clock-in dedupes on. A match is UPDATED, anything
//     else is INSERTED, so re-uploading an export is idempotent.
//   - ONLY columns actually present in the uploaded header are written. A
//     file carrying just employeeEmail,date,status leaves clockInAt / notes
//     on the matched row untouched; a file that DOES carry `checkIn` with an
//     empty cell clears it. That is what makes partial uploads safe.
//   - the derived export columns (checkInType / checkOutType /
//     checkInRecordedVia / checkOutRecordedVia) are read-only and ignored on
//     import — they come from the shift policy + location IDs, not the sheet.

const ATTENDANCE_IMPORT_MAX_ROWS = 5000;
const ATTENDANCE_IMPORT_MAX_BYTES = 5 * 1024 * 1024;
const ATTENDANCE_XLSX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const ATTENDANCE_STATUSES = ["PRESENT", "HALF_DAY", "LATE", "ABSENT", "HOLIDAY"];

const attendanceUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: ATTENDANCE_IMPORT_MAX_BYTES },
});

// Export column order == import contract order, so an exported file is a
// valid upload with no reshuffling. `key` reads the decorated row built by
// buildAttendanceExportRow() below.
const ATTENDANCE_EXPORT_COLUMNS = [
  { key: "employeeName", header: "employeeName" },
  { key: "employeeEmail", header: "employeeEmail" },
  { key: "date", header: "date" },
  { key: "checkIn", header: "checkIn" },
  { key: "checkOut", header: "checkOut" },
  { key: "checkInType", header: "checkInType" },
  { key: "checkOutType", header: "checkOutType" },
  { key: "checkInRecordedVia", header: "checkInRecordedVia" },
  { key: "checkOutRecordedVia", header: "checkOutRecordedVia" },
  { key: "status", header: "status" },
  { key: "absent", header: "absent" },
  { key: "totalMinutes", header: "totalMinutes" },
  { key: "notes", header: "notes" },
];

const ATTENDANCE_CSV_HEADERS = ATTENDANCE_EXPORT_COLUMNS.map((c) => c.header);

// Everything except the two identity columns is optional, so the toolbar's
// pre-upload preview only warns about genuinely missing columns.
const ATTENDANCE_REQUIRED_HEADERS = ["employeeEmail", "date"];
const ATTENDANCE_OPTIONAL_HEADERS = ATTENDANCE_CSV_HEADERS.filter(
  (h) => !ATTENDANCE_REQUIRED_HEADERS.includes(h),
);

// Computed on export, ignored on import.
const ATTENDANCE_READONLY_HEADERS = [
  "checkInType",
  "checkOutType",
  "checkInRecordedVia",
  "checkOutRecordedVia",
];

const ATTENDANCE_TEMPLATE_SAMPLE = {
  employeeName: "# optional - only used when employeeEmail is blank",
  employeeEmail: "# required - staff login email, e.g. nurse@clinic.com",
  date: "# required - YYYY-MM-DD",
  checkIn: "# ISO-8601 (2026-08-18T09:05:00Z) or HH:mm on that date",
  checkOut: "# ISO-8601 or HH:mm - blank means still clocked in",
  checkInType: "# read-only, ignored on import",
  checkOutType: "# read-only, ignored on import",
  checkInRecordedVia: "# read-only, ignored on import",
  checkOutRecordedVia: "# read-only, ignored on import",
  status: `# one of ${ATTENDANCE_STATUSES.join(" | ")} (default PRESENT)`,
  absent: "# Yes | No - only read when status is blank",
  totalMinutes: "# optional - recomputed when checkIn AND checkOut are set",
  notes: "# optional free text",
};

function setAttendanceXlsxHeaders(res, filename) {
  res.setHeader("Content-Type", ATTENDANCE_XLSX_CONTENT_TYPE);
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
}

function resolveAttendanceFormat(req) {
  return String(req.query.format || "csv").toLowerCase() === "xlsx" ? "xlsx" : "csv";
}

function isAttendanceXlsxUpload(file) {
  if (!file) return false;
  const name = String(file.originalname || "").toLowerCase();
  if (name.endsWith(".xlsx") || name.endsWith(".xls")) return true;
  const mime = String(file.mimetype || "").toLowerCase();
  return mime === ATTENDANCE_XLSX_CONTENT_TYPE || mime === "application/vnd.ms-excel";
}

function readAttendanceUpload(req) {
  if (req.file && req.file.buffer && req.file.buffer.length > 0) {
    return isAttendanceXlsxUpload(req.file)
      ? parseXlsxBuffer(req.file.buffer)
      : parseCsv(req.file.buffer.toString("utf8"));
  }
  if (typeof req.body === "string" && req.body.length > 0) return parseCsv(req.body);
  if (req.body && typeof req.body.csv === "string" && req.body.csv.length > 0) {
    return parseCsv(req.body.csv);
  }
  return null;
}

// Mirrors /list's filters minus its 500-row display cap.
function buildAttendanceExportWhere(req) {
  const where = { tenantId: req.user.tenantId };
  const from = parseISO(req.query.from);
  const to = parseISO(req.query.to);
  if (from && to) where.date = { gte: from, lte: to };
  else if (from) where.date = { gte: from };
  else if (to) where.date = { lte: to };
  if (req.query.userId) {
    const uid = parseInt(req.query.userId, 10);
    if (Number.isFinite(uid)) where.userId = uid;
  }
  if (req.query.status) where.status = String(req.query.status);
  return where;
}

// The wire labels match the on-screen table exactly, so what an operator
// exports reads like what they were looking at when they clicked Export.
const ATTENDANCE_ARRIVAL_LABELS = { EARLY: "Early", ON_TIME: "On Time", AFTER: "Late" };
const ATTENDANCE_DEPARTURE_LABELS = { EARLY: "Early", ON_TIME: "On Time", LATE: "Late" };

function buildAttendanceExportRow(r, timezone = "UTC") {
  return {
    employeeName: r.user?.name || `User #${r.userId}`,
    employeeEmail: r.user?.email || "",
    date: r.date ? new Date(r.date).toISOString().slice(0, 10) : "",
    checkIn: r.clockInAt ? new Date(r.clockInAt).toISOString() : "",
    checkOut: r.clockOutAt ? new Date(r.clockOutAt).toISOString() : "",
    checkInType: ATTENDANCE_ARRIVAL_LABELS[classifyPunctuality(r, timezone)] || "N/A",
    checkOutType: ATTENDANCE_DEPARTURE_LABELS[classifyDeparture(r, timezone)] || "N/A",
    checkInRecordedVia: r.clockInLocationId ? "biometric" : "manual",
    checkOutRecordedVia: r.clockOutLocationId ? "biometric" : "manual",
    status: r.status || "",
    absent: r.status === "ABSENT" ? "Yes" : "No",
    totalMinutes: r.totalMinutes ?? "",
    notes: r.notes || "",
  };
}

// "09:05" / "9:05:30" -> a Date on the row's UTC day anchor; anything else
// falls through to Date parsing. Returns undefined for a blank cell and null
// for an unparseable one, so the caller can tell "clear it" from "reject it".
const ATTENDANCE_TIME_ONLY_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

function parseAttendanceStamp(value, dayAnchor) {
  const raw = value == null ? "" : String(value).trim();
  if (raw === "") return undefined;
  const timeOnly = ATTENDANCE_TIME_ONLY_RE.exec(raw);
  if (timeOnly) {
    if (!dayAnchor) return null;
    const h = parseInt(timeOnly[1], 10);
    const m = parseInt(timeOnly[2], 10);
    const s = timeOnly[3] ? parseInt(timeOnly[3], 10) : 0;
    if (h > 23 || m > 59 || s > 59) return null;
    return new Date(Date.UTC(
      dayAnchor.getUTCFullYear(), dayAnchor.getUTCMonth(), dayAnchor.getUTCDate(), h, m, s,
    ));
  }
  const dt = new Date(raw);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

router.get("/import-meta", verifyToken, attendanceWriteGate, (req, res) => {
  res.json({
    entity: "attendance",
    headers: ATTENDANCE_CSV_HEADERS,
    optionalHeaders: ATTENDANCE_OPTIONAL_HEADERS,
    requiredHeaders: ATTENDANCE_REQUIRED_HEADERS,
    readOnlyHeaders: ATTENDANCE_READONLY_HEADERS,
    naturalKey: ["employeeEmail", "date"],
    description:
      "Rows are matched on (employee, date): a match is updated, anything else is inserted. Only the columns present in your file are written, so omitting a column leaves it untouched.",
    thresholds: {
      rows: ATTENDANCE_IMPORT_MAX_ROWS,
      bytes: ATTENDANCE_IMPORT_MAX_BYTES,
    },
  });
});

router.get("/import-template", verifyToken, attendanceWriteGate, (req, res) => {
  try {
    if (resolveAttendanceFormat(req) === "xlsx") {
      const buf = toXlsxBuffer(
        ATTENDANCE_CSV_HEADERS,
        [ATTENDANCE_TEMPLATE_SAMPLE],
        "Attendance Template",
      );
      setAttendanceXlsxHeaders(res, "attendance-template.xlsx");
      return res.send(buf);
    }
    setCsvDownloadHeaders(res, "attendance-template.csv");
    return res.send(serializeRows(ATTENDANCE_EXPORT_COLUMNS, [ATTENDANCE_TEMPLATE_SAMPLE]));
  } catch (e) {
    console.error("[attendance] template error:", e.message);
    return res.status(500).json({
      error: "Failed to generate attendance template",
      code: "ATTENDANCE_TEMPLATE_FAILED",
    });
  }
});

router.get("/export", verifyToken, attendanceTeamReadGate, async (req, res) => {
  try {
    const dv = validateDateRange({ from: req.query.from, to: req.query.to });
    if (dv.error) return res.status(dv.error.status).json(dv.error);

    const rows = await prisma.attendance.findMany({
      where: buildAttendanceExportWhere(req),
      orderBy: [{ date: "desc" }, { clockInAt: "desc" }],
      take: 10000,
      include: { user: { select: { id: true, name: true, email: true } } },
    });
    const attendanceTimezone = await resolveAttendanceTimezone(req.user.tenantId);
    const exportRows = rows.map((row) => buildAttendanceExportRow(row, attendanceTimezone));
    const stamp = new Date().toISOString().slice(0, 10);

    if (resolveAttendanceFormat(req) === "xlsx") {
      const buf = toXlsxBuffer(ATTENDANCE_CSV_HEADERS, exportRows, "Attendance Export");
      setAttendanceXlsxHeaders(res, `attendance-export-${stamp}.xlsx`);
      return res.send(buf);
    }
    setCsvDownloadHeaders(res, `attendance-export-${stamp}.csv`);
    return res.send(serializeRows(ATTENDANCE_EXPORT_COLUMNS, exportRows));
  } catch (e) {
    console.error("[attendance] export error:", e.message);
    return res.status(500).json({
      error: "Failed to export attendance rows",
      code: "ATTENDANCE_EXPORT_FAILED",
    });
  }
});

router.post(
  "/import",
  verifyToken,
  attendanceWriteGate,
  attendanceUpload.single("file"),
  async (req, res) => {
    try {
      const parsed = readAttendanceUpload(req);
      if (!parsed) {
        return res.status(400).json({ error: "No CSV/Excel body or file uploaded", code: "NO_CSV" });
      }

      const headers = Array.isArray(parsed.headers)
        ? parsed.headers.map((h) => String(h).trim())
        : [];
      const rows = Array.isArray(parsed.rows) ? parsed.rows : [];
      const missing = ATTENDANCE_REQUIRED_HEADERS.filter((h) => !headers.includes(h));
      if (missing.length > 0) {
        return res.status(400).json({
          error: `missing required column(s): ${missing.join(", ")}`,
          code: "MISSING_FIELDS",
        });
      }
      if (rows.length === 0) {
        return res.status(400).json({ error: "CSV is empty", code: "EMPTY_CSV" });
      }
      if (rows.length > ATTENDANCE_IMPORT_MAX_ROWS) {
        return res.status(413).json({
          error: `Too many rows. Max ${ATTENDANCE_IMPORT_MAX_ROWS}`,
          code: "TOO_MANY_ROWS",
        });
      }

      // Which writable columns did the operator actually supply? Anything
      // outside this set is left alone on an update — see the semantics note
      // at the top of this block.
      const supplied = (h) => headers.includes(h);

      // One staff lookup for the whole batch so the per-row loop never
      // hammers prisma. Keyed by lower-cased email AND name, mirroring
      // lib/csvEntities.js's findStaff().
      const staff = await prisma.user.findMany({
        where: { tenantId: req.user.tenantId },
        select: { id: true, name: true, email: true },
      });
      const norm = (s) => String(s || "").trim().toLowerCase();
      const staffByEmail = new Map(staff.filter((u) => u.email).map((u) => [norm(u.email), u.id]));
      const staffByName = new Map(staff.map((u) => [norm(u.name), u.id]));

      let inserted = 0;
      let updated = 0;
      let skipped = 0;
      const errors = [];
      // Two rows for the same (employee, date) inside ONE upload would race
      // the unique constraint. We flag the collision and let the later row
      // win as an update rather than surfacing a duplicate-key 500.
      const seen = new Set();

      const pushError = (rowNumber, column, value, message) => {
        errors.push({
          row: rowNumber,
          rowNumber,
          column,
          value: value == null ? "" : String(value),
          message,
          reason: message,
        });
      };

      for (let i = 0; i < rows.length; i += 1) {
        const raw = rows[i];
        const rowNumber = i + 2; // 1-based + header offset
        try {
          const emailCell = String(raw.employeeEmail ?? "").trim();
          const nameCell = String(raw.employeeName ?? "").trim();
          const dateCell = String(raw.date ?? "").trim();

          // Blank line, or the template's commented sample row.
          const allBlank = ATTENDANCE_CSV_HEADERS.every(
            (h) => String(raw[h] ?? "").trim() === "",
          );
          if (allBlank || emailCell.startsWith("#") || dateCell.startsWith("#")) {
            skipped += 1;
            continue;
          }

          const userId = emailCell
            ? staffByEmail.get(norm(emailCell)) || null
            : (nameCell ? staffByName.get(norm(nameCell)) || null : null);
          if (!userId) {
            pushError(
              rowNumber,
              emailCell || !nameCell ? "employeeEmail" : "employeeName",
              emailCell || nameCell,
              emailCell || nameCell
                ? "no staff member in your organisation with this email or name"
                : "employeeEmail is required",
            );
            skipped += 1;
            continue;
          }

          const parsedDate = dateCell ? new Date(dateCell) : null;
          if (!parsedDate || Number.isNaN(parsedDate.getTime())) {
            pushError(rowNumber, "date", dateCell, "date is required (YYYY-MM-DD)");
            skipped += 1;
            continue;
          }
          const day = anchorDay(parsedDate);

          const dedupeKey = `${userId}|${day.getTime()}`;
          if (seen.has(dedupeKey)) {
            pushError(
              rowNumber,
              "date",
              dateCell,
              "duplicate (employee, date) earlier in this file — the later row wins",
            );
          }
          seen.add(dedupeKey);

          const data = {};

          if (supplied("checkIn")) {
            const clockInAt = parseAttendanceStamp(raw.checkIn, day);
            if (clockInAt === null) {
              pushError(rowNumber, "checkIn", raw.checkIn, "checkIn must be an ISO-8601 timestamp or HH:mm");
              skipped += 1;
              continue;
            }
            data.clockInAt = clockInAt === undefined ? null : clockInAt;
          }
          if (supplied("checkOut")) {
            const clockOutAt = parseAttendanceStamp(raw.checkOut, day);
            if (clockOutAt === null) {
              pushError(rowNumber, "checkOut", raw.checkOut, "checkOut must be an ISO-8601 timestamp or HH:mm");
              skipped += 1;
              continue;
            }
            data.clockOutAt = clockOutAt === undefined ? null : clockOutAt;
          }

          if (supplied("status")) {
            const statusCell = String(raw.status ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
            if (statusCell) {
              if (!ATTENDANCE_STATUSES.includes(statusCell)) {
                pushError(
                  rowNumber,
                  "status",
                  raw.status,
                  `status must be one of ${ATTENDANCE_STATUSES.join(", ")}`,
                );
                skipped += 1;
                continue;
              }
              data.status = statusCell;
            } else if (supplied("absent")) {
              // Blank status + an explicit Absent flag: honour the flag, so a
              // hand-edited export round-trips the way the table reads.
              const absentCell = String(raw.absent ?? "").trim().toLowerCase();
              if (["yes", "true", "1", "y"].includes(absentCell)) data.status = "ABSENT";
              else if (["no", "false", "0", "n"].includes(absentCell)) data.status = "PRESENT";
            }
          }

          if (supplied("notes")) {
            const notesCell = String(raw.notes ?? "").trim();
            data.notes = notesCell ? notesCell.slice(0, 2000) : null;
          }

          const existing = await prisma.attendance.findUnique({
            where: { tenantId_userId_date: { tenantId: req.user.tenantId, userId, date: day } },
          });

          // Recompute totalMinutes off the POST-MERGE timestamps, exactly like
          // PUT /:id does — an import that only moves clockOutAt still lands a
          // correct duration.
          const finalIn = data.clockInAt !== undefined ? data.clockInAt : (existing?.clockInAt ?? null);
          const finalOut = data.clockOutAt !== undefined ? data.clockOutAt : (existing?.clockOutAt ?? null);
          if (finalIn && finalOut) {
            if (finalOut.getTime() < finalIn.getTime()) {
              pushError(rowNumber, "checkOut", raw.checkOut, "checkOut is before checkIn");
              skipped += 1;
              continue;
            }
            data.totalMinutes = Math.max(
              0,
              Math.round((finalOut.getTime() - finalIn.getTime()) / 60000),
            );
          } else if (supplied("totalMinutes")) {
            const minutesCell = String(raw.totalMinutes ?? "").trim();
            if (minutesCell === "") {
              data.totalMinutes = null;
            } else {
              const mins = parseInt(minutesCell, 10);
              if (!Number.isFinite(mins) || mins < 0) {
                pushError(
                  rowNumber,
                  "totalMinutes",
                  raw.totalMinutes,
                  "totalMinutes must be a non-negative whole number",
                );
                skipped += 1;
                continue;
              }
              data.totalMinutes = mins;
            }
          } else if (data.clockOutAt === null) {
            data.totalMinutes = null;
          }

          if (existing) {
            await prisma.attendance.update({ where: { id: existing.id }, data });
            updated += 1;
          } else {
            await prisma.attendance.create({
              data: {
                tenantId: req.user.tenantId,
                userId,
                date: day,
                status: data.status || "PRESENT",
                source: "CSV_IMPORT",
                ...data,
              },
            });
            inserted += 1;
          }
        } catch (rowErr) {
          pushError(rowNumber, "(row)", "", rowErr?.message || String(rowErr));
          skipped += 1;
        }
      }

      await writeAudit("Attendance", "CSV_IMPORT", null, req.user.userId, req.user.tenantId, {
        rowCount: rows.length,
        inserted,
        updated,
        skipped,
        errorCount: errors.length,
      });

      // `imported` is the legacy alias the older CSV surfaces return; the
      // shared toolbar reads `inserted` first and falls back to it.
      return res.json({ inserted, imported: inserted, updated, skipped, errors });
    } catch (e) {
      console.error("[attendance] import error:", e.message);
      return res.status(500).json({
        error: "Failed to import attendance rows",
        code: "ATTENDANCE_IMPORT_FAILED",
      });
    }
  },
);

// PUT /api/attendance/:id — ADMIN-only edit. Whitelisted fields: clockInAt,
// clockOutAt, status, notes. totalMinutes is recomputed if both timestamps
// are present.
router.put("/:id", verifyToken, attendanceManageGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "invalid id" });

    const existing = await prisma.attendance.findFirst({
      where: { id, tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Attendance row not found" });

    const data = {};
    if (req.body.clockInAt !== undefined) {
      data.clockInAt = req.body.clockInAt ? new Date(req.body.clockInAt) : null;
    }
    if (req.body.clockOutAt !== undefined) {
      data.clockOutAt = req.body.clockOutAt ? new Date(req.body.clockOutAt) : null;
    }
    if (req.body.status !== undefined) {
      const allowed = ["PRESENT", "HALF_DAY", "LATE", "ABSENT", "HOLIDAY"];
      if (!allowed.includes(req.body.status)) {
        return res.status(400).json({ error: "invalid status", code: "INVALID_STATUS" });
      }
      data.status = req.body.status;
    }
    if (req.body.notes !== undefined) {
      data.notes = req.body.notes ? String(req.body.notes).slice(0, 2000) : null;
    }

    // Recompute totalMinutes when both timestamps land.
    const finalIn = data.clockInAt !== undefined ? data.clockInAt : existing.clockInAt;
    const finalOut = data.clockOutAt !== undefined ? data.clockOutAt : existing.clockOutAt;
    if (finalIn && finalOut) {
      data.totalMinutes = Math.max(0, Math.round((finalOut.getTime() - finalIn.getTime()) / 60000));
    } else if (data.clockOutAt === null) {
      data.totalMinutes = null;
    }

    const row = await prisma.attendance.update({ where: { id }, data });
    await writeAudit("Attendance", "ADMIN_EDIT", row.id, req.user.userId, req.user.tenantId, {
      changedFields: Object.keys(data),
    });
    res.json(row);
  } catch (e) {
    console.error("[attendance] admin-edit error:", e.message);
    res.status(500).json({ error: "Failed to update attendance row" });
  }
});

// DELETE /api/attendance/:id — ADMIN-only hard delete. Audit-logged.
router.delete("/:id", verifyToken, attendanceManageGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "invalid id" });

    const existing = await prisma.attendance.findFirst({
      where: { id, tenantId: req.user.tenantId },
    });
    if (!existing) return res.status(404).json({ error: "Attendance row not found" });

    await prisma.attendance.delete({ where: { id } });
    await writeAudit("Attendance", "ADMIN_DELETE", id, req.user.userId, req.user.tenantId, {
      userId: existing.userId,
      date: existing.date,
    });
    res.json({ ok: true, deleted: id });
  } catch (e) {
    console.error("[attendance] admin-delete error:", e.message);
    res.status(500).json({ error: "Failed to delete attendance row" });
  }
});

// ==============================================================
// Biometric devices: admin CRUD + webhook
// ==============================================================

router.get("/devices", verifyToken, attendanceManageGate, async (req, res) => {
  try {
    const items = await prisma.biometricDevice.findMany({
      where: tenantWhere(req),
      orderBy: { createdAt: "desc" },
      // Don't leak apiKey to managers/non-admins. Admins get it back from
      // POST (create) once; subsequent GETs hide it. Rotation = destroy +
      // re-register.
      select: {
        id: true, tenantId: true, locationId: true, deviceId: true,
        vendor: true, lastSyncAt: true, isActive: true, createdAt: true,
        // apiKey deliberately omitted
      },
    });
    res.json(items);
  } catch (e) {
    console.error("[attendance] list devices error:", e.message);
    res.status(500).json({ error: "Failed to list biometric devices" });
  }
});

router.post("/devices", verifyToken, attendanceManageGate, async (req, res) => {
  try {
    const { deviceId, vendor, locationId, isActive } = req.body;
    if (!deviceId || typeof deviceId !== "string" || !deviceId.trim()) {
      return res.status(400).json({ error: "deviceId is required", code: "DEVICE_ID_REQUIRED" });
    }
    if (!vendor || typeof vendor !== "string" || !vendor.trim()) {
      return res.status(400).json({ error: "vendor is required", code: "VENDOR_REQUIRED" });
    }

    // Generate a 32-byte random API key, hex-encoded (64 chars). The plaintext
    // is returned exactly once -- in this POST response. On subsequent reads
    // the apiKey is omitted from the select.
    const apiKey = "bio_" + crypto.randomBytes(24).toString("hex");

    const device = await prisma.biometricDevice.create({
      data: {
        tenantId: req.user.tenantId,
        deviceId: deviceId.trim(),
        vendor: vendor.trim(),
        locationId: locationId ? parseInt(locationId) : null,
        isActive: isActive !== false,
        apiKey,
      },
    });

    await writeAudit("BiometricDevice", "CREATE", device.id, req.user.userId, req.user.tenantId, {
      deviceId: device.deviceId,
      vendor: device.vendor,
    });

    // Return the apiKey ONCE so the operator can paste it into the device.
    res.status(201).json(device);
  } catch (e) {
    if (e && e.code === "P2002") {
      return res.status(409).json({
        error: "deviceId already registered for this tenant",
        code: "DEVICE_ID_DUPLICATE",
      });
    }
    console.error("[attendance] create device error:", e.message);
    res.status(500).json({ error: "Failed to register biometric device" });
  }
});

router.put("/devices/:id", verifyToken, attendanceManageGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.biometricDevice.findFirst({ where: tenantWhere(req, { id }) });
    if (!existing) return res.status(404).json({ error: "Biometric device not found" });

    const data = {};
    if (req.body.vendor !== undefined) data.vendor = String(req.body.vendor).trim();
    if (req.body.locationId !== undefined) {
      data.locationId = req.body.locationId === null ? null : parseInt(req.body.locationId);
    }
    if (req.body.isActive !== undefined) data.isActive = !!req.body.isActive;

    const updated = await prisma.biometricDevice.update({
      where: { id },
      data,
      select: {
        id: true, tenantId: true, locationId: true, deviceId: true,
        vendor: true, lastSyncAt: true, isActive: true, createdAt: true,
      },
    });
    await writeAudit("BiometricDevice", "UPDATE", id, req.user.userId, req.user.tenantId, { changedFields: Object.keys(data) });
    res.json(updated);
  } catch (e) {
    console.error("[attendance] update device error:", e.message);
    res.status(500).json({ error: "Failed to update biometric device" });
  }
});

router.delete("/devices/:id", verifyToken, attendanceManageGate, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const existing = await prisma.biometricDevice.findFirst({ where: tenantWhere(req, { id }) });
    if (!existing) return res.status(404).json({ error: "Biometric device not found" });

    await prisma.biometricDevice.delete({ where: { id } });
    await writeAudit("BiometricDevice", "DELETE", id, req.user.userId, req.user.tenantId, {
      deviceId: existing.deviceId, vendor: existing.vendor,
    });
    res.status(204).send();
  } catch (e) {
    console.error("[attendance] delete device error:", e.message);
    res.status(500).json({ error: "Failed to delete biometric device" });
  }
});

// ==============================================================
// Biometric webhook -- public path (added to server.js openPaths)
// ==============================================================
//
// Body: { deviceId, userExternalId, eventType: 'clock_in'|'clock_out', timestamp }
//
// Auth: X-API-Key header matches BiometricDevice.apiKey. The device's
// tenantId is derived from the matched row -- a webhook with a key from
// tenant A cannot influence tenant B's attendance even if the body claims
// a userId from B (we require the user to be in the device's tenant).
//
// Idempotency: if a clock_in event arrives with a timestamp matching an
// existing row's clockInAt (to the second), we return 200 with the existing
// row -- biometric vendors retry on network blips and we shouldn't double-
// stamp.
router.post("/biometric/webhook", async (req, res) => {
  try {
    const apiKey = req.headers["x-api-key"];
    if (!apiKey) {
      return res.status(401).json({ error: "X-API-Key header required", code: "API_KEY_REQUIRED" });
    }

    const device = await prisma.biometricDevice.findUnique({ where: { apiKey } });
    if (!device || !device.isActive) {
      return res.status(401).json({ error: "Invalid or inactive device key", code: "INVALID_DEVICE_KEY" });
    }

    const { deviceId, userExternalId, eventType, timestamp } = req.body || {};
    if (deviceId && device.deviceId !== deviceId) {
      // Mismatched body deviceId vs the key's device -- almost certainly a
      // misconfiguration. Reject so the operator notices.
      return res.status(400).json({ error: "Body deviceId does not match X-API-Key device", code: "DEVICE_MISMATCH" });
    }
    if (!userExternalId) {
      return res.status(400).json({ error: "userExternalId is required", code: "USER_EXTERNAL_ID_REQUIRED" });
    }
    if (!["clock_in", "clock_out"].includes(eventType)) {
      return res.status(400).json({ error: "eventType must be clock_in or clock_out", code: "INVALID_EVENT_TYPE" });
    }
    const ts = parseISO(timestamp) || new Date();

    // Map userExternalId -> User. Convention: the device sends the User.id
    // (Int) as a string. If the operator wants to map by email or a custom
    // employeeId column instead, that's a follow-up (queued for the next
    // hardening pass).
    const userId = parseInt(userExternalId);
    if (!Number.isFinite(userId)) {
      return res.status(400).json({ error: "userExternalId must be a numeric User id", code: "INVALID_USER_EXTERNAL_ID" });
    }
    const user = await prisma.user.findFirst({
      where: { id: userId, tenantId: device.tenantId },
      select: { id: true },
    });
    if (!user) {
      return res.status(404).json({ error: "User not found in device's tenant", code: "USER_NOT_FOUND" });
    }

    const attendanceTimezone = await resolveAttendanceTimezone(device.tenantId);
    const day = anchorDayInTimezone(ts, attendanceTimezone);
    const existing = await prisma.attendance.findUnique({
      where: { tenantId_userId_date: { tenantId: device.tenantId, userId, date: day } },
    });

    if (eventType === "clock_in") {
      if (existing && existing.clockInAt) {
        // Idempotent: same-second retry returns the existing row.
        if (Math.abs(existing.clockInAt.getTime() - ts.getTime()) < 1000) {
          return res.status(200).json({ attendance: existing, dedup: true });
        }
        return res.status(409).json({
          error: "User already clocked in today via another channel",
          code: "ALREADY_CLOCKED_IN",
        });
      }
      const row = existing
        ? await prisma.attendance.update({
            where: { id: existing.id },
            data: { clockInAt: ts, source: "BIOMETRIC", biometricDeviceId: device.id, clockInLocationId: device.locationId },
          })
        : await prisma.attendance.create({
            data: {
              tenantId: device.tenantId, userId, date: day,
              clockInAt: ts, source: "BIOMETRIC", biometricDeviceId: device.id, clockInLocationId: device.locationId,
            },
          });
      await prisma.biometricDevice.update({ where: { id: device.id }, data: { lastSyncAt: new Date() } });
      await writeAudit("Attendance", "CLOCK_IN", row.id, null, device.tenantId, {
        source: "BIOMETRIC", deviceId: device.deviceId, ts: ts.toISOString(),
      });
      // PRD Gap §13 wave-6a — emit attendance.checked_in for biometric path
      // too so the same workflow rules fire regardless of channel.
      try {
        require("../lib/eventBus").emitEvent(
          "attendance.checked_in",
          {
            attendanceId: row.id,
            userId,
            date: row.date,
            clockInAt: row.clockInAt,
            source: "BIOMETRIC",
            biometricDeviceId: device.id,
            locationId: row.clockInLocationId,
          },
          device.tenantId,
          req.io
        );
      } catch (_e) {}
      return res.status(201).json({ attendance: row, dedup: false });
    }

    // clock_out
    if (!existing || !existing.clockInAt) {
      return res.status(409).json({
        error: "No open clock-in to close",
        code: "NO_OPEN_CLOCK_IN",
      });
    }
    if (existing.clockOutAt && Math.abs(existing.clockOutAt.getTime() - ts.getTime()) < 1000) {
      return res.status(200).json({ attendance: existing, dedup: true });
    }
    if (existing.clockOutAt) {
      return res.status(409).json({ error: "Already clocked out today", code: "ALREADY_CLOCKED_OUT" });
    }
    const totalMinutes = Math.max(0, Math.round((ts.getTime() - existing.clockInAt.getTime()) / 60000));
    const row = await prisma.attendance.update({
      where: { id: existing.id },
      data: {
        clockOutAt: ts,
        clockOutLocationId: device.locationId,
        totalMinutes,
        source: "BIOMETRIC",
        biometricDeviceId: device.id,
        status: totalMinutes < 240 ? "HALF_DAY" : "PRESENT",
      },
    });
    await prisma.biometricDevice.update({ where: { id: device.id }, data: { lastSyncAt: new Date() } });
    await writeAudit("Attendance", "CLOCK_OUT", row.id, null, device.tenantId, {
      source: "BIOMETRIC", deviceId: device.deviceId, ts: ts.toISOString(), totalMinutes,
    });
    // PRD Gap §13 wave-6a — emit attendance.checked_out for biometric path.
    try {
      require("../lib/eventBus").emitEvent(
        "attendance.checked_out",
        {
          attendanceId: row.id,
          userId,
          date: row.date,
          clockInAt: row.clockInAt,
          clockOutAt: row.clockOutAt,
          totalMinutes,
          status: row.status,
          source: "BIOMETRIC",
          biometricDeviceId: device.id,
          locationId: row.clockOutLocationId,
        },
        device.tenantId,
        req.io
      );
    } catch (_e) {}
    return res.json({ attendance: row, dedup: false });
  } catch (e) {
    console.error("[attendance] webhook error:", e.message);
    res.status(500).json({ error: "Failed to process biometric event" });
  }
});

module.exports = router;
