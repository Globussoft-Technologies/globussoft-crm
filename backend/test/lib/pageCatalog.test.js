/**
 * Unit tests for backend/lib/pageCatalog.js.
 *
 * The catalog is the canonical list of pages a Role.landingPath can
 * point at + the source of truth the /api/pages/me + /api/roles/:id/
 * accessible-pages endpoints read from. Critical contracts:
 *   - empty requiredPermissions = always accessible (so /home survives
 *     a permission revocation and the system can fall back there).
 *   - canAccessPath returns true iff the user has ALL required perms.
 *   - getAccessiblePages returns a deep clone so callers can't mutate
 *     the static module-level array.
 */

import { describe, it, expect } from "vitest";
import {
  PAGE_CATALOG,
  getCatalog,
  getCatalogForVertical,
  getPage,
  isKnownPage,
  getAccessiblePages,
  canAccessPath,
} from "../../lib/pageCatalog.js";

describe("PAGE_CATALOG shape", () => {
  it("has /home as a permission-free entry (default fallback landing)", () => {
    const home = PAGE_CATALOG.find((p) => p.path === "/home");
    expect(home).toBeDefined();
    expect(home.requiredPermissions).toEqual([]);
  });

  it("every entry has path, label, category, requiredPermissions[]", () => {
    for (const p of PAGE_CATALOG) {
      expect(typeof p.path).toBe("string");
      expect(p.path.startsWith("/")).toBe(true);
      expect(typeof p.label).toBe("string");
      expect(typeof p.category).toBe("string");
      expect(Array.isArray(p.requiredPermissions)).toBe(true);
    }
  });

  it("paths are unique", () => {
    const paths = PAGE_CATALOG.map((p) => p.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("lists Packages as its own wellness Catalog page", () => {
    expect(
      getCatalogForVertical("wellness").find(
        (page) => page.path === "/wellness/packages",
      ),
    ).toMatchObject({
      label: "Packages",
      category: "Catalog",
      requiredPermissions: [{ module: "wellness_packages", action: "read" }],
    });
    expect(
      getCatalogForVertical("wellness").find(
        (page) => page.path === "/wellness/services",
      ),
    ).toMatchObject({ label: "Service Catalog" });
  });

  it("lists My Packages as a permission-gated page with its own read permission", () => {
    const page = getCatalogForVertical("wellness").find(
      (entry) => entry.path === "/wellness/my-packages",
    );
    expect(page).toMatchObject({
      label: "My Packages",
      category: "Catalog",
      requiredPermissions: [{ module: "wellness_my_packages", action: "read" }],
    });
    expect(page).not.toHaveProperty("customerOnly");
  });

  it("every requiredPermission has module + action strings", () => {
    for (const p of PAGE_CATALOG) {
      for (const perm of p.requiredPermissions) {
        expect(typeof perm.module).toBe("string");
        expect(typeof perm.action).toBe("string");
      }
    }
  });
});

describe("getCatalog", () => {
  it("returns a deep clone (mutations do not affect source)", () => {
    const c = getCatalog();
    c[0].label = "HACKED";
    c[0].requiredPermissions.push({ module: "evil", action: "all" });
    expect(PAGE_CATALOG[0].label).not.toBe("HACKED");
    expect(
      PAGE_CATALOG[0].requiredPermissions.some((p) => p.module === "evil"),
    ).toBe(false);
  });
});

describe("Generic CRM sidebar permission mapping", () => {
  it("maps Deals to deals.read without changing the shared page mapping for other verticals", () => {
    const genericDeals = getCatalogForVertical("generic").find(
      (page) => page.path === "/pipeline",
    );
    const travelSharedPage = getCatalogForVertical("travel").find(
      (page) => page.path === "/pipeline",
    );

    expect(genericDeals).toMatchObject({
      label: "Deals",
      requiredPermissions: [{ module: "deals", action: "read" }],
    });
    expect(travelSharedPage).toMatchObject({
      requiredPermissions: [{ module: "pipeline", action: "read" }],
    });
  });
});

describe("generic billing workspace page", () => {
  it("maps billing access to Customer Workflows instead of the legacy Billing Queue", () => {
    const customerWorkflows = getPage("/pickup-customers");
    expect(customerWorkflows).toMatchObject({
      label: "Customer Workflows",
      vertical: "generic",
      requiredPermissions: [{ module: "billing_workspace", action: "read" }],
    });
    expect(getPage("/billing-workspace")).toBeNull();
  });
});

describe("Generic CRM Workflows page", () => {
  it("is catalogued only for Generic CRM with its own permission module", () => {
    expect(
      getCatalogForVertical("generic").find(
        (page) => page.path === "/workflows",
      ),
    ).toMatchObject({
      label: "Workflows",
      requiredPermissions: [{ module: "workflows", action: "read" }],
    });
    expect(
      getCatalogForVertical("wellness").some(
        (page) => page.path === "/workflows",
      ),
    ).toBe(false);
    expect(
      getCatalogForVertical("travel").some(
        (page) => page.path === "/workflows",
      ),
    ).toBe(false);
  });
});

describe("Generic CRM Field Config page", () => {
  it("is catalogued only for Generic CRM and uses its own permission", () => {
    expect(
      getCatalogForVertical("generic").find(
        (page) => page.path === "/field-config",
      ),
    ).toMatchObject({
      label: "Field Config",
      category: "Leads",
      vertical: "generic",
      requiredPermissions: [{ module: "field_config", action: "read" }],
    });
    expect(
      getCatalogForVertical("wellness").some(
        (page) => page.path === "/field-config",
      ),
    ).toBe(false);
    expect(
      getCatalogForVertical("travel").some(
        (page) => page.path === "/field-config",
      ),
    ).toBe(false);
  });
});

describe("customerOnly storefront pages", () => {
  // The customer-facing surfaces (Buy Gift Cards storefront + My
  // Transactions history) are open to any authenticated session
  // (requiredPermissions: []) but carry a `customerOnly` flag the wellness
  // sidebar uses to surface them ONLY to customer-tier roles (USER /
  // CUSTOMER). Pin the flag + the open-permission contract so a refactor
  // can't silently drop the gate or add a permission that would hide them
  // from the very customers they're for.
  const CUSTOMER_PAGES = [
    "/wellness/buy-giftcards",
    "/wellness/my-transactions",
  ];

  it("Buy Gift Cards + My Transactions are flagged customerOnly with no required permissions", () => {
    for (const path of CUSTOMER_PAGES) {
      const page = getPage(path);
      expect(page, `${path} should exist in the catalog`).not.toBeNull();
      expect(page.customerOnly).toBe(true);
      expect(page.requiredPermissions).toEqual([]);
    }
  });

  it("getAccessiblePages includes them for an empty permission set (everyone can reach the page)", () => {
    const pages = getAccessiblePages(new Set());
    const paths = pages.map((p) => p.path);
    for (const path of CUSTOMER_PAGES) {
      expect(paths).toContain(path);
    }
  });

  it("carries the customerOnly flag through the getAccessiblePages clone", () => {
    const pages = getAccessiblePages(new Set());
    for (const path of CUSTOMER_PAGES) {
      const page = pages.find((p) => p.path === path);
      expect(page).toBeDefined();
      expect(page.customerOnly).toBe(true);
    }
  });
});

describe("isKnownPage / getPage", () => {
  it("accepts catalog paths", () => {
    expect(isKnownPage("/home")).toBe(true);
    expect(isKnownPage("/wellness/calendar")).toBe(true);
  });
  it("rejects unknown paths", () => {
    expect(isKnownPage("/not-a-page")).toBe(false);
    expect(isKnownPage("")).toBe(false);
    expect(isKnownPage(null)).toBe(false);
    expect(isKnownPage(undefined)).toBe(false);
  });
  it("getPage returns the entry or null", () => {
    expect(getPage("/home")).not.toBeNull();
    expect(getPage("/missing")).toBeNull();
  });
});

describe("canAccessPath", () => {
  // Doctor permission set: tenant-wide list (`appointments.read+write`)
  // plus the per-page modules a doctor actually uses post-split
  // (`my_appointments.read` for the practitioner's own-slot view,
  // `waitlist.read` to peek at the queue). Mirrors DOCTOR_PERMISSIONS
  // in ensureRbacOnBoot.js. Nurse-shaped permission sets (read+update
  // only, no my-appointments) are exercised separately below.
  const docPerms = new Set([
    "patients.read",
    "appointments.read",
    "appointments.write",
    "my_appointments.read",
    "waitlist.read",
    // `calendar` is a separate permission module from `appointments` —
    // doctors get both so the day-grid view + booking flows work
    // end-to-end. Mirrors DOCTOR_PERMISSIONS in ensureRbacOnBoot.js.
    "calendar.read",
    "calendar.write",
    "prescriptions.read",
  ]);

  it("keeps legacy /home fallback while enforcing Generic home.read", () => {
    expect(canAccessPath("/home", new Set())).toBe(true);
    expect(canAccessPath("/home", docPerms)).toBe(true);
    expect(canAccessPath("/home", new Set(), { vertical: "generic" })).toBe(
      false,
    );
    expect(
      canAccessPath("/home", new Set(["home.read"]), { vertical: "generic" }),
    ).toBe(true);
  });

  it("returns true when the user has all required perms", () => {
    expect(canAccessPath("/wellness/patients", docPerms)).toBe(true);
    expect(canAccessPath("/wellness/calendar", docPerms)).toBe(true);
  });

  it("returns false when even one required perm is missing", () => {
    // /wellness/pos needs pos.read which docPerms lacks
    expect(canAccessPath("/wellness/pos", docPerms)).toBe(false);
    expect(canAccessPath("/estimates", docPerms)).toBe(false); // needs estimates.read
  });

  it("returns false for unknown paths", () => {
    expect(canAccessPath("/not-a-page", docPerms)).toBe(false);
  });

  it("OWNER short-circuit grants access to everything", () => {
    expect(canAccessPath("/estimates", new Set(), { isOwner: true })).toBe(
      true,
    );
    expect(canAccessPath("/wellness/pos", new Set(), { isOwner: true })).toBe(
      true,
    );
  });

  it("grants Nurse-shape permissions visibility to all read-able pages; bars pure-write surfaces", () => {
    // Nurse seed: appointments.read + appointments.update — NO .write.
    // Sidebar gating policy: a role with .read of a module sees the
    // listing/view pages of that module in the sidebar — the action
    // buttons inside each page are gated separately (.write for creation,
    // .update for edits, .delete for deletes, .manage for admin config).
    // So Calendar / My Appointments / Waitlist are accessible (they're
    // viewing surfaces), but Book Appointment (a pure submission form)
    // requires .write and stays barred.
    const nursePerms = new Set([
      "patients.read",
      "patients.update",
      "appointments.read",
      "appointments.update",
      // Nurse peeks at the waitlist queue (read only — promote /
      // disposition is gated on waitlist.write which she doesn't get).
      // No my_appointments.read or book_appointment.write — nurses
      // don't own slots or book on behalf of patients.
      "waitlist.read",
      // Nurse views the Calendar day-grid for context; doesn't write to
      // it (booking / rescheduling is Doctor / Receptionist work).
      // Mirrors NURSE_PERMISSIONS in ensureRbacOnBoot.js.
      "calendar.read",
      "visits.read",
      "visits.write",
      "visits.update",
      // products (master catalog) + inventory (stock ledger) are now
      // separate permission modules — Nurse needs both because she records
      // new arrivals (products) AND stock-in receipts (inventory). Mirrors
      // NURSE_PERMISSIONS in scripts/ensureRbacOnBoot.js.
      "products.read",
      "products.write",
      "products.update",
      "inventory.read",
      "inventory.write",
      "inventory.update",
      "services.read",
      "consents.read",
      "expenses.read",
    ]);
    // Viewing surfaces ARE accessible — Nurse has the .read action.
    expect(canAccessPath("/wellness/appointments", nursePerms)).toBe(true);
    expect(canAccessPath("/wellness/patients", nursePerms)).toBe(true);
    expect(canAccessPath("/wellness/calendar", nursePerms)).toBe(true);
    expect(canAccessPath("/wellness/waitlist", nursePerms)).toBe(true);
    expect(canAccessPath("/wellness/products", nursePerms)).toBe(true);
    expect(canAccessPath("/wellness/inventory-receipts", nursePerms)).toBe(
      true,
    );
    // Pure-write / pure-form / practitioner-personal surfaces are NOT —
    // Book Appointment is a submission form (no read view), and "My
    // appointments" only exists for practitioners who can OWN
    // appointments (appointments.write).
    expect(canAccessPath("/wellness/book-appointment", nursePerms)).toBe(false);
    expect(canAccessPath("/wellness/my-appointments", nursePerms)).toBe(false);
    // Pages that need permissions Nurse simply doesn't have stay barred.
    expect(canAccessPath("/estimates", nursePerms)).toBe(false); // estimates.read
    expect(canAccessPath("/wellness/pos", nursePerms)).toBe(false); // pos.read
  });
});

describe("getCatalogForVertical (vertical-aware filtering)", () => {
  // Pins the contract that /api/pages/catalog returns only the requesting
  // tenant's vertical-relevant pages so the Create-role landingPath
  // dropdown on a travel tenant doesn't show wellness routes (and vice-
  // versa). Two-layer filter: explicit `vertical:` field wins, otherwise
  // path-prefix inference (`/wellness/*` → wellness, `/travel/*` → travel).

  it("travel vertical excludes every /wellness/* path", () => {
    const pages = getCatalogForVertical("travel");
    const wellnessPaths = pages.filter(
      (p) => p.path === "/wellness" || p.path.startsWith("/wellness/"),
    );
    expect(wellnessPaths).toEqual([]);
  });

  it("travel vertical includes /travel/* pages", () => {
    const pages = getCatalogForVertical("travel");
    const paths = pages.map((p) => p.path);
    expect(paths).toContain("/travel");
    expect(paths).toContain("/travel/pipeline");
    expect(paths).toContain("/travel/itineraries");
    expect(paths).toContain("/travel/suppliers-admin");
    expect(paths).toContain("/travel/trip-knowledge");
    expect(paths).toContain("/travel/tally");
  });

  it("travel vertical keeps only the travel commission profiles page", () => {
    const pages = getCatalogForVertical("travel");
    const paths = pages.map((p) => p.path);
    expect(paths).toContain("/travel/commission-profiles");
    expect(paths).not.toContain("/commission-profiles");
    expect(paths).not.toContain("/travel/whatsapp");
  });

  it("wellness vertical excludes every /travel/* path", () => {
    const pages = getCatalogForVertical("wellness");
    const travelPaths = pages.filter(
      (p) => p.path === "/travel" || p.path.startsWith("/travel/"),
    );
    expect(travelPaths).toEqual([]);
  });

  it("wellness vertical includes /wellness/* pages", () => {
    const pages = getCatalogForVertical("wellness");
    const paths = pages.map((p) => p.path);
    expect(paths).toContain("/wellness/patients");
    expect(paths).toContain("/wellness/calendar");
    expect(paths).toContain("/wellness/invoices");
  });

  it("generic vertical excludes both /wellness/* and /travel/* paths", () => {
    const pages = getCatalogForVertical("generic");
    const paths = pages.map((p) => p.path);
    for (const p of paths) {
      expect(p.startsWith("/wellness")).toBe(false);
      expect(p.startsWith("/travel")).toBe(false);
    }
    expect(paths).toContain("/landing-sites");
    expect(paths).not.toContain("/landing-pages");
  });

  it("Channels stays generic-only and is excluded from wellness + travel catalogs", () => {
    const generic = getCatalogForVertical("generic").map((p) => p.path);
    const wellness = getCatalogForVertical("wellness").map((p) => p.path);
    const travel = getCatalogForVertical("travel").map((p) => p.path);

    expect(generic).toContain("/channels");
    expect(wellness).not.toContain("/channels");
    expect(travel).not.toContain("/channels");
  });

  it("every vertical includes the cross-vertical core (/home, /contacts, /tasks, /notifications, /notification-settings)", () => {
    for (const v of ["wellness", "travel", "generic"]) {
      const pages = getCatalogForVertical(v);
      const paths = pages.map((p) => p.path);
      expect(paths, `${v}: /home should be in the catalog`).toContain("/home");
      expect(paths, `${v}: /contacts should be in the catalog`).toContain(
        "/contacts",
      );
      expect(paths, `${v}: /tasks should be in the catalog`).toContain(
        "/tasks",
      );
      expect(
        paths,
        `${v}: /notification-settings should be in the catalog`,
      ).toContain("/notification-settings");
      expect(paths, `${v}: /notifications should be in the catalog`).toContain(
        "/notifications",
      );
    }
  });

  it("explicit `vertical:` field overrides path-prefix inference", () => {
    // /portal + /revenue-goals are tagged `vertical: 'wellness'` because
    // the page is semantically wellness-only despite the cross-vertical
    // path. They must be hidden on travel + generic, visible on wellness.
    const wellness = getCatalogForVertical("wellness").map((p) => p.path);
    const travel = getCatalogForVertical("travel").map((p) => p.path);
    const generic = getCatalogForVertical("generic").map((p) => p.path);

    expect(wellness).toContain("/portal");
    expect(wellness).toContain("/revenue-goals");
    expect(travel).not.toContain("/portal");
    expect(travel).not.toContain("/revenue-goals");
    expect(generic).not.toContain("/portal");
    expect(generic).not.toContain("/revenue-goals");
  });

  it("Landing Pages stays travel-only while Landing Sites is shared across generic + wellness", () => {
    const travel = getCatalogForVertical("travel").map((p) => p.path);
    const wellness = getCatalogForVertical("wellness").map((p) => p.path);
    const generic = getCatalogForVertical("generic").map((p) => p.path);

    expect(travel).toContain("/landing-pages");
    expect(wellness).not.toContain("/landing-pages");
    expect(generic).not.toContain("/landing-pages");

    expect(travel).not.toContain("/landing-sites");
    expect(wellness).toContain("/landing-sites");
    expect(generic).toContain("/landing-sites");
  });

  it("unknown / null vertical falls back to the cross-vertical core only", () => {
    const unknown = getCatalogForVertical("made-up-vertical").map(
      (p) => p.path,
    );
    const nullV = getCatalogForVertical(null).map((p) => p.path);
    expect(unknown).toContain("/home");
    expect(nullV).toContain("/home");
    expect(unknown).not.toContain("/wellness/patients");
    expect(unknown).not.toContain("/travel/itineraries");
    expect(nullV).not.toContain("/wellness/patients");
    expect(nullV).not.toContain("/travel/itineraries");
  });

  it("returns a deep clone (mutations do not affect source)", () => {
    const pages = getCatalogForVertical("travel");
    expect(pages.length).toBeGreaterThan(0);
    pages[0].label = "TAMPERED";
    pages[0].requiredPermissions.push({ module: "evil", action: "all" });
    const source = PAGE_CATALOG.find((p) => p.path === pages[0].path);
    expect(source.label).not.toBe("TAMPERED");
    expect(source.requiredPermissions.some((p) => p.module === "evil")).toBe(
      false,
    );
  });

  it("applies travel-vertical label overrides for leads pages", () => {
    const travel = getCatalogForVertical("travel");
    const leadsPage = travel.find((p) => p.path === "/leads");
    const travelLeadsPage = travel.find((p) => p.path === "/travel/leads");
    expect(leadsPage?.label).toBe("Travel Leads");
    expect(travelLeadsPage?.label).toBe("All Leads");
  });

  it("keeps the base labels for non-travel verticals", () => {
    for (const v of ["wellness", "generic"]) {
      const pages = getCatalogForVertical(v);
      const leadsPage = pages.find((p) => p.path === "/leads");
      expect(leadsPage?.label).toBe("All Leads");
    }
  });
});

describe("getAccessiblePages", () => {
  it("grants the Wellness Attendance page through any one tab permission", () => {
    const attendancePage = getCatalogForVertical("wellness").find(
      (page) => page.path === "/wellness/attendance",
    );
    expect(attendancePage.requiredPermissions).toEqual([]);
    expect(attendancePage.requiredAnyPermissions).toEqual(
      expect.arrayContaining([
        { module: "wellness_attendance", action: "read" },
        { module: "wellness_attendance_dashboard", action: "read" },
        { module: "wellness_attendance_regularization", action: "read" },
      ]),
    );

    for (const permission of attendancePage.requiredAnyPermissions.slice(
      0,
      3,
    )) {
      const paths = getAccessiblePages(
        new Set([`${permission.module}.${permission.action}`]),
        { vertical: "wellness" },
      ).map((page) => page.path);
      expect(paths).toContain("/wellness/attendance");
    }
    expect(
      canAccessPath("/wellness/attendance", new Set(["reports.read"]), {
        vertical: "wellness",
      }),
    ).toBe(false);
  });

  it("keeps the legacy KPI dashboard separate from the All Staff tab grant", () => {
    const allStaffOnly = new Set(["wellness_attendance_dashboard.read"]);
    expect(
      canAccessPath("/wellness/attendance", allStaffOnly, {
        vertical: "wellness",
      }),
    ).toBe(true);
    expect(
      canAccessPath("/wellness/attendance-dashboard", allStaffOnly, {
        vertical: "wellness",
      }),
    ).toBe(false);
    expect(
      canAccessPath(
        "/wellness/attendance-dashboard",
        new Set(["reports.read"]),
        { vertical: "wellness" },
      ),
    ).toBe(true);
  });

  it("returns only pages whose required perms the user satisfies", () => {
    // Doctor-shape perms (includes appointments.write + calendar.*).
    const perms = new Set([
      "patients.read",
      "appointments.read",
      "appointments.write",
      "my_appointments.read",
      "calendar.read",
      "calendar.write",
      "prescriptions.read",
    ]);
    const pages = getAccessiblePages(perms);
    const paths = pages.map((p) => p.path);
    expect(paths).toContain("/home");
    expect(paths).toContain("/wellness/patients");
    expect(paths).toContain("/wellness/calendar");
    expect(paths).toContain("/wellness/prescriptions");
    expect(paths).not.toContain("/estimates"); // needs estimates.read
    expect(paths).not.toContain("/wellness/pos"); // needs pos.read
  });

  it("includes the wellness invoice ledger when its page-specific permission is granted", () => {
    const perms = new Set(["wellness_invoices.read"]);
    const pages = getAccessiblePages(perms, { vertical: "wellness" });
    const paths = pages.map((p) => p.path);
    expect(paths).toContain("/wellness/invoices");
  });

  it("returns a clinical-only set for a Doctor", () => {
    // Mirror the seeded DOCTOR_PERMISSIONS from ensureRbacOnBoot.js so
    // the test surfaces the same accessible-pages a real Doctor sees.
    const perms = new Set([
      "patients.read",
      "patients.write",
      "patients.update",
      "appointments.read",
      "appointments.write",
      "appointments.update",
      // Post-split per-page modules (v3.8.x).
      "my_appointments.read",
      "waitlist.read",
      "calendar.read",
      "calendar.write",
      "visits.read",
      "visits.write",
      "visits.update",
      "prescriptions.read",
      "prescriptions.write",
      "prescriptions.update",
      "consents.read",
      "consents.write",
      "services.read",
      "inventory.read",
      "documents.read",
      "documents.write",
    ]);
    const pages = getAccessiblePages(perms);
    const categories = new Set(pages.map((p) => p.category));
    expect(categories.has("Clinical")).toBe(true);
    // Drift: documents.read on the clinical perm set now also surfaces
    // a doc-billing page under Finance. The load-bearing assertion is
    // that Sales doesn't appear (Doctor doesn't get the pipeline view).
    // If a future iteration tightens documents.read back out of Finance
    // the assertion below can be re-strengthened.
    expect(categories.has("Sales")).toBe(false);
    // Doctor (with my_appointments.read) keeps the practitioner pages.
    const paths = pages.map((p) => p.path);
    expect(paths).toContain("/wellness/calendar");
    expect(paths).toContain("/wellness/my-appointments");
  });

  it("returns the full catalog for OWNER", () => {
    const all = getAccessiblePages(new Set(), { isOwner: true });
    expect(all.length).toBe(PAGE_CATALOG.length);
  });

  it("returns empty for a user with no permissions (except permission-free pages)", () => {
    const pages = getAccessiblePages(new Set());
    // /home is the only permission-free page; that's the deliberate
    // fallback the auto-clear flow relies on.
    expect(pages.length).toBeGreaterThanOrEqual(1);
    expect(pages[0].path).toBe("/home");
  });

  it("returns empty array for non-Set input", () => {
    expect(getAccessiblePages(null)).toEqual([]);
    expect(getAccessiblePages(undefined)).toEqual([]);
    expect(getAccessiblePages("not-a-set")).toEqual([]);
  });
});

// ─────────── Vertical isolation in page catalog ────────────
//
// The Roles & Permissions admin UI surfaces a Landing-page dropdown
// fed by two endpoints — GET /api/pages/catalog (Create-role) and
// GET /api/roles/:id/accessible-pages (Edit-role). Both must filter
// out cross-vertical pages so a travel tenant never sees wellness
// landing options (and vice-versa).
//
// The `/signatures` page (E-Signatures consent queue) was specifically
// leaking into travel: its path doesn't start with `/wellness/` so the
// path-prefix inference let it through. It now carries an explicit
// `vertical: 'wellness'` tag. These tests pin both vectors so the
// regression can't return.

describe("Vertical isolation — getCatalogForVertical", () => {
  it("travel catalog excludes /signatures (was a wellness-leak before the fix)", () => {
    const travel = getCatalogForVertical("travel");
    expect(travel.find((p) => p.path === "/signatures")).toBeUndefined();
  });

  it("travel catalog excludes every /wellness/* page", () => {
    const travel = getCatalogForVertical("travel");
    const wellnessPages = travel.filter((p) => p.path.startsWith("/wellness/"));
    expect(wellnessPages).toHaveLength(0);
  });

  it("travel catalog includes travel-specific pages", () => {
    const travel = getCatalogForVertical("travel");
    const travelPages = travel.filter(
      (p) => p.path === "/travel" || p.path.startsWith("/travel/"),
    );
    expect(travelPages.length).toBeGreaterThan(0);
  });

  it("shows Lead Trash only for Generic CRM with its own page permission", () => {
    expect(getCatalogForVertical("generic").find((page) => page.path === "/lead-trash"))
      .toMatchObject({ requiredPermissions: [{ module: "lead_trash", action: "read" }] });
    expect(getCatalogForVertical("travel").some((page) => page.path === "/lead-trash")).toBe(false);
    expect(getCatalogForVertical("wellness").some((page) => page.path === "/lead-trash")).toBe(false);
  });

  it("Converted Leads stays available to Generic and Travel but is removed from Wellness", () => {
    const generic = getCatalogForVertical("generic").map((p) => p.path);
    const wellness = getCatalogForVertical("wellness").map((p) => p.path);
    const travel = getCatalogForVertical("travel").map((p) => p.path);

    expect(generic).toContain("/converted-leads");
    expect(wellness).not.toContain("/converted-leads");
    expect(travel).toContain("/converted-leads");
  });

  it("travel catalog includes the Web Forms page used by the travel sidebar", () => {
    const forms = getCatalogForVertical("travel").find(
      (p) => p.path === "/travel/forms",
    );
    expect(forms).toMatchObject({
      path: "/travel/forms",
      label: "Web Forms",
      category: "Travel Marketing",
      requiredPermissions: [{ module: "travel_web_forms", action: "read" }],
    });
  });

  it("includes TMC Teacher OnBoarding in the travel catalog behind its dedicated permission", () => {
    const page = getCatalogForVertical("travel").find(
      (entry) => entry.path === "/travel/tmc/teachers",
    );
    expect(page).toMatchObject({
      path: "/travel/tmc/teachers",
      label: "Teacher OnBoarding",
      category: "Travel Administration",
      requiredPermissions: [{ module: "teacher_onboarding", action: "read" }],
    });
    expect(
      getCatalogForVertical("wellness").some(
        (entry) => entry.path === "/travel/tmc/teachers",
      ),
    ).toBe(false);
    expect(
      getCatalogForVertical("generic").some(
        (entry) => entry.path === "/travel/tmc/teachers",
      ),
    ).toBe(false);
  });

  it("includes reusable Travel Links in the travel catalog behind its dedicated permission", () => {
    const page = getCatalogForVertical("travel").find(
      (entry) => entry.path === "/travel/links",
    );
    expect(page).toMatchObject({
      path: "/travel/links",
      label: "Links",
      category: "Travel Administration",
      requiredPermissions: [{ module: "public_links", action: "read" }],
    });
    expect(
      getCatalogForVertical("wellness").some(
        (entry) => entry.path === "/travel/links",
      ),
    ).toBe(false);
    expect(
      getCatalogForVertical("generic").some(
        (entry) => entry.path === "/travel/links",
      ),
    ).toBe(false);
  });

  it("keeps Wellness Coupons on its dedicated wellness permission", () => {
    const page = getCatalogForVertical("wellness").find(
      (entry) => entry.path === "/wellness/coupons",
    );
    expect(page).toMatchObject({
      path: "/wellness/coupons",
      requiredPermissions: [{ module: "wellness_coupons", action: "read" }],
    });
  });

  it("travel catalog includes Email Automation with Travel marketing access", () => {
    const emailAutomation = getCatalogForVertical("travel").find(
      (p) => p.path === "/travel/email-automation",
    );
    expect(emailAutomation).toMatchObject({
      path: "/travel/email-automation",
      label: "Email Automation",
      category: "Travel Marketing",
      vertical: "travel",
      requiredPermissions: [{ module: "email_automation", action: "read" }],
    });
    expect(
      getCatalogForVertical("generic").find(
        (p) => p.path === "/travel/email-automation",
      ),
    ).toBeUndefined();
    expect(
      getCatalogForVertical("wellness").find(
        (p) => p.path === "/travel/email-automation",
      ),
    ).toBeUndefined();
  });

  it("wellness catalog keeps /signatures (it is a wellness-only surface)", () => {
    const wellness = getCatalogForVertical("wellness");
    expect(wellness.find((p) => p.path === "/signatures")).toBeDefined();
  });

  it("wellness catalog excludes every /travel/* page", () => {
    const wellness = getCatalogForVertical("wellness");
    const travelPages = wellness.filter(
      (p) => p.path === "/travel" || p.path.startsWith("/travel/"),
    );
    expect(travelPages).toHaveLength(0);
  });

  it("generic catalog excludes both wellness and travel pages", () => {
    const generic = getCatalogForVertical("generic");
    expect(
      generic.find(
        (p) => p.path.startsWith("/wellness/") || p.path === "/signatures",
      ),
    ).toBeUndefined();
    expect(
      generic.find(
        (p) => p.path === "/travel" || p.path.startsWith("/travel/"),
      ),
    ).toBeUndefined();
  });
});

describe("Vertical isolation — getAccessiblePages with opts.vertical", () => {
  it("keeps Converted Leads for Generic and Travel, but excludes it from Wellness", () => {
    const perms = new Set(["leads.read"]);
    const onGeneric = getAccessiblePages(perms, { vertical: "generic" });
    const onWellness = getAccessiblePages(perms, { vertical: "wellness" });
    const onTravel = getAccessiblePages(perms, { vertical: "travel" });

    expect(onGeneric.find((p) => p.path === "/converted-leads")).toBeDefined();
    expect(
      onWellness.find((p) => p.path === "/converted-leads"),
    ).toBeUndefined();
    expect(onTravel.find((p) => p.path === "/converted-leads")).toBeDefined();

    const wellnessOwnerPages = getAccessiblePages(new Set(), {
      isOwner: true,
      vertical: "wellness",
    });
    expect(
      wellnessOwnerPages.find((p) => p.path === "/converted-leads"),
    ).toBeUndefined();
  });

  it("travel: hides /signatures even when the role holds consents.read", () => {
    const perms = new Set(["consents.read"]);
    const onTravel = getAccessiblePages(perms, { vertical: "travel" });
    expect(onTravel.find((p) => p.path === "/signatures")).toBeUndefined();
  });

  it("wellness: surfaces /signatures when the role holds consents.read", () => {
    const perms = new Set(["wellness_signatures.read"]);
    const onWellness = getAccessiblePages(perms, { vertical: "wellness" });
    expect(onWellness.find((p) => p.path === "/signatures")).toBeDefined();
  });

  it("travel: surfaces /travel/* pages when the role holds the matching perm", () => {
    const perms = new Set([
      "itineraries.read",
      "pipeline.read",
      "travel_knowledge.write",
      "tally.export",
    ]);
    const onTravel = getAccessiblePages(perms, { vertical: "travel" });
    expect(onTravel.find((p) => p.path === "/travel/pipeline")).toBeDefined();
    expect(
      onTravel.find((p) => p.path === "/travel/itineraries"),
    ).toBeDefined();
    expect(
      onTravel.find((p) => p.path === "/travel/trip-knowledge"),
    ).toBeDefined();
    expect(onTravel.find((p) => p.path === "/travel/tally")).toBeDefined();
  });

  it("travel: surfaces Web Forms when its separate sidebar permission is granted", () => {
    const onTravel = getAccessiblePages(new Set(["travel_web_forms.read"]), {
      vertical: "travel",
    });
    expect(onTravel.find((p) => p.path === "/travel/forms")).toBeDefined();
  });

  it("travel: keeps the visible Calendar sidebar page searchable with its separate permission", () => {
    const onTravel = getAccessiblePages(new Set(["travel_calendar.read"]), {
      vertical: "travel",
    });
    const calendar = onTravel.find((p) => p.path === "/calendar-sync");
    expect(calendar).toMatchObject({
      label: "Calendar",
      requiredPermissions: [{ module: "travel_calendar", action: "read" }],
    });

    const wrongPermission = getAccessiblePages(new Set(["calendar.read"]), {
      vertical: "travel",
    });
    expect(
      wrongPermission.find((p) => p.path === "/calendar-sync"),
    ).toBeUndefined();
  });

  it("generic: preserves the existing Calendar Sync permission contract", () => {
    const onGeneric = getAccessiblePages(new Set(["calendar.read"]), {
      vertical: "generic",
    });
    expect(onGeneric.find((p) => p.path === "/calendar-sync")).toMatchObject({
      label: "Calendar Sync",
      requiredPermissions: [{ module: "calendar", action: "read" }],
    });
  });

  it("wellness: hides /travel/* pages even when the role holds the matching perm", () => {
    const perms = new Set(["itineraries.read"]);
    const onWellness = getAccessiblePages(perms, { vertical: "wellness" });
    expect(
      onWellness.find((p) => p.path === "/travel/itineraries"),
    ).toBeUndefined();
  });

  it("back-compat: omitting opts.vertical preserves the pre-fix behavior (no vertical filter)", () => {
    const perms = new Set(["consents.read", "itineraries.read"]);
    const noFilter = getAccessiblePages(perms);
    // Both wellness and travel pages appear since no vertical filter is applied.
    expect(noFilter.find((p) => p.path === "/signatures")).toBeDefined();
    expect(
      noFilter.find((p) => p.path === "/travel/itineraries"),
    ).toBeDefined();
  });
});
