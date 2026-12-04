// @ts-check
/**
 * Travel diagnostic share route contract test.
 */

import { describe, test, expect, beforeEach, vi, afterAll } from 'vitest';
import prisma from '../../lib/prisma.js';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const JWT_SECRET = process.env.JWT_SECRET || 'enterprise_super_secret_key_2026';

const emailSender = requireCJS('../../lib/emailSender');
const waWebClient = requireCJS('../../services/whatsappWebClient');
const audit = requireCJS('../../lib/audit');
const diagnosticPdf = requireCJS('../../lib/travelDiagnosticPdf');

audit.writeAudit = vi.fn().mockResolvedValue(undefined);
emailSender.sendEmail = vi.fn().mockResolvedValue({ sent: true, messageId: 'msg-1' });
waWebClient.sendBestEffort = vi.fn().mockResolvedValue({ sent: true, status: 'SENT' });
diagnosticPdf.generateDiagnosticPdfBestEffort = vi.fn().mockResolvedValue('/api/uploads/diagnostics/diag-42-fedcba9876543210fedcba9876543210.pdf');

prisma.travelDiagnostic = {
  ...(prisma.travelDiagnostic || {}),
  findFirst: vi.fn(),
  update: vi.fn(),
};
prisma.contact = {
  ...(prisma.contact || {}),
  findFirst: vi.fn(),
};
prisma.user = prisma.user || {};
prisma.user.findUnique = vi.fn().mockResolvedValue({ role: 'ADMIN', subBrandAccess: null });
prisma.userRole = {
  ...(prisma.userRole || {}),
  findMany: vi.fn().mockResolvedValue([
    {
      role: {
        permissions: [{ module: 'diagnostics', action: 'update' }],
      },
    },
  ]),
  findUnique: vi.fn().mockResolvedValue(null),
  create: vi.fn(),
};
prisma.revokedToken = prisma.revokedToken || {};
prisma.revokedToken.findUnique = vi.fn().mockResolvedValue(null);
prisma.auditLog = {
  ...(prisma.auditLog || {}),
  findFirst: vi.fn().mockResolvedValue(null),
  create: vi.fn().mockResolvedValue({ id: 1 }),
};
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn().mockResolvedValue({ id: 1, vertical: 'travel' });

const router = requireCJS('../../routes/travel_diagnostics');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/travel', router);
  return app;
}

function tokenFor(role = 'ADMIN', { userId = 7, tenantId = 1 } = {}) {
  return jwt.sign(
    { userId, tenantId, role, email: `${role.toLowerCase()}@test.local` },
    JWT_SECRET,
    { expiresIn: '1h' },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  prisma.travelDiagnostic.findFirst.mockResolvedValue({
    id: 42,
    tenantId: 1,
    subBrand: 'tmc',
    contactId: 100,
    reportSlugToken: '0123456789abcdef',
    reportPdfUrl: '/api/uploads/diagnostics/diag-42-0123456789abcdef0123456789abcdef.pdf',
  });
  prisma.contact.findFirst.mockResolvedValue({
    id: 100,
    name: 'Asha Verma',
    email: 'asha@example.com',
    phone: '+91 99999 00000',
  });
  diagnosticPdf.generateDiagnosticPdfBestEffort.mockResolvedValue('/api/uploads/diagnostics/diag-42-fedcba9876543210fedcba9876543210.pdf');
});

afterAll(() => {
  delete audit.writeAudit;
});

const frontendBase = 'https://crm.globusdemos.com';

describe('POST /api/travel/diagnostics/:id/share', () => {
  test('auto share returns the public link and calls both delivery helpers', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/42/share')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({
        channel: 'auto',
        frontendBase,
      });

    expect(res.status).toBe(200);
    expect(res.body.diagnosticId).toBe(42);
    expect(res.body.reportPdfUrl).toBe('/api/uploads/diagnostics/diag-42-0123456789abcdef0123456789abcdef.pdf');
    expect(res.body.shareUrl).toBe(`${frontendBase}${res.body.reportPdfUrl}`);
    expect(res.body.channel).toBe('email+whatsapp');
    expect(res.body.email).toBe('SENT');
    expect(res.body.whatsapp).toBe('SENT');
    expect(emailSender.sendEmail).toHaveBeenCalledTimes(1);
    const emailArgs = emailSender.sendEmail.mock.calls[0][0];
    expect(emailArgs.subject).toBe('Your diagnostics report is ready');
    expect(emailArgs.text).toContain('View my diagnostics report PDF: https://crm.globusdemos.com/api/uploads/diagnostics/diag-42-0123456789abcdef0123456789abcdef.pdf');
    expect(emailArgs.html).toContain('View my diagnostics report PDF');
    expect(emailArgs.html).toContain('The Travel Stall Team');
    expect(waWebClient.sendBestEffort).toHaveBeenCalledTimes(1);
    expect(waWebClient.sendBestEffort.mock.calls[0][0].fallbackText).toContain(res.body.shareUrl);
    expect(audit.writeAudit).toHaveBeenCalledWith(
      'TravelDiagnostic',
      'DIAGNOSTIC_SHARE',
      42,
      7,
      1,
      expect.objectContaining({
        subBrand: 'tmc',
        channel: 'email+whatsapp',
      }),
    );
    expect(prisma.travelDiagnostic.update).not.toHaveBeenCalled();
  });

  test('manual share returns the public link without sending', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/42/share')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({
        channel: 'manual',
        frontendBase,
      });

    expect(res.status).toBe(200);
    expect(res.body.channel).toBe('none');
    expect(res.body.shareUrl).toBe(`${frontendBase}/api/uploads/diagnostics/diag-42-0123456789abcdef0123456789abcdef.pdf`);
    expect(emailSender.sendEmail).not.toHaveBeenCalled();
    expect(waWebClient.sendBestEffort).not.toHaveBeenCalled();
  });

  test('generates a missing diagnostics PDF before sharing', async () => {
    prisma.travelDiagnostic.findFirst.mockResolvedValue({
      id: 42,
      tenantId: 1,
      subBrand: 'rfu',
      contactId: 100,
      reportPdfUrl: null,
      questionsJson: JSON.stringify({ bankVersion: 2, questionsJson: '{"questions":[]}' }),
    });
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/42/share')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ channel: 'manual', frontendBase });

    expect(res.status).toBe(200);
    expect(res.body.shareUrl).toBe(`${frontendBase}/api/uploads/diagnostics/diag-42-fedcba9876543210fedcba9876543210.pdf`);
    expect(diagnosticPdf.generateDiagnosticPdfBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({ id: 42, subBrand: 'rfu' }),
      { version: 2, questionsJson: '{"questions":[]}' },
    );
  });

  test('does not send a link when PDF generation fails', async () => {
    prisma.travelDiagnostic.findFirst.mockResolvedValue({ id: 42, tenantId: 1, subBrand: 'tmc', contactId: 100 });
    diagnosticPdf.generateDiagnosticPdfBestEffort.mockResolvedValue(null);
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/42/share')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ channel: 'email', frontendBase });

    expect(res.status).toBe(500);
    expect(res.body.code).toBe('PDF_FAILED');
    expect(emailSender.sendEmail).not.toHaveBeenCalled();
  });
});
