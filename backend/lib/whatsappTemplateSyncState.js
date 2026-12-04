const META_CLOUD_PROVIDER = "meta_cloud";

function parseConfigSettings(settings) {
  if (settings && typeof settings === "object" && !Array.isArray(settings)) {
    return settings;
  }
  if (typeof settings !== "string" || !settings.trim()) return {};
  try {
    const parsed = JSON.parse(settings);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch (_error) {
    return {};
  }
}

function withTemplateSyncState(settings, config, syncedAt) {
  const parsedSettings = parseConfigSettings(settings);
  const date = syncedAt instanceof Date ? syncedAt : new Date(syncedAt);
  return JSON.stringify({
    ...parsedSettings,
    templateSync: {
      businessAccountId: String(config?.businessAccountId || ""),
      phoneNumberId: String(config?.phoneNumberId || ""),
      syncedAt: Number.isNaN(date.getTime()) ? null : date.toISOString(),
    },
  });
}

function getCurrentAccountSync(config) {
  // Other transports don't use Meta's WABA template list.
  if (config?.provider && config.provider !== META_CLOUD_PROVIDER) return null;

  const syncState = parseConfigSettings(config?.settings).templateSync;
  if (!syncState || !config?.businessAccountId) return null;
  // Templates belong to a WABA and can be used by its phone numbers, so a
  // phone-number change within the same WABA does not invalidate approval.
  if (String(syncState.businessAccountId || "") !== String(config.businessAccountId)) return null;
  if (!syncState.syncedAt) return null;

  const syncedAt = new Date(syncState.syncedAt).getTime();
  return Number.isFinite(syncedAt) ? syncedAt : null;
}

function isTemplateSyncedFromCurrentAccount(template, config) {
  if (config?.provider && config.provider !== META_CLOUD_PROVIDER) return true;
  const syncedAt = getCurrentAccountSync(config);
  if (syncedAt === null) return false;
  const templateSyncedAt = new Date(template.lastSyncedAt).getTime();
  return Number.isFinite(templateSyncedAt) && templateSyncedAt >= syncedAt;
}

function isTemplateApprovedForCurrentAccount(template, config) {
  return Boolean(
    template &&
    String(template.status || "").toUpperCase() === "APPROVED" &&
    isTemplateSyncedFromCurrentAccount(template, config),
  );
}

module.exports = {
  parseConfigSettings,
  withTemplateSyncState,
  getCurrentAccountSync,
  isTemplateSyncedFromCurrentAccount,
  isTemplateApprovedForCurrentAccount,
};
