// Generic CRM lead duplicates are based on email only. Return every member
// of a matching set, including the first lead in each set.
function leadDuplicateIds(contacts) {
  const owners = new Map();
  const duplicateIds = new Set();
  for (const contact of contacts) {
    const email = String(contact.email || '').trim().toLowerCase();
    if (!email) continue;
    const owner = owners.get(email);
    if (owner !== undefined) {
      duplicateIds.add(owner);
      duplicateIds.add(contact.id);
    } else {
      owners.set(email, contact.id);
    }
  }
  return [...duplicateIds];
}

module.exports = { leadDuplicateIds };
