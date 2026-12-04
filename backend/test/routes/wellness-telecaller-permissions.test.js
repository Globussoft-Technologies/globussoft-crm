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
  test('queue accepts wellness_telecaller.read through the Wellness role gate', () => {
    expect(routeGate('/telecaller/queue')).toContain(
      'module: "wellness_telecaller", action: "read"',
    );
  });

  test('dispose accepts wellness_telecaller.update through the Wellness role gate', () => {
    expect(routeGate('/telecaller/dispose')).toContain(
      'module: "wellness_telecaller", action: "update"',
    );
  });
});
