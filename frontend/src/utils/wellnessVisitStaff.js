/**
 * Return the names assigned to a wellness visit. Imported visits may have
 * several practitioners; when the assignment list is present it is the
 * authoritative source and the legacy doctor relation is only a fallback.
 */
export function getVisitStaffNames(visit) {
  const assignments = Array.isArray(visit?.visitStaffAssignments)
    ? visit.visitStaffAssignments
    : [];
  const names = assignments
    .map((assignment) => String(assignment?.user?.name || '').trim())
    .filter(Boolean);

  if (names.length) return [...new Map(names.map((name) => [name.toLocaleLowerCase(), name])).values()];

  const legacyName = String(visit?.doctor?.name || '').trim();
  return legacyName ? [legacyName] : [];
}

export function getVisitStaffLabel(visit, fallback = '—') {
  const names = getVisitStaffNames(visit);
  return names.length ? names.join(', ') : fallback;
}
