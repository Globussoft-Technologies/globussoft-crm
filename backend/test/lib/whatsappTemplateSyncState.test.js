import { describe, expect, test } from "vitest";
const {
  isTemplateApprovedForCurrentAccount,
  withTemplateSyncState,
} = require("../../lib/whatsappTemplateSyncState");

describe("WhatsApp template sync account state", () => {
  const syncedAt = new Date("2026-12-03T13:00:00.000Z");
  const config = {
    provider: "meta_cloud",
    businessAccountId: "waba-current",
    phoneNumberId: "phone-current",
    settings: JSON.stringify({ displayPhoneNumber: "+15556512614" }),
  };
  const currentTemplate = {
    status: "APPROVED",
    lastSyncedAt: new Date("2026-12-03T13:00:00.000Z"),
  };

  test("preserves existing settings while recording the WABA sync identity", () => {
    const settings = JSON.parse(withTemplateSyncState(config.settings, config, syncedAt));
    expect(settings.displayPhoneNumber).toBe("+15556512614");
    expect(settings.templateSync).toEqual({
      businessAccountId: "waba-current",
      phoneNumberId: "phone-current",
      syncedAt: "2026-12-03T13:00:00.000Z",
    });
  });

  test("accepts an approved row synced for the configured WABA", () => {
    const syncedConfig = {
      ...config,
      settings: withTemplateSyncState(config.settings, config, syncedAt),
    };
    expect(isTemplateApprovedForCurrentAccount(currentTemplate, syncedConfig)).toBe(true);
  });

  test("rejects stale rows, a different WABA, and non-approved templates", () => {
    const syncedConfig = {
      ...config,
      settings: withTemplateSyncState(config.settings, config, syncedAt),
    };
    expect(isTemplateApprovedForCurrentAccount({
      ...currentTemplate,
      lastSyncedAt: new Date("2026-12-03T12:59:59.000Z"),
    }, syncedConfig)).toBe(false);
    expect(isTemplateApprovedForCurrentAccount(currentTemplate, {
      ...syncedConfig,
      businessAccountId: "waba-previous",
    })).toBe(false);
    expect(isTemplateApprovedForCurrentAccount({
      ...currentTemplate,
      status: "PENDING",
    }, syncedConfig)).toBe(false);
  });
});
