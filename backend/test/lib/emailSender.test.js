import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createRequire } from "node:module";

const mocks = vi.hoisted(() => {
  const Module = require("node:module");
  const fromBackend = Module.createRequire(process.cwd() + "/");
  const travelSendGridPath = fromBackend.resolve("./services/travelSendGrid");
  const wellnessSendGridPath = fromBackend.resolve("./services/wellnessSendGrid");
  const resolveSendGridConfig = vi.fn();
  const resolveWellnessSendGridConfig = vi.fn();
  Module._cache[travelSendGridPath] = {
    id: travelSendGridPath,
    filename: travelSendGridPath,
    loaded: true,
    exports: { resolveSendGridConfig },
    children: [],
    paths: [],
  };
  Module._cache[wellnessSendGridPath] = {
    id: wellnessSendGridPath,
    filename: wellnessSendGridPath,
    loaded: true,
    exports: { resolveSendGridConfig: resolveWellnessSendGridConfig },
    children: [],
    paths: [],
  };
  return { resolveSendGridConfig, resolveWellnessSendGridConfig };
});
const { resolveSendGridConfig, resolveWellnessSendGridConfig } = mocks;

const requireCJS = createRequire(import.meta.url);
const { sendEmail } = requireCJS("../../lib/emailSender");
const prisma = requireCJS("../../lib/prisma");
const originalTenantFindUnique = prisma.tenant.findUnique;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  resolveSendGridConfig.mockReset();
  resolveWellnessSendGridConfig.mockReset();
  globalThis.fetch = vi.fn().mockResolvedValue({ ok: true });
  prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: "travel" });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  prisma.tenant.findUnique = originalTenantFindUnique;
});

describe("emailSender tenant SendGrid selection", () => {
  test("uses only backend SendGrid for platform subscription email", async () => {
    resolveSendGridConfig.mockResolvedValue({
      apiKey: "SG.platform.key", fromEmail: "billing@crm.test", fromName: "Globus CRM", source: "backend",
    });
    await sendEmail({ tenantId: 91, to: "admin@example.test", subject: "Subscription purchased", useBackendProvider: true });
    expect(resolveSendGridConfig).toHaveBeenCalledWith(null);
    expect(prisma.tenant.findUnique).not.toHaveBeenCalled();
    expect(globalThis.fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer SG.platform.key");
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body).from).toEqual({ email: "billing@crm.test", name: "Globus CRM" });
  });
  test("adds the Generic organization logo only for template emails", async () => {
    resolveSendGridConfig.mockResolvedValue({ apiKey: "SG.generic.key", fromEmail: "verified@generic.test", source: "tenant" });
    prisma.tenant.findUnique.mockResolvedValue({ id: 91, vertical: "generic", name: "NovaCrest", logoUrl: "/uploads/branding/tenant-91/logo.png" });
    await sendEmail({ tenantId: 91, to: "lead@example.test", subject: "Hello", html: "<p>Body</p>", includeTenantLogo: true });
    const branded = JSON.parse(globalThis.fetch.mock.calls[0][1].body).content[1].value;
    expect(branded).toContain('src="https://crm.globusdemos.com/api/uploads/branding/tenant-91/logo.png"');
    expect(branded).toContain('<p>Body</p>');
    globalThis.fetch.mockClear();
    await sendEmail({ tenantId: 91, to: "lead@example.test", subject: "Hello", html: "<p>Body</p>" });
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body).content[1].value).toBe('<p>Body</p>');
  });

  test("uses the GlobusCRM logo without showing the organization email when no custom logo exists", async () => {
    resolveSendGridConfig.mockResolvedValue({ apiKey: "SG.generic.key", fromEmail: "verified@generic.test", source: "tenant" });
    prisma.tenant.findUnique.mockResolvedValue({ id: 91, vertical: "generic", name: "Org", ownerEmail: "owner@example.test", logoUrl: null });
    await sendEmail({ tenantId: 91, to: "lead@example.test", subject: "Hello", html: "<p>Body</p>", includeTenantLogo: true });
    const html = JSON.parse(globalThis.fetch.mock.calls[0][1].body).content[1].value;
    expect(html).toContain('/globussoft-logo-pdf.png');
    expect(html).not.toContain('owner@example.test');
  });

  test("uses the uploaded effective Brand Kit logo for Generic template email", async () => {
    const brandResolver = requireCJS('../../lib/brandResolver');
    const lookup = vi.spyOn(brandResolver, 'resolveEffectiveBrand').mockResolvedValue({ logoUrl: '/uploads/brand-kits/91/logo.png' });
    resolveSendGridConfig.mockResolvedValue({ apiKey: "SG.generic.key", fromEmail: "verified@generic.test", source: "tenant" });
    prisma.tenant.findUnique.mockResolvedValue({ id: 91, vertical: "generic", name: "Org", logoUrl: null });
    await sendEmail({ tenantId: 91, to: "lead@example.test", subject: "Hello", html: "<p>Body</p>", includeTenantLogo: true });
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body).content[1].value).toContain('/api/uploads/brand-kits/91/logo.png');
    lookup.mockRestore();
  });

  test("keeps full HTML documents intact when adding the organization header", async () => {
    resolveSendGridConfig.mockResolvedValue({ apiKey: "SG.generic.key", fromEmail: "verified@generic.test", source: "tenant" });
    prisma.tenant.findUnique.mockResolvedValue({ id: 91, vertical: "generic", name: "Org", logoUrl: null });
    await sendEmail({ tenantId: 91, to: "lead@example.test", subject: "Hello", html: '<html><head><style>p{color:blue}</style></head><body><p>Body</p></body></html>', includeTenantLogo: true });
    const html = JSON.parse(globalThis.fetch.mock.calls[0][1].body).content[1].value;
    expect(html).toMatch(/^<html><head>/);
    expect(html).toContain('<body><div style="text-align:center');
  });
  test("uses tenant credentials and sender identity when tenantId is supplied", async () => {
    resolveSendGridConfig.mockResolvedValue({
      apiKey: "SG.tenant.key",
      fromEmail: "bookings@travel.test",
      fromName: "Acme Travel",
      source: "tenant",
    });

    const result = await sendEmail({ tenantId: 73, to: "guest@example.test", subject: "Booked", text: "Confirmed" });

    expect(resolveSendGridConfig).toHaveBeenCalledWith(73);
    const [url, options] = globalThis.fetch.mock.calls[0];
    expect(url).toBe("https://api.sendgrid.com/v3/mail/send");
    expect(options.headers.Authorization).toBe("Bearer SG.tenant.key");
    expect(JSON.parse(options.body).from).toEqual({ email: "bookings@travel.test", name: "Acme Travel" });
    expect(result).toMatchObject({ sent: true, from: "bookings@travel.test", source: "tenant" });
  });

  test("does not fall back to backend credentials when a saved tenant config is invalid", async () => {
    resolveSendGridConfig.mockRejectedValue(new Error("decrypt failed"));
    const result = await sendEmail({ tenantId: 73, to: "guest@example.test", subject: "Booked", text: "Confirmed" });
    expect(result).toMatchObject({ sent: false, reason: "tenant_sendgrid_config_invalid", source: "tenant" });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test("keeps platform credentials when no tenant provider is configured", async () => {
    resolveSendGridConfig.mockResolvedValue({
      apiKey: "SG.platform.key",
      fromEmail: "noreply@crm.test",
      fromName: "Globus CRM",
      source: "backend",
    });

    const result = await sendEmail({ tenantId: 12, to: "user@example.test", subject: "Notice", text: "Hello" });

    const payload = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    expect(payload.from).toEqual({ email: "noreply@crm.test", name: "Globus CRM" });
    expect(globalThis.fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer SG.platform.key");
    expect(result).toMatchObject({ sent: true, source: "backend" });
  });

  test("preserves cc, bcc, attachment, and explicit sender-name fields for tenant delivery", async () => {
    resolveSendGridConfig.mockResolvedValue({
      apiKey: "SG.tenant.key",
      fromEmail: "bookings@travel.test",
      fromName: "Stored Name",
      source: "tenant",
    });

    await sendEmail({
      tenantId: 73,
      to: "guest@example.test",
      cc: ["agent@example.test"],
      bcc: "audit@example.test",
      subject: "Voucher",
      text: "Attached",
      fromName: "Travel Desk",
      attachments: [{ filename: "voucher.pdf", content: "cGRm", type: "application/pdf" }],
    });

    const payload = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    expect(payload.personalizations[0]).toEqual({
      to: [{ email: "guest@example.test" }],
      cc: [{ email: "agent@example.test" }],
      bcc: [{ email: "audit@example.test" }],
    });
    expect(payload.from).toEqual({ email: "bookings@travel.test", name: "Travel Desk" });
    expect(payload.attachments).toEqual([{
      content: "cGRm",
      filename: "voucher.pdf",
      type: "application/pdf",
      disposition: "attachment",
    }]);
  });

  test("uses the configured Generic organization name when sender name is missing", async () => {
    resolveSendGridConfig.mockResolvedValue({
      apiKey: "SG.generic.key",
      fromEmail: "verified@generic.test",
      fromName: "",
      source: "tenant",
    });
    prisma.tenant.findUnique.mockResolvedValue({ id: 91, vertical: "generic", name: "Configured Organization" });

    await sendEmail({ tenantId: 91, to: "lead@example.test", subject: "Hello", text: "Body", fromName: "" });

    const payload = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    expect(payload.from).toEqual({ email: "verified@generic.test", name: "Configured Organization" });
    expect(payload.from.name).not.toBe("lead@example.test");
  });

  test("does not use contact data as the sender name", async () => {
    resolveSendGridConfig.mockResolvedValue({
      apiKey: "SG.generic.key",
      fromEmail: "verified@generic.test",
      fromName: "Configured Organization",
      source: "tenant",
    });

    await sendEmail({ tenantId: 91, to: "lead@example.test", subject: "Hello", text: "Body", fromName: "Configured Organization" });

    const payload = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    expect(payload.from.name).toBe("Configured Organization");
    expect(payload.from.name).not.toBe("Lead Person");
  });

  test("uses only the Wellness tenant provider for Wellness email", async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 22, vertical: "wellness", name: "Acme Clinic" });
    resolveWellnessSendGridConfig.mockResolvedValue({
      apiKey: "SG.wellness.key",
      fromEmail: "appointments@clinic.test",
      fromName: "Acme Wellness",
      source: "tenant",
    });

    const result = await sendEmail({
      tenantId: 22,
      to: "patient@example.test",
      subject: "Appointment",
      text: "Confirmed",
      fromName: "Platform Default",
    });

    expect(resolveWellnessSendGridConfig).toHaveBeenCalledWith(22);
    expect(resolveSendGridConfig).not.toHaveBeenCalled();
    const [, options] = globalThis.fetch.mock.calls[0];
    expect(options.headers.Authorization).toBe("Bearer SG.wellness.key");
    expect(JSON.parse(options.body).from).toEqual({ email: "appointments@clinic.test", name: "Acme Wellness" });
    expect(result).toMatchObject({ sent: true, from: "appointments@clinic.test", source: "tenant" });
  });
});
