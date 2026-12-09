import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(
  path.resolve(here, '../../routes/wellness.js'),
  'utf8',
);

function routeGate(routePath) {
  const start = source.indexOf(`"${routePath}"`);
  expect(start).toBeGreaterThan(-1);
  return source.slice(start, start + 350);
}

describe('Wellness Telecaller exact page-permission contract', () => {
  test('queue authorization depends on its exact page permission, not a role list', () => {
    expect(routeGate('/telecaller/queue')).toContain(
      'wellnessAnyPerm([{ module: "wellness_telecaller", action: "read" }])',
    );
  });

  test('disposition authorization depends on its exact update permission', () => {
    expect(routeGate('/telecaller/dispose')).toContain(
      'wellnessAnyPerm([{ module: "wellness_telecaller", action: "update" }])',
    );
  });
});
