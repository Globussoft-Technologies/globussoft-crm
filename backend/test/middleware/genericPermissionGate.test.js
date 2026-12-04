import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import prisma from '../../lib/prisma.js';
import {
  genericPermissionGate,
  permissionForRequest,
} from '../../middleware/genericPermissionGate.js';
import { clearAllCache } from '../../middleware/requirePermission.js';
const permissionModule = require('../../middleware/requirePermission');
const realGetUserPermissions = permissionModule.getUserPermissions;

function context(user = {}) {
  const req = {
    user: {
      userId: 41,
      tenantId: 7,
      role: 'USER',
      userType: 'STAFF',
      vertical: 'generic',
      ...user,
    },
  };
  const res = {
    statusCode: 200,
    body: null,
    status: vi.fn(function status(code) { this.statusCode = code; return this; }),
    json: vi.fn(function json(body) { this.body = body; return this; }),
  };
  return { req, res, next: vi.fn() };
}

beforeEach(() => {
  prisma.tenant = { findUnique: vi.fn().mockResolvedValue({ vertical: 'generic' }) };
  prisma.userRole = { findMany: vi.fn() };
  clearAllCache();
});

afterEach(() => {
  permissionModule.getUserPermissions = realGetUserPermissions;
});

describe('genericPermissionGate', () => {
  test('maps every generic-only API surface to method-specific permissions', () => {
    const prefixes = {
      '/playbooks': 'playbooks', '/territories': 'territories', '/live-chat': 'live_chat',
      '/support': 'support', '/sla': 'sla', '/social': 'social',
      '/field-permissions': 'field_permissions', '/sandbox': 'sandbox',
      '/document-templates': 'document_templates', '/custom_objects': 'custom_objects',
      '/ai_scoring': 'lead_scoring', '/deal-insights': 'deal_insights',
      '/calendar': 'calendar', '/ab-tests': 'ab_tests',
      '/booking-pages': 'booking_pages', '/forms': 'web_forms',
    };
    for (const [prefix, module] of Object.entries(prefixes)) {
      expect(permissionForRequest(`${prefix}/42`, 'GET')).toEqual({ module, action: 'read' });
      expect(permissionForRequest(prefix, 'POST')).toEqual({ module, action: 'write' });
      expect(permissionForRequest(prefix, 'PATCH')).toEqual({ module, action: 'update' });
      expect(permissionForRequest(prefix, 'DELETE')).toEqual({ module, action: 'delete' });
    }
    expect(permissionForRequest('/wellness/patients', 'GET')).toBeNull();
  });

  test('does not change wellness or travel API behavior', async () => {
    for (const vertical of ['wellness', 'travel']) {
      prisma.tenant.findUnique.mockResolvedValueOnce({ vertical });
      const req = { path: '/playbooks', method: 'GET', user: { tenantId: 7, vertical } };
      const next = vi.fn();
      await genericPermissionGate(req, {}, next);
      expect(next).toHaveBeenCalledOnce();
    }
  });

  test('fails closed when generic tenant ownership cannot be resolved', async () => {
    prisma.tenant.findUnique.mockRejectedValue(new Error('database unavailable'));
    const req = { path: '/playbooks', method: 'GET', user: { tenantId: 7 } };
    const json = vi.fn();
    const res = { status: vi.fn(() => ({ json })) };
    const next = vi.fn();
    await genericPermissionGate(req, res, next);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: 'TENANT_ACCESS_UNAVAILABLE' }));
    expect(next).not.toHaveBeenCalled();
  });

  test('denies direct generic API calls without the mapped permission', async () => {
    prisma.userRole.findMany.mockResolvedValue([{ role: { permissions: [] } }]);
    const req = { path: '/playbooks', method: 'GET', user: { tenantId: 7, userId: 9, vertical: 'generic', role: 'USER' } };
    const json = vi.fn();
    const res = { status: vi.fn(() => ({ json })) };
    const next = vi.fn();
    await genericPermissionGate(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: 'RBAC_DENIED', required: 'playbooks.read' }));
    expect(next).not.toHaveBeenCalled();
  });

  test('allows direct generic API calls with the mapped permission', async () => {
    prisma.userRole.findMany.mockResolvedValue([{ role: { permissions: [{ module: 'playbooks', action: 'read' }] } }]);
    const req = { path: '/playbooks', method: 'GET', user: { tenantId: 7, userId: 9, vertical: 'generic', role: 'USER' } };
    const next = vi.fn();
    await genericPermissionGate(req, {}, next);
    expect(next).toHaveBeenCalledOnce();
  });
});

describe('roleOrGenericPermission', () => {
  test('accepts the exact assigned permission for a Generic CRM custom role', async () => {
    const { roleOrGenericPermission } = require('../../middleware/genericRolePermissionGate');
    permissionModule.getUserPermissions = vi.fn().mockResolvedValue(new Set(['pipeline.write']));
    const ctx = context();

    await roleOrGenericPermission(['ADMIN'], 'pipeline', 'write')(ctx.req, ctx.res, ctx.next);

    expect(ctx.next).toHaveBeenCalledOnce();
    expect(ctx.res.status).not.toHaveBeenCalled();
  });

  test('accepts the nested API & Webhooks Settings grant for a Generic CRM role', async () => {
    const { roleOrGenericPermission } = require('../../middleware/genericRolePermissionGate');
    permissionModule.getUserPermissions = vi.fn().mockResolvedValue(new Set(['settings_sections.api_webhooks']));
    const ctx = context();

    await roleOrGenericPermission(['ADMIN'], 'settings_sections', 'api_webhooks')(ctx.req, ctx.res, ctx.next);

    expect(ctx.next).toHaveBeenCalledOnce();
    expect(ctx.res.status).not.toHaveBeenCalled();
  });

  test('accepts a compatible full Settings grant when configured as an alternative', async () => {
    const { roleOrGenericPermission } = require('../../middleware/genericRolePermissionGate');
    permissionModule.getUserPermissions = vi.fn().mockResolvedValue(new Set(['settings.manage']));
    const ctx = context();

    await roleOrGenericPermission(
      ['ADMIN'],
      'settings_sections',
      'api_webhooks',
      ['settings.manage'],
    )(ctx.req, ctx.res, ctx.next);

    expect(ctx.next).toHaveBeenCalledOnce();
    expect(ctx.res.status).not.toHaveBeenCalled();
  });

  test('rejects a Generic CRM user with only a sibling permission', async () => {
    const { roleOrGenericPermission } = require('../../middleware/genericRolePermissionGate');
    permissionModule.getUserPermissions = vi.fn().mockResolvedValue(new Set(['pipeline.read']));
    const ctx = context();

    await roleOrGenericPermission(['ADMIN'], 'pipeline', 'write')(ctx.req, ctx.res, ctx.next);

    expect(ctx.res.statusCode).toBe(403);
    expect(ctx.next).not.toHaveBeenCalled();
  });

  test('preserves the legacy role allow-list outside Generic CRM', async () => {
    const { roleOrGenericPermission } = require('../../middleware/genericRolePermissionGate');
    permissionModule.getUserPermissions = vi.fn().mockResolvedValue(new Set());
    const gate = roleOrGenericPermission(['ADMIN', 'MANAGER'], 'sales_teams', 'read');
    const allowed = context({ vertical: 'wellness', role: 'MANAGER' });
    const denied = context({ vertical: 'travel', role: 'USER' });

    await gate(allowed.req, allowed.res, allowed.next);
    await gate(denied.req, denied.res, denied.next);

    expect(allowed.next).toHaveBeenCalledOnce();
    expect(denied.res.statusCode).toBe(403);
    expect(permissionModule.getUserPermissions).not.toHaveBeenCalled();
  });
});
