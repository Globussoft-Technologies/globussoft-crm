const PATIENT_ROLE_KEYS = new Set(['USER', 'CUSTOMER']);

/**
 * The legacy USER role is used for both customers and clinic staff. A staff
 * identity is established by an assigned non-patient RBAC role or a wellness
 * staff role, not by userType=STAFF or an appointment permission alone.
 */
export function isWellnessStaffBookingIdentity({
  user,
  roles = [],
  isOwner = false,
  permissionUserType,
} = {}) {
  const role = String(user?.role || '').toUpperCase();
  const userType = String(permissionUserType || user?.userType || '').toUpperCase();

  if (role === 'CUSTOMER' || userType === 'CUSTOMER') return false;
  if (isOwner || role === 'OWNER' || role === 'ADMIN' || role === 'MANAGER' || userType === 'OWNER') {
    return true;
  }
  if (String(user?.wellnessRole || '').trim()) return true;

  return Array.isArray(roles) && roles.some((assignedRole) => {
    const key = String(assignedRole?.key || assignedRole || '').trim().toUpperCase();
    return key && !PATIENT_ROLE_KEYS.has(key);
  });
}

export function getWellnessBookingMode(options = {}) {
  return isWellnessStaffBookingIdentity(options) ? 'staff' : 'self';
}

export function withWellnessBookingMode(href, mode) {
  const [path, search = ''] = String(href || '/wellness/book-appointment').split('?');
  const params = new URLSearchParams(search);
  params.set('mode', mode === 'staff' ? 'staff' : 'self');
  return `${path}?${params.toString()}`;
}
