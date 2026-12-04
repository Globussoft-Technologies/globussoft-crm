import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.resolve(here, '../../routes/wellness.js'), 'utf8');

describe('Wellness reports and loyalty exact permission contracts', () => {
  test('reports read gate accepts wellness_reports.read', () => {
    expect(source).toContain(
      'anyOfPermissions: [{ module: "wellness_reports", action: "read" }]',
    );
  });

  test('loyalty referrals and leaderboard accept wellness_loyalty.read', () => {
    expect(source).toContain(
      'wellnessPageGate(["ADMIN", "MANAGER"], "wellness_loyalty", "read")',
    );
  });
});
