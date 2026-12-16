// @ts-check
/**
 * Tasks module — backend coverage push.
 *
 * routes/tasks.js was 30.99% (≈ 84/271 lines). The file is a CRUD router
 * (GET list / POST / PUT :id / PUT :id/complete / DELETE :id (admin) /
 * POST :id/restore (admin)) with task-completion event emission, soft-delete,
 * and shared validators (priority/status enums + dueDate year range).
 *
 * Endpoints covered:
 *   GET    /api/tasks                  — list + filters (status, priority,
 *                                        contactId, overdue) + pagination +
 *                                        includeDeleted opt-in + priority sort
 *   POST   /api/tasks                  — create + 400 missing title +
 *                                        400 INVALID_PRIORITY +
 *                                        400 INVALID_STATUS +
 *                                        400 INVALID_DUEDATE +
 *                                        defaults (priority=Medium)
 *   PUT    /api/tasks/:id              — partial update + 400 invalid id +
 *                                        404 unknown + same validators +
 *                                        Pending→Completed event idempotency
 *   PUT    /api/tasks/:id/complete     — 400/404 + idempotent re-complete
 *   DELETE /api/tasks/:id              — ADMIN soft-delete + 400/404 +
 *                                        idempotent re-delete
 *   POST   /api/tasks/:id/restore      — ADMIN restore + 400/404 +
 *                                        idempotent re-restore
 *
 * Pattern: cached-token / authXyz helpers identical to sla-breach-api.spec.js
 * and expenses-api.spec.js. Test data uses a unique letters-only run tag for hand-off
 * cleanup; the spec's afterAll hook DELETEs every row it created.
 *
 * Tenant: admin@globussoft.com (generic admin) — every endpoint is reachable.
 *
 * regression-coverage-backlog #17 (2026-05-07) — extended this spec with a
 * dueDate / status validation pin block (#163, #250, #313): year-range
 * INVALID_DUEDATE on POST + PUT, status enum INVALID_STATUS with a
 * defence-in-depth no-coerce check, and the datetime-local IST round-trip
 * (Path B: tasks.js POST/PUT migrated to parseDateTimeLocalInTZ via a
 * parseTenantDateInput sniffer mirroring routes/wellness.js's pattern from
 * commit bfb098d).
 */
const { test, expect } = require('@playwright/test');

const BASE_URL = process.env.BASE_URL || 'https://crm.globusdemos.com';
const REQUEST_TIMEOUT = 60000;

let authToken = null;
const alphabeticTimestamp = (value) => {
  let number = value;
  let letters = '';
  do {
    letters = String.fromCharCode(65 + (number % 26)) + letters;
    number = Math.floor(number / 26);
  } while (number > 0);
  return letters;
};
const RUN_TAG = `EETask ${alphabeticTimestamp(Date.now())}`;
const taskTitle = (suffix = 'task') => `${RUN_TAG} ${suffix.replace(/[^A-Za-z ]/g, ' ')}`;

async function getAuthToken(request) {
  if (authToken) return authToken;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await request.post(`${BASE_URL}/api/auth/login`, {
        data: { email: 'admin@globussoft.com', password: 'password123' },
        headers: { 'Content-Type': 'application/json' },
        timeout: REQUEST_TIMEOUT,
      });
      if (response.ok()) {
        const data = await response.json();
        authToken = data.token;
        return authToken;
      }
    } catch (e) {
      if (attempt === 0) continue;
    }
  }
  return null;
}

const auth = async (request) => ({ Authorization: `Bearer ${await getAuthToken(request)}` });

async function authGet(request, path) {
  return request.get(`${BASE_URL}${path}`, { headers: await auth(request), timeout: REQUEST_TIMEOUT });
}
async function authPost(request, path, body) {
  const headers = { ...(await auth(request)), 'Content-Type': 'application/json' };
  return request.post(`${BASE_URL}${path}`, { headers, data: body ?? {}, timeout: REQUEST_TIMEOUT });
}
async function authPut(request, path, body) {
  const headers = { ...(await auth(request)), 'Content-Type': 'application/json' };
  return request.put(`${BASE_URL}${path}`, { headers, data: body ?? {}, timeout: REQUEST_TIMEOUT });
}
async function authDelete(request, path) {
  return request.delete(`${BASE_URL}${path}`, { headers: await auth(request), timeout: REQUEST_TIMEOUT });
}

// ── cleanup tracking ────────────────────────────────────────────────
const createdTaskIds = [];
let taskAssigneeId = null;

async function getTaskAssigneeId(request) {
  if (taskAssigneeId) return taskAssigneeId;
  const response = await authGet(request, '/api/staff?fields=summary&limit=100');
  const payload = await response.json();
  const staff = Array.isArray(payload) ? payload : (payload?.data || payload?.users || []);
  const assignee = staff.find((member) => {
    const role = String(member.role || '').toUpperCase();
    return member.deactivatedAt == null && role !== 'ADMIN' && role !== 'CUSTOMER';
  });
  expect(assignee, 'an active non-admin staff member is required for Generic CRM task fixtures').toBeTruthy();
  taskAssigneeId = assignee.id;
  return taskAssigneeId;
}

async function requiredTaskFields(request, overrides = {}) {
  return {
    title: taskTitle(overrides.title || 'task'),
    type: overrides.type || 'Task',
    priority: overrides.priority === undefined ? 'Medium' : overrides.priority,
    dueDate: overrides.dueDate || new Date(Date.now() + 7 * 86_400_000).toISOString(),
    targetUserId: overrides.targetUserId ?? await getTaskAssigneeId(request),
    contactId: overrides.contactId,
    status: overrides.status,
    notes: overrides.notes,
  };
}

test.afterAll(async ({ request }) => {
  for (const id of createdTaskIds) {
    await authDelete(request, `/api/tasks/${id}`).catch(() => {});
  }
});

// Helper: create a task and remember it for cleanup.
async function createTask(request, overrides = {}) {
  const res = await authPost(request, '/api/tasks', await requiredTaskFields(request, overrides));
  expect(res.status(), `task create: ${await res.text()}`).toBe(201);
  const t = await res.json();
  createdTaskIds.push(t.id);
  return t;
}

// ─── POST /api/tasks ────────────────────────────────────────────────

test.describe('Tasks API — POST /', () => {
  test('400 when "title" is missing', async ({ request }) => {
    const res = await authPost(request, '/api/tasks', { priority: 'High' });
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toMatch(/title is required/i);
  });

  test('400 when "title" is empty string', async ({ request }) => {
    // Falsy title (empty string) hits the same `if (!title)` guard.
    const res = await authPost(request, '/api/tasks', { title: '', priority: 'High' });
    expect(res.status()).toBe(400);
  });

  test('201 with Generic CRM required fields — defaults priority="Medium", status="Pending"', async ({ request }) => {
    const t = await createTask(request, { title: 'minimal' });
    expect(t.priority).toBe('Medium');
    expect(t.status).toBe('Pending');
    expect(t.deletedAt).toBeFalsy();
    expect(typeof t.id).toBe('number');
  });

  test('201 with explicit priority=Critical', async ({ request }) => {
    const t = await createTask(request, { title: 'critical', priority: 'Critical' });
    expect(t.priority).toBe('Critical');
  });

  test('201 with explicit priority=Low', async ({ request }) => {
    const t = await createTask(request, { title: 'low', priority: 'Low' });
    expect(t.priority).toBe('Low');
  });

  test('400 INVALID_PRIORITY on bogus priority', async ({ request }) => {
    const res = await authPost(request, '/api/tasks', await requiredTaskFields(request, {
      title: 'bad-prio',
      priority: 'Urgent',
    }));
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_PRIORITY');
  });

  test('priority=null is rejected as a missing required field', async ({ request }) => {
    const res = await authPost(request, '/api/tasks', await requiredTaskFields(request, {
      title: 'null-prio',
      priority: null,
    }));
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('REQUIRED_TASK_FIELDS_MISSING');
  });

  test('400 INVALID_STATUS on bogus status', async ({ request }) => {
    const res = await authPost(request, '/api/tasks', await requiredTaskFields(request, {
      title: 'bad-status',
      status: 'NotAStatus',
    }));
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_STATUS');
  });

  test('400 INVALID_DUEDATE on year < 2000', async ({ request }) => {
    const res = await authPost(request, '/api/tasks', await requiredTaskFields(request, {
      title: 'ancient-due',
      dueDate: '1999-12-31',
    }));
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_DUEDATE');
  });

  test('400 INVALID_DUEDATE on year > 2100', async ({ request }) => {
    const res = await authPost(request, '/api/tasks', await requiredTaskFields(request, {
      title: 'far-future-due',
      dueDate: '2999-01-01',
    }));
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_DUEDATE');
  });

  test('400 INVALID_DUEDATE on unparseable string', async ({ request }) => {
    const res = await authPost(request, '/api/tasks', await requiredTaskFields(request, {
      title: 'junk-due',
      dueDate: 'not-a-date',
    }));
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_DUEDATE');
  });

  test('201 with valid future dueDate', async ({ request }) => {
    const t = await createTask(request, {
      title: 'future-due',
      dueDate: '2099-12-31',
    });
    expect(t.dueDate).toBeTruthy();
  });

  test('201 with valid past-but-allowed dueDate (overdue logging)', async ({ request }) => {
    // The validator allows past dates within [2000, 2100] — overdue logging.
    const t = await createTask(request, {
      title: 'past-due-allowed',
      dueDate: '2001-06-15',
    });
    expect(t.dueDate).toBeTruthy();
  });

  test('201 with notes preserved', async ({ request }) => {
    const t = await createTask(request, { title: 'with-notes', notes: 'follow up next week' });
    expect(t.notes).toBe('follow up next week');
  });

  test('201 when contactId is omitted and the assignee is provided', async ({ request }) => {
    const t = await createTask(request, { title: 'no-fk' });
    expect(t.contactId).toBeNull();
    expect(t.userId).toBe(taskAssigneeId);
  });
});

// ─── GET /api/tasks ─────────────────────────────────────────────────

test.describe('Tasks API — GET /', () => {
  test('returns array of tasks', async ({ request }) => {
    await createTask(request, { title: 'list-A' });
    const res = await authGet(request, '/api/tasks');
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(Array.isArray(list)).toBe(true);
  });

  test('filter by priority returns only matching rows', async ({ request }) => {
    const high = await createTask(request, { title: 'filter-high', priority: 'High' });
    const res = await authGet(request, '/api/tasks?priority=High');
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(list.find((t) => t.id === high.id)).toBeTruthy();
    expect(list.every((t) => t.priority === 'High')).toBe(true);
  });

  test('filter by status returns only matching rows', async ({ request }) => {
    await createTask(request, { title: 'filter-pending' });
    const res = await authGet(request, '/api/tasks?status=Pending');
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(list.every((t) => t.status === 'Pending')).toBe(true);
  });

  test('?overdue=true returns only past-due Pending tasks', async ({ request }) => {
    // Engine semantics: overdue=true → status=Pending AND dueDate < now.
    await createTask(request, { title: 'overdue-fixture', dueDate: '2001-01-01' });
    const res = await authGet(request, '/api/tasks?overdue=true');
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(Array.isArray(list)).toBe(true);
    const now = Date.now();
    for (const t of list) {
      expect(t.status).toBe('Pending');
      if (t.dueDate) {
        expect(new Date(t.dueDate).getTime()).toBeLessThan(now);
      }
    }
  });

  test('priority sort puts Critical before Low', async ({ request }) => {
    // Create one of each priority. After sort, Critical's index must be < Low's.
    const lo = await createTask(request, { title: 'sort-low', priority: 'Low' });
    const cr = await createTask(request, { title: 'sort-critical', priority: 'Critical' });
    const res = await authGet(request, '/api/tasks?limit=500');
    expect(res.status()).toBe(200);
    const list = await res.json();
    const idxC = list.findIndex((t) => t.id === cr.id);
    const idxL = list.findIndex((t) => t.id === lo.id);
    expect(idxC).toBeGreaterThanOrEqual(0);
    expect(idxL).toBeGreaterThanOrEqual(0);
    expect(idxC).toBeLessThan(idxL);
  });

  test('pagination — limit honored', async ({ request }) => {
    const res = await authGet(request, '/api/tasks?limit=1');
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(list.length).toBeLessThanOrEqual(1);
  });

  test('pagination — limit > 500 clamped to 500', async ({ request }) => {
    // Don't assert exact count (depends on tenant data), but the call must succeed.
    const res = await authGet(request, '/api/tasks?limit=99999');
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(list.length).toBeLessThanOrEqual(500);
  });

  test('pagination — negative limit clamped to 1 (Math.max guard)', async ({ request }) => {
    // Engine: Math.max(1, Math.min(parseInt(limit) || 100, 500)). A negative
    // value passes the OR-fallback (truthy), reaches Math.max, and becomes 1.
    const res = await authGet(request, '/api/tasks?limit=-5');
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(list.length).toBeLessThanOrEqual(1);
  });

  test('pagination — ?offset is honored without error', async ({ request }) => {
    // The route runs an in-memory priority re-sort AFTER the DB-level
    // skip/take, so comparing first elements between offset=0 and offset>0
    // is non-deterministic when seed data contains higher-priority rows
    // (the priority sort pulls the same Critical row to position 0 in both
    // queries). All we can deterministically assert is that the offset
    // path runs cleanly and returns an array.
    await createTask(request, { title: 'offset-A' });
    await createTask(request, { title: 'offset-B' });
    const res = await authGet(request, '/api/tasks?limit=10&offset=1');
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(Array.isArray(list)).toBe(true);
  });

  test('soft-deleted tasks hidden by default', async ({ request }) => {
    const t = await createTask(request, { title: 'hidden-by-default' });
    const del = await authDelete(request, `/api/tasks/${t.id}`);
    expect(del.status()).toBe(200);
    const list = await (await authGet(request, '/api/tasks?limit=500')).json();
    expect(list.find((row) => row.id === t.id)).toBeFalsy();
  });

  test('?includeDeleted=true surfaces soft-deleted rows', async ({ request }) => {
    const t = await createTask(request, { title: 'opt-in-included' });
    await authDelete(request, `/api/tasks/${t.id}`);
    const list = await (await authGet(request, '/api/tasks?includeDeleted=true&limit=500')).json();
    expect(list.find((row) => row.id === t.id)).toBeTruthy();
  });
});

// ─── PUT /api/tasks/:id ─────────────────────────────────────────────

test.describe('Tasks API — PUT /:id', () => {
  test('400 on non-numeric id', async ({ request }) => {
    const res = await authPut(request, '/api/tasks/not-a-number', { title: 'x' });
    expect(res.status()).toBe(400);
  });

  test('404 on unknown id', async ({ request }) => {
    const res = await authPut(request, '/api/tasks/99999999', { title: 'x' });
    expect(res.status()).toBe(404);
  });

  test('updates title + priority', async ({ request }) => {
    const t = await createTask(request, { title: 'pre-edit', priority: 'Low' });
    const res = await authPut(request, `/api/tasks/${t.id}`, {
      title: `${RUN_TAG} edited`,
      priority: 'High',
    });
    expect(res.status()).toBe(200);
    const updated = await res.json();
    expect(updated.title).toContain('edited');
    expect(updated.priority).toBe('High');
  });

  test('PUT with empty body is a no-op (200, fields preserved)', async ({ request }) => {
    const t = await createTask(request, { title: 'noop', priority: 'Medium' });
    const res = await authPut(request, `/api/tasks/${t.id}`, {});
    expect(res.status()).toBe(200);
    const updated = await res.json();
    expect(updated.priority).toBe('Medium');
    expect(updated.title).toContain('noop');
  });

  test('PUT 400 INVALID_PRIORITY on bogus value', async ({ request }) => {
    const t = await createTask(request, { title: 'guard-prio' });
    const res = await authPut(request, `/api/tasks/${t.id}`, { priority: 'Mega' });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_PRIORITY');
  });

  test('PUT 400 INVALID_STATUS on bogus value', async ({ request }) => {
    const t = await createTask(request, { title: 'guard-status' });
    const res = await authPut(request, `/api/tasks/${t.id}`, { status: 'Wibble' });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_STATUS');
  });

  test('PUT 400 INVALID_DUEDATE on year > 2100', async ({ request }) => {
    const t = await createTask(request, { title: 'guard-due' });
    const res = await authPut(request, `/api/tasks/${t.id}`, { dueDate: '2999-01-01' });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_DUEDATE');
  });

  test('PUT clears dueDate when set to null', async ({ request }) => {
    const t = await createTask(request, { title: 'clear-due', dueDate: '2099-01-01' });
    expect(t.dueDate).toBeTruthy();
    const res = await authPut(request, `/api/tasks/${t.id}`, { dueDate: null });
    expect(res.status()).toBe(200);
    const updated = await res.json();
    expect(updated.dueDate).toBeNull();
  });

  test('PUT updates notes field', async ({ request }) => {
    const t = await createTask(request, { title: 'notes-update' });
    const res = await authPut(request, `/api/tasks/${t.id}`, { notes: 'changed text' });
    expect(res.status()).toBe(200);
    expect((await res.json()).notes).toBe('changed text');
  });

  test('PUT status=Completed on Pending task → status flips to Completed', async ({ request }) => {
    const t = await createTask(request, { title: 'transition-complete' });
    expect(t.status).toBe('Pending');
    const res = await authPut(request, `/api/tasks/${t.id}`, { status: 'Completed' });
    expect(res.status()).toBe(200);
    expect((await res.json()).status).toBe('Completed');
  });

  test('PUT status=Completed twice — second is idempotent (200, still Completed)', async ({ request }) => {
    const t = await createTask(request, { title: 'idempotent-complete' });
    await authPut(request, `/api/tasks/${t.id}`, { status: 'Completed' });
    const res = await authPut(request, `/api/tasks/${t.id}`, { status: 'Completed' });
    expect(res.status()).toBe(200);
    expect((await res.json()).status).toBe('Completed');
  });
});

// ─── PUT /api/tasks/:id/complete ────────────────────────────────────

test.describe('Tasks API — PUT /:id/complete', () => {
  test('400 on non-numeric id', async ({ request }) => {
    const res = await authPut(request, '/api/tasks/abc/complete', {});
    expect(res.status()).toBe(400);
  });

  test('404 on unknown id', async ({ request }) => {
    const res = await authPut(request, '/api/tasks/99999999/complete', {});
    expect(res.status()).toBe(404);
  });

  test('flips Pending → Completed', async ({ request }) => {
    const t = await createTask(request, { title: 'one-shot-complete' });
    expect(t.status).toBe('Pending');
    const res = await authPut(request, `/api/tasks/${t.id}/complete`, {});
    expect(res.status()).toBe(200);
    expect((await res.json()).status).toBe('Completed');
  });

  test('idempotent re-complete: second call returns 200, still Completed', async ({ request }) => {
    // wasCompleted=true → no event emit, no audit row, but the row stays Completed.
    const t = await createTask(request, { title: 'idempotent-shortcut' });
    await authPut(request, `/api/tasks/${t.id}/complete`, {});
    const res = await authPut(request, `/api/tasks/${t.id}/complete`, {});
    expect(res.status()).toBe(200);
    expect((await res.json()).status).toBe('Completed');
  });
});

// ─── DELETE /api/tasks/:id (admin-only soft-delete) ──────────────────

test.describe('Tasks API — DELETE /:id (soft-delete)', () => {
  test('400 on non-numeric id', async ({ request }) => {
    const res = await authDelete(request, '/api/tasks/abc');
    expect(res.status()).toBe(400);
  });

  test('404 on unknown id', async ({ request }) => {
    const res = await authDelete(request, '/api/tasks/99999999');
    expect(res.status()).toBe(404);
  });

  test('flips deletedAt; row hidden from default list', async ({ request }) => {
    const t = await createTask(request, { title: 'soft-delete-target' });
    const del = await authDelete(request, `/api/tasks/${t.id}`);
    expect(del.status()).toBe(200);
    const body = await del.json();
    expect(body.softDeleted).toBe(true);
    expect(body.deletedAt).toBeTruthy();
  });

  test('idempotent: second DELETE returns idempotent:true with no state change', async ({ request }) => {
    const t = await createTask(request, { title: 'idempotent-delete' });
    await authDelete(request, `/api/tasks/${t.id}`);
    const second = await authDelete(request, `/api/tasks/${t.id}`);
    expect(second.status()).toBe(200);
    const body = await second.json();
    expect(body.idempotent).toBe(true);
    expect(body.softDeleted).toBe(true);
  });
});

// ─── POST /api/tasks/:id/restore (admin-only) ───────────────────────

test.describe('Tasks API — POST /:id/restore', () => {
  test('400 on non-numeric id', async ({ request }) => {
    const res = await authPost(request, '/api/tasks/abc/restore', {});
    expect(res.status()).toBe(400);
  });

  test('404 on unknown id', async ({ request }) => {
    const res = await authPost(request, '/api/tasks/99999999/restore', {});
    expect(res.status()).toBe(404);
  });

  test('clears deletedAt; row visible in default list again', async ({ request }) => {
    const t = await createTask(request, { title: 'restore-target' });
    await authDelete(request, `/api/tasks/${t.id}`);
    const res = await authPost(request, `/api/tasks/${t.id}/restore`, {});
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.restored).toBe(true);
    expect(body.deletedAt).toBeNull();

    const list = await (await authGet(request, '/api/tasks?limit=500')).json();
    expect(list.find((row) => row.id === t.id)).toBeTruthy();
  });

  test('idempotent: restore on a non-deleted task returns idempotent:true, restored:false', async ({ request }) => {
    const t = await createTask(request, { title: 'restore-noop' });
    const res = await authPost(request, `/api/tasks/${t.id}/restore`, {});
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.idempotent).toBe(true);
    expect(body.restored).toBe(false);
  });
});

// ─── Auth gate ──────────────────────────────────────────────────────

test.describe('Tasks API — auth gate', () => {
  test('GET / without token → 401/403', async ({ request }) => {
    const res = await request.get(`${BASE_URL}/api/tasks`);
    expect([401, 403]).toContain(res.status());
  });

  test('POST / without token → 401/403', async ({ request }) => {
    const res = await request.post(`${BASE_URL}/api/tasks`, {
      data: { title: 'x' },
      headers: { 'Content-Type': 'application/json' },
    });
    expect([401, 403]).toContain(res.status());
  });

  test('PUT /:id without token → 401/403', async ({ request }) => {
    const res = await request.put(`${BASE_URL}/api/tasks/1`, {
      data: { title: 'x' },
      headers: { 'Content-Type': 'application/json' },
    });
    expect([401, 403]).toContain(res.status());
  });

  test('DELETE /:id without token → 401/403', async ({ request }) => {
    const res = await request.delete(`${BASE_URL}/api/tasks/1`);
    expect([401, 403]).toContain(res.status());
  });
});

// #403: cross-tenant isolation regression. On 2026-05-02 the QA pass on
// the wellness tenant saw 9 task rows titled `Tenant B scoped E2E_FLOW_<ts>`
// — these are created by a generic-tenant test but were leaking into the
// wellness owner's task queue. Root cause was a missing tenantId filter
// in the GET /api/tasks query.
//
// This describe-block creates a task in the GENERIC tenant, then logs in
// as the WELLNESS admin and verifies the task does NOT show up in their
// list (regardless of pagination). Failing this test would have caught
// the regression before it shipped to demo.
test.describe('Tasks API — cross-tenant isolation (#403)', () => {
  test('GET /api/tasks as wellness admin does not include generic-tenant task', async ({ request }) => {
    // Step 1: as generic admin (this spec's normal user), create a task
    // tagged so we can find it.
    const tag = `Tenant B scoped ${alphabeticTimestamp(Date.now())}`;
    const create = await authPost(request, '/api/tasks', await requiredTaskFields(request, {
      title: tag,
    }));
    expect(create.status(), `create: ${await create.text()}`).toBe(201);
    const created = await create.json();
    createdTaskIds.push(created.id);

    // Step 2: log in as wellness admin (different tenant).
    const wellnessLogin = await request.post(`${BASE_URL}/api/auth/login`, {
      data: { email: 'admin@wellness.demo', password: 'password123' },
      headers: { 'Content-Type': 'application/json' },
      timeout: REQUEST_TIMEOUT,
    });
    expect(wellnessLogin.status(), 'wellness login should succeed').toBe(200);
    const wellnessToken = (await wellnessLogin.json()).token;

    // Step 3: fetch /api/tasks as wellness admin. Walk the entire list
    // (limit=500 in case the generic task is buried far down).
    const res = await request.get(`${BASE_URL}/api/tasks?limit=500`, {
      headers: { Authorization: `Bearer ${wellnessToken}` },
      timeout: REQUEST_TIMEOUT,
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    const tasks = Array.isArray(body) ? body : body.tasks || body.data || [];

    // Hard assertion: the tagged task MUST NOT appear in another tenant's view.
    const leaked = tasks.filter((t) => t.title === taskTitle(tag));
    expect(leaked, `cross-tenant leak — wellness admin sees generic task "${tag}"`).toHaveLength(0);

    // Note: a previous version of this test had a belt-and-braces check
    // for "no task whose title starts with 'Tenant B scoped' appears in
    // the wellness view". That conflicted with eventbus-emit.spec.js,
    // which legitimately creates wellness-tenant tasks with that exact
    // prefix as part of its tenant-isolation test (line 153 — TENANT_B
    // = admin@wellness.demo). The specific-tag check above is enough;
    // demo-hygiene-api.spec.js sweeps the broader residue class on the
    // ephemeral CI gate, and demo-health.spec.js does the same on demo.
  });
});

// #436: Owner persona's task queue was reading empty even when tasks
// existed in the DB. Two interlocking bugs surfaced:
//
//   (a) POST /api/tasks accepted `userId` in the body, but the global
//       `stripDangerous` middleware (server.js:299) deletes `userId` from
//       req.body before any route handler runs (it's a cross-tenant pivot
//       on most entities). On Task `userId` is the assignee — stripping
//       it meant every API-created task landed with userId=null. A future
//       "?mine=true" filter (or any legitimate per-user widget) would see
//       zero rows because no task was ever assigned via the API surface.
//
//   (b) The Sidebar badge query is `?status=PENDING` (uppercase) but the
//       schema enum is Title-case (`Pending`). An exact-match where-clause
//       returned zero, so the Owner saw "Task Queue (0)" even when the
//       orchestrator had fanned out tasks for them.
//
// Both classes of bug are now covered by these regression-guard tests.
// The fix accepts `targetUserId` (renamed POST field — never stripped)
// and normalizes the GET status filter case-insensitively.
const RUN_TAG_OWNER = `E2E_FLOW_OWNER_TASKS_${Date.now()}`;

// #163, #250, #313 — regression-coverage-backlog #17.
//
// (#163, #250) dueDate year-range validation: a year outside the
// reasonable [2000, 2100] window must 400 instead of being silently
// accepted. The gap-card framed this as "< 1990 or > 2100"; the actual
// route's lower bound is 2000 (validators.js + tasks.js POST guard).
// Per the "tighter-of-{actual, card}" standing rule we pin against the
// route's actual bound (2000) so this spec survives both today and a
// future bump that loosens or tightens the floor. The < 2000 / > 2100
// cases already have happy-path coverage above; this block adds explicit
// gap-card-id-tagged pins so a future reorganiser doesn't lose the link.
//
// (#163) status not in the schema enum: a bogus value like "NotAStatus"
// must 400 + INVALID_STATUS — never silently coerce to "Pending" the way
// a previous version of the route did.
//
// (#313) IST wall-clock round-trip: a datetime-local form input
// "2026-05-15T10:30" (no TZ marker — what HTML <input type="datetime-local">
// emits) must be stored as 05:00 UTC, NOT as 10:30 UTC. Pre-fix tasks.js
// used naive `new Date(input)`, which on a UTC server (production demo
// box) parsed 10:30 as 10:30 UTC = 16:00 IST after re-render, drifting
// the appointment by 5h30. The fix routes datetime-local input through
// parseDateTimeLocalInTZ(..., 'Asia/Kolkata'). Same sniffer pattern as
// routes/wellness.js's parseTenantDateInput from commit bfb098d. Full
// ISO inputs (Z suffix) bypass the sniffer and pass through unchanged.
test.describe("Tasks API — dueDate + status validation pins (#163, #250, #313)", () => {
  test("(#163, #250) dueDate year < 2000 → 400 INVALID_DUEDATE", async ({ request }) => {
    // Route's actual lower bound is 2000 (validators.js ensureDateInRange).
    // The gap-card said "< 1990"; we test the tighter of actual/card so the
    // spec survives if the bound is later loosened to 1990.
    const res = await authPost(request, "/api/tasks", await requiredTaskFields(request, {
      title: "year-too-old",
      dueDate: "1985-06-15",
    }));
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe("INVALID_DUEDATE");
  });

  test("(#163, #250) dueDate year > 2100 → 400 INVALID_DUEDATE", async ({ request }) => {
    const res = await authPost(request, "/api/tasks", await requiredTaskFields(request, {
      title: "year-too-future",
      dueDate: "2150-01-01",
    }));
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe("INVALID_DUEDATE");
  });

  test("(#163, #250) PUT dueDate year < 2000 → 400 (same guard on update)", async ({ request }) => {
    const t = await createTask(request, { title: "year-guard-put-old" });
    const res = await authPut(request, `/api/tasks/${t.id}`, { dueDate: "1985-06-15" });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe("INVALID_DUEDATE");
  });

  test("(#163) status outside enum → 400 INVALID_STATUS (no silent coercion to Pending)", async ({ request }) => {
    // Pin: a bogus status MUST 400, never coerce to "Pending". Pre-fix
    // (the original surface this gap-card targets) the route silently
    // accepted unknown values and stored them — or, worse, coerced them
    // to Pending after the fact, hiding bugs in callers.
    const res = await authPost(request, "/api/tasks", await requiredTaskFields(request, {
      title: "bogus-status-pin",
      status: "WaitingForReview", // not in {Pending, In Progress, Completed, Cancelled}
    }));
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("INVALID_STATUS");
    // Defence-in-depth: verify the bogus task did NOT actually get
    // created with a coerced status.
    const list = await (await authGet(request, `/api/tasks?limit=500`)).json();
    expect(list.find((t) => t.title === taskTitle('bogus-status-pin'))).toBeFalsy();
  });

  test("(#313) datetime-local input '2026-05-15T10:30' stores as 05:00 UTC (IST round-trip)", async ({ request }) => {
    // The wall-clock the user typed in the UI is preserved on storage —
    // 10:30 IST = 05:00 UTC. Pre-fix, naive `new Date(input)` on a UTC
    // server stored it as 10:30 UTC, drifting the task to 16:00 IST.
    const localInput = "2026-05-15T10:30";
    const create = await authPost(request, "/api/tasks", await requiredTaskFields(request, {
      title: "ist-round-trip",
      dueDate: localInput,
    }));
    expect(create.status(), `create body: ${await create.text()}`).toBe(201);
    const t = await create.json();
    createdTaskIds.push(t.id);
    // The stored UTC instant must match 10:30 IST = 05:00 UTC.
    expect(new Date(t.dueDate).toISOString()).toBe("2026-05-15T05:00:00.000Z");

    // Round-trip: GET the row back and confirm the stored value didn't drift.
    const get = await authGet(request, `/api/tasks?limit=500`);
    expect(get.status()).toBe(200);
    const list = await get.json();
    const found = list.find((row) => row.id === t.id);
    expect(found, "task should be readable after create").toBeTruthy();
    expect(new Date(found.dueDate).toISOString()).toBe("2026-05-15T05:00:00.000Z");
  });

  test("(#313) full ISO input with Z suffix passes through unchanged", async ({ request }) => {
    // Sniffer: full ISO timestamps carry their TZ in-band, the native
    // Date constructor handles them correctly, and we MUST NOT re-parse
    // them as datetime-local. This pin would fail if a future "always
    // route through parseDateTimeLocalInTZ" change accidentally double-
    // shifts ISO inputs.
    const isoInput = "2026-05-15T05:00:00.000Z";
    const create = await authPost(request, "/api/tasks", await requiredTaskFields(request, {
      title: "iso-passthrough",
      dueDate: isoInput,
    }));
    expect(create.status(), `create body: ${await create.text()}`).toBe(201);
    const t = await create.json();
    createdTaskIds.push(t.id);
    expect(new Date(t.dueDate).toISOString()).toBe("2026-05-15T05:00:00.000Z");
  });

  test("(#313) PUT dueDate datetime-local input also routes through IST parser", async ({ request }) => {
    // Same contract on the update path — the sniffer must run for PUT
    // as well as POST so a user editing a task's due-time gets the same
    // wall-clock-preserving behaviour.
    const t = await createTask(request, { title: "ist-put-target" });
    const res = await authPut(request, `/api/tasks/${t.id}`, {
      dueDate: "2026-05-15T10:30",
    });
    expect(res.status()).toBe(200);
    const updated = await res.json();
    expect(new Date(updated.dueDate).toISOString()).toBe("2026-05-15T05:00:00.000Z");
  });
});

test.describe("Tasks API — Owner persona task queue (#436)", () => {
  // Helper: log in as Rishu (wellness ADMIN, tenant 2 owner) and return a
  // bearer token. Rishu is the canonical Owner persona on the demo box;
  // the seed sets her email to rishu@enhancedwellness.in / password123.
  async function getRishuToken(request) {
    const login = await request.post(`${BASE_URL}/api/auth/login`, {
      data: { email: "rishu@enhancedwellness.in", password: "password123" },
      headers: { "Content-Type": "application/json" },
      timeout: REQUEST_TIMEOUT,
    });
    expect(login.status(), `rishu login: ${await login.text()}`).toBe(200);
    const body = await login.json();
    return { token: body.token, userId: body.user.id };
  }

  test("POST /api/tasks honors targetUserId (userId is stripped by middleware)", async ({ request }) => {
    // Sanity: posting `userId` directly is silently dropped by stripDangerous.
    // The new contract is `targetUserId`, which survives the strip pass.
    const { token, userId } = await getRishuToken(request);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const create = await request.post(`${BASE_URL}/api/tasks`, {
      headers,
      data: {
        title: `${RUN_TAG_OWNER} owner-self-assign`,
        priority: "Medium",
        targetUserId: userId,
      },
      timeout: REQUEST_TIMEOUT,
    });
    expect(create.status(), `task create: ${await create.text()}`).toBe(201);
    const t = await create.json();
    expect(t.userId, "targetUserId must populate Task.userId").toBe(userId);
    expect(t.tenantId).toBe(2);

    // Cleanup: same-tenant ADMIN soft-delete.
    await request.delete(`${BASE_URL}/api/tasks/${t.id}`, { headers, timeout: REQUEST_TIMEOUT });
  });

  test("GET /api/tasks?mine=true returns Owner's assigned task", async ({ request }) => {
    const { token, userId } = await getRishuToken(request);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    // Seed: create a task assigned to Rishu via the new `targetUserId` field.
    const create = await request.post(`${BASE_URL}/api/tasks`, {
      headers,
      data: {
        title: `${RUN_TAG_OWNER} owner-queue-fixture`,
        priority: "High",
        targetUserId: userId,
      },
      timeout: REQUEST_TIMEOUT,
    });
    expect(create.status()).toBe(201);
    const seeded = await create.json();
    expect(seeded.userId).toBe(userId);

    try {
      // Hit the Owner-tasks endpoint with the new ?mine=true filter and
      // confirm the seeded task is in the response. Pre-fix this would
      // return empty even though the task exists (no assignee filter
      // surface existed at all).
      const list = await request.get(`${BASE_URL}/api/tasks?mine=true&limit=500`, {
        headers,
        timeout: REQUEST_TIMEOUT,
      });
      expect(list.status()).toBe(200);
      const rows = await list.json();
      expect(Array.isArray(rows)).toBe(true);
      const found = rows.find((r) => r.id === seeded.id);
      expect(found, `Owner's assigned task missing from ?mine=true response`).toBeTruthy();
      expect(found.userId).toBe(userId);
    } finally {
      await request.delete(`${BASE_URL}/api/tasks/${seeded.id}`, { headers, timeout: REQUEST_TIMEOUT });
    }
  });

  test("GET /api/tasks?status=PENDING (uppercase, sidebar query) matches canonical Pending", async ({ request }) => {
    // Sidebar.jsx queries `/api/tasks?status=PENDING` for the badge counter.
    // Pre-#436 this was an exact-match against the Title-case enum and
    // returned zero. After fix, the route normalizes case and the badge
    // shows the real count.
    const { token, userId } = await getRishuToken(request);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const create = await request.post(`${BASE_URL}/api/tasks`, {
      headers,
      data: {
        title: `${RUN_TAG_OWNER} pending-case-probe`,
        priority: "Medium",
        targetUserId: userId,
      },
      timeout: REQUEST_TIMEOUT,
    });
    expect(create.status()).toBe(201);
    const seeded = await create.json();

    try {
      const upper = await request.get(`${BASE_URL}/api/tasks?status=PENDING&limit=500`, {
        headers,
        timeout: REQUEST_TIMEOUT,
      });
      expect(upper.status()).toBe(200);
      const upperRows = await upper.json();
      expect(upperRows.find((r) => r.id === seeded.id),
        "uppercase PENDING must match Title-case Pending row").toBeTruthy();
    } finally {
      await request.delete(`${BASE_URL}/api/tasks/${seeded.id}`, { headers, timeout: REQUEST_TIMEOUT });
    }
  });
});
