const { verifyRole, RBAC_DENIED_MESSAGE, RBAC_DENIED_CODE } = require('./auth');
const permissionModule = require('./requirePermission');

/**
 * Use an exact RBAC permission for Generic CRM while preserving the legacy
 * role contract for the other verticals. Authentication must run first.
 */
function roleOrGenericPermission(allowedRoles, module, action, alternativePermissions = []) {
  const legacyRoleGate = verifyRole(allowedRoles);
  const roles = new Set((allowedRoles || []).map((role) => String(role).toUpperCase()));
  const requiredKey = `${module}.${action}`;
  const acceptedPermissions = new Set([requiredKey, ...alternativePermissions]);

  return async (req, res, next) => {
    if (req.user?.vertical !== 'generic') return legacyRoleGate(req, res, next);
    if (!req.user?.userId || !req.user?.tenantId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (String(req.user.userType || '').toUpperCase() === 'CUSTOMER') {
      return res.status(403).json({ error: RBAC_DENIED_MESSAGE, code: RBAC_DENIED_CODE });
    }
    if (roles.has(String(req.user.role || '').toUpperCase())) return next();

    try {
      const permissions = await permissionModule.getUserPermissions(
        req.user.tenantId,
        req.user.userId,
        'generic',
      );
      if ([...acceptedPermissions].some((permission) => permissions.has(permission))) return next();
    } catch (err) {
      console.error('[roleOrGenericPermission] permission check failed:', err);
    }

    return res.status(403).json({
      error: RBAC_DENIED_MESSAGE,
      code: RBAC_DENIED_CODE,
      required: requiredKey,
    });
  };
}

module.exports = { roleOrGenericPermission };
