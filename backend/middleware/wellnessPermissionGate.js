const permissionModule = require('./requirePermission');
const tenantVerticalModule = require('../lib/tenantVertical');
const {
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

module.exports = { roleOrWellnessPermission };
