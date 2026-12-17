import { beforeEach, describe, expect, test, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import prisma from '../../lib/prisma.js';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const auth = requireCJS('../../middleware/auth');
auth.verifyToken = (_req, _res, next) => next();

const permissions = requireCJS('../../middleware/requirePermission');
permissions.getUserPermissions = vi.fn();

prisma.tenant = { findUnique: vi.fn() };
prisma.userRole = { findFirst: vi.fn() };
prisma.$transaction = vi.fn();

const widgetsRouter = requireCJS('../../routes/widgets');

function appFor(user = { userId: 9, tenantId: 4, role: 'USER' }) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/widgets', widgetsRouter);
  return app;
}

describe('GET /api/widgets/me', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    permissions.getUserPermissions.mockResolvedValue(new Set(['leads.read', 'deals.read']));
  });

  test.each(['generic-expected-revenue', 'generic-total-contacts', 'generic-conversion-rate'])('rejects attempts to save retired widget %s', async (widgetKey) => {
    prisma.userRole.findFirst.mockResolvedValue({ role: { id: 3, key: 'ADMIN', widgets: [] } });
    const response = await request(appFor()).put('/api/widgets/me').send({ widgets: [{ widgetKey, isEnabled: true }] });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('WIDGET_NOT_PERMITTED');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test('generic CRM returns configured dashboard widgets allowed by role permissions', async () => {
    prisma.userRole.findFirst.mockResolvedValue({
      role: {
        id: 3,
        key: 'USER',
        name: 'User',
        widgets: [
          { widgetKey: 'generic-expected-revenue', position: 20, isEnabled: true },
          { widgetKey: 'generic-total-contacts', position: 30, isEnabled: true },
          { widgetKey: 'generic-conversion-rate', position: 40, isEnabled: true },
          { widgetKey: 'generic-total-deals', position: 50, isEnabled: true },
          { widgetKey: 'generic-deals-analytics', position: 60, isEnabled: true },
          { widgetKey: 'generic-recent-deals', position: 70, isEnabled: true },
          { widgetKey: 'today-appointments', position: 80, isEnabled: true },
        ],
      },
    });

    const response = await request(appFor()).get('/api/widgets/me');

    expect(response.status).toBe(200);
    expect(response.body.widgets.map((widget) => widget.widgetKey)).toEqual([
      'generic-total-deals',
      'generic-deals-analytics',
      'generic-recent-deals',
    ]);
    expect(permissions.getUserPermissions).toHaveBeenCalledWith(4, 9);
    expect(response.body.permittedWidgets).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'generic-total-leads' }),
      expect.objectContaining({ key: 'generic-total-deals' }),
    ]));
  });

  test('every generic role receives all dashboard widgets when no layout has been configured', async () => {
    prisma.userRole.findFirst.mockResolvedValue({
      role: {
        id: 1,
        key: 'USER',
        name: 'User',
        widgets: [],
      },
    });

    const response = await request(appFor()).get('/api/widgets/me');

    expect(response.status).toBe(200);
    expect(response.body.widgets.map((widget) => widget.widgetKey)).toEqual([
      'generic-total-leads',
      'generic-missed-callified-leads',
      'generic-total-deals',
      'generic-deals-analytics',
      'generic-recent-deals',
      'generic-leads-by-medium',
      'generic-leads-by-form',
      'generic-recent-leads',
      'generic-new-leads-not-contacted',
      'generic-won-deals',
      'generic-lost-deals',
      'generic-deals-by-owner',
      'generic-leads-by-owner',
      'generic-leads-by-status',
      'generic-top-customer-revenue',
    ]);
  });

  test('a saved ADMIN layout remains authoritative even when every row is disabled', async () => {
    prisma.userRole.findFirst.mockResolvedValue({
      role: {
        id: 1,
        key: 'ADMIN',
        name: 'Admin',
        widgets: [
          { widgetKey: 'generic-total-deals', position: 10, isEnabled: false },
        ],
      },
    });

    const response = await request(appFor({ userId: 1, tenantId: 4, role: 'ADMIN' }))
      .get('/api/widgets/me');

    expect(response.status).toBe(200);
    expect(response.body.widgets).toEqual([]);
  });

  test('the empty ADMIN fallback is limited to Generic CRM', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'wellness' });
    prisma.userRole.findFirst.mockResolvedValue({
      role: {
        id: 1,
        key: 'ADMIN',
        name: 'Admin',
        widgets: [],
      },
    });
    permissions.getUserPermissions.mockResolvedValue(new Set());

    const response = await request(appFor({ userId: 1, tenantId: 4, role: 'ADMIN' }))
      .get('/api/widgets/me');

    expect(response.status).toBe(200);
    expect(response.body.widgets).toEqual([]);
  });
});
