import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const permissionModule = require("../../middleware/requirePermission");
const tenantVerticalModule = require("../../lib/tenantVertical");

const realGetUserPermissions = permissionModule.getUserPermissions;
const realResolveTenantVerticalDetailed =
  tenantVerticalModule.resolveTenantVerticalDetailed;

function makeReqResNext(user = {}) {
  const req = {
    user: {
      userId: 41,
      tenantId: 7,
      role: "USER",
      userType: "STAFF",
      ...user,
    },
  };
  const res = {
    statusCode: 200,
    body: null,
    status: vi.fn(function status(code) {
      this.statusCode = code;
      return this;
    }),
    json: vi.fn(function json(body) {
      this.body = body;
      return this;
    }),
  };
  const next = vi.fn();
  return { req, res, next };
}

beforeEach(() => {
  tenantVerticalModule.resolveTenantVerticalDetailed = vi
    .fn()
    .mockResolvedValue({
      vertical: "wellness",
      lookupFailed: false,
      error: null,
    });
  permissionModule.getUserPermissions = vi.fn().mockResolvedValue(new Set());
});

afterEach(() => {
  permissionModule.getUserPermissions = realGetUserPermissions;
  tenantVerticalModule.resolveTenantVerticalDetailed =
    realResolveTenantVerticalDetailed;
});

describe("roleOrWellnessPermission", () => {
  test("lets a newly created Wellness role use the exact assigned page permission", async () => {
    const {
      roleOrWellnessPermission,
    } = require("../../middleware/wellnessPermissionGate");
    permissionModule.getUserPermissions.mockResolvedValue(
      new Set(["wellness_telecaller.read"]),
    );
    const gate = roleOrWellnessPermission(
      ["ADMIN", "MANAGER"],
      [{ module: "wellness_telecaller", action: "read" }],
    );
    const ctx = makeReqResNext({ wellnessRole: "doctor" });

    await gate(ctx.req, ctx.res, ctx.next);

    expect(ctx.next).toHaveBeenCalledOnce();
    expect(ctx.res.status).not.toHaveBeenCalled();
  });

  test("allows a custom staff role through a shared route when its action is granted", async () => {
    const {
      roleOrWellnessPermissionForSharedRoute,
    } = require("../../middleware/wellnessPermissionGate");
    permissionModule.getUserPermissions.mockResolvedValue(
      new Set(["staff.read"]),
    );
    const gate = roleOrWellnessPermissionForSharedRoute(
      ["ADMIN", "MANAGER"],
      [{ module: "staff", action: "read" }],
    );
    const ctx = makeReqResNext({ role: "USER", wellnessRole: "custom_staff" });

    await gate(ctx.req, ctx.res, ctx.next);

    expect(ctx.next).toHaveBeenCalledOnce();
    expect(ctx.res.status).not.toHaveBeenCalled();
    expect(permissionModule.getUserPermissions).toHaveBeenCalledWith(
      7,
      41,
      "wellness",
    );
  });

  test("does not admit a custom staff role to a shared route without its grant", async () => {
    const {
      roleOrWellnessPermissionForSharedRoute,
    } = require("../../middleware/wellnessPermissionGate");
    const gate = roleOrWellnessPermissionForSharedRoute(
      ["ADMIN", "MANAGER"],
      [{ module: "staff", action: "write" }],
    );
    const ctx = makeReqResNext({ role: "USER", wellnessRole: "custom_staff" });

    await gate(ctx.req, ctx.res, ctx.next);

    expect(ctx.res.statusCode).toBe(403);
    expect(ctx.res.body.code).toBe("WELLNESS_ROLE_FORBIDDEN");
    expect(ctx.next).not.toHaveBeenCalled();
  });

  test("does not let a sibling Wellness page permission unlock the route", async () => {
    const {
      roleOrWellnessPermission,
    } = require("../../middleware/wellnessPermissionGate");
    permissionModule.getUserPermissions.mockResolvedValue(
      new Set(["wellness_invoices.read"]),
    );
    const gate = roleOrWellnessPermission(
      ["ADMIN", "MANAGER"],
      [{ module: "wellness_telecaller", action: "read" }],
    );
    const ctx = makeReqResNext();

    await gate(ctx.req, ctx.res, ctx.next);

    expect(ctx.res.statusCode).toBe(403);
    expect(ctx.res.body.code).toBe("WELLNESS_ROLE_FORBIDDEN");
    expect(ctx.next).not.toHaveBeenCalled();
  });

  test.each(["generic", "travel"])(
    "does not apply the permission fallback to a %s tenant",
    async (vertical) => {
      const {
        roleOrWellnessPermission,
      } = require("../../middleware/wellnessPermissionGate");
      tenantVerticalModule.resolveTenantVerticalDetailed.mockResolvedValue({
        vertical,
        lookupFailed: false,
        error: null,
      });
      permissionModule.getUserPermissions.mockResolvedValue(
        new Set(["wellness_telecaller.read"]),
      );
      const gate = roleOrWellnessPermission(
        ["ADMIN", "MANAGER"],
        [{ module: "wellness_telecaller", action: "read" }],
      );
      const ctx = makeReqResNext();

      await gate(ctx.req, ctx.res, ctx.next);

      expect(ctx.res.statusCode).toBe(403);
      expect(ctx.next).not.toHaveBeenCalled();
    },
  );

  test("requires an explicit permission for tenant ADMIN and MANAGER roles", async () => {
    const {
      roleOrWellnessPermission,
    } = require("../../middleware/wellnessPermissionGate");
    const gate = roleOrWellnessPermission(
      ["ADMIN", "MANAGER"],
      [{ module: "wellness_telecaller", action: "read" }],
    );

    for (const role of ["ADMIN", "MANAGER"]) {
      const ctx = makeReqResNext({ role });
      await gate(ctx.req, ctx.res, ctx.next);
      expect(ctx.res.statusCode).toBe(403);
      expect(ctx.next).not.toHaveBeenCalled();
    }
    expect(permissionModule.getUserPermissions).toHaveBeenCalledTimes(2);

    permissionModule.getUserPermissions.mockResolvedValue(
      new Set(["wellness_telecaller.read"]),
    );
    for (const role of ["ADMIN", "MANAGER"]) {
      const ctx = makeReqResNext({ role });
      await gate(ctx.req, ctx.res, ctx.next);
      expect(ctx.next).toHaveBeenCalledOnce();
    }
  });

  test("requires the saved page grant even for a listed role in a Wellness tenant", async () => {
    const {
      roleOrWellnessPermission,
    } = require("../../middleware/wellnessPermissionGate");
    const gate = roleOrWellnessPermission(
      ["ADMIN", "MANAGER"],
      [{ module: "wellness_giftcards", action: "update" }],
      { wellnessTenantRequired: true, allowListedWellnessRoles: true },
    );

    permissionModule.getUserPermissions.mockResolvedValue(
      new Set(["wellness_giftcards.update"]),
    );
    const ctx = makeReqResNext({ role: "MANAGER" });
    await gate(ctx.req, ctx.res, ctx.next);

    expect(ctx.next).toHaveBeenCalledOnce();
    expect(permissionModule.getUserPermissions).toHaveBeenCalledWith(
      7,
      41,
      "wellness",
    );
  });

  test("Wellness-specific wrappers return WELLNESS_TENANT_REQUIRED on other verticals", async () => {
    const {
      roleOrWellnessPermission,
    } = require("../../middleware/wellnessPermissionGate");
    tenantVerticalModule.resolveTenantVerticalDetailed.mockResolvedValue({
      vertical: "generic",
      lookupFailed: false,
      error: null,
    });
    const gate = roleOrWellnessPermission(
      ["ADMIN"],
      [{ module: "wellness_giftcards", action: "read" }],
      { wellnessTenantRequired: true },
    );
    const ctx = makeReqResNext({ role: "ADMIN" });

    await gate(ctx.req, ctx.res, ctx.next);

    expect(ctx.res.statusCode).toBe(403);
    expect(ctx.res.body.code).toBe("WELLNESS_TENANT_REQUIRED");
    expect(ctx.next).not.toHaveBeenCalled();
  });

  test("fails closed for CUSTOMER users and permission lookup failures", async () => {
    const {
      roleOrWellnessPermission,
    } = require("../../middleware/wellnessPermissionGate");
    const gate = roleOrWellnessPermission(
      ["ADMIN", "MANAGER"],
      [{ module: "wellness_telecaller", action: "read" }],
    );
    const customer = makeReqResNext({ userType: "CUSTOMER" });
    await gate(customer.req, customer.res, customer.next);
    expect(customer.res.statusCode).toBe(403);

    permissionModule.getUserPermissions.mockRejectedValue(
      new Error("db offline"),
    );
    const failedLookup = makeReqResNext();
    await gate(failedLookup.req, failedLookup.res, failedLookup.next);
    expect(failedLookup.res.statusCode).toBe(403);
    expect(failedLookup.next).not.toHaveBeenCalled();
  });
});
