// @ts-check
/**
 * Unit tests for the patient-resolution changes in the appointment booking
 * routes: POST /api/wellness/appointments/book and the related
 * /book-and-pay + /confirm-payment handshake.
 *
 * Pins the behaviour:
 *   1. Staff booking with an explicit `patientId` creates the Visit for that
 *      patient, not for the logged-in user's own patient record.
 *   2. Self-booking (CUSTOMER role) resolves to the user's own Patient row,
 *      creating it on first book.
 *   3. Staff booking with an unknown/tenant-mismatched patientId returns 404.
 *   4. Staff booking without a patientId falls back to the logged-in user's
 *      own patient record (back-compat for staff self-booking).
 *   5. /book-and-pay stashes the resolved patientId in Payment metadata.
 *   6. /confirm-payment reads the patientId from metadata and binds the Visit
 *      to the same patient; falls back to self-booking if absent.
 *
 * Pattern: prisma singleton monkey-patch BEFORE requiring the router, same as
 * wellness-visits-payment-link.test.js.
 */

import { describe, test, expect, beforeEach, vi } from "vitest";
import prisma from "../../lib/prisma.js";
import { createRequire } from "node:module";

// Prisma surfaces touched by the routes + appointmentService at runtime.
prisma.contact = prisma.contact || {};
prisma.contact.findUnique = vi.fn();
prisma.contact.findFirst = vi.fn();
prisma.contact.findMany = vi.fn();
prisma.contact.create = vi.fn();
prisma.contact.update = vi.fn();
prisma.$transaction = vi.fn(async (input) =>
  Array.isArray(input) ? Promise.all(input) : input(prisma),
);

prisma.patient = prisma.patient || {};
prisma.patient.findFirst = vi.fn();
prisma.patient.findMany = vi.fn();
prisma.patient.findUnique = vi.fn();
prisma.patient.create = vi.fn();
prisma.patient.update = vi.fn();

prisma.user = prisma.user || {};
prisma.user.findUnique = vi.fn();
prisma.user.update = vi.fn();

prisma.visit = prisma.visit || {};
prisma.visit.create = vi.fn();
prisma.visit.findFirst = vi.fn();
prisma.visit.findUnique = vi.fn();
prisma.visit.update = vi.fn();
// Booking now runs the doctor double-booking guard, which reads the doctor's
// surrounding visits as a list and compares real time intervals.
prisma.visit.findMany = vi.fn().mockResolvedValue([]);

prisma.service = prisma.service || {};
prisma.service.findFirst = vi.fn();
// The guard reads the booked service's durationMin to size the conflict window.
prisma.service.findUnique = vi.fn().mockResolvedValue({ durationMin: 30 });

prisma.payment = prisma.payment || {};
prisma.payment.create = vi.fn();
prisma.payment.findFirst = vi.fn();
prisma.payment.update = vi.fn();

prisma.membership = prisma.membership || {};
prisma.membership.findFirst = vi.fn();
prisma.membership.findMany = vi.fn();

prisma.treatmentPlan = prisma.treatmentPlan || {};
prisma.treatmentPlan.findFirst = vi.fn();
prisma.treatmentPlan.findMany = vi.fn();

prisma.leaveRequest = prisma.leaveRequest || {};
prisma.leaveRequest.findFirst = vi.fn();

prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();

prisma.auditLog = {
  create: vi.fn().mockResolvedValue({ id: 1 }),
  findFirst: vi.fn().mockResolvedValue(null),
};
prisma.automationRule = { findMany: vi.fn().mockResolvedValue([]) };
prisma.webhook = { findMany: vi.fn().mockResolvedValue([]) };

// Mock the shared audit writer so route + service audit calls don't error.
const requireCJS = createRequire(import.meta.url);
const deduplicationPath = requireCJS.resolve("../../utils/deduplication");
const deduplication = requireCJS(deduplicationPath);
const findDuplicateContactFull = vi.fn();
requireCJS.cache[deduplicationPath] = {
  id: deduplicationPath,
  filename: deduplicationPath,
  loaded: true,
  exports: { ...deduplication, findDuplicateContactFull },
};
const auditModulePath = requireCJS.resolve("../../lib/audit");
requireCJS.cache[auditModulePath] = {
  id: auditModulePath,
  filename: auditModulePath,
  loaded: true,
  exports: {
    writeAudit: vi.fn().mockResolvedValue({ id: 1 }),
    diffFields: vi.fn(() => []),
  },
};

// Mock verifyToken so tests don't need a real JWT for every route call.
const authMiddlewarePath = requireCJS.resolve("../../middleware/auth");
requireCJS.cache[authMiddlewarePath] = {
  id: authMiddlewarePath,
  filename: authMiddlewarePath,
  loaded: true,
  exports: {
    verifyToken: (req, _res, next) => next(),
    verifyRole: (_roles) => (req, _res, next) => next(),
    RBAC_DENIED_MESSAGE:
      "You don't have permission to perform this action. Contact your administrator.",
    RBAC_DENIED_CODE: "RBAC_DENIED",
  },
};

const permissionModule = requireCJS("../../middleware/requirePermission");
const getUserPermissions = vi.spyOn(permissionModule, "getUserPermissions");
const { seedRolePermissionCache } = requireCJS("../helpers/rbacFixtures");

import express from "express";
import request from "supertest";
import crypto from "node:crypto";

const wellnessRouter = requireCJS("../../routes/wellness");

function makeApp({
  tenantId = 1,
  userId = 7,
  role = "ADMIN",
  wellnessRole = "doctor",
  vertical = "wellness",
  userType = role === "CUSTOMER" ? "CUSTOMER" : "STAFF",
} = {}) {
  seedRolePermissionCache(permissionModule, {
    tenantId,
    userId,
    role,
    vertical,
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId, tenantId, role, wellnessRole, vertical, userType };
    next();
  });
  app.use("/api/wellness", wellnessRouter);
  return app;
}

function resetMocks() {
  findDuplicateContactFull.mockReset().mockResolvedValue(null);
  prisma.patient.findFirst.mockReset();
  prisma.patient.findMany.mockReset();
  prisma.patient.findUnique.mockReset();
  prisma.patient.create.mockReset();
  prisma.patient.update.mockReset();
  prisma.user.findUnique.mockReset();
  prisma.visit.create.mockReset();
  prisma.visit.findFirst.mockReset();
  prisma.visit.findUnique.mockReset();
  prisma.visit.update.mockReset();
  prisma.service.findFirst.mockReset();
  prisma.payment.create.mockReset();
  prisma.payment.findFirst.mockReset();
  prisma.payment.update.mockReset();
  prisma.membership.findFirst.mockReset();
  prisma.membership.findMany.mockReset();
  prisma.treatmentPlan.findFirst.mockReset();
  prisma.treatmentPlan.findMany.mockReset();
  prisma.leaveRequest.findFirst.mockReset();
  prisma.tenant.findUnique.mockReset();
  prisma.contact.findUnique.mockReset();
  prisma.contact.findFirst.mockReset();
  prisma.contact.findMany.mockReset();
  prisma.contact.create.mockReset();
  prisma.contact.update.mockReset();
  prisma.$transaction
    .mockReset()
    .mockImplementation(async (input) =>
      Array.isArray(input) ? Promise.all(input) : input(prisma),
    );
  prisma.auditLog.create.mockReset();
  prisma.auditLog.findFirst.mockReset();
  prisma.automationRule.findMany.mockReset();
  prisma.webhook.findMany.mockReset();
}

function makeVisitEnvelope({
  id = 1,
  patientId = 42,
  doctorId = null,
  serviceId = null,
}) {
  return {
    id,
    tenantId: 1,
    patientId,
    doctorId,
    serviceId,
    status: "booked",
    bookingType: "CLINIC_VISIT",
    reason: "Checkup",
    visitDate: new Date("2026-07-25T10:00:00.000Z"),
    createdAt: new Date("2026-07-21T10:00:00.000Z"),
    patient: {
      id: patientId,
      name: "Anita Sharma",
      email: "anita@example.com",
      phone: "+919876543210",
    },
    doctor: doctorId ? { id: doctorId, name: "Dr. Meena" } : null,
    service: serviceId ? { id: serviceId, name: "Consultation" } : null,
  };
}

const orderId = "order_test_123";
const paymentId = "pay_test_123";
const keySecret = "test_secret";

function computeSignature(orderId, paymentId, secret) {
  return crypto
    .createHmac("sha256", secret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
}

beforeEach(() => {
  resetMocks();
  getUserPermissions
    .mockReset()
    .mockImplementation(
      async (tenantId, userId) =>
        permissionModule.PERMISSION_CACHE.get(`${tenantId}::${userId}`)
          ?.permissions || new Set(),
    );

  // Mock tenant Razorpay gateway so book-and-pay + confirm-payment never
  // hit the network or read real credentials.
  const tenantGatewayModulePath = requireCJS.resolve(
    "../../lib/tenantPaymentGateway",
  );
  requireCJS.cache[tenantGatewayModulePath] = {
    id: tenantGatewayModulePath,
    filename: tenantGatewayModulePath,
    loaded: true,
    exports: {
      getTenantRazorpayClient: vi.fn().mockResolvedValue({
        client: {
          orders: {
            create: vi.fn().mockResolvedValue({ id: orderId }),
          },
        },
        keyId: "rzp_test_key",
      }),
      getTenantRazorpayCreds: vi.fn().mockResolvedValue({ keySecret }),
      NOT_CONFIGURED_MESSAGE: "Gateway not configured",
    },
  };

  // Default: staff self has no pre-existing patient record.
  prisma.patient.findFirst.mockResolvedValue(null);
  prisma.patient.findUnique.mockResolvedValue(null);
  prisma.patient.create.mockResolvedValue({
    id: 99,
    tenantId: 1,
    userId: 7,
    name: "Staff User",
    email: "staff@example.com",
  });
  prisma.patient.update.mockImplementation(async (args) => ({
    id: args.where.id,
    ...args.data,
  }));

  prisma.contact.findUnique.mockResolvedValue(null);
  prisma.contact.findFirst.mockResolvedValue(null);
  prisma.contact.findMany.mockResolvedValue([]);
  prisma.contact.create.mockResolvedValue({
    id: 88,
    tenantId: 1,
    name: "Staff User",
    email: "staff@example.com",
  });
  prisma.contact.update.mockImplementation(async (args) => ({
    id: args.where.id,
    ...args.data,
  }));

  prisma.user.findUnique.mockResolvedValue({
    id: 7,
    name: "Staff User",
    email: "staff@example.com",
  });

  prisma.visit.create.mockResolvedValue(
    makeVisitEnvelope({ id: 1, patientId: 42 }),
  );
  prisma.visit.update.mockImplementation(async (args) => ({
    id: args.where.id,
    ...args.data,
  }));
  prisma.leaveRequest.findFirst.mockResolvedValue(null);
  prisma.membership.findFirst.mockResolvedValue(null);
  prisma.tenant.findUnique.mockResolvedValue({
    id: 1,
    name: "Enhanced Wellness",
    vertical: "wellness",
  });
  prisma.automationRule.findMany.mockResolvedValue([]);
  prisma.webhook.findMany.mockResolvedValue([]);
});

describe("POST /api/wellness/appointments/book — patient resolution", () => {
  test("staff with explicit patientId creates the visit for that patient", async () => {
    const targetPatient = {
      id: 42,
      tenantId: 1,
      name: "Anita Sharma",
      email: "anita@example.com",
    };
    prisma.patient.findFirst.mockImplementation(async (args) => {
      if (args.where.id === 42 && args.where.tenantId === 1)
        return targetPatient;
      return null;
    });

    const res = await request(makeApp())
      .post("/api/wellness/appointments/book")
      .send({
        reason: "Routine checkup",
        doctorId: 5,
        serviceId: 10,
        appointmentDate: "2026-07-25",
        appointmentTime: "10:00",
        patientId: 42,
      });

    expect(res.status).toBe(201);
    expect(res.body.appointment.patientName).toBe("Anita Sharma");
    expect(prisma.visit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ patientId: 42 }),
      }),
    );
  });

  test("staff with invalid patientId returns 404", async () => {
    prisma.patient.findFirst.mockResolvedValue(null);

    const res = await request(makeApp())
      .post("/api/wellness/appointments/book")
      .send({
        reason: "Routine checkup",
        appointmentDate: "2026-07-25",
        appointmentTime: "10:00",
        patientId: 9999,
      });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe("PATIENT_NOT_FOUND");
    expect(prisma.visit.create).not.toHaveBeenCalled();
  });

  test("customer self-booking ignores patientId and uses their own patient record", async () => {
    const ownPatient = {
      id: 42,
      tenantId: 1,
      userId: 7,
      name: "Demo Customer",
      email: "demo@example.com",
    };
    prisma.patient.findFirst.mockImplementation(async (args) => {
      // Accept either query shape: the flat scalar form used by
      // lib/selfBookingPatient.js (which matches @@index([tenantId, userId]))
      // or the older relation-filter form. The behaviour under test is that
      // the caller gets their OWN patient row, not how the row is looked up.
      if (args.where.user?.id === 7 || args.where.userId === 7)
        return ownPatient;
      return null;
    });

    const res = await request(makeApp({ role: "USER", userType: "CUSTOMER" }))
      .post("/api/wellness/appointments/book")
      .send({
        reason: "Self checkup",
        phone: "87451 20369",
        appointmentDate: "2026-07-25",
        appointmentTime: "10:00",
        patientId: 123, // should be ignored for CUSTOMER
      });

    expect(res.status).toBe(201);
    expect(prisma.visit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ patientId: 42, bookingPhone: "+918745120369" }),
      }),
    );
  });

  test("self-booking user can apply a package assigned to their own patient record", async () => {
    const ownPatient = {
      id: 42,
      tenantId: 1,
      userId: 7,
      name: "Demo User",
      email: "demo@example.com",
    };
    prisma.patient.findFirst.mockResolvedValue(ownPatient);
    prisma.treatmentPlan.findFirst.mockResolvedValue({
      id: 9,
      tenantId: 1,
      patientId: 42,
      serviceId: 10,
      status: "active",
      completedSessions: 1,
      totalSessions: 6,
      nextDueAt: null,
    });
    prisma.visit.findMany.mockResolvedValue([]);
    prisma.visit.create.mockResolvedValue(
      makeVisitEnvelope({
        id: 15,
        patientId: 42,
        treatmentPlanId: 9,
        serviceId: 10,
      }),
    );

    const res = await request(makeApp({ role: "USER", userType: "STAFF" }))
      .post("/api/wellness/appointments/book")
      .send({
        treatmentPlanId: 9,
        reason: "Package follow-up",
        appointmentDate: "2026-07-25",
        appointmentTime: "10:00",
      });

    expect(res.status).toBe(201);
    expect(prisma.treatmentPlan.findFirst).toHaveBeenCalledWith({
      where: { id: 9, tenantId: 1, patientId: 42 },
    });
    expect(prisma.visit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          patientId: 42,
          treatmentPlanId: 9,
          serviceId: 10,
        }),
      }),
    );
  });

  test("staff without patientId falls back to their own patient record", async () => {
    const ownPatient = {
      id: 77,
      tenantId: 1,
      userId: 7,
      name: "Staff User",
      email: "staff@example.com",
    };
    prisma.patient.findFirst.mockImplementation(async (args) => {
      // Accept either query shape: the flat scalar form used by
      // lib/selfBookingPatient.js (which matches @@index([tenantId, userId]))
      // or the older relation-filter form. The behaviour under test is that
      // the caller gets their OWN patient row, not how the row is looked up.
      if (args.where.user?.id === 7 || args.where.userId === 7)
        return ownPatient;
      return null;
    });

    const res = await request(makeApp())
      .post("/api/wellness/appointments/book")
      .send({
        reason: "Staff checkup",
        appointmentDate: "2026-07-25",
        appointmentTime: "10:00",
      });

    expect(res.status).toBe(201);
    expect(prisma.visit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ patientId: 77 }),
      }),
    );
  });

  test("customer sessions cannot read the staff patient picker", async () => {
    const res = await request(
      makeApp({ role: "USER", userType: "CUSTOMER" }),
    ).get("/api/wellness/appointments/booking-patients?q=an");

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("STAFF_BOOKING_ONLY");
    expect(prisma.patient.findMany).not.toHaveBeenCalled();
  });

  test("other staff need the booking permission to access patient search", async () => {
    const res = await request(
      makeApp({ role: "USER", wellnessRole: "receptionist" }),
    ).get("/api/wellness/appointments/booking-patients?q=an");

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("WELLNESS_ROLE_FORBIDDEN");
    expect(prisma.patient.findMany).not.toHaveBeenCalled();
  });

  test("staff with book_appointment.write can access patient search", async () => {
    getUserPermissions.mockResolvedValue(new Set(["book_appointment.write"]));
    prisma.patient.findMany.mockResolvedValue([
      { id: 42, name: "Anita Sharma", phone: "9876543210", email: null },
    ]);

    const res = await request(
      makeApp({ role: "USER", wellnessRole: "receptionist" }),
    ).get("/api/wellness/appointments/booking-patients?q=anita");

    expect(res.status).toBe(200);
    expect(res.body.patients[0].id).toBe(42);
  });

  test("staff patient search is tenant scoped and returns only picker fields", async () => {
    prisma.patient.findMany.mockResolvedValue([
      {
        id: 42,
        name: "Anita Sharma",
        phone: "+919876543210",
        email: "anita@example.com",
      },
    ]);

    const res = await request(makeApp()).get(
      "/api/wellness/appointments/booking-patients?q=anita",
    );

    expect(res.status).toBe(200);
    expect(res.body.patients).toEqual([
      {
        id: 42,
        name: "Anita Sharma",
        phone: "+919876543210",
        email: "anita@example.com",
      },
    ]);
    expect(prisma.patient.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: 1, deletedAt: null }),
        select: { id: true, name: true, phone: true, email: true },
        take: 20,
      }),
    );
  });

  test("staff can add a walk-in patient through the booking-only patient surface", async () => {
    const res = await request(makeApp())
      .post("/api/wellness/appointments/booking-patients")
      .send({
        name: "Walk-in Patient",
        phone: "9876543210",
        email: "walkin@example.com",
      });

    expect(res.status).toBe(201);
    expect(prisma.contact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: "Walk-in Patient",
          email: "walkin@example.com",
          phone: "+919876543210",
          status: "Lead",
          source: "walk-in",
          assignedToId: 7,
          tenantId: 1,
        }),
      }),
    );
    expect(prisma.patient.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: "Walk-in Patient",
          email: "walkin@example.com",
          phone: "+919876543210",
          contactId: 88,
          source: "walk-in",
          tenantId: 1,
        }),
      }),
    );
  });

  test("walk-in patient links to a matching lead instead of creating a duplicate contact", async () => {
    findDuplicateContactFull.mockResolvedValue({
      contact: {
        id: 55,
        tenantId: 1,
        name: "Existing Walk-in Lead",
        email: "walkin@example.com",
        phone: null,
        status: "Lead",
      },
    });

    const res = await request(makeApp())
      .post("/api/wellness/appointments/booking-patients")
      .send({
        name: "Walk-in Patient",
        phone: "9876543210",
        email: "walkin@example.com",
      });

    expect(res.status).toBe(201);
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.contact.update).toHaveBeenCalledWith({
      where: { id: 55, tenantId: 1 },
      data: { phone: "+919876543210" },
    });
    expect(prisma.patient.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ contactId: 55 }),
      }),
    );
  });

  test("patient booking context returns active memberships, packages and upcoming appointments", async () => {
    prisma.patient.findFirst.mockResolvedValue({
      id: 42,
      name: "Anita Sharma",
      email: null,
      phone: null,
    });
    prisma.membership.findMany.mockResolvedValue([
      {
        id: 8,
        endDate: new Date("2027-01-01T00:00:00Z"),
        balance: "[]",
        plan: { name: "Wellness Membership" },
      },
    ]);
    prisma.treatmentPlan.findMany.mockResolvedValue([
      {
        id: 9,
        name: "Six-session package",
        totalSessions: 6,
        completedSessions: 1,
        status: "active",
      },
      {
        id: 10,
        name: "Completed package",
        totalSessions: 6,
        completedSessions: 6,
        status: "active",
      },
    ]);
    prisma.visit.findMany.mockResolvedValue([
      {
        id: 13,
        doctorId: 5,
        doctor: { name: "Dr. Meena" },
        service: { name: "Facial" },
        visitDate: new Date("2027-01-02T10:00:00Z"),
        status: "booked",
        reason: "Follow-up",
      },
    ]);

    const res = await request(makeApp()).get(
      "/api/wellness/appointments/booking-patients/42/context",
    );

    expect(res.status).toBe(200);
    expect(res.body.patient).toEqual(
      expect.objectContaining({ id: 42, name: "Anita Sharma" }),
    );
    expect(res.body.memberships).toHaveLength(1);
    expect(res.body.packages.map((plan) => plan.id)).toEqual([9]);
    expect(res.body.appointments[0]).toEqual(
      expect.objectContaining({ id: 13, serviceName: "Facial" }),
    );
    expect(prisma.patient.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 42,
          tenantId: 1,
          deletedAt: null,
        }),
      }),
    );
  });

  test("self-booking users can only list their own active packages with sessions remaining", async () => {
    prisma.patient.findFirst.mockResolvedValue({ id: 42 });
    prisma.treatmentPlan.findMany.mockResolvedValue([
      {
        id: 9,
        name: "Assigned package",
        totalSessions: 6,
        completedSessions: 1,
        status: "active",
        nextDueAt: null,
      },
      {
        id: 10,
        name: "Completed package",
        totalSessions: 6,
        completedSessions: 6,
        status: "active",
        nextDueAt: null,
      },
      {
        id: 11,
        name: "Expired package",
        totalSessions: 6,
        completedSessions: 1,
        status: "active",
        nextDueAt: new Date(Date.now() - 86400000),
      },
    ]);

    const res = await request(makeApp({ role: "USER", userType: "STAFF" })).get(
      "/api/wellness/appointments/my-packages",
    );

    expect(res.status).toBe(200);
    expect(res.body.map((plan) => plan.id)).toEqual([9]);
    expect(prisma.treatmentPlan.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 1, patientId: 42, status: "active" },
      }),
    );
  });

  test("staff can book for a selected patient and attach their active package", async () => {
    const targetPatient = { id: 42, tenantId: 1, name: "Anita Sharma" };
    prisma.patient.findFirst.mockResolvedValue(targetPatient);
    prisma.treatmentPlan.findFirst.mockResolvedValue({
      id: 9,
      tenantId: 1,
      patientId: 42,
      serviceId: 10,
      status: "active",
      completedSessions: 1,
      totalSessions: 6,
      nextDueAt: null,
    });
    prisma.visit.findMany.mockResolvedValue([]);
    prisma.visit.create.mockResolvedValue(
      makeVisitEnvelope({ id: 12, patientId: 42, doctorId: 5, serviceId: 10 }),
    );

    const res = await request(makeApp({ role: "MANAGER" }))
      .post("/api/wellness/appointments/book-for-patient")
      .send({
        patientId: 42,
        treatmentPlanId: 9,
        reason: "Package follow-up",
        doctorId: 5,
        serviceId: 10,
        appointmentDate: "2026-07-25",
        appointmentTime: "10:00",
      });

    expect(res.status).toBe(201);
    expect(res.body.appointment.patientName).toBe("Anita Sharma");
    expect(prisma.visit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          patientId: 42,
          treatmentPlanId: 9,
          serviceId: 10,
        }),
      }),
    );
  });

  test("staff booking endpoint requires a patient id", async () => {
    const res = await request(makeApp())
      .post("/api/wellness/appointments/book-for-patient")
      .send({
        reason: "Checkup",
        appointmentDate: "2026-07-25",
        appointmentTime: "10:00",
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("PATIENT_REQUIRED");
    expect(prisma.visit.create).not.toHaveBeenCalled();
  });
});

test.each(["book", "book-and-pay"])("%s rejects an invalid booking phone before booking or payment", async path => {
  const res = await request(makeApp({ role: "USER", userType: "CUSTOMER" }))
    .post("/api/wellness/appointments/" + path)
    .send({ phone: "invalid9876543210" });
  expect(res.status).toBe(400);
  expect(res.body.code).toBe("INVALID_PHONE");
});

describe("POST /api/wellness/appointments/book-and-pay + confirm-payment — patient resolution", () => {
  test("book-and-pay stashes resolved patientId in payment metadata", async () => {
    const targetPatient = {
      id: 42,
      tenantId: 1,
      name: "Anita Sharma",
      email: "anita@example.com",
    };
    prisma.patient.findFirst.mockImplementation(async (args) => {
      if (args.where.id === 42 && args.where.tenantId === 1)
        return targetPatient;
      return null;
    });
    prisma.service.findFirst.mockResolvedValue({
      id: 10,
      tenantId: 1,
      name: "Consultation",
      basePrice: 1000,
      isActive: true,
    });

    const paymentRowId = 55;
    prisma.payment.create.mockResolvedValue({
      id: paymentRowId,
      gatewayId: orderId,
    });

    const res = await request(makeApp())
      .post("/api/wellness/appointments/book-and-pay")
      .send({
        reason: "Paid checkup",
        phone: "+44 7700 900123",
        serviceId: 10,
        appointmentDate: "2026-07-25",
        appointmentTime: "10:00",
        patientId: 42,
      });

    expect(res.status).toBe(201);
    expect(JSON.parse(prisma.payment.create.mock.calls[0][0].data.metadata).bookingPhone).toBe("+447700900123");
    expect(prisma.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: expect.stringContaining('"patientId":42'),
        }),
      }),
    );
  });

  test("confirm-payment reads patientId from metadata and binds visit to that patient", async () => {
    const targetPatient = {
      id: 42,
      tenantId: 1,
      name: "Anita Sharma",
      email: "anita@example.com",
    };
    prisma.patient.findFirst.mockImplementation(async (args) => {
      if (args.where.id === 42 && args.where.tenantId === 1)
        return targetPatient;
      return null;
    });
    prisma.payment.findFirst.mockResolvedValue({
      id: 55,
      tenantId: 1,
      status: "PENDING",
      amount: 1180,
      metadata: JSON.stringify({
        kind: "appointment_payment",
        patientId: 42,
        serviceId: 10,
        appointmentDate: "2026-07-25",
        appointmentTime: "10:00",
        reason: "Paid checkup",
      }),
    });
    prisma.visit.create.mockResolvedValue(
      makeVisitEnvelope({ id: 101, patientId: 42 }),
    );

    const res = await request(makeApp())
      .post("/api/wellness/appointments/confirm-payment")
      .send({
        paymentId: 55,
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: computeSignature(orderId, paymentId, keySecret),
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(prisma.visit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ patientId: 42 }),
      }),
    );
  });

  test("confirm-payment falls back to self-booking when metadata has no patientId", async () => {
    const ownPatient = {
      id: 42,
      tenantId: 1,
      userId: 7,
      name: "Staff User",
      email: "staff@example.com",
    };
    prisma.patient.findFirst.mockImplementation(async (args) => {
      // Accept either query shape: the flat scalar form used by
      // lib/selfBookingPatient.js (which matches @@index([tenantId, userId]))
      // or the older relation-filter form. The behaviour under test is that
      // the caller gets their OWN patient row, not how the row is looked up.
      if (args.where.user?.id === 7 || args.where.userId === 7)
        return ownPatient;
      return null;
    });
    prisma.payment.findFirst.mockResolvedValue({
      id: 55,
      tenantId: 1,
      status: "PENDING",
      amount: 1180,
      metadata: JSON.stringify({
        kind: "appointment_payment",
        serviceId: 10,
        appointmentDate: "2026-07-25",
        appointmentTime: "10:00",
        reason: "Paid checkup",
      }),
    });
    prisma.visit.create.mockResolvedValue(
      makeVisitEnvelope({ id: 101, patientId: 42 }),
    );

    const res = await request(makeApp())
      .post("/api/wellness/appointments/confirm-payment")
      .send({
        paymentId: 55,
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: computeSignature(orderId, paymentId, keySecret),
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(prisma.visit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ patientId: 42 }),
      }),
    );
  });
});
