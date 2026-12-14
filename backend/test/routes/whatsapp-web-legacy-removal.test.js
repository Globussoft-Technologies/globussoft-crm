import { describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const legacyWhatsAppWebRouter = requireCJS('../../routes/whatsapp_web');

describe('legacy /api/whatsapp-web router surface', () => {
  test('retains only Travel thread-to-lead sync and exposes no QR transport endpoints', () => {
    const routes = legacyWhatsAppWebRouter.stack
      .filter((layer) => layer.route)
      .map(({ route }) => ({
        path: route.path,
        methods: Object.keys(route.methods).filter((method) => route.methods[method]),
      }));

    expect(routes).toEqual([
      { path: '/threads/:id/sync-lead', methods: ['post'] },
    ]);
  });
});
