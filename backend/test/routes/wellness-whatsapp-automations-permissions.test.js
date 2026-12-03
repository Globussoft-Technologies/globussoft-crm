import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(
  path.resolve(here, '../../routes/wellness_whatsapp_automations.js'),
  'utf8',
);

describe('Wellness WhatsApp automation permission contract', () => {
  test('GET uses whatsapp.read', () => {
    expect(source).toContain('module: "whatsapp", action: "read"');
    expect(source).toMatch(/router\.get\([\s\S]*automationRead/);
  });

  test('PUT uses whatsapp.write', () => {
    expect(source).toContain('module: "whatsapp", action: "write"');
    expect(source).toMatch(/router\.put\([\s\S]*automationUpdate/);
  });
});
