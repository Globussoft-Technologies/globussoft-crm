// @ts-check
/**
 * Freshsales-style "Filter by" panel — pins the new contract added to
 * backend/routes/contacts.js:
 *
 *   - GET  /api/contacts/filter-fields         — static FILTERABLE_FIELDS
 *     merged with this tenant's LeadCustomFieldDefinition rows.
 *   - GET  /api/contacts/filter-values/:field  — distinct values for a
 *     field: text-kind columns (DISTINCT scan), id-kind columns (User /
 *     Territory join for a human label), and "custom_<id>" fields (fixed
 *     `options` for dropdown/radio/multiselect, DISTINCT scan otherwise).
 *   - GET  /api/contacts?filters=<JSON>        — generic where-clause
 *     builder (buildFilterClause / buildCustomFieldClause) for
 *     contains / not_contains / is_empty / is_not_empty, composed into
 *     where.AND alongside the existing status/source/tenant filters.
 *
 * Both new routes are registered BEFORE the existing GET /:id route (see
 * comment in contacts.js) — a regression there would make Express treat
 * "filter-fields" as an :id value instead, which the "does not collide
 * with /:id" tests below would catch as a 400 INVALID_SOURCE-shaped or
 * id-parsing response instead of the expected filter-panel response.
 *
 * Pattern reference: contacts-source-filter.test.js (prisma singleton
 * monkey-patch + supertest against the mounted router, auth middleware
 * pass-through). Per repo convention, JWT key is userId not id.
 */
import { describe, test, expect, beforeEach, vi } from "vitest";

import prisma from "../../lib/prisma.js";
import { createRequire } from "node:module";
const requireCJS = createRequire(import.meta.url);

const authMw = requireCJS("../../middleware/auth");
authMw.verifyToken = (_req, _res, next) => next();
authMw.verifyRole = () => (_req, _res, next) => next();
const permissionModule = requireCJS("../../middleware/requirePermission");

prisma.contact = prisma.contact || {};
prisma.contact.findMany = vi.fn();
prisma.contact.findFirst = vi.fn();
prisma.contact.count = vi.fn();
prisma.fieldPermission = prisma.fieldPermission || {};
prisma.fieldPermission.findMany = vi.fn().mockResolvedValue([]);
prisma.user = prisma.user || {};
prisma.user.findMany = vi.fn();
prisma.territory = prisma.territory || {};
prisma.territory.findMany = vi.fn();
prisma.leadCustomFieldDefinition = prisma.leadCustomFieldDefinition || {};
prisma.leadCustomFieldDefinition.findMany = vi.fn();
prisma.leadCustomFieldDefinition.findFirst = vi.fn();
prisma.leadCustomFieldValue = prisma.leadCustomFieldValue || {};
prisma.leadCustomFieldValue.findMany = vi.fn();
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();
prisma.tenantSetting = prisma.tenantSetting || {};
prisma.tenantSetting.findUnique = vi.fn();
prisma.webForm = prisma.webForm || {};
prisma.webForm.findMany = vi.fn();
prisma.webFormSubmission = prisma.webFormSubmission || {};
prisma.webFormSubmission.findMany = vi.fn();
prisma.webFormSubmission.groupBy = vi.fn();
prisma.$queryRaw = vi.fn();
const callifiedClient = requireCJS("../../services/callifiedClient");
callifiedClient.listCampaigns = vi.fn();

import express from "express";
import request from "supertest";
const contactsRouter = requireCJS("../../routes/contacts");

const SAMPLE_CONTACT = {
  id: 9001,
  name: "Amita Rao",
  email: "amita@example.com",
  status: "Lead",
  source: "Organic",
  tenantId: 1,
  assignedToId: 7,
  deletedAt: null,
  activities: [],
  tasks: [],
  assignedTo: null,
};

const ADDED_TRACKING_FIELDS = [
  'utm_id', 'gbraid', 'wbraid', 'campaign_id', 'adset_id', 'ad_id',
  'campaign_name', 'adset_name', 'ad_name', 'placement', 'site_source_name',
];

function makeApp({ tenantId = 1, userId = 7, role = "ADMIN", vertical = "generic" } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId, tenantId, role, vertical };
    next();
  });
  app.use("/api/contacts", contactsRouter);
  return app;
}

beforeEach(() => {
  permissionModule.PERMISSION_CACHE.delete("1::7");
  prisma.$queryRaw.mockReset().mockResolvedValue([]);
  prisma.contact.findMany.mockReset().mockResolvedValue([SAMPLE_CONTACT]);
  prisma.contact.findFirst.mockReset().mockResolvedValue({ id: 1 });
  // /filter-fields no longer probes row counts at all (see the NOTE above
  // FILTERABLE_FIELDS) — this mock only backstops the ?count=1 branch on
  // the list route and keeps an accidental reintroduction visible.
  prisma.contact.count.mockReset().mockResolvedValue(2);
  prisma.user.findMany.mockReset().mockResolvedValue([]);
  prisma.territory.findMany.mockReset().mockResolvedValue([]);
  prisma.leadCustomFieldDefinition.findMany.mockReset().mockResolvedValue([]);
  prisma.leadCustomFieldDefinition.findFirst
    .mockReset()
    .mockResolvedValue(null);
  // Default to a generic tenant — most tests aren't about vertical gating.
  // Tests that ARE about it (subBrand/kycStatus visibility) override this.
  prisma.tenant.findUnique
    .mockReset()
    .mockResolvedValue({ vertical: "generic" });
  prisma.tenantSetting.findUnique.mockReset().mockResolvedValue(null);
  prisma.leadCustomFieldValue.findMany.mockReset().mockResolvedValue([]);
  prisma.webForm.findMany.mockReset().mockResolvedValue([]);
  prisma.webFormSubmission.findMany.mockReset().mockResolvedValue([]);
  prisma.webFormSubmission.groupBy.mockReset().mockResolvedValue([]);
  callifiedClient.listCampaigns.mockReset().mockResolvedValue([]);
});

describe("GET /api/contacts/filter-fields", () => {
  // The field list is "every field this org HAS" — the Leads/Contacts
  // built-in columns (kept in lockstep with BUILTIN_COLUMNS in
  // table_column_preferences.js) plus every custom field the tenant's
  // admin created. There is deliberately no row-count / has-data gate;
  // see the NOTE above FILTERABLE_FIELDS in routes/contacts.js.

  test("returns every built-in field for a generic tenant with no custom fields", async () => {
    const res = await request(makeApp()).get("/api/contacts/filter-fields");

    expect(res.status).toBe(200);
    expect(res.body.fields.map((f) => f.field)).toEqual([
      "id",
      "name",
      "firstName",
      "lastName",
      "email",
      "phone",
      "whatsappPhone",
      "company",
      "title",
      "website",
      "linkedin",
      "industry",
      "companySize",
      "note",
      "stateCode",
      "status",
      "source",
      "webForm",
      "lifecycleStageKey",
      "medium",
      "firstTouchSource",
      "lastTouchSource",
      "callifiedCampaignId",
      "callifiedLeadStatus",
      "tags",
      "subBrand",
      "aiScore",
      "createdAt",
      "updatedAt",
      "treatmentOfInterest",
      "birthDate",
      "anniversary",
      "gst",
      "billingStateCode",
      "assignedToId",
      "createdById",
      "updatedById",
      "pageUrl",
      "pageTitle",
      "pageSource",
      "referrerUrl",
      "landingPageUrl",
      "currentDomain",
      "formName",
      "location",
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_id",
      "utm_term",
      "utm_content",
      "gclid",
      "gbraid",
      "wbraid",
      "fbclid",
      "fbc",
      "fbp",
      "campaign_id",
      "adset_id",
      "ad_id",
      "campaign_name",
      "adset_name",
      "ad_name",
      "placement",
      "site_source_name",
      "submittedAt",
      "browser",
      "operatingSystem",
      "deviceType",
    ]);
  });

  test("field kinds drive the operator + value UI: text / range / date / id", async () => {
    const res = await request(makeApp()).get("/api/contacts/filter-fields");

    const byKey = Object.fromEntries(res.body.fields.map((f) => [f.field, f]));
    expect(byKey.id).toMatchObject({ kind: "number", label: "Lead ID" });
    expect(byKey.name.kind).toBe("text");
    expect(byKey.whatsappPhone.kind).toBe("text");
    expect(byKey.whatsappPhone.label).toBe("WhatsApp Number");
    expect(byKey.status.kind).toBe("text");
    expect(byKey.lifecycleStageKey).toMatchObject({
      kind: "enum",
      label: "Lifecycle Stage",
    });
    expect(byKey.callifiedCampaignId.kind).toBe("id");
    expect(byKey.callifiedCampaignId.label).toBe("Callified Campaign");
    expect(byKey.callifiedLeadStatus.kind).toBe("text");
    expect(byKey.callifiedLeadStatus.label).toBe("Call Status");
    expect(byKey.aiScore.kind).toBe("range");
    expect(byKey.createdAt.kind).toBe("date");
    expect(byKey.assignedToId.kind).toBe("id");
    expect(byKey.assignedToId.label).toBe("Sales Owner");
  });

  test("every column the Leads/Contacts table renders is filterable (BUILTIN_COLUMNS parity)", async () => {
    // Regression for the live report "table has columns the filter panel
    // doesn't offer". BUILTIN_COLUMNS (table_column_preferences.js) is the
    // org-facing definition of "what columns exist"; this pins that the
    // filter picker covers the same set.
    const res = await request(makeApp()).get("/api/contacts/filter-fields");

    const fieldKeys = res.body.fields.map((f) => f.field);
    for (const key of [
      "name",
      "firstName",
      "lastName",
      "email",
      "phone",
      "company",
      "title",
      "website",
      "linkedin",
      "industry",
      "companySize",
      "note",
      "stateCode",
      "aiScore",
      "source",
      "webForm",
      "medium",
      "firstTouchSource",
      "lastTouchSource",
      "status",
      "lifecycleStageKey",
      "callifiedCampaignId",
      "callifiedLeadStatus",
      "tags",
      "assignedToId",
      "createdAt",
      "updatedAt",
      "treatmentOfInterest",
      "birthDate",
      "anniversary",
      "gst",
      "billingStateCode",
      "pageUrl",
      "pageTitle",
      "pageSource",
      "referrerUrl",
      "landingPageUrl",
      "currentDomain",
      "formName",
      "location",
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "gclid",
      "fbclid",
      "fbc",
      "fbp",
      "submittedAt",
      "browser",
      "operatingSystem",
      "deviceType",
    ]) {
      expect(fieldKeys).toContain(key);
    }
  });

  test("a field with ZERO stored values is STILL offered — the org has the field either way", async () => {
    // Regression: an earlier revision gated fields on row counts, which hid
    // freshly-created custom fields (date / JOB TITLE / UTM Source / Drop
    // down / Select a Product on the live generic tenant) even though the
    // table renders a column for each. Field existence and value presence
    // are separate questions; only the VALUE list is data-driven.
    prisma.contact.count.mockResolvedValue(0);
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
      { id: 7, label: "date", fieldType: "date" },
      { id: 8, label: "UTM Source", fieldType: "text" },
    ]);

    const res = await request(makeApp()).get("/api/contacts/filter-fields");

    const fieldKeys = res.body.fields.map((f) => f.field);
    expect(fieldKeys).toContain("custom_7");
    expect(fieldKeys).toContain("custom_8");
    expect(fieldKeys).toContain("phone");
  });

  test("no per-field probe queries are issued — the list is pure metadata", async () => {
    await request(makeApp()).get("/api/contacts/filter-fields");

    expect(prisma.contact.count).not.toHaveBeenCalled();
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  test("merges in this tenant's admin-defined Lead custom fields, tagged custom:true", async () => {
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
      { id: 55, label: "Referral Source", fieldType: "dropdown" },
      { id: 56, label: "Budget", fieldType: "number" },
    ]);

    const res = await request(makeApp()).get("/api/contacts/filter-fields");

    expect(res.status).toBe(200);
    expect(prisma.leadCustomFieldDefinition.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: 1 } }),
    );
    const custom = res.body.fields.filter((f) => f.custom);
    expect(custom).toHaveLength(2);
    expect(custom[0]).toMatchObject({
      field: "custom_55",
      label: "Referral Source",
      kind: "text",
      fieldType: "dropdown",
    });
    expect(custom[1]).toMatchObject({
      field: "custom_56",
      label: "Budget",
      fieldType: "number",
    });
  });

  test("custom fields are scoped to the caller tenant — another org never sees them", async () => {
    await request(makeApp({ tenantId: 42 })).get("/api/contacts/filter-fields");

    expect(prisma.leadCustomFieldDefinition.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: 42 } }),
    );
  });

  test('does not collide with /:id — "filter-fields" is not parsed as a contact id', async () => {
    const res = await request(makeApp()).get("/api/contacts/filter-fields");
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("fields");
  });

  describe("vertical gate (kycStatus is travel-only; subBrand is generic+travel)", () => {
    // REGRESSION — the live bug report: a generic tenant (NovaCrest) had a
    // single stray/seed Contact row with subBrand:"tmc", and EVERY row
    // carries kycStatus:"unverified" from the schema's own @default, so
    // both leaked "travel feature" fields into a generic org's picker.
    // Gating on Tenant.vertical is what keeps kycStatus out. subBrand has
    // since become a legitimate generic field — the generic web-form
    // Sub-brand field writes Contact.subBrand on generic tenants — so
    // generic DOES see subBrand now (only kycStatus stays gated).

    test("generic tenant sees subBrand but never kycStatus", async () => {
      prisma.tenant.findUnique.mockResolvedValue({ vertical: "generic" });

      const res = await request(makeApp()).get("/api/contacts/filter-fields");

      const fieldKeys = res.body.fields.map((f) => f.field);
      expect(fieldKeys).toContain("subBrand");
      expect(fieldKeys).not.toContain("kycStatus");
    });

    test("wellness tenant never sees subBrand or kycStatus either", async () => {
      prisma.tenant.findUnique.mockResolvedValue({ vertical: "wellness" });

      const res = await request(makeApp()).get("/api/contacts/filter-fields");

      const fieldKeys = res.body.fields.map((f) => f.field);
      expect(fieldKeys).not.toContain("subBrand");
      expect(fieldKeys).not.toContain("kycStatus");
      expect(fieldKeys).not.toContain("id");
    });

    test("travel tenant DOES see subBrand/kycStatus", async () => {
      prisma.tenant.findUnique.mockResolvedValue({ vertical: "travel" });

      const res = await request(makeApp()).get("/api/contacts/filter-fields");

      const fieldKeys = res.body.fields.map((f) => f.field);
      expect(fieldKeys).toContain("subBrand");
      expect(fieldKeys).toContain("kycStatus");
      expect(fieldKeys).not.toContain("id");
    });

    test("a tenant row with no vertical falls back to generic (subBrand yes, kycStatus no)", async () => {
      prisma.tenant.findUnique.mockResolvedValue(null);

      const res = await request(makeApp()).get("/api/contacts/filter-fields");

      expect(res.status).toBe(200);
      expect(res.body.fields.map((f) => f.field)).toContain("subBrand");
      expect(res.body.fields.map((f) => f.field)).not.toContain("kycStatus");
    });
  });
});

describe("GET /api/contacts/filter-values/:field", () => {
  test("unknown field → 404 UNKNOWN_FIELD", async () => {
    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/notAField",
    );
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: "UNKNOWN_FIELD" });
  });

  test("text-kind REQUIRED field (status) → DISTINCT scan filters not-empty-string, NOT not-null", async () => {
    // Regression test for a real production bug: Contact.status is
    // `String @default(...)` — non-nullable — and Prisma's real client
    // rejects `{ not: null }` on it ("Argument `not` must not be null",
    // confirmed against a live Prisma client/DB, not just this mock) since
    // null is not a legal value for that field's type at all. The mock
    // here can't catch that class of error (it accepts any where-shape),
    // which is exactly how this bug shipped once already — the assertion
    // on the exact where-clause shape is what pins the fix.
    prisma.contact.findMany.mockResolvedValue([
      { status: "Lead" },
      { status: "Customer" },
    ]);

    const res = await request(makeApp({ tenantId: 3 })).get(
      "/api/contacts/filter-values/status",
    );

    expect(res.status).toBe(200);
    expect(prisma.contact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        // scopeWhere (empty here, unscoped) is AND-combined as AND[0] rather
        // than flat-spread — see the collision-avoidance comment in
        // contacts.js above this query.
        where: {
          tenantId: 3,
          deletedAt: null,
          AND: [{}, { status: { not: "" } }],
        },
        distinct: ["status"],
      }),
    );
    expect(res.body.values).toEqual([
      { value: "Lead", label: "Lead" },
      { value: "Customer", label: "Customer" },
    ]);
  });

  test("Generic Leads exposes canonical statuses instead of legacy stored values", async () => {
    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/status?includeCrmStatuses=true",
    );

    expect(res.status).toBe(200);
    expect(res.body.values).toEqual([
      { value: "New", label: "New" },
      { value: "Contacted", label: "Contacted" },
      { value: "Interested", label: "Interested" },
      { value: "Unqualified", label: "Unqualified" },
      { value: "Qualified", label: "Qualified" },
      { value: "Lost", label: "Lost" },
      { value: "Won", label: "Won" },
      { value: "Churned", label: "Churned" },
    ]);
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  test("Wellness Leads status filters expose the tenant's stored CRM statuses", async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: "wellness" });
    permissionModule.PERMISSION_CACHE.set("1::7", {
      permissions: new Set(["leads.read"]),
      timestamp: Date.now(),
      vertical: "wellness",
    });
    prisma.contact.findMany.mockResolvedValue([
      { status: "Customer" },
      { status: "Lead" },
    ]);

    const res = await request(makeApp({ vertical: "wellness" })).get(
      "/api/contacts/filter-values/status?includeCrmStatuses=true",
    );

    expect(res.status).toBe(200);
    expect(prisma.contact.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1, deletedAt: null },
      select: { status: true },
      distinct: ["status"],
      orderBy: { status: "asc" },
      take: 200,
    });
    expect(res.body.values).toEqual([
      { value: "Customer", label: "Customer" },
      { value: "Lead", label: "Lead" },
    ]);
  });

  test("?q searches the complete text column before the DISTINCT result limit", async () => {
    prisma.contact.findMany.mockResolvedValue([{ name: "Kanchan Gupta" }]);

    const res = await request(makeApp({ tenantId: 3 })).get(
      "/api/contacts/filter-values/name?status=Lead&q=kan",
    );

    expect(res.status).toBe(200);
    expect(prisma.contact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId: 3,
          deletedAt: null,
          AND: [{ status: "Lead" }, { name: { contains: "kan" } }],
        },
        distinct: ["name"],
        orderBy: { name: "asc" },
        take: 200,
      }),
    );
    expect(res.body.values).toEqual([
      { value: "Kanchan Gupta", label: "Kanchan Gupta" },
    ]);
  });

  test("derived First Name values come from the Contact name column", async () => {
    prisma.$queryRaw.mockResolvedValue([
      { value: "Kanchan" },
      { value: "Karan" },
    ]);

    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/firstName?status=Lead",
    );

    expect(res.status).toBe(200);
    expect(res.body.values).toEqual([
      { value: "Kanchan", label: "Kanchan" },
      { value: "Karan", label: "Karan" },
    ]);
  });

  test("web-form tracking values are read from submission metadata", async () => {
    prisma.$queryRaw.mockResolvedValue([{ value: "Google" }]);

    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/pageSource?status=Lead",
    );

    expect(res.status).toBe(200);
    expect(res.body.values).toEqual([
      { value: "Google", label: "Google" },
    ]);
  });

  test("id-kind field assignedToId → resolves User rows, not a DISTINCT scan on Contact", async () => {
    prisma.user.findMany.mockResolvedValue([
      { id: 7, name: "Jane Doe", email: "jane@x.com" },
      { id: 8, name: null, email: "noname@x.com" },
    ]);

    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/assignedToId",
    );

    expect(res.status).toBe(200);
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
    expect(res.body.values).toEqual([
      { value: "unassigned", label: "Unassigned" },
      { value: "7", label: "Jane Doe" },
      { value: "8", label: "noname@x.com" }, // falls back to email when name is null
    ]);
  });

  test("id-kind field callifiedCampaignId → resolves Callified campaigns with names, not a DISTINCT scan on Contact", async () => {
    callifiedClient.listCampaigns.mockResolvedValue([
      { id: 101, name: "Outbound Growth" },
      { id: 202, name: null, label: "Inbound Care" },
    ]);

    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/callifiedCampaignId",
    );

    expect(res.status).toBe(200);
    expect(callifiedClient.listCampaigns).toHaveBeenCalledWith(1);
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
    expect(res.body.values).toEqual([
      { value: "101", label: "Outbound Growth" },
      { value: "202", label: "Inbound Care" },
    ]);
  });

  test("text-kind field callifiedLeadStatus → DISTINCT scan normalizes and labels call statuses", async () => {
    prisma.contact.findMany.mockResolvedValue([
      { callifiedLeadStatus: "connected" },
      { callifiedLeadStatus: "qualified" },
      { callifiedLeadStatus: "hot" },
      { callifiedLeadStatus: null },
    ]);

    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/callifiedLeadStatus",
    );

    expect(res.status).toBe(200);
    expect(prisma.contact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId: 1,
          deletedAt: null,
          AND: [{}, { callifiedLeadStatus: { not: null } }],
        },
        distinct: ["callifiedLeadStatus"],
      }),
    );
    expect(res.body.values).toEqual([
      { value: "connected", label: "Connected" },
      { value: "qualified", label: "Qualified" },
    ]);
  });

  test("Generic Leads Call Status values map blank and legacy raw values to New", async () => {
    prisma.contact.findMany.mockResolvedValue([
      { callifiedLeadStatus: null },
      { callifiedLeadStatus: "new" },
      { callifiedLeadStatus: "legacy_unclassified" },
      { callifiedLeadStatus: "connected" },
    ]);

    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/callifiedLeadStatus?includeCrmStatuses=true",
    );

    expect(res.status).toBe(200);
    expect(res.body.values).toEqual(expect.arrayContaining([
      { value: "connected", label: "Connected" },
      { value: "yet_to_call", label: "New" },
    ]));
    expect(res.body.values).toHaveLength(2);
  });

  test("Lifecycle Stage values use the Generic CRM tenant configuration", async () => {
    prisma.tenantSetting.findUnique.mockResolvedValueOnce({
      value: JSON.stringify([
        { id: "new", title: "New", options: [{ id: "new", label: "New" }] },
        {
          id: "interest",
          title: "Interest",
          options: [
            { id: "interested", label: "Interested" },
            { id: "unqualified", label: "Unqualified" },
          ],
        },
      ]),
    });

    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/lifecycleStageKey?status=Lead&q=interest",
    );

    expect(res.status).toBe(200);
    expect(res.body.values).toEqual([
      { value: "interested", label: "Interested" },
    ]);
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  test("a field not in FILTERABLE_FIELDS → 404 (territoryId is not a table column, so not offered)", async () => {
    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/territoryId",
    );

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: "UNKNOWN_FIELD" });
  });

  test("custom_<id> not owned by this tenant → 404 UNKNOWN_FIELD (no cross-tenant leak)", async () => {
    prisma.leadCustomFieldDefinition.findFirst.mockResolvedValue(null);

    const res = await request(makeApp({ tenantId: 1 })).get(
      "/api/contacts/filter-values/custom_999",
    );

    expect(res.status).toBe(404);
    expect(prisma.leadCustomFieldDefinition.findFirst).toHaveBeenCalledWith({
      where: { id: 999, tenantId: 1 },
    });
  });

  test("custom_<id> dropdown field → returns the field's own `options`, not a DB value scan", async () => {
    prisma.leadCustomFieldDefinition.findFirst.mockResolvedValue({
      id: 55,
      tenantId: 1,
      fieldType: "dropdown",
      options: JSON.stringify(["Referral", "Ad", "Organic"]),
    });

    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/custom_55",
    );

    expect(res.status).toBe(200);
    expect(prisma.leadCustomFieldValue.findMany).not.toHaveBeenCalled();
    expect(res.body.values).toEqual([
      { value: "Referral", label: "Referral" },
      { value: "Ad", label: "Ad" },
      { value: "Organic", label: "Organic" },
    ]);
  });

  test("custom_<id> text field → DISTINCT scan on LeadCustomFieldValue.valueText", async () => {
    prisma.leadCustomFieldDefinition.findFirst.mockResolvedValue({
      id: 56,
      tenantId: 1,
      fieldType: "text",
      options: null,
    });
    prisma.leadCustomFieldValue.findMany.mockResolvedValue([
      { valueText: "5000" },
      { valueText: "10000" },
    ]);

    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/custom_56",
    );

    expect(res.status).toBe(200);
    expect(prisma.leadCustomFieldValue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { fieldId: 56, tenantId: 1, valueText: { not: null } },
        distinct: ["valueText"],
      }),
    );
    expect(res.body.values).toEqual([
      { value: "5000", label: "5000" },
      { value: "10000", label: "10000" },
    ]);
  });

  describe("?status=<value> scoping (Leads page passes status=Lead)", () => {
    // Uses the `email` field (not `status`) — querying /filter-values/
    // status would legitimately put a `status` key in the where-clause as
    // the DISTINCT column filter itself, colliding with the ?status scoping
    // key this block is testing.
    test("without ?status, the static-field DISTINCT scan is not scoped by status", async () => {
      prisma.contact.findMany.mockResolvedValue([{ email: "a@x.com" }]);

      await request(makeApp()).get("/api/contacts/filter-values/email");

      const call = prisma.contact.findMany.mock.calls[0][0];
      // scopeWhere is AND-combined (AND[0]) alongside the column filter
      // (AND[1]) rather than flat-spread — see the collision-avoidance
      // comment above this query in contacts.js. Unscoped → AND[0] is {}.
      expect(call.where.AND[0]).toEqual({});
    });

    test('?status=Lead scopes the static-field DISTINCT scan to status:"Lead"', async () => {
      prisma.contact.findMany.mockResolvedValue([{ email: "a@x.com" }]);

      await request(makeApp()).get(
        "/api/contacts/filter-values/email?status=Lead",
      );

      const call = prisma.contact.findMany.mock.calls[0][0];
      expect(call.where).toMatchObject({ tenantId: 1, deletedAt: null });
      expect(call.where.AND).toEqual([
        { status: "Lead" },
        { email: { not: null } },
      ]);
    });

    test("REGRESSION: ?status=Lead scoping /filter-values/status itself does not get clobbered by the column filter", async () => {
      // The exact bug found live: /filter-values/status?status=Lead returned
      // ALL statuses instead of just "Lead", because a flat spread let the
      // column filter's `status` key silently overwrite the scope's
      // `status` key (both targeted the same object property). Confirmed
      // fixed against the live dev DB — this pins the where-clause shape
      // that makes it work.
      prisma.contact.findMany.mockResolvedValue([{ status: "Lead" }]);

      await request(makeApp()).get(
        "/api/contacts/filter-values/status?status=Lead",
      );

      const call = prisma.contact.findMany.mock.calls[0][0];
      expect(call.where.AND).toEqual([
        { status: "Lead" },
        { status: { not: "" } },
      ]);
    });

    test("?status=Lead scopes the custom-field value scan through the contact relation", async () => {
      prisma.leadCustomFieldDefinition.findFirst.mockResolvedValue({
        id: 56,
        tenantId: 1,
        fieldType: "text",
        options: null,
      });
      prisma.leadCustomFieldValue.findMany.mockResolvedValue([
        { valueText: "x" },
      ]);

      await request(makeApp()).get(
        "/api/contacts/filter-values/custom_56?status=Lead",
      );

      const call = prisma.leadCustomFieldValue.findMany.mock.calls[0][0];
      expect(call.where.contact).toEqual({ status: "Lead", deletedAt: null });
    });

    test("without ?status, the custom-field value scan does not join through `contact` at all", async () => {
      prisma.leadCustomFieldDefinition.findFirst.mockResolvedValue({
        id: 56,
        tenantId: 1,
        fieldType: "text",
        options: null,
      });
      prisma.leadCustomFieldValue.findMany.mockResolvedValue([
        { valueText: "x" },
      ]);

      await request(makeApp()).get("/api/contacts/filter-values/custom_56");

      const call = prisma.leadCustomFieldValue.findMany.mock.calls[0][0];
      expect(call.where).not.toHaveProperty("contact");
    });

    test("owner (assignedToId) values are NOT status-scoped — the User list is org-wide regardless of view", async () => {
      prisma.user.findMany.mockResolvedValue([
        { id: 7, name: "Jane Doe", email: "jane@x.com" },
      ]);

      await request(makeApp()).get(
        "/api/contacts/filter-values/assignedToId?status=Lead",
      );

      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tenantId: 1 } }),
      );
    });
  });

  describe('"date" kind — values are day-labels (YYYY-MM-DD), time-of-day dropped', () => {
    test("createdAt DISTINCT scan is deduped + normalized to calendar-day strings", async () => {
      prisma.contact.findMany.mockResolvedValue([
        { createdAt: new Date("2026-01-15T08:30:00Z") },
        { createdAt: new Date("2026-01-15T21:00:00Z") }, // same day, different time — dedupes to one value
        { createdAt: new Date("2026-02-01T00:00:00Z") },
      ]);

      const res = await request(makeApp()).get(
        "/api/contacts/filter-values/createdAt",
      );

      expect(res.status).toBe(200);
      expect(res.body.values).toEqual([
        { value: "2026-01-15", label: "2026-01-15" },
        { value: "2026-02-01", label: "2026-02-01" },
      ]);
    });

    test("required date field (createdAt) DISTINCT scan has no not-null/not-empty predicate — every row already has a value", async () => {
      prisma.contact.findMany.mockResolvedValue([]);

      await request(makeApp()).get("/api/contacts/filter-values/createdAt");

      const call = prisma.contact.findMany.mock.calls[0][0];
      expect(call.where.AND).toEqual([{}, {}]);
    });
  });

  describe('"range" kind — aiScore offers fixed buckets, never a DISTINCT scan of individual scores', () => {
    test("returns the four Lead Score buckets and never queries Contact", async () => {
      // Regression: a DISTINCT scan listed every individual score present
      // (5, 36, 49, 64, 66, 68, 72…) — an unusable checkbox list that grows
      // with the data. Buckets mirror Contacts.jsx's SCORE_BUCKETS.
      const res = await request(makeApp()).get(
        "/api/contacts/filter-values/aiScore",
      );

      expect(res.status).toBe(200);
      expect(res.body.values).toEqual([
        { value: "0-25", label: "0 - 25" },
        { value: "26-50", label: "26 - 50" },
        { value: "51-75", label: "51 - 75" },
        { value: "76-100", label: "76 - 100" },
      ]);
      expect(prisma.contact.findMany).not.toHaveBeenCalled();
    });
  });
});

describe("GET /api/contacts?filters=<JSON> — generic where-clause builder", () => {
  test("absent ?filters → no where.AND key added", async () => {
    const res = await request(makeApp()).get("/api/contacts");
    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toBeUndefined();
  });

  test("invalid JSON → 400 INVALID_FILTERS; findMany not called", async () => {
    const res = await request(makeApp()).get("/api/contacts?filters=not-json");
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_FILTERS" });
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  test("non-array JSON → 400 INVALID_FILTERS", async () => {
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify({ field: "status" }))}`,
    );
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: "INVALID_FILTERS" });
  });

  test('text field "contains" → OR of `contains` matches inside where.AND', async () => {
    const filters = [
      { field: "source", operator: "contains", values: ["Referral", "Web"] },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([
      {
        OR: [
          { source: { contains: "Referral" } },
          { source: { contains: "Web" } },
        ],
      },
    ]);
  });

  test("Generic status filters match canonical and legacy aliases during backfill", async () => {
    const filters = [{ field: "status", operator: "contains", values: ["New", "Won"] }];
    const res = await request(makeApp()).get(
      `/api/contacts?includeCrmStatuses=true&filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    expect(prisma.contact.findMany.mock.calls[0][0].where.AND).toEqual([
      { status: { in: ["New", "Lead", "Won", "Customer"] } },
    ]);
  });

  test("generic Leads supports an exact name-prefix query", async () => {
    const res = await request(makeApp()).get("/api/contacts?status=Lead&nameStartsWith=D");
    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where).toEqual(expect.objectContaining({ status: "Lead", name: { startsWith: "D" } }));
  });

  test("generic Leads supports a medium drill-down query", async () => {
    const res = await request(makeApp()).get("/api/contacts?status=Lead&medium=Google%20Ads");
    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where).toEqual(expect.objectContaining({ status: "Lead", medium: { contains: "Google Ads" } }));
  });

  test.each(ADDED_TRACKING_FIELDS)('new tracking field %s supports lookup and filtering with tenant/owner scoping', async (field) => {
    const app = makeApp({ tenantId: 14, userId: 7, role: 'USER' });
    const catalog = await request(app).get('/api/contacts/filter-fields?status=Lead');
    expect(catalog.status).toBe(200);
    expect(catalog.body.fields).toContainEqual(expect.objectContaining({ field, kind: 'text' }));

    prisma.$queryRaw.mockResolvedValueOnce([{ value: 'campaign-match' }]);
    const lookup = await request(app).get(`/api/contacts/filter-values/${field}?status=Lead`);
    expect(lookup.status).toBe(200);
    expect(lookup.body.values).toContainEqual({ value: 'campaign-match', label: 'campaign-match' });
    const lookupQuery = prisma.$queryRaw.mock.calls[0][0];
    expect(lookupQuery.values).toEqual(expect.arrayContaining([14, 'Lead', 7, `$._meta.tracking.${field}`]));
    expect(lookupQuery.sql).toContain('s.tenantId = c.tenantId');

    prisma.$queryRaw.mockResolvedValueOnce([{ id: 9001 }]);
    const filters = [{ field, operator: 'contains', values: ['campaign-match'] }];
    const response = await request(app).get(`/api/contacts?status=Lead&filters=${encodeURIComponent(JSON.stringify(filters))}`);
    expect(response.status).toBe(200);
    const where = prisma.contact.findMany.mock.calls.at(-1)[0].where;
    expect(where).toMatchObject({ tenantId: 14, assignedToId: 7, status: 'Lead' });
    expect(where.AND).toContainEqual({ id: { in: [9001] } });
    const filterQuery = prisma.$queryRaw.mock.calls[1][0];
    expect(filterQuery.values).toEqual(expect.arrayContaining([14, 'Lead', 7, `$._meta.tracking.${field}`, '%campaign-match%']));
  });

  test('new tracking fields stay unavailable for non-Generic tenants', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'travel' });
    const response = await request(makeApp()).get('/api/contacts/filter-values/campaign_id?status=Lead');
    expect(response.status).toBe(404);
    expect(response.body.code).toBe('UNKNOWN_FIELD');
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  test('a new tracking filter with no matches does not silently return all leads', async () => {
    prisma.$queryRaw.mockResolvedValue([]);
    const filters = [{ field: 'campaign_id', operator: 'contains', values: ['missing-campaign'] }];
    const response = await request(makeApp()).get(`/api/contacts?status=Lead&filters=${encodeURIComponent(JSON.stringify(filters))}`);
    expect(response.status).toBe(200);
    expect(prisma.contact.findMany.mock.calls[0][0].where.AND).toContainEqual({ id: { in: [] } });
  });

  test("web-form tracking filters are tenant-safe relation clauses", async () => {
    prisma.$queryRaw.mockResolvedValue([{ id: 9001 }]);
    const filters = [
      { field: "pageSource", operator: "contains", values: ["Google"] },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([{ id: { in: [9001] } }]);
    const query = prisma.$queryRaw.mock.calls[0][0];
    expect(query.sql).toContain('JSON_EXTRACT');
    expect(query.sql).toContain('s.tenantId = c.tenantId');
    expect(query.values).toContain('$._meta.tracking.pageSource');
    expect(query.values).toContain(1);
  });

  test('text field "not_contains" → AND of negated `contains` matches', async () => {
    const filters = [
      { field: "source", operator: "not_contains", values: ["Referral"] },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([
      { AND: [{ source: { not: { contains: "Referral" } } }] },
    ]);
  });

  test('"is_empty" on a text field → OR[null, ""]; values array ignored', async () => {
    const filters = [{ field: "email", operator: "is_empty", values: [] }];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([{ OR: [{ email: null }, { email: "" }] }]);
  });

  test('"is_not_empty" on a text field → AND[not null, not ""]', async () => {
    const filters = [{ field: "email", operator: "is_not_empty", values: [] }];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([
      { AND: [{ email: { not: null } }, { email: { not: "" } }] },
    ]);
  });

  test('"is_empty" on the REQUIRED text field (status) → equality "" only, no `null` reference at all', async () => {
    // Regression test: Contact.status is non-nullable — a where-clause
    // that mentions `{ status: null }` (even inside an OR) is what a real
    // Prisma client rejects for this column. Pins that the required-field
    // branch never produces a null literal for `status`.
    const filters = [{ field: "status", operator: "is_empty", values: [] }];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([{ status: "" }]);
  });

  test('"is_not_empty" on the REQUIRED text field (status) → not-empty-string only, no `not: null`', async () => {
    // Regression test for the exact bug that shipped: this used to be
    // `{ AND: [{ status: { not: null } }, ...] }`, which a real (unmocked)
    // Prisma client throws on for a non-nullable column ("Argument `not`
    // must not be null") — confirmed against the live dev DB. This mock
    // alone can't catch that error class, which is why the wrong shape
    // shipped once already; the exact-shape assertion is what pins it.
    const filters = [{ field: "status", operator: "is_not_empty", values: [] }];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([{ status: { not: "" } }]);
  });

  test('id-kind field (assignedToId) "contains" → { in: [...] } on the raw ids, non-numeric values dropped', async () => {
    const filters = [
      {
        field: "assignedToId",
        operator: "contains",
        values: ["7", "8", "not-a-number"],
      },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([{ assignedToId: { in: [7, 8] } }]);
  });

  test('assignedToId contains supports the Unassigned option', async () => {
    const filters = [
      { field: "assignedToId", operator: "contains", values: ["unassigned"] },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([{ assignedToId: null }]);
  });

  test('assignedToId contains supports assigned and unassigned values together', async () => {
    const filters = [
      {
        field: "assignedToId",
        operator: "contains",
        values: ["7", "unassigned"],
      },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([
      { OR: [{ assignedToId: { in: [7] } }, { assignedToId: null }] },
    ]);
  });

  test('assignedToId is none of Unassigned excludes unassigned leads', async () => {
    const filters = [
      { field: "assignedToId", operator: "not_contains", values: ["unassigned"] },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([{ assignedToId: { not: null } }]);
  });

  test("Lifecycle Stage selections filter by exact configured stage keys", async () => {
    const filters = [{
      field: "lifecycleStageKey",
      operator: "contains",
      values: ["interested", "qualified"],
    }];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([
      { lifecycleStageKey: { in: ["interested", "qualified"] } },
    ]);
  });

  test('id-kind field "is_empty" → equality null (no OR[""], integers have no empty string)', async () => {
    const filters = [
      { field: "assignedToId", operator: "is_empty", values: [] },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([{ assignedToId: null }]);
  });

  test("unknown field is skipped silently (stale client cache, not an error)", async () => {
    const filters = [
      { field: "notAField", operator: "contains", values: ["x"] },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toBeUndefined();
  });

  test("unknown operator is skipped silently", async () => {
    const filters = [
      { field: "status", operator: "greater_than", values: ["x"] },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toBeUndefined();
  });

  test("custom_<id> field owned by this tenant → relational `some` clause on leadCustomFieldValues", async () => {
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([{ id: 55 }]);
    const filters = [
      { field: "custom_55", operator: "contains", values: ["Referral"] },
    ];
    const res = await request(makeApp({ tenantId: 1 })).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    expect(prisma.leadCustomFieldDefinition.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1 },
      // fieldType comes back too — it decides which typed column on
      // LeadCustomFieldValue the clause probes (valueDate vs valueText).
      select: { id: true, fieldType: true },
    });
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([
      {
        leadCustomFieldValues: {
          some: { fieldId: 55, OR: [{ valueText: { contains: "Referral" } }] },
        },
      },
    ]);
  });

  test("custom_<id> field NOT belonging to this tenant → silently dropped (no cross-tenant filter leak)", async () => {
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([{ id: 55 }]); // tenant only owns 55
    const filters = [
      { field: "custom_999", operator: "contains", values: ["x"] },
    ]; // probing a foreign id
    const res = await request(makeApp({ tenantId: 1 })).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toBeUndefined();
  });

  test('custom_<id> "is_empty" → OR[no value row at all, OR row exists with empty valueText]', async () => {
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([{ id: 55 }]);
    const filters = [{ field: "custom_55", operator: "is_empty", values: [] }];
    const res = await request(makeApp({ tenantId: 1 })).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toEqual([
      {
        OR: [
          { leadCustomFieldValues: { none: { fieldId: 55 } } },
          {
            leadCustomFieldValues: {
              some: {
                fieldId: 55,
                OR: [{ valueText: null }, { valueText: "" }],
              },
            },
          },
        ],
      },
    ]);
  });

  test("combined with existing ?status= param — both compose in the same where", async () => {
    const filters = [
      { field: "source", operator: "contains", values: ["Referral"] },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?status=Lead&filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.status).toBe("Lead");
    expect(call.where.AND).toEqual([
      { OR: [{ source: { contains: "Referral" } }] },
    ]);
  });

  test("tenant scope preserved alongside filters", async () => {
    const filters = [{ field: "status", operator: "is_not_empty", values: [] }];
    const res = await request(makeApp({ tenantId: 42 })).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.tenantId).toBe(42);
  });

  describe('"range" kind (aiScore) — bucket keys resolve to gte/lte ranges', () => {
    test('"contains" → OR of {gte,lte} per picked bucket; unknown bucket keys dropped', async () => {
      const filters = [
        {
          field: "aiScore",
          operator: "contains",
          values: ["26-50", "76-100", "not-a-bucket"],
        },
      ];
      const res = await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      expect(res.status).toBe(200);
      const call = prisma.contact.findMany.mock.calls[0][0];
      expect(call.where.AND).toEqual([
        {
          OR: [
            { aiScore: { gte: 26, lte: 50 } },
            { aiScore: { gte: 76, lte: 100 } },
          ],
        },
      ]);
    });

    test('"not_contains" → AND of NOT{gte,lte}', async () => {
      const filters = [
        { field: "aiScore", operator: "not_contains", values: ["0-25"] },
      ];
      await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      const call = prisma.contact.findMany.mock.calls[0][0];
      expect(call.where.AND).toEqual([
        { AND: [{ NOT: { aiScore: { gte: 0, lte: 25 } } }] },
      ]);
    });

    test("only unknown bucket keys → clause dropped entirely (no bogus range)", async () => {
      const filters = [
        { field: "aiScore", operator: "contains", values: ["999-1000"] },
      ];
      await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      const call = prisma.contact.findMany.mock.calls[0][0];
      expect(call.where.AND).toBeUndefined();
    });

    test('"is_empty" on required number field (aiScore) → matches nothing (every row already has a value)', async () => {
      const filters = [{ field: "aiScore", operator: "is_empty", values: [] }];
      await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      const call = prisma.contact.findMany.mock.calls[0][0];
      expect(call.where.AND).toEqual([{ id: { in: [] } }]);
    });

    test('"is_not_empty" on required number field (aiScore) → matches everything (no-op predicate)', async () => {
      const filters = [
        { field: "aiScore", operator: "is_not_empty", values: [] },
      ];
      await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      const call = prisma.contact.findMany.mock.calls[0][0];
      expect(call.where.AND).toEqual([{}]);
    });
  });

  describe('"date" kind (createdAt) — exact calendar-day match via [start,end) ranges', () => {
    test('"contains" with one date → OR[{gte,lt}] spanning that UTC day', async () => {
      const filters = [
        { field: "createdAt", operator: "contains", values: ["2026-01-15"] },
      ];
      const res = await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      expect(res.status).toBe(200);
      const call = prisma.contact.findMany.mock.calls[0][0];
      expect(call.where.AND).toHaveLength(1);
      const clause = call.where.AND[0];
      expect(clause.OR).toHaveLength(1);
      expect(clause.OR[0].createdAt.gte.toISOString()).toBe(
        "2026-01-15T00:00:00.000Z",
      );
      expect(clause.OR[0].createdAt.lt.toISOString()).toBe(
        "2026-01-16T00:00:00.000Z",
      );
    });

    test('"not_contains" → AND[NOT{range}], unparseable date values are dropped', async () => {
      const filters = [
        {
          field: "createdAt",
          operator: "not_contains",
          values: ["2026-01-15", "not-a-date"],
        },
      ];
      await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      const call = prisma.contact.findMany.mock.calls[0][0];
      const clause = call.where.AND[0];
      expect(clause.AND).toHaveLength(1); // "not-a-date" dropped, not a second AND entry
      expect(clause.AND[0].NOT.createdAt.gte.toISOString()).toBe(
        "2026-01-15T00:00:00.000Z",
      );
    });

    test('"is_empty" on required date field (createdAt) → matches nothing', async () => {
      const filters = [
        { field: "createdAt", operator: "is_empty", values: [] },
      ];
      await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      const call = prisma.contact.findMany.mock.calls[0][0];
      expect(call.where.AND).toEqual([{ id: { in: [] } }]);
    });
  });

  describe('"between" operator — the calendar range a date field is picked with', () => {
    const andOf = () => prisma.contact.findMany.mock.calls[0][0].where.AND;

    test("[from, to] → one inclusive-of-both-days range", async () => {
      const filters = [
        {
          field: "createdAt",
          operator: "between",
          values: ["2026-08-01", "2026-08-31"],
        },
      ];
      const res = await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      expect(res.status).toBe(200);
      const r = andOf()[0].createdAt;
      expect(r.gte.toISOString()).toBe("2026-08-01T00:00:00.000Z");
      // End day is exclusive-of-the-NEXT-day, so a timestamp at any hour on
      // Aug 31 still matches. `lte` against Aug 31 midnight would drop them.
      expect(r.lt.toISOString()).toBe("2026-09-01T00:00:00.000Z");
    });

    test("same date on both ends → that single day", async () => {
      const filters = [
        {
          field: "createdAt",
          operator: "between",
          values: ["2026-08-03", "2026-08-03"],
        },
      ];
      await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      const r = andOf()[0].createdAt;
      expect(r.gte.toISOString()).toBe("2026-08-03T00:00:00.000Z");
      expect(r.lt.toISOString()).toBe("2026-08-04T00:00:00.000Z");
    });

    test('open-ended [from, ""] → only a lower bound; the blank end is not shifted into `from`', async () => {
      const filters = [
        { field: "createdAt", operator: "between", values: ["2026-05-01", ""] },
      ];
      await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      const r = andOf()[0].createdAt;
      expect(r.gte.toISOString()).toBe("2026-05-01T00:00:00.000Z");
      expect(r.lt).toBeUndefined();
    });

    test('open-ended ["", to] → only an upper bound', async () => {
      const filters = [
        { field: "createdAt", operator: "between", values: ["", "2026-05-01"] },
      ];
      await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      const r = andOf()[0].createdAt;
      expect(r.gte).toBeUndefined();
      expect(r.lt.toISOString()).toBe("2026-05-02T00:00:00.000Z");
    });

    test("both ends blank / unparseable → clause dropped, not an empty range", async () => {
      const filters = [
        { field: "createdAt", operator: "between", values: ["", "not-a-date"] },
      ];
      const res = await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      expect(res.status).toBe(200);
      expect(
        prisma.contact.findMany.mock.calls[0][0].where.AND,
      ).toBeUndefined();
    });

    test('"between" on a non-date field is ignored', async () => {
      const filters = [
        {
          field: "source",
          operator: "between",
          values: ["2026-01-01", "2026-12-31"],
        },
      ];
      await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      expect(
        prisma.contact.findMany.mock.calls[0][0].where.AND,
      ).toBeUndefined();
    });
  });

  describe("custom DATE fields query valueDate, not valueText", () => {
    // Regression: every custom field was handed to the clause builder as
    // "text", so a Date-picker field probed valueText — always NULL for a
    // date field, since its values live in valueDate. `between` then built
    // no clause at all and the request came back completely UNFILTERED,
    // which reads as "the filter did nothing" rather than as an error.
    beforeEach(() => {
      prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
        { id: 7, fieldType: "date" },
        { id: 9, fieldType: "dropdown" },
      ]);
    });

    test("between on a custom date field → valueDate range on the relation", async () => {
      const filters = [
        {
          field: "custom_7",
          operator: "between",
          values: ["2026-08-01", "2026-08-31"],
        },
      ];
      const res = await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      expect(res.status).toBe(200);
      const some =
        prisma.contact.findMany.mock.calls[0][0].where.AND[0]
          .leadCustomFieldValues.some;
      expect(some.fieldId).toBe(7);
      expect(some.valueDate.gte.toISOString()).toBe("2026-08-01T00:00:00.000Z");
      expect(some.valueDate.lt.toISOString()).toBe("2026-09-01T00:00:00.000Z");
      expect(some.valueText).toBeUndefined();
    });

    test("is_not_empty on a custom date field checks valueDate", async () => {
      const filters = [
        { field: "custom_7", operator: "is_not_empty", values: [] },
      ];
      await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      const some =
        prisma.contact.findMany.mock.calls[0][0].where.AND[0]
          .leadCustomFieldValues.some;
      expect(some).toEqual({ fieldId: 7, valueDate: { not: null } });
    });

    test("a non-date custom field still matches on valueText", async () => {
      const filters = [
        { field: "custom_9", operator: "contains", values: ["Google"] },
      ];
      await request(makeApp()).get(
        `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
      );

      const some =
        prisma.contact.findMany.mock.calls[0][0].where.AND[0]
          .leadCustomFieldValues.some;
      expect(some.fieldId).toBe(9);
      expect(some.OR).toEqual([{ valueText: { contains: "Google" } }]);
    });
  });
});

describe("webForm relation filter (generic Leads only)", () => {
  beforeEach(() => {
    prisma.webFormSubmission.findMany.mockReset().mockResolvedValue([]);
  });

  test("filter-fields lists Web Form right after Source for generic tenants", async () => {
    const res = await request(makeApp()).get("/api/contacts/filter-fields");

    expect(res.status).toBe(200);
    const fields = res.body.fields;
    expect(fields.find((f) => f.field === "webForm")).toMatchObject({
      label: "Web Form",
      kind: "text",
    });
    const keys = fields.map((f) => f.field);
    expect(keys.indexOf("webForm")).toBe(keys.indexOf("source") + 1);
  });

  test("filter-fields hides Web Form for wellness/travel tenants", async () => {
    for (const vertical of ["wellness", "travel"]) {
      prisma.tenant.findUnique.mockResolvedValue({ vertical });

      const res = await request(makeApp()).get("/api/contacts/filter-fields");

      expect(res.status).toBe(200);
      expect(res.body.fields.map((f) => f.field)).not.toContain("webForm");
    }
  });

  test('?filters= webForm "contains" → some-submission name-in clause', async () => {
    const filters = [
      { field: "webForm", operator: "contains", values: ["Contact Us"] },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND[0].OR).toEqual(expect.arrayContaining([
      {
        webFormSubmissions: {
          some: { webForm: { name: { in: ["Contact Us"] } } },
        },
      },
      { genericImportDataJson: { contains: '"webForm":"Contact Us"' } },
      { genericImportDataJson: { contains: '"formName":"Contact Us"' } },
    ]));
  });

  test('?filters= webForm "contains" also matches imported Generic CRM form values', async () => {
    const filters = [
      { field: "webForm", operator: "contains", values: ["Imported Form"] },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const clause = prisma.contact.findMany.mock.calls[0][0].where.AND[0];
    expect(clause.OR).toEqual(expect.arrayContaining([
      { webFormSubmissions: { some: { webForm: { name: { in: ["Imported Form"] } } } } },
      { genericImportDataJson: { contains: '"webForm":"Imported Form"' } },
      { genericImportDataJson: { contains: '"formName":"Imported Form"' } },
    ]));
  });

  test('?filters= webForm "not_contains" → NOT-some clause (never-submitted included)', async () => {
    const filters = [
      { field: "webForm", operator: "not_contains", values: ["Contact Us"] },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND[0].NOT.OR).toEqual(expect.arrayContaining([
      {
        webFormSubmissions: {
          some: { webForm: { name: { in: ["Contact Us"] } } },
        },
      },
      { genericImportDataJson: { contains: '"webForm":"Contact Us"' } },
      { genericImportDataJson: { contains: '"formName":"Contact Us"' } },
    ]));
  });

  test("?filters= webForm is_empty/is_not_empty map to none/some on submissions", async () => {
    await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(
        JSON.stringify([{ field: "webForm", operator: "is_empty", values: [] }]),
      )}`,
    );
    expect(prisma.contact.findMany.mock.calls[0][0].where.AND[0].AND).toEqual([
      { webFormSubmissions: { none: {} } },
      expect.objectContaining({ NOT: expect.objectContaining({ OR: expect.any(Array) }) }),
    ]);

    await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(
        JSON.stringify([{ field: "webForm", operator: "is_not_empty", values: [] }]),
      )}`,
    );
    expect(prisma.contact.findMany.mock.calls[1][0].where.AND[0].OR).toEqual(expect.arrayContaining([
      { webFormSubmissions: { some: {} } },
    ]));
  });

  test("?filters= webForm clause is skipped for non-generic tenants", async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: "wellness" });
    const filters = [
      { field: "webForm", operator: "contains", values: ["Contact Us"] },
    ];
    const res = await request(makeApp()).get(
      `/api/contacts?filters=${encodeURIComponent(JSON.stringify(filters))}`,
    );

    expect(res.status).toBe(200);
    const call = prisma.contact.findMany.mock.calls[0][0];
    expect(call.where.AND).toBeUndefined();
  });

  test("filter-values/webForm returns every form with visible lead counts", async () => {
    prisma.webForm.findMany.mockResolvedValue([
      { id: 2, name: "Contact Us" },
      { id: 1, name: "Demo Request" },
      { id: 3, name: "Unused Form" },
    ]);
    prisma.webFormSubmission.groupBy.mockResolvedValue([
      { webFormId: 2, contactId: 11 },
      { webFormId: 2, contactId: 12 },
      { webFormId: 2, contactId: 11 },
      { webFormId: 1, contactId: 13 },
    ]);

    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/webForm?status=Lead",
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      values: [
        { value: "Contact Us", label: "Contact Us", count: 2 },
        { value: "Demo Request", label: "Demo Request", count: 1 },
        { value: "Unused Form", label: "Unused Form", count: 0 },
      ],
    });
    expect(prisma.webForm.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1, scope: "generic" },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    });
    // Status scoping and the caller's assignment scope flow through the
    // contact relation, while deleted contacts are excluded from the count.
    const args = prisma.webFormSubmission.groupBy.mock.calls[0][0];
    expect(args.where).toMatchObject({
      tenantId: 1,
      scope: "generic",
      webFormId: { in: [2, 1, 3] },
      contact: { is: { tenantId: 1, status: "Lead", deletedAt: null } },
    });
  });

  test("filter-values/webForm includes imported Generic CRM form values and counts", async () => {
    prisma.webForm.findMany.mockResolvedValue([
      { id: 1, name: "Existing Form" },
    ]);
    prisma.webFormSubmission.groupBy.mockResolvedValue([
      { webFormId: 1, contactId: 11 },
    ]);
    prisma.contact.findMany.mockResolvedValue([
      { id: 11, genericImportDataJson: JSON.stringify({ webForm: "Existing Form" }) },
      { id: 12, genericImportDataJson: JSON.stringify({ formName: "Imported Form" }) },
    ]);

    const res = await request(makeApp()).get(
      "/api/contacts/filter-values/webForm?status=Lead",
    );

    expect(res.status).toBe(200);
    expect(res.body.values).toEqual([
      { value: "Existing Form", label: "Existing Form", count: 1 },
      { value: "Imported Form", label: "Imported Form", count: 1 },
    ]);
    expect(prisma.contact.findMany).toHaveBeenCalledWith({
      where: {
        tenantId: 1,
        deletedAt: null,
        status: "Lead",
      },
      select: { id: true, genericImportDataJson: true },
    });
  });

  test("filter-values/webForm 404s for non-generic tenants", async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: "travel" });

    const res = await request(makeApp()).get("/api/contacts/filter-values/webForm");

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: "UNKNOWN_FIELD" });
  });
});
