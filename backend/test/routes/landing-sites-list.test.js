import { beforeEach, describe, expect, test, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createRequire } from 'node:module';
import prisma from '../../lib/prisma.js';

prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();
prisma.landingPage = prisma.landingPage || {};
prisma.landingPage.findFirst = vi.fn();
prisma.landingPage.findMany = vi.fn();
prisma.landingPage.count = vi.fn();

const requireCJS = createRequire(import.meta.url);
const router = requireCJS('../../routes/landing_sites');
const token = jwt.sign(
  { userId: 7, tenantId: 42, role: 'ADMIN' },
  process.env.JWT_SECRET || 'enterprise_super_secret_key_2026',
  { expiresIn: '1h' },
);

beforeEach(() => {
  prisma.tenant.findUnique.mockReset().mockResolvedValue({ vertical: 'generic' });
  prisma.landingPage.findFirst.mockReset().mockResolvedValue(null);
  prisma.landingPage.findMany.mockReset().mockResolvedValue([]);
  prisma.landingPage.count.mockReset().mockResolvedValueOnce(0).mockResolvedValueOnce(1);
});

describe('GET /api/landing-sites blank-site signal', () => {
  test('checks the tenant-wide blank site even when the visible date range is empty', async () => {
    const app = express();
    app.use('/api/landing-sites', router);
    const response = await request(app)
      .get('/api/landing-sites?page=1&limit=12&createdAfter=2027-01-01T00:00:00.000Z')
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ pages: [], total: 0, hasBlankSite: true });
    expect(prisma.landingPage.count).toHaveBeenCalledWith({ where: {
      tenantId: 42,
      templateType: 'generic-site-general-v2',
      generatedByAi: false,
    } });
  });
});
