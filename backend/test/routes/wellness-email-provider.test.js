import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import prisma from "../../lib/prisma.js";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { createRequire } from "node:module";

prisma.tenant = { findUnique: vi.fn() };
prisma.tenantSetting = {
  findUnique: vi.fn(),
  upsert: vi.fn(),
  deleteMany: vi.fn(),
};
prisma.auditLog = {
  ...(prisma.auditLog || {}),
  findFirst: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
};
prisma.revokedToken = prisma.revokedToken || {};
prisma.revokedToken.findUnique = vi.fn().mockResolvedValue(null);

const requireCJS = createRequire(import.meta.url);
const previousJwtSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = "wellness-sendgrid-test-secret-with-enough-entropy";
const router = requireCJS("../../routes/wellness_email_provider");
const wellnessSendGrid = requireCJS("../../services/wellnessSendGrid");
const { decryptWellnessSendGridCredential } = requireCJS("../../lib/wellnessSendGridCredentialEncryption");
const JWT_SECRET = process.env.JWT_SECRET;

afterAll(() => {
  if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = previousJwtSecret;
});

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/wellness/email-provider", router);
  return app;
}

function tokenFor({ role = "ADMIN", tenantId = 1, vertical = "wellness" } = {}) {
  return jwt.sign({ userId: 7, tenantId, role, vertical }, JWT_SECRET, { expiresIn: "1h" });
}

beforeEach(() => {
  prisma.tenant.findUnique.mockReset().mockResolvedValue({ vertical: "wellness" });
  prisma.tenantSetting.findUnique.mockReset().mockResolvedValue(null);
  prisma.tenantSetting.upsert.mockReset().mockResolvedValue({
    id: 31,
    key: wellnessSendGrid.CONFIG_KEY,
    updatedAt: new Date("2026-10-01T00:00:00Z"),
  });
  prisma.tenantSetting.deleteMany.mockReset().mockResolvedValue({ count: 1 });
  prisma.auditLog.findFirst.mockReset().mockResolvedValue(null);
  prisma.auditLog.count.mockReset().mockResolvedValue(0);
  prisma.auditLog.create.mockReset().mockResolvedValue({ id: 1 });
  process.env.SENDGRID_API_KEY = "SG.platform.default";
  process.env.SENDGRID_FROM_EMAIL = "noreply@crm.test";
});

describe("Wellness SendGrid BYOK settings", () => {
  test("validates the persisted tenant vertical and requires an administrator to save", async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: "generic" });
    const wrongVertical = await request(makeApp())
      .put("/api/wellness/email-provider")
      .set("Authorization", `Bearer ${tokenFor()}`)
      .send({ apiKey: "SG.tenant.secret1234", fromEmail: "hello@clinic.test", fromName: "Clinic" });
    expect(wrongVertical.status).toBe(403);
    expect(wrongVertical.body.code).toBe("WELLNESS_ONLY");
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();

    prisma.tenant.findUnique.mockResolvedValue({ vertical: "wellness" });
    const nonAdmin = await request(makeApp())
      .put("/api/wellness/email-provider")
      .set("Authorization", `Bearer ${tokenFor({ role: "USER" })}`)
      .send({ apiKey: "SG.tenant.secret1234", fromEmail: "hello@clinic.test", fromName: "Clinic" });
    expect(nonAdmin.status).toBe(403);
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });

  test("encrypts each tenant credential and returns only masked status", async () => {
    const response = await request(makeApp())
      .put("/api/wellness/email-provider")
      .set("Authorization", `Bearer ${tokenFor({ tenantId: 73 })}`)
      .send({ apiKey: "SG.wellness.secret1234", fromEmail: "Appointments@Clinic.Test", fromName: "Acme Wellness" });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      configured: true,
      source: "tenant",
      fromEmail: "appointments@clinic.test",
      fromName: "Acme Wellness",
      apiKeyLast4: "****1234",
    });
    expect(response.body.apiKey).toBeUndefined();
    expect(JSON.stringify(response.body)).not.toContain("secret1234");
    const write = prisma.tenantSetting.upsert.mock.calls[0][0];
    expect(write.where.tenantId_key).toEqual({ tenantId: 73, key: wellnessSendGrid.CONFIG_KEY });
    expect(write.create.category).toBe("wellness-email");
    expect(write.create.value).toMatch(/^WELLNESS_SENDGRID_ENC:v1:/);
    expect(write.create.value).not.toContain("secret1234");
    expect(JSON.parse(decryptWellnessSendGridCredential(write.create.value))).toEqual({
      apiKey: "SG.wellness.secret1234",
      fromEmail: "appointments@clinic.test",
      fromName: "Acme Wellness",
    });
    const genericEncryption = requireCJS("../../lib/genericSendGridCredentialEncryption");
    const relabeledCiphertext = write.create.value.replace("WELLNESS_SENDGRID_ENC", "GENERIC_SENDGRID_ENC");
    expect(() => genericEncryption.decryptGenericSendGridCredential(relabeledCiphertext)).toThrow();
  });

  test("does not reveal credentials to non-admin users", async () => {
    const encrypted = requireCJS("../../lib/wellnessSendGridCredentialEncryption")
      .encryptWellnessSendGridCredential(JSON.stringify({
        apiKey: "SG.wellness.secret1234",
        fromEmail: "appointments@clinic.test",
        fromName: "Acme Wellness",
      }));
    prisma.tenantSetting.findUnique.mockResolvedValue({
      id: 11,
      value: encrypted,
      updatedAt: new Date("2026-10-01T00:00:00Z"),
    });

    const response = await request(makeApp())
      .get("/api/wellness/email-provider")
      .set("Authorization", `Bearer ${tokenFor({ role: "USER", tenantId: 92 })}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ configured: true, source: "tenant" });
    expect(JSON.stringify(response.body)).not.toContain("secret1234");
    expect(prisma.tenantSetting.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_key: { tenantId: 92, key: wellnessSendGrid.CONFIG_KEY } },
    }));
  });

  test("rejects invalid credentials before writing and removes only this tenant's config", async () => {
    const invalid = await request(makeApp())
      .put("/api/wellness/email-provider")
      .set("Authorization", `Bearer ${tokenFor()}`)
      .send({ apiKey: "not-a-key", fromEmail: "invalid", fromName: "Clinic" });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe("INVALID_SENDGRID_API_KEY");
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();

    const removed = await request(makeApp())
      .delete("/api/wellness/email-provider")
      .set("Authorization", `Bearer ${tokenFor({ tenantId: 92 })}`);
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ configured: false, source: "backend", removed: true });
    expect(prisma.tenantSetting.deleteMany).toHaveBeenCalledWith({
      where: { tenantId: 92, key: wellnessSendGrid.CONFIG_KEY },
    });
  });
});
