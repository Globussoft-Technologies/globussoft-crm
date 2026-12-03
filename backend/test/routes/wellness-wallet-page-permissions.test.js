import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.resolve(here, '../../routes/wellness.js'), 'utf8');

function routeSnippet(routePath, occurrence = 0, length = 450) {
  let start = -1;
  for (let index = 0; index <= occurrence; index += 1) {
    start = source.indexOf(`"${routePath}"`, start + 1);
  }
  expect(start).toBeGreaterThan(-1);
  return source.slice(start, start + length);
}

describe('Wellness wallet-page exact permission contracts', () => {
  test.each([
    ['/giftcards', 'wellness_giftcards', 'read'],
    ['/coupons', 'wellness_coupons', 'read'],
    ['/cashback-rules', 'wellness_cashback_rules', 'read'],
  ])('%s list uses %s.%s', (routePath, module, action) => {
    expect(routeSnippet(routePath)).toContain(`"${module}", "${action}"`);
  });

  test.each([
    ['/giftcards', 1, 'wellness_giftcards', 'write'],
    ['/giftcards/:id', 0, 'wellness_giftcards', 'update'],
    ['/giftcards/:id/apply', 0, 'wellness_giftcards', 'update'],
    ['/coupons', 1, 'wellness_coupons', 'write'],
    ['/coupons/:id', 0, 'wellness_coupons', 'update'],
    ['/cashback-rules', 1, 'wellness_cashback_rules', 'write'],
    ['/cashback-rules/:id', 0, 'wellness_cashback_rules', 'update'],
  ])('%s mutation uses %s.%s', (routePath, occurrence, module, action) => {
    expect(routeSnippet(routePath, occurrence, 500)).toContain(
      `"${module}", "${action}"`,
    );
  });

  test('coupon delete uses wellness_coupons.delete', () => {
    expect(routeSnippet('/coupons/:id', 1, 600)).toContain(
      '"wellness_coupons", "delete"',
    );
  });

  test('cashback delete uses wellness_cashback_rules.delete', () => {
    expect(routeSnippet('/cashback-rules/:id', 1, 600)).toContain(
      '"wellness_cashback_rules", "delete"',
    );
  });
});
