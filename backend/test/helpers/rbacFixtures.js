function seedRolePermissionCache(permissionModule, { tenantId, userId, role, vertical, permissions: explicitPermissions }) {
  const permissions = explicitPermissions
    ? new Set(explicitPermissions)
    : permissionModule.legacyTestPermissionsForRole(role);
  permissionModule.PERMISSION_CACHE.set(`${tenantId}::${userId}`, {
    permissions,
    timestamp: Date.now(),
    vertical,
  });
}

module.exports = { seedRolePermissionCache };
