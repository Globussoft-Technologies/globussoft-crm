const { normalizePhone } = require('../utils/deduplication');

// Match the signals used by /contacts/duplicates/find. Return every member
// of a matching set, including the first lead in each set.
function leadDuplicateIds(contacts) {
  const owners = new Map();
  const duplicateIds = new Set();
  for (const contact of contacts) {
    const email = String(contact.email || '').trim().toLowerCase();
    const phone = normalizePhone(contact.phone);
    const phoneDigits = phone ? phone.slice(-10) : '';
    const name = String(contact.name || '').trim().toLowerCase();
    const company = String(contact.company || '').trim().toLowerCase();
    const keys = [
      email && `email:${email}`,
      phoneDigits.length >= 10 && `phone:${phoneDigits}`,
      name && company && `name-company:${name}|${company}`,
    ].filter(Boolean);
    for (const key of keys) {
      const owner = owners.get(key);
      if (owner !== undefined) {
        duplicateIds.add(owner);
        duplicateIds.add(contact.id);
      } else {
        owners.set(key, contact.id);
      }
    }
  }
  return [...duplicateIds];
}

module.exports = { leadDuplicateIds };
