const { SEED_RESET_TABLES } = require('../../lib/seedResetTables');

describe('seed reset tables', () => {
  test('clears Currency before reseeding demo currencies', () => {
    expect(SEED_RESET_TABLES).toContain('Currency');
  });
});
