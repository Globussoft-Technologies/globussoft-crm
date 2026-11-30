// Wellness-only attendance regularisation submission and approval contract.
const { test, expect } = require('@playwright/test');

test.describe.configure({ mode: 'serial' });

const BASE_URL = process.env.BASE_URL || 'https://crm.globusdemos.com';
const REQUEST_TIMEOUT = 60000;
const FIXTURES = {
  wellnessAdmin: { email: 'admin@wellness.demo', password: 'password123' },
  wellnessUser: { email: 'user@wellness.demo', password: 'password123' },
  genericAdmin: { email: 'admin@globussoft.com', password: 'password123' },
};
const tokenCache = {};
const userIdCache = {};
let requestId = null;
let attendanceDate = null;

async function login(request, who) {
  if (tokenCache[who]) return { token: tokenCache[who], userId: userIdCache[who] };
  const response = await request.post(`${BASE_URL}/api/auth/login`, {
    data: FIXTURES[who],
    headers: { 'Content-Type': 'application/json' },
    timeout: REQUEST_TIMEOUT,
  });
  if (!response.ok()) return { token: null, userId: null };
  const data = await response.json();
  tokenCache[who] = data.token;
  userIdCache[who] = data.user?.id;
  return { token: tokenCache[who], userId: userIdCache[who] };
}

async function authHeaders(request, who) {
  const session = await login(request, who);
  return { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' };
}

async function authGet(request, path, who) {
  return request.get(`${BASE_URL}${path}`, { headers: await authHeaders(request, who), timeout: REQUEST_TIMEOUT });
}

async function authPost(request, path, data, who) {
  return request.post(`${BASE_URL}${path}`, { headers: await authHeaders(request, who), data, timeout: REQUEST_TIMEOUT });
}

async function authPatch(request, path, data, who) {
  return request.patch(`${BASE_URL}${path}`, { headers: await authHeaders(request, who), data, timeout: REQUEST_TIMEOUT });
}

function yesterdayInWellnessTimezone() {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const localDate = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const today = `${localDate.year}-${localDate.month}-${localDate.day}`;
  const yesterday = new Date(`${today}T00:00:00.000Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  return yesterday.toISOString().slice(0, 10);
}

test.beforeAll(async ({ request }) => {
  test.skip(
    !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE_URL),
    'This API spec creates and approves attendance rows; run it against the local seeded stack only.',
  );
  const [admin, user] = await Promise.all([
    login(request, 'wellnessAdmin'),
    login(request, 'wellnessUser'),
  ]);
  test.skip(!admin.token || !user.token, 'Wellness attendance fixtures unavailable.');
  attendanceDate = yesterdayInWellnessTimezone();
});

test('regularisation endpoints are limited to wellness tenants', async ({ request }) => {
  const res = await authGet(request, '/api/attendance/regularization-requests/me', 'genericAdmin');
  expect(res.status()).toBe(404);
  expect((await res.json()).code).toBe('ATTENDANCE_REGULARIZATION_NOT_AVAILABLE');
});

test('staff can submit a date and time correction with a reason', async ({ request }) => {
  const res = await authPost(request, '/api/attendance/regularization-requests', {
    date: attendanceDate,
    reason: `Missed clock-out ${Date.now()}`,
    requestedCheckInAt: `${attendanceDate}T09:15`,
    requestedCheckOutAt: `${attendanceDate}T17:30`,
  }, 'wellnessUser');

  expect(res.status()).toBe(201);
  const body = await res.json();
  expect(body.status).toBe('PENDING');
  expect(body.userId).toBe(userIdCache.wellnessUser);
  expect(body.requestedCheckInAt).toBeTruthy();
  requestId = body.id;
});

test('staff sees only their own requests and managers can see pending requests', async ({ request }) => {
  const mine = await authGet(request, '/api/attendance/regularization-requests/me', 'wellnessUser');
  expect(mine.status()).toBe(200);
  expect((await mine.json()).some((row) => row.id === requestId)).toBe(true);

  const forbidden = await authGet(request, '/api/attendance/regularization-requests', 'wellnessUser');
  expect(forbidden.status()).toBe(403);

  const pending = await authGet(request, '/api/attendance/regularization-requests?status=PENDING', 'wellnessAdmin');
  expect(pending.status()).toBe(200);
  expect((await pending.json()).some((row) => row.id === requestId && row.user?.email === FIXTURES.wellnessUser.email)).toBe(true);
});

test('admin approval applies the corrected timestamps to attendance', async ({ request }) => {
  test.skip(!requestId, 'No regularisation request was created.');
  const review = await authPatch(request, `/api/attendance/regularization-requests/${requestId}`, {
    decision: 'APPROVE',
    reviewNote: 'Verified with the clinic register',
  }, 'wellnessAdmin');
  expect(review.status()).toBe(200);
  const reviewed = await review.json();
  expect(reviewed.request.status).toBe('APPROVED');
  expect(reviewed.request.reviewNote).toBe('Verified with the clinic register');

  const history = await authGet(request, `/api/attendance/me?from=${attendanceDate}&to=${attendanceDate}`, 'wellnessUser');
  expect(history.status()).toBe(200);
  const rows = await history.json();
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: 'REGULARIZATION', totalMinutes: 495, status: 'PRESENT' }),
  ]));
});
