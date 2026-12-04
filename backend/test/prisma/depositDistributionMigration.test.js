const fs = require('fs');
const path = require('path');
const MIGRATION_PATH = path.resolve(
  __dirname,
  '../../prisma/migrations/202611031800_add_deposit_distribution_payouts/migration.sql',
);

describe('deposit distribution migration', () => {
  test('keeps explicit MySQL index and constraint identifiers within 64 characters', () => {
    const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
    const identifiers = [...sql.matchAll(/(?:UNIQUE INDEX|INDEX|CONSTRAINT)\s+`([^`]+)`/g)]
      .map((match) => match[1]);

    const overlongIdentifiers = identifiers.filter((identifier) => identifier.length > 64);

    expect(overlongIdentifiers).toEqual([]);
  });
});
