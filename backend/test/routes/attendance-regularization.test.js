// Attendance regularisation request and manager-review contract.
import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import prisma from '../../lib/prisma.js';

prisma.attendance = {
  findUnique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
};
prisma.attendanceRegularizationRequest = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  updateMany: vi.fn(),
};
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();
prisma.tenantSetting = prisma.tenantSetting || {};
prisma.tenantSetting.findUnique = vi.fn();
prisma.user = prisma.user || {};
prisma.userLocation = prisma.userLocation || {};
prisma.userLocation.findMany = vi.fn();
prisma.userGeofenceZone = prisma.userGeofenceZone || {};
prisma.userGeofenceZone.findMany = vi.fn();
prisma.geofenceZone = prisma.geofenceZone || {};
prisma.geofenceZone.findFirst = vi.fn();
prisma.auditLog = prisma.auditLog || {};
prisma.auditLog.create = vi.fn().mockResolvedValue({});
prisma.$transaction = vi.fn(async (callback) => callback(prisma));

import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const permissionMiddleware = requireCJS('../../middleware/requirePermission');
const originalGetUserPermissions = permissionMiddleware.getUserPermissions;
const permissionGrants = new Map();
vi.spyOn(permissionMiddleware, 'getUserPermissions').mockImplementation(async (tenantId, userId) => (
  permissionGrants.get(`${tenantId}:${userId}`) || new Set()
));
const attendanceRouter = requireCJS('../../routes/attendance');
const JWT_SECRET = process.env.JWT_SECRET || 'enterprise_super_secret_key_2026';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/attendance', attendanceRouter);
  return app;
}

function authed(method, path, { tenantId = 42, userId = 7, role = 'USER', permissions } = {}) {
  const rolePermissions = permissions || (role === 'ADMIN'
    ? [
      'wellness_attendance.read',
      'wellness_attendance.write',
      'wellness_attendance_dashboard.read',
      'wellness_attendance_regularization.read',
      'wellness_attendance_regularization.manage',
      'attendance.manage',
    ]
    : role === 'MANAGER'
      ? ['wellness_attendance.read', 'wellness_attendance.write', 'wellness_attendance_dashboard.read']
      : ['wellness_attendance.read', 'wellness_attendance.write']);
  permissionGrants.set(`${tenantId}:${userId}`, new Set(rolePermissions));
  const token = jwt.sign({ userId, tenantId, role, isOwner: false, userType: 'STAFF', email: `${userId}@test.local` }, JWT_SECRET, { expiresIn: '1h' });
  return request(makeApp())[method](path).set('Authorization', `Bearer ${token}`);
}

afterAll(() => {
  permissionMiddleware.getUserPermissions = originalGetUserPermissions;
});

const validBody = {
  date: '2026-01-15',
  reason: 'Forgot to check out',
  requestedCheckInAt: '2026-01-15T09:00',
  requestedCheckOutAt: '2026-01-15T17:00',
};

beforeEach(() => {
  prisma.attendance.findUnique.mockReset().mockResolvedValue(null);
  prisma.attendance.create.mockReset().mockImplementation(({ data }) => Promise.resolve({ id: 501, ...data }));
  prisma.attendance.update.mockReset().mockImplementation(({ where, data }) => Promise.resolve({ id: where.id, ...data }));
  prisma.attendanceRegularizationRequest.findMany.mockReset().mockResolvedValue([]);
  prisma.attendanceRegularizationRequest.findFirst.mockReset().mockResolvedValue(null);
  prisma.attendanceRegularizationRequest.create.mockReset().mockImplementation(({ data }) => Promise.resolve({ id: 301, ...data }));
  prisma.attendanceRegularizationRequest.updateMany.mockReset().mockResolvedValue({ count: 1 });
  prisma.tenant.findUnique.mockReset().mockResolvedValue({ vertical: 'wellness', country: 'IN' });
  prisma.tenantSetting.findUnique.mockReset().mockResolvedValue(null);
  prisma.userLocation.findMany.mockReset().mockResolvedValue([]);
  prisma.userGeofenceZone.findMany.mockReset().mockResolvedValue([]);
  prisma.geofenceZone.findFirst.mockReset().mockResolvedValue(null);
  prisma.auditLog.create.mockClear();
  prisma.$transaction.mockReset().mockImplementation(async (callback) => callback(prisma));
});

describe('wellness attendance regularisation', () => {
  test('attendance API grants stay scoped to the tab that owns each action', async () => {
    const myOnly = ['wellness_attendance.read', 'wellness_attendance.write'];
    const teamRead = await authed('get', '/api/attendance/summary?from=2026-01-01&to=2026-01-31', {
      userId: 31,
      permissions: myOnly,
    });
    expect(teamRead.status).toBe(403);

    const teamOnly = ['wellness_attendance_dashboard.read'];
    const personalHistory = await authed('get', '/api/attendance/me', {
      userId: 32,
      permissions: teamOnly,
    });
    expect(personalHistory.status).toBe(403);
    const correctionRequest = await authed('post', '/api/attendance/regularization-requests', {
      userId: 32,
      permissions: teamOnly,
    }).send(validBody);
    expect(correctionRequest.status).toBe(403);

    const reviewReadOnly = ['wellness_attendance_regularization.read'];
    const inbox = await authed('get', '/api/attendance/regularization-requests', {
      userId: 33,
      permissions: reviewReadOnly,
    });
    expect(inbox.status).toBe(200);
    const reviewAction = await authed('patch', '/api/attendance/regularization-requests/301', {
      userId: 33,
      permissions: reviewReadOnly,
    }).send({ decision: 'REJECT', reviewNote: 'Reviewed' });
    expect(reviewAction.status).toBe(403);
  });

  test('attendance context supplies the timezone and current clinic date for the correction form', async () => {
    const response = await authed('get', '/api/attendance/context', { tenantId: 42, userId: 11 });
    expect(response.status).toBe(200);
    expect(response.body.attendanceTimezone).toBe('Asia/Kolkata');
    expect(response.body.attendanceDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test('submits a tenant-scoped request and parses wall-clock values in the attendance timezone', async () => {
    const response = await authed('post', '/api/attendance/regularization-requests', { tenantId: 42, userId: 11 })
      .send(validBody);

    expect(response.status).toBe(201);
    const { data } = prisma.attendanceRegularizationRequest.create.mock.calls[0][0];
    expect(data).toMatchObject({ tenantId: 42, userId: 11, status: 'PENDING', reason: validBody.reason });
    expect(data.date.toISOString()).toBe('2026-01-15T00:00:00.000Z');
    expect(data.requestedCheckInAt.toISOString()).toBe('2026-01-15T03:30:00.000Z');
    expect(data.requestedCheckOutAt.toISOString()).toBe('2026-01-15T11:30:00.000Z');
  });

  test('rejects invalid time ranges and duplicate pending requests', async () => {
    const invalid = await authed('post', '/api/attendance/regularization-requests')
      .send({ ...validBody, requestedCheckOutAt: '2026-01-15T08:30' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('INVALID_ATTENDANCE_REGULARIZATION');
    expect(prisma.attendanceRegularizationRequest.create).not.toHaveBeenCalled();

    prisma.attendanceRegularizationRequest.findFirst.mockResolvedValue({ id: 87 });
    const duplicate = await authed('post', '/api/attendance/regularization-requests').send(validBody);
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('ATTENDANCE_REGULARIZATION_ALREADY_PENDING');
    expect(prisma.attendanceRegularizationRequest.create).not.toHaveBeenCalled();
  });

  test('lists staff requests for admins only and scopes every query to the caller tenant', async () => {
    await authed('get', '/api/attendance/regularization-requests/me', { tenantId: 42, userId: 13 });
    expect(prisma.attendanceRegularizationRequest.findMany.mock.calls[0][0].where).toEqual({ tenantId: 42, userId: 13 });

    await authed('get', '/api/attendance/regularization-requests?status=PENDING', { tenantId: 42, role: 'ADMIN' });
    expect(prisma.attendanceRegularizationRequest.findMany.mock.calls[1][0].where).toEqual({ tenantId: 42, status: 'PENDING' });

    const managerForbidden = await authed('get', '/api/attendance/regularization-requests', { role: 'MANAGER' });
    expect(managerForbidden.status).toBe(403);
    const managerReviewForbidden = await authed('patch', '/api/attendance/regularization-requests/301', { role: 'MANAGER' })
      .send({ decision: 'REJECT', reviewNote: 'Manager review' });
    expect(managerReviewForbidden.status).toBe(403);
    const forbidden = await authed('get', '/api/attendance/regularization-requests', { role: 'USER' });
    expect(forbidden.status).toBe(403);
  });

  test('admin approval updates the attendance row and records the reviewer atomically', async () => {
    prisma.attendanceRegularizationRequest.findFirst.mockResolvedValue({
      id: 301,
      tenantId: 42,
      userId: 11,
      date: new Date('2026-01-15T00:00:00.000Z'),
      requestedCheckInAt: new Date('2026-01-15T03:30:00.000Z'),
      requestedCheckOutAt: new Date('2026-01-15T11:30:00.000Z'),
      reason: validBody.reason,
      status: 'PENDING',
    });

    const response = await authed('patch', '/api/attendance/regularization-requests/301', { tenantId: 42, userId: 2, role: 'ADMIN' })
      .send({ decision: 'APPROVE', reviewNote: 'Corrected from clinic register' });

    expect(response.status).toBe(200);
    expect(prisma.attendance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 42,
        userId: 11,
        date: new Date('2026-01-15T00:00:00.000Z'),
        totalMinutes: 480,
        status: 'PRESENT',
        source: 'REGULARIZATION',
      }),
    });
    expect(prisma.attendanceRegularizationRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 42, id: 301, status: 'PENDING' },
      data: expect.objectContaining({ status: 'APPROVED', reviewerId: 2, reviewNote: 'Corrected from clinic register' }),
    }));
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  test('admin approval corrects an already punched-out record in place', async () => {
    const checkIn = new Date('2026-01-15T03:30:00.000Z');
    const checkOut = new Date('2026-01-15T06:30:00.000Z');
    prisma.attendanceRegularizationRequest.findFirst.mockResolvedValue({
      id: 302,
      tenantId: 42,
      userId: 11,
      requestedCheckInAt: checkIn,
      requestedCheckOutAt: checkOut,
      status: 'PENDING',
    });
    prisma.attendance.findUnique.mockResolvedValue({ id: 902, tenantId: 42, userId: 11 });

    const response = await authed('patch', '/api/attendance/regularization-requests/302', { tenantId: 42, userId: 2, role: 'ADMIN' })
      .send({ decision: 'APPROVE', reviewNote: 'Verified against clinic attendance' });

    expect(response.status).toBe(200);
    expect(prisma.attendance.update).toHaveBeenCalledWith({
      where: { id: 902 },
      data: expect.objectContaining({ clockInAt: checkIn, clockOutAt: checkOut, totalMinutes: 180, status: 'HALF_DAY', source: 'REGULARIZATION' }),
    });
    expect(prisma.attendance.create).not.toHaveBeenCalled();
  });

  test('rejects requests without changing attendance and blocks self-approval', async () => {
    const pending = {
      id: 301,
      tenantId: 42,
      userId: 11,
      requestedCheckInAt: new Date('2026-01-15T03:30:00.000Z'),
      requestedCheckOutAt: new Date('2026-01-15T11:30:00.000Z'),
      status: 'PENDING',
    };
    prisma.attendanceRegularizationRequest.findFirst.mockResolvedValue(pending);
    const missingReason = await authed('patch', '/api/attendance/regularization-requests/301', { role: 'ADMIN' })
      .send({ decision: 'REJECT' });
    expect(missingReason.status).toBe(400);
    expect(missingReason.body.code).toBe('REGULARIZATION_REVIEW_REASON_REQUIRED');
    expect(prisma.$transaction).not.toHaveBeenCalled();

    const rejected = await authed('patch', '/api/attendance/regularization-requests/301', { role: 'ADMIN' })
      .send({ decision: 'REJECT', reviewNote: 'Request does not match clinic records' });
    expect(rejected.status).toBe(200);
    expect(prisma.attendance.create).not.toHaveBeenCalled();
    expect(prisma.attendance.update).not.toHaveBeenCalled();

    prisma.attendanceRegularizationRequest.findFirst.mockResolvedValue({ ...pending, userId: 7 });
    const selfApproval = await authed('patch', '/api/attendance/regularization-requests/301', { userId: 7, role: 'ADMIN' })
      .send({ decision: 'APPROVE', reviewNote: 'Admin review' });
    expect(selfApproval.status).toBe(403);
    expect(selfApproval.body.code).toBe('SELF_APPROVAL_NOT_ALLOWED');
    expect(prisma.attendance.create).not.toHaveBeenCalled();
  });
});
