const permissionModule = require('./requirePermission');
const tenantVerticalModule = require('../lib/tenantVertical');
const {
  verifyRole,
  RBAC_DENIED_MESSAGE,
  RBAC_DENIED_CODE,
} = require('./auth');

function deny(res) {
  return res.status(403).json({
    error: RBAC_DENIED_MESSAGE,
    code: RBAC_DENIED_CODE,
  });
}

/**
 * Preserve an existing role gate while allowing an exact page permission for
 * staff in an authoritative Wellness tenant. This is intentionally not a
 * general replacement for verifyRole: generic/travel tenants and customers
 * retain the original role-only behaviour.
 */
function roleOrWellnessPermission(allowedRoles, permissions) {
  const roles = new Set((allowedRoles || []).map((role) => String(role).toUpperCase()));
  const requiredKeys = (permissions || []).map(({ module, action }) => `${module}.${action}`);

  return async (req, res, next) => {
    const user = req.user;
    if (!user) return deny(res);

    // OWNER is the explicit cross-tenant superuser capability. Every
    // tenant-scoped role, including ADMIN and MANAGER, follows its permission
    // rows so API actions match the Roles & Permissions matrix.
    if (user.isOwner) return next();

    if (roles.has(String(user.role || '').toUpperCase())) return next();
    if (String(user.userType || '').toUpperCase() === 'CUSTOMER') return deny(res);

    try {
      const resolved = await tenantVerticalModule.resolveTenantVerticalDetailed(user.tenantId);
      if (resolved.lookupFailed || resolved.vertical !== 'wellness') return deny(res);

      const effectivePermissions = await permissionModule.getUserPermissions(
        user.tenantId,
        user.userId,
        'wellness',
      );
      if (requiredKeys.some((key) => effectivePermissions.has(key))) return next();
    } catch (err) {
      console.error('[roleOrWellnessPermission] permission check failed:', err);
    }

    return deny(res);
  };
}

/**
 * Preserve a shared endpoint's legacy role policy outside Wellness, while
 * using exact RBAC grants for Wellness tenant staff. This is for routers
 * mounted at vertical-neutral paths such as /api/attendance and /api/leave.
 */
function roleOrWellnessPermissionForSharedRoute(allowedRoles, permissions) {
  const legacyRoleGate = verifyRole(allowedRoles);
  const wellnessPermissionGate = roleOrWellnessPermission([], permissions);

  return async (req, res, next) => {
    if (!req.user) return deny(res);
    if (req.user.isOwner) return next();

    try {
      const resolution = await tenantVerticalModule.resolveTenantVerticalDetailed(
        req.user.tenantId,
      );
      if (resolution.lookupFailed || !resolution.vertical) return deny(res);
      if (resolution.vertical === 'wellness') {
        return wellnessPermissionGate(req, res, next);
      }
    } catch (err) {
      console.error('[roleOrWellnessPermissionForSharedRoute] vertical check failed:', err);
      return deny(res);
    }

    return legacyRoleGate(req, res, next);
  };
}

module.exports = {
  roleOrWellnessPermission,
  roleOrWellnessPermissionForSharedRoute,
};
