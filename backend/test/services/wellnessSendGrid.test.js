import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import prisma from "../../lib/prisma.js";
import { createRequire } from "node:module";

prisma.tenantSetting = {
  findUnique: vi.fn(),
  upsert: vi.fn(),
  deleteMany: vi.fn(),
};

const previousJwtSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = "wellness-sendgrid-service-test-secret";
const requireCJS = createRequire(import.meta.url);
const wellnessSendGrid = requireCJS("../../services/wellnessSendGrid");
const { encryptWellnessSendGridCredential } = requireCJS("../../lib/wellnessSendGridCredentialEncryption");
const previousApiKey = process.env.SENDGRID_API_KEY;
const previousFromEmail = process.env.SENDGRID_FROM_EMAIL;
const previousFromName = process.env.SENDGRID_FROM_NAME;

afterAll(() => {
  if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = previousJwtSecret;
  if (previousApiKey === undefined) delete process.env.SENDGRID_API_KEY;
  else process.env.SENDGRID_API_KEY = previousApiKey;
  if (previousFromEmail === undefined) delete process.env.SENDGRID_FROM_EMAIL;
  else process.env.SENDGRID_FROM_EMAIL = previousFromEmail;
  if (previousFromName === undefined) delete process.env.SENDGRID_FROM_NAME;
  else process.env.SENDGRID_FROM_NAME = previousFromName;
});

beforeEach(() => {
  prisma.tenantSetting.findUnique.mockReset().mockResolvedValue(null);
  prisma.tenantSetting.upsert.mockReset();
  prisma.tenantSetting.deleteMany.mockReset();
  process.env.SENDGRID_API_KEY = "SG.platform.default";
  process.env.SENDGRID_FROM_EMAIL = "noreply@platform.test";
  process.env.SENDGRID_FROM_NAME = "Platform Sender";
});

describe("wellnessSendGrid tenant resolution", () => {
  test("decrypts the selected tenant's credentials and sender identity", async () => {
    const encrypted = encryptWellnessSendGridCredential(JSON.stringify({
      apiKey: "SG.wellness.secret1234",
      fromEmail: "appointments@clinic.test",
      fromName: "Acme Wellness",
    }));
    prisma.tenantSetting.findUnique.mockResolvedValue({
      id: 9,
      value: encrypted,
      updatedAt: new Date("2026-10-01T00:00:00Z"),
    });

    const provider = await wellnessSendGrid.resolveSendGridConfig(73);

    expect(prisma.tenantSetting.findUnique).toHaveBeenCalledWith({
      where: { tenantId_key: { tenantId: 73, key: "wellness.email.sendgrid" } },
      select: { id: true, value: true, updatedAt: true },
    });
    expect(provider).toEqual({
      apiKey: "SG.wellness.secret1234",
      fromEmail: "appointments@clinic.test",
      fromName: "Acme Wellness",
      source: "tenant",
    });
  });

  test("uses only the platform fallback when this tenant has no Wellness config", async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue(null);

    const provider = await wellnessSendGrid.resolveSendGridConfig(92);

    expect(prisma.tenantSetting.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_key: { tenantId: 92, key: "wellness.email.sendgrid" } },
    }));
    expect(provider).toEqual({
      apiKey: "SG.platform.default",
      fromEmail: "noreply@platform.test",
      fromName: "Platform Sender",
      source: "backend",
    });
  });
});
