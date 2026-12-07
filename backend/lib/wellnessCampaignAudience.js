'use strict';

const prisma = require('./prisma');
const { normalizeGenericWhatsAppThreadPhone, normalizePhoneValue } = require('./phoneFormatting');
const { loadSegmentFacts } = require('./wellnessAudienceSegments');

function destination(raw) {
  const value = normalizePhoneValue(raw);
  if (!/^\+?[\d\s().-]+$/.test(value)) return '';
  const canonical = normalizeGenericWhatsAppThreadPhone(value.replace(/^00/, '+'));
  return /^\+[1-9]\d{9,14}$/.test(canonical) ? canonical : '';
}

async function loadAudience(tenantId, withProfiles = false) {
  if (!Number.isSafeInteger(tenantId) || tenantId < 1) throw new TypeError('A tenant ID is required');
  const where = { tenantId, deletedAt: null };
  const patientFields = withProfiles ? {
    id: true, gender: true, dob: true, anniversary: true, createdAt: true, tagsJson: true,
    tags: { where: { tag: { tenantId } }, select: { tag: { select: { name: true } } } },
  } : {};
  const contactFields = withProfiles ? {
    birthDate: true, anniversary: true, createdAt: true, tagsJson: true, walletBalance: true,
  } : {};
  const [patients, contacts, optOuts, decisions] = await Promise.all([
    prisma.patient.findMany({
      where: { ...where, ...(withProfiles ? { OR: [{ phone: { not: null } }, { contactId: { not: null } }] } : { phone: { not: null } }) },
      select: { name: true, displayName: true, email: true, phone: true, contactId: true, ...patientFields },
      orderBy: { id: 'asc' },
    }),
    prisma.contact.findMany({
      where: { ...where, OR: [{ phone: { not: null } }, { whatsappPhone: { not: null } }] },
      select: { id: true, name: true, email: true, phone: true, whatsappPhone: true, ...contactFields },
      orderBy: { id: 'asc' },
    }),
    prisma.whatsAppOptOut.findMany({ where: { tenantId }, select: { contactPhone: true } }),
    prisma.consentRecord.findMany({
      where: { tenantId, type: 'marketing_whatsapp' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { contactId: true, granted: true },
    }),
  ]);

  const blocked = new Set(optOuts.map(row => destination(row.contactPhone)));
  const consent = new Map();
  for (const decision of decisions) {
    if (!consent.has(decision.contactId)) consent.set(decision.contactId, decision.granted);
  }
  const byPhone = new Map();
  function add(record, phone, contactId, source) {
    if (!phone || blocked.has(phone)) return;
    if (consent.get(contactId) === false) {
      blocked.add(phone);
      byPhone.delete(phone);
      return;
    }
    const name = record.displayName || record.name || '';
    let row = byPhone.get(phone);
    if (!row) {
      row = { phone, name, aliases: new Set(), sources: new Set() };
      if (withProfiles) row.profiles = [];
      byPhone.set(phone, row);
    }
    if (!row.name) row.name = name;
    for (const alias of [record.name, record.displayName, record.email]) {
      if (alias) row.aliases.add(alias);
    }
    row.sources.add(source);
    if (withProfiles) row.profiles.push({ source, record });
  }
  for (const patient of patients) {
    add(patient, destination(patient.phone), patient.contactId, 'patient');
  }
  for (const contact of contacts) {
    const phone = destination(contact.whatsappPhone) || destination(contact.phone);
    add(contact, phone, contact.id, 'contact');
  }
  // A patient's clinical history belongs to their linked contact even when
  // the contact uses a different WhatsApp number or the patient has no phone.
  if (withProfiles) {
    const contactsById = new Map(contacts.map(contact => [contact.id, contact]));
    for (const patient of patients) {
      const contact = contactsById.get(patient.contactId);
      if (!contact) continue;
      const patientPhone = destination(patient.phone);
      const contactPhone = destination(contact.whatsappPhone) || destination(contact.phone);
      if (contactPhone === patientPhone) continue;
      byPhone.get(contactPhone)?.profiles.push({ source: 'patient', record: patient });
      byPhone.get(patientPhone)?.profiles.push({ source: 'contact', record: contact });
    }
  }
  return Array.from(byPhone.values(), row => ({
    phone: row.phone, name: row.name || row.phone, aliases: [...row.aliases], sources: [...row.sources],
    ...(withProfiles && { profiles: row.profiles }),
  }));
}

function searchMatcher(query) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return () => true;
  const digits = /^[+\d\s().-]+$/.test(needle) ? needle.replace(/\D/g, '') : '';
  return (phone, aliases) => (digits && phone.includes(digits)) ||
    aliases.some(alias => alias && alias.toLowerCase().includes(needle));
}

function searchAudience(rows, query) {
  const matchesQuery = searchMatcher(query);
  return rows.filter(row => matchesQuery(row.phone, [row.name, ...row.aliases]));
}

const factGroups = new Set(['wallet', 'cashback', 'membership', 'package', 'bookings', 'visited', 'notVisited', 'neverVisited', 'staff']);
const factSorts = new Set(['lastVisit', 'cashback', 'wallet', 'averageBill', 'lastBill', 'visits', 'totalSales']);
const activityGroups = new Set(['new', 'bookings', 'visited', 'notVisited']);
const occasionGroups = new Set(['birthday', 'anniversary']);
const DAY = 86400000;

function dateKey(value) {
  return value ? new Date(value).toISOString().slice(0, 10) : '';
}

function withDefaultDates(filters) {
  if (filters.from || filters.to) return filters;
  const now = Date.now();
  const today = dateKey(now);
  if (occasionGroups.has(filters.group)) return { ...filters, from: today, to: dateKey(now + 29 * DAY) };
  if (activityGroups.has(filters.group)) return { ...filters, from: dateKey(now - 29 * DAY), to: today };
  return filters;
}

function inRange(value, { from, to }) {
  return Boolean(value && (!from || value >= from) && (!to || value <= to));
}

function recurringInRange(date, { from, to }) {
  if (!date) return false;
  const monthDay = date.slice(5);
  if (!to) return monthDay >= from.slice(5);
  if (!from) return monthDay <= to.slice(5);
  // Start with the first candidate occurrence. February 29 can skip up to
  // seven years at a non-leap century, so check its actual calendar date.
  const firstYear = Number(from.slice(0, 4)) + Number(monthDay < from.slice(5));
  const lastYear = Number(to.slice(0, 4));
  for (let year = firstYear; year <= Math.min(firstYear + 8, lastYear); year++) {
    const candidate = String(year).padStart(4, '0') + '-' + monthDay;
    if (candidate <= to && dateKey(candidate) === candidate) return true;
  }
  return false;
}

function tagsOf(record) {
  const tags = (record.tags || []).map(link => link.tag.name);
  if (record.tagsJson) {
    try {
      const values = JSON.parse(record.tagsJson);
      if (Array.isArray(values)) tags.push(...values.filter(value => typeof value === 'string'));
    } catch { /* Older records can have malformed free-text tags. */ }
  }
  return tags;
}

function makeProfile(record, contact, facts) {
  const rawGender = record.gender?.toLowerCase();
  return {
    ...facts,
    aliases: [record.displayName, record.name, record.email, contact?.name, contact?.email],
    email: record.email || contact?.email,
    joined: dateKey(record.createdAt), birthday: dateKey(record.dob || record.birthDate || contact?.birthDate),
    anniversary: dateKey(record.anniversary || contact?.anniversary), lastVisit: dateKey(facts?.lastVisit),
    wallet: facts?.walletBalance ?? contact?.walletBalance ?? 0, cashback: facts?.cashbackEarned || 0,
    visits: facts?.visitCount || 0,
    gender: ({ m: 'male', f: 'female' })[rawGender] || rawGender,
    tags: [...tagsOf(record), ...(contact && contact !== record ? tagsOf(contact) : [])],
  };
}

function profilesFor(row, facts) {
  const profiles = [];
  const linked = new Set();
  const contacts = new Map(row.profiles.filter(p => p.source === 'contact').map(p => [p.record.id, p.record]));
  for (const { source, record } of row.profiles) {
    if (source !== 'patient') continue;
    profiles.push(makeProfile(record, contacts.get(record.contactId), facts.get(record.id)));
    linked.add(record.contactId);
  }
  for (const [id, record] of contacts) {
    if (!linked.has(id)) profiles.push(makeProfile(record, record));
  }
  return profiles;
}

function matches(profile, filters) {
  if (filters.gender && profile.gender !== filters.gender) return false;
  if (filters.tag && !profile.tags.some(tag => tag.toLowerCase() === filters.tag.toLowerCase())) return false;
  switch (filters.group) {
    case 'new': return inRange(profile.joined, filters);
    case 'wallet': return profile.wallet > 0;
    case 'cashback': return profile.cashback > 0;
    case 'membership': return profile.activeMembership;
    case 'package': return profile.activePackage;
    case 'bookings': return profile.recentBooking;
    case 'staff': return profile.staffVisit;
    case 'visited': return inRange(profile.lastVisit, filters);
    case 'notVisited': return Boolean(profile.lastVisit) && !inRange(profile.lastVisit, filters);
    case 'birthday':
    case 'anniversary': return recurringInRange(profile[filters.group], filters);
    default: return true;
  }
}

function compare(a, b, descending) {
  if (a == null || a === '') return b == null || b === '' ? 0 : 1;
  if (b == null || b === '') return -1;
  const result = typeof a === 'string' ? a.localeCompare(b, undefined, { sensitivity: 'base' }) : a - b;
  return descending ? -result : result;
}

async function queryAudience(tenantId, input = {}) {
  if (!Number.isSafeInteger(tenantId) || tenantId < 1) throw new TypeError('A tenant ID is required');
  const filters = withDefaultDates(input);
  const useFacts = factGroups.has(filters.group) || factSorts.has(filters.sort);
  const [audience, facts, tagRecords, staff] = await Promise.all([
    loadAudience(tenantId, true),
    useFacts ? loadSegmentFacts(tenantId, filters) : new Map(),
    prisma.tag.findMany({ where: { tenantId }, select: { name: true } }),
    prisma.user.findMany({ where: { tenantId, userType: { in: ['STAFF', 'OWNER'] } },
      select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }] }),
  ]);
  const tags = new Set(tagRecords.map(record => record.name));
  for (const row of audience) {
    for (const { record } of row.profiles) for (const tag of tagsOf(record)) tags.add(tag);
  }
  const sort = filters.sort || 'name';
  const descending = filters.direction === 'desc';
  const matchesByPhone = [];
  const matchesQuery = searchMatcher(filters.q);
  for (const row of audience) {
    const profiles = profilesFor(row, facts);
    if (filters.group === 'neverVisited' && profiles.some(profile => profile.hasBookingOrVisit)) continue;
    const values = profiles.filter(profile => matches(profile, filters) && matchesQuery(row.phone, profile.aliases));
    if (!values.length) continue;
    const keys = values.map(profile => {
      if (sort === 'name') return row.name;
      if (occasionGroups.has(sort)) return profile[sort].slice(5);
      if (['totalSales', 'averageBill', 'lastBill'].includes(sort)) return profile[sort] ?? 0;
      return profile[sort];
    });
    keys.sort((a, b) => compare(a, b, descending));
    matchesByPhone.push({ row, key: keys[0] });
  }
  matchesByPhone.sort((a, b) => compare(a.key, b.key, descending) || a.row.phone.localeCompare(b.row.phone));
  return {
    rows: matchesByPhone.map(({ row: { phone, name, aliases, sources } }) => ({ phone, name, aliases, sources })),
    filterOptions: { tags: [...tags].sort((a, b) => a.localeCompare(b)), staff },
  };
}

module.exports = { destination, loadAudience, searchAudience, queryAudience };
