const { Prisma } = require('@prisma/client');
const prisma = require('./prisma');

function namePartExpression(part) {
  const name = Prisma.sql`TRIM(REGEXP_REPLACE(c.name, '[[:space:]]+', ' '))`;
  return part === 'first'
    ? Prisma.sql`SUBSTRING_INDEX(${name}, ' ', 1)`
    : Prisma.sql`CASE WHEN LOCATE(' ', ${name}) = 0 THEN '' ELSE SUBSTRING(${name}, LOCATE(' ', ${name}) + 1) END`;
}

function importedTrackingExpression(field) {
  // field is validated by the route's fixed tracking-field registry, and
  // the JSON path remains a bound parameter, not interpolated SQL.
  return Prisma.sql`JSON_EXTRACT(IF(JSON_VALID(c.genericImportDataJson), c.genericImportDataJson, '{}'), ${`$.${field}`})`;
}

function submittedTrackingExpression(field, alias = 's') {
  const payload = Prisma.raw(`${alias}.payloadJson`);
  return Prisma.sql`JSON_EXTRACT(IF(JSON_VALID(${payload}), ${payload}, '{}'), ${`$._meta.tracking.${field}`})`;
}

function trackingExpression(field) {
  const imported = importedTrackingExpression(field);
  const submitted = submittedTrackingExpression(field);
  return Prisma.sql`CASE
    WHEN JSON_TYPE(${imported}) <> 'NULL' THEN JSON_UNQUOTE(${imported})
    WHEN JSON_TYPE(${submitted}) = 'NULL' THEN NULL
    ELSE JSON_UNQUOTE(${submitted})
  END`;
}

function literalLike(value) {
  return `%${String(value).replace(/[=%_]/g, (char) => `=${char}`)}%`;
}

function nonempty(expression) {
  return Prisma.sql`(${expression} IS NOT NULL AND TRIM(${expression}) <> '')`;
}

function containsAny(expression, values, caseInsensitive = false) {
  const searchableExpression = caseInsensitive
    ? Prisma.sql`LOWER(${expression})`
    : expression;
  return Prisma.sql`(${Prisma.join(values.map((value) => Prisma.sql`${searchableExpression} LIKE ${caseInsensitive ? Prisma.sql`LOWER(${literalLike(value)})` : literalLike(value)} ESCAPE '='`), ' OR ')})`;
}

async function matchingContactIds({ tenantId, status, assignedToId, namePart, trackingField, operator, values }) {
  if (!['contains', 'not_contains', 'is_empty', 'is_not_empty'].includes(operator)) return null;
  const list = (values || []).filter((value) => value != null && value !== '');
  if (['contains', 'not_contains'].includes(operator) && !list.length) return null;
  let predicate;
  if (trackingField) {
    const imported = importedTrackingExpression(trackingField);
    const submitted = submittedTrackingExpression(trackingField, 's');
    const importedValue = Prisma.sql`JSON_UNQUOTE(${imported})`;
    const submittedValue = Prisma.sql`JSON_UNQUOTE(${submitted})`;
    // JSON_TYPE() returns SQL NULL when the path is missing, so a bare
    // `<> 'NULL'` comparison becomes unknown instead of false. Keep the
    // presence test two-valued so not_contains includes missing metadata.
    const importedPresent = Prisma.sql`(JSON_TYPE(${imported}) IS NOT NULL AND JSON_TYPE(${imported}) <> 'NULL')`;
    const submittedExists = (condition) => Prisma.sql`EXISTS (
      SELECT 1 FROM WebFormSubmission s
      WHERE s.contactId = c.id AND s.tenantId = c.tenantId AND ${condition(submittedValue)}
    )`;
    const importedMatches = (condition) => Prisma.sql`(${importedPresent} AND ${condition(importedValue)})`;
    const submittedMatches = (condition) => Prisma.sql`(NOT ${importedPresent} AND ${submittedExists(condition)})`;
    if (operator === 'contains') {
      predicate = Prisma.sql`(${importedMatches((expression) => containsAny(expression, list))} OR ${submittedMatches((expression) => containsAny(expression, list))})`;
    } else if (operator === 'is_not_empty') {
      predicate = Prisma.sql`(${importedMatches(nonempty)} OR ${submittedMatches(nonempty)})`;
    } else if (operator === 'not_contains') {
      predicate = Prisma.sql`((NOT ${importedPresent} OR NOT ${containsAny(importedValue, list)}) AND ( ${importedPresent} OR NOT ${submittedExists((expression) => containsAny(expression, list))} ))`;
    } else {
      predicate = Prisma.sql`((NOT ${importedPresent} OR NOT ${nonempty(importedValue)}) AND ( ${importedPresent} OR NOT ${submittedExists(nonempty)} ))`;
    }
  } else {
    const expression = namePartExpression(namePart);
    predicate = ['is_empty', 'is_not_empty'].includes(operator)
      ? nonempty(expression) : containsAny(expression, list);
    if (operator === 'is_empty' || operator === 'not_contains') {
      predicate = operator === 'not_contains'
        ? Prisma.sql`(${expression} IS NULL OR NOT ${predicate})`
        : Prisma.sql`NOT ${predicate}`;
    }
  }
  const rows = await prisma.$queryRaw(Prisma.sql`SELECT DISTINCT c.id FROM Contact c WHERE c.tenantId = ${tenantId}
    AND c.deletedAt IS NULL ${status ? Prisma.sql`AND c.status = ${status}` : Prisma.empty}
    ${assignedToId != null ? Prisma.sql`AND c.assignedToId = ${assignedToId}` : Prisma.empty}
    AND ${predicate}`);
  return rows.map((row) => row.id);
}

async function distinctValues({ tenantId, status, assignedToId, namePart, trackingField, search, caseInsensitiveSearch = false }) {
  const expression = namePart ? namePartExpression(namePart)
    : trackingField === 'submittedAt' ? Prisma.sql`DATE_FORMAT(s.submittedAt, '%Y-%m-%d')`
      : trackingExpression(trackingField);
  const rows = await prisma.$queryRaw(Prisma.sql`SELECT DISTINCT ${expression} AS value
    FROM Contact c ${trackingField ? Prisma.sql`LEFT JOIN WebFormSubmission s ON s.contactId = c.id AND s.tenantId = c.tenantId` : Prisma.empty}
    WHERE c.tenantId = ${tenantId} AND c.deletedAt IS NULL
    ${status ? Prisma.sql`AND c.status = ${status}` : Prisma.empty}
    ${assignedToId != null ? Prisma.sql`AND c.assignedToId = ${assignedToId}` : Prisma.empty}
    AND ${nonempty(expression)} ${search ? Prisma.sql`AND ${containsAny(expression, [search], caseInsensitiveSearch)}` : Prisma.empty}
    ORDER BY value ASC LIMIT 200`);
  return rows.map((row) => ({ value: String(row.value), label: String(row.value) }));
}

module.exports = { matchingContactIds, distinctValues, literalLike };
