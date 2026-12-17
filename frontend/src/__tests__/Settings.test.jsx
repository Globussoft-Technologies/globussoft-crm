/**
 * Settings.test.jsx — vitest + RTL coverage for the tenant-admin Organization
 * Settings page (frontend/src/pages/Settings.jsx, 987 LOC).
 *
 * Generic tenants use grouped settings navigation; other verticals retain
 * the original card grid. Both layouts reuse the same controls: Organization,
 * Appearance (theme radio group), Email Messages (retention toggle — already
 * pinned by Settings.emailRetention.test.jsx), Branding (logo + brand color),
 * Invite User, Notification Preferences, plus a wellness-only
 * ConsentTemplates card. The Access Control Roster lives on the separate
 * RolesAdmin page — it is no longer rendered on Settings.
 *
 * Scope: pins the page-surface invariants:
 *   1. Smoke render — page renders with the "Organization Settings" header
 *      and the high-level subtitle.
 *   2. Initial-mount fetchApi calls — /api/tenants/current, /api/wellness/branding,
 *      /api/notifications/preferences all fire on mount.
 *   3. Organization card renders Name + Slug + Owner Email + Plan inputs
 *      after the tenant load resolves.
 *   4. Organization save — submitting the form PUTs to /api/tenants/current
 *      with { name, ownerEmail } only (slug is read-only).
 *   5. Appearance card — the three theme radio options (Light / Dark / System)
 *      are rendered; clicking one calls setTheme + notify.success.
 *   6. Pipeline Stages are absent because generic CRM manages them from the
 *      Sales Pipelines page.
 *   8. Invite user — the role picker uses active staff roles from /api/roles,
 *      and submitting creates the member through /api/staff with that role ID.
 *   9. Loading state — while initial fetches are in-flight, the Organization
 *      card shows "Loading organization details…".
 *  10. Slug field is read-only — its readOnly attribute and the helper text
 *      "Slug is read-only after organization creation." render together.
 *  11. Wellness-only Consent Templates card — does NOT render for generic
 *      vertical; DOES render when tenant.vertical === 'wellness'.
 *  12. Travel-admin Promotional Website Hosting card loads masked settings,
 *      saves the website/SFTP mapping, and can test the SFTP connection.
 *
 * Backend contracts pinned:
 *   GET  /api/tenants/current             → tenant row
 *   PUT  /api/tenants/current  { name, ownerEmail }
 *   GET  /api/roles           { roles }
 *   POST /api/staff           { name, email, password, role, rbacRoleId }
 *   GET  /api/wellness/branding           → { logoUrl, brandColor }
 *   GET  /api/notifications/preferences   → NotificationPreference
 *
 * Mocking discipline (per CLAUDE.md 2026-05-23 standing rule):
 *   - notifyObj is a STABLE module-level reference; useNotify always returns
 *     the same object identity to avoid re-render flap (the SUT uses notify
 *     inside callback closures whose hook-dep stability matters).
 *   - fetchApi is mocked at ../utils/api (the SUT's dependency surface, NOT
 *     window.fetch — only the logo upload uses raw fetch and isn't exercised
 *     here).
 *   - ThemeContext + AuthContext stubbed via ../App so the page renders
 *     standalone without booting the full app.
 *   - All data-dependent assertions use await waitFor / findBy.
 *
 * Out of scope (intentionally):
 *   - Email retention toggle (covered by Settings.emailRetention.test.jsx)
 *   - Logo upload (uses raw fetch + FormData; render-only smoke is enough)
 *   - Color picker drag interaction (dense embedded widget; render-only)
 *   - Notification Preferences sub-form (covered by UserSettings.test.jsx
 *     which mounts the same shape against the UserSettings page)
 *   - Stage reorder / delete (POST contract is the load-bearing one)
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

// --- Stable mocks per 2026-05-23 standing rule -------------------------------
const fetchApiMock = vi.fn();
vi.mock("../utils/api", () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: () => "test-token",
}));

const notifyObj = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  confirm: vi.fn(() => Promise.resolve(true)),
};
vi.mock("../utils/notify", () => ({
  useNotify: () => notifyObj,
}));

// Settings.jsx imports the contexts via App.jsx, while usePermissions reads
// AuthContext directly from appContexts.js. Both must share one context object.
// Stub App without booting it, and keep setThemeMock available to the factory.
const { setThemeMock } = vi.hoisted(() => ({ setThemeMock: vi.fn() }));
vi.mock("../App", async () => {
  const React = require("react");
  const { AuthContext } = await import("../appContexts");
  return {
    ThemeContext: React.createContext({
      theme: "light",
      setTheme: setThemeMock,
      toggleTheme: () => {},
    }),
    AuthContext,
  };
});

import Settings from "../pages/Settings";
import { AuthContext } from "../App";
import { ActiveSubBrandProvider } from "../utils/subBrand";

function renderSettings({ authValue } = {}) {
  const page = (
    <MemoryRouter>
      <Settings />
    </MemoryRouter>
  );
  return render(
    authValue ? (
      <AuthContext.Provider value={authValue}>{page}</AuthContext.Provider>
    ) : (
      page
    ),
  );
}

const baseTenant = {
  id: 1,
  name: "Acme Corp",
  slug: "acme",
  plan: "starter",
  vertical: "generic",
  ownerEmail: "admin@acme.com",
  emailRetention: true,
};

const basePrefs = {
  categoryToggles: {
    deal: true,
    task: true,
    ticket: true,
    lead: true,
    approval: true,
    leave: true,
    expense: true,
  },
  channels: { db: true, socket: true, push: false, email: true },
  timezone: "Asia/Kolkata",
  quietHoursStart: null,
  quietHoursEnd: null,
};

const baseRoles = [
  { id: 11, key: "USER", name: "User", userType: "STAFF", isActive: true },
  { id: 12, key: "MANAGER", name: "Manager", userType: "STAFF", isActive: true },
  { id: 13, key: "ADMIN", name: "Admin", userType: "STAFF", isActive: true },
];

function buildDefaultFetch(overrides = {}) {
  const tenant = overrides.tenant ?? baseTenant;
  const branding = overrides.branding ?? {
    logoUrl: null,
    brandColor: "",
    themeColor: null,
  };
  const prefs = overrides.prefs ?? basePrefs;

  return function defaultFetch(url, opts) {
    const method = opts?.method || "GET";
    if (url === "/api/tenants/current" && method === "GET")
      return Promise.resolve(tenant);
    if (url === "/api/tenants/current" && method === "PUT") {
      const body = JSON.parse(opts.body);
      return Promise.resolve({ ...tenant, ...body });
    }
    if (url === "/api/wellness/branding" && method === "GET")
      return Promise.resolve(branding);
    if (url === "/api/wellness/branding/theme-color" && method === "PUT") {
      const body = JSON.parse(opts.body);
      return Promise.resolve({ themeColor: body.themeColor });
    }
    if (url === "/api/roles" || url.startsWith("/api/roles?"))
      return Promise.resolve({ roles: baseRoles, tenantId: 1 });
    if (url === "/api/staff" && method === "POST")
      return Promise.resolve({ ok: true });
    if (url === "/api/notifications/preferences" && method === "GET")
      return Promise.resolve(prefs);
    if (url === "/api/wellness/consent-templates") return Promise.resolve([]);
    if (url === "/api/travel/email-provider" && method === "GET")
      return Promise.resolve({
        configured: false,
        source: "backend",
        fallback: {
          configured: true,
          fromEmail: "noreply@crm.test",
          fromName: "",
        },
      });
    if (url === "/api/wellness/email-provider" && method === "GET")
      return Promise.resolve({
        configured: false,
        source: "backend",
        fallback: { configured: true, fromEmail: "noreply@crm.test", fromName: "" },
      });
    if (url === "/api/generic/email-provider" && method === "GET")
      return Promise.resolve({
        configured: false,
        source: "backend",
        fallback: {
          configured: true,
          fromEmail: "noreply@crm.test",
          fromName: "",
        },
      });
    return Promise.resolve([]);
  };
}

describe("<Settings /> — page shell + representative card pin", () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notifyObj.success.mockReset();
    notifyObj.error.mockReset();
    notifyObj.info.mockReset();
    notifyObj.confirm.mockReset();
    notifyObj.confirm.mockImplementation(() => Promise.resolve(true));
    setThemeMock.mockReset();
    fetchApiMock.mockImplementation(buildDefaultFetch());
  });

  // 1 — Smoke render
  it.each(["generic", "travel", "wellness"])("groups only the existing %s controls and keeps other verticals out", async (vertical) => {
    const tenant = { ...baseTenant, id: 40, vertical };
    fetchApiMock.mockImplementation(buildDefaultFetch({ tenant }));
    renderSettings({ authValue: { tenant, user: { role: "ADMIN" }, setTenant: vi.fn() } });
    await screen.findByDisplayValue("Acme Corp");
    if (vertical === "wellness") await screen.findByTestId("consent-templates-card");
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(within(nav).queryByRole("button", { name: "Website hosting" }) !== null).toBe(vertical === "travel");
    expect(within(nav).queryByRole("button", { name: "Consent templates" }) !== null).toBe(vertical === "wellness");
    expect(within(nav).queryByRole("button", { name: "Clinical role types" }) !== null).toBe(vertical === "wellness");
    expect(screen.queryByTestId("travel-email-provider-card") !== null).toBe(vertical === "travel");
    expect(screen.queryByTestId("wellness-email-provider-card") !== null).toBe(vertical === "wellness");
    expect(screen.queryByTestId("generic-email-provider-card") !== null).toBe(vertical === "generic");
    expect(screen.queryByTestId("travel-promotional-website-card") !== null).toBe(vertical === "travel");
    expect(screen.queryByTestId("wellness-role-types-card") !== null).toBe(vertical === "wellness");
    expect(screen.queryByTestId("generic-twilio-settings") !== null).toBe(vertical === "generic");
    expect(screen.queryByTestId("generic-web-form-automatic-tracking") !== null).toBe(vertical === "generic");
    expect(document.querySelector(".gs-panels > .card")).toBeNull();

    for (const button of within(nav).getAllByRole("button")) {
      fireEvent.click(button);
      const activeSection = button.getAttribute("aria-current");
      expect(activeSection).toBe("page");
      if (button.textContent === "Integrations") expect(screen.getByLabelText("Available integrations")).toBeVisible();
      else expect(document.querySelectorAll(".gs-section:not([hidden])").length).toBeGreaterThan(0);
      expect(screen.queryByRole("heading", { name: "Pipeline Stages" })).not.toBeInTheDocument();
    }
    fireEvent.click(within(nav).getByRole("button", { name: "Integrations" }));
    const directory = screen.getByLabelText("Available integrations");
    expect(within(directory).queryByRole("button", { name: /Callified/ }) !== null).toBe(vertical !== "travel");
    expect(screen.queryByRole("heading", { name: "Callified Integration", hidden: true }) !== null).toBe(vertical !== "travel");
    expect(within(directory).queryByRole("button", { name: /SendGrid/ }) !== null).toBe(true);
    expect(within(directory).queryByRole("button", { name: /Google Maps/ }) !== null).toBe(vertical === "generic");
    expect(within(directory).queryByRole("button", { name: /WhatsApp \/ Meta/ }) !== null).toBe(vertical !== "travel");
    for (const [label, path] of [["Gmail", "/gmail"], ["Google Drive", "/travel/trip-knowledge"], ["Google Calendar", "/calendar-sync"]]) {
      const tile = within(directory).queryByRole("link", { name: new RegExp(label) });
      if (vertical === "travel") expect(tile).toHaveAttribute("href", path);
      else expect(tile).not.toBeInTheDocument();
    }
    expect(within(directory).queryByRole("link", { name: /WhatsApp Web/ })).not.toBeInTheDocument();
    if (vertical !== "wellness") {
      expect(fetchApiMock.mock.calls.some(([url]) => url === "/api/wellness/consent-templates" || url === "/api/wellness/role-types")).toBe(false);
    }
    if (vertical !== "travel") {
      expect(directory.querySelectorAll(".gs-app-connection")).toHaveLength(vertical === "generic" ? 6 : vertical === "wellness" ? 4 : 3);
      expect(fetchApiMock.mock.calls.some(([url]) => url === "/api/travel/email-provider" || url === "/api/travel/promotional-website" || url === "/api/brand-kits" || url === "/api/travel/dashboard/readiness")).toBe(false);
    }
  }, 10000); // Full settings navigation matrix needs headroom on loaded CI workers.

  it.each(["travel", "wellness"])("keeps restricted %s settings out for users without manage permission", async (vertical) => {
    const tenant = { ...baseTenant, vertical };
    fetchApiMock.mockImplementation(buildDefaultFetch({ tenant }));
    renderSettings({ authValue: { tenant, user: { role: "USER", permissions: ["settings.read"] }, setTenant: vi.fn() } });
    await screen.findByDisplayValue("Acme Corp");
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(within(nav).queryByRole("button", { name: "Website hosting" })).not.toBeInTheDocument();
    expect(within(nav).queryByRole("button", { name: "AI & generation" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("travel-email-provider-card")).not.toBeInTheDocument();
    expect(screen.queryByTestId("wellness-email-provider-card")).not.toBeInTheDocument();
    expect(screen.queryByTestId("travel-promotional-website-card")).not.toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(([url]) => url === "/api/travel/email-provider" || url === "/api/travel/promotional-website")).toBe(false);
    expect(fetchApiMock.mock.calls.some(([url]) => url === "/api/wellness/email-provider")).toBe(false);
  });

  it("does not load unrelated organization APIs for a Product Tours-only Settings role", async () => {
    const tenant = { ...baseTenant, vertical: "generic" };
    fetchApiMock.mockImplementation(buildDefaultFetch({ tenant }));
    renderSettings({
      authValue: {
        tenant,
        user: {
          role: "USER",
          permissions: ["settings.read", "settings_sections.product_tours"],
        },
        setTenant: vi.fn(),
      },
    });

    expect(await screen.findByRole("button", { name: "Appearance & tours" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "General" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Branding" })).not.toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(([url]) => [
      "/api/tenant-settings/travel.externalReviewUrl",
      "/api/tenants/current",
      "/api/wellness/branding",
      "/api/integrations/adsgpt/config",
      "/api/integrations/callified/config",
    ].includes(url))).toBe(false);
  });

  it.each(["generic", "travel", "wellness"])("shows My Subscription by default to %s admins with configured Settings sections", async (vertical) => {
    const tenant = { ...baseTenant, vertical };
    fetchApiMock.mockImplementation(buildDefaultFetch({ tenant }));
    renderSettings({
      authValue: {
        tenant,
        user: { role: "ADMIN", permissions: ["settings.read", "settings_sections.appearance"] },
        setTenant: vi.fn(),
      },
    });

    const nav = await screen.findByRole("navigation", { name: "Settings sections" });
    expect(within(nav).getByRole("button", { name: "My Subscription" })).toBeInTheDocument();
  });

  it("shows API & webhooks and loads its credential for a role with that Settings section grant", async () => {
    const tenant = { ...baseTenant, vertical: "generic" };
    fetchApiMock.mockImplementation(buildDefaultFetch({ tenant }));
    renderSettings({
      authValue: {
        tenant,
        user: {
          role: "USER",
          permissions: ["settings.read", "settings_sections.api_webhooks"],
        },
        setTenant: vi.fn(),
      },
    });

    expect(await screen.findByRole("button", { name: "API & webhooks" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "General" })).not.toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(([url]) => url === "/api/settings/webhook-credential")).toBe(true);
  });

  it.each(["generic", "travel", "wellness"])("uses explicit %s Settings sections even when the role also has settings.manage", async (vertical) => {
    const tenant = { ...baseTenant, vertical };
    fetchApiMock.mockImplementation(buildDefaultFetch({ tenant }));
    renderSettings({
      authValue: {
        tenant,
        user: {
          role: "USER",
          permissions: [
            "settings.read",
            "settings.manage",
            "roles.read",
            "notification_settings.read",
            ...(vertical === "generic" ? ["settings_sections.product_tours"] : []),
            "settings_sections.appearance",
            "settings_sections.notification_settings",
            "settings_sections.members",
          ],
        },
        setTenant: vi.fn(),
      },
    });

    const nav = await screen.findByRole("navigation", { name: "Settings sections" });
    expect(within(nav).getByRole("button", { name: vertical === "generic" ? "Appearance & tours" : "Appearance" })).toBeInTheDocument();
    expect(within(nav).getByRole("button", { name: "Notifications" })).toBeInTheDocument();
    expect(within(nav).getByRole("button", { name: "Members" })).toBeInTheDocument();
    for (const hiddenSection of ["General", "Branding", "Role recovery", "Integrations", "AI & generation", "Forms & tracking", "API & webhooks", "Website hosting", "Consent templates", "Clinical role types"]) {
      expect(within(nav).queryByRole("button", { name: hiddenSection })).not.toBeInTheDocument();
    }
  });

  it("preserves Wellness consent drafts and clinical role save payloads in their own sections", async () => {
    const tenant = { ...baseTenant, vertical: "wellness" };
    const defaults = buildDefaultFetch({ tenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/wellness/role-types" && !opts?.method) return Promise.resolve([{ id: 9, key: "nurse", label: "Nurse", canTakeVisits: true, isActive: true }]);
      return defaults(url, opts);
    });
    renderSettings({ authValue: { tenant, user: { role: "ADMIN" }, setTenant: vi.fn() } });
    fireEvent.click(await screen.findByRole("button", { name: "Consent templates" }));
    fireEvent.change(screen.getByPlaceholderText(/Key \(e.g. paediatric\)/), { target: { value: "paediatric" } });
    fireEvent.change(screen.getByPlaceholderText(/Label \(e.g. Paediatric Consent\)/), { target: { value: "Paediatric Consent" } });
    fireEvent.click(screen.getByRole("button", { name: "Clinical role types" }));
    fireEvent.click(await screen.findByRole("button", { name: "Hide from calendar" }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/wellness/role-types/9", expect.objectContaining({ method: "PUT", body: JSON.stringify({ canTakeVisits: false }) })));
    fireEvent.click(screen.getByRole("button", { name: "Consent templates" }));
    expect(screen.getByPlaceholderText(/Key \(e.g. paediatric\)/)).toHaveValue("paediatric");
    fireEvent.click(screen.getByRole("button", { name: "Add Template" }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/wellness/consent-templates", expect.objectContaining({ method: "POST", body: JSON.stringify({ key: "paediatric", label: "Paediatric Consent", body: "" }) })));
  });

  it("keeps Travel sub-brand color saves and the portaled brand dialog on BrandKit endpoints", async () => {
    const tenant = { ...baseTenant, id: 37, vertical: "travel" };
    const kit = { id: 71, subBrand: "tmc", primaryColor: "#334455", logoUrl: null };
    const defaults = buildDefaultFetch({ tenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/brand-kits?isActive=true") return Promise.resolve({ brandKits: [kit] });
      if (url === "/api/brand-kits/effective/tmc") return Promise.resolve({ ...kit, source: "brandKit" });
      if (url === "/api/brand-kits/71" && opts?.method === "PUT") return Promise.resolve({ ...kit, ...JSON.parse(opts.body) });
      return defaults(url, opts);
    });
    sessionStorage.setItem("travel.activeSubBrand", "tmc");
    const view = render(<MemoryRouter><AuthContext.Provider value={{ tenant, user: { role: "ADMIN" }, setTenant: vi.fn() }}><ActiveSubBrandProvider><Settings /></ActiveSubBrandProvider></AuthContext.Provider></MemoryRouter>);
    try {
      fireEvent.click(screen.getByRole("button", { name: "Branding" }));
      await waitFor(() => expect(screen.getByRole("textbox", { name: "Brand color hex" })).toHaveValue("#334455"));
      fireEvent.change(screen.getByRole("textbox", { name: "Brand color hex" }), { target: { value: "#123456" } });
      fireEvent.click(screen.getAllByRole("button", { name: "Save color" })[0]);
      await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/brand-kits/71", expect.objectContaining({ method: "PUT", body: JSON.stringify({ primaryColor: "#123456" }) })));
      expect(fetchApiMock.mock.calls.some(([url, opts]) => url === "/api/wellness/branding/color" && opts?.method === "PUT")).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Add Another Brand" }));
      const dialog = screen.getByRole("dialog", { name: "Add another brand" });
      expect(dialog.parentElement).toBe(document.body);
      fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "rfu" } });
      fireEvent.change(within(dialog).getByPlaceholderText("#3b82f6"), { target: { value: "#445566" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save Brand" }));
      await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/brand-kits", expect.objectContaining({ method: "POST", body: JSON.stringify({ subBrand: "rfu", logoUrl: null, primaryColor: "#445566", isActive: true }) })));
    } finally {
      view.unmount();
      sessionStorage.removeItem("travel.activeSubBrand");
    }
  });

  it.each([
    [true, true, false, "Connected", "Connected"],
    [false, false, false, "Not connected", "Not connected"],
    [false, false, true, "Not connected", "Connected"],
  ])("shows saved Travel AdsGPT and SendGrid badges (%s, %s, fallback %s)", async (adsReady, sendgridReady, fallbackReady, adsLabel, sendgridLabel) => {
    const tenant = { ...baseTenant, vertical: "travel" };
    const defaults = buildDefaultFetch({ tenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/integrations/adsgpt/config") return Promise.resolve({ configured: adsReady, adsgptLogin: adsReady ? "saved@example.test" : "" });
      if (url === "/api/travel/email-provider") return Promise.resolve({ configured: sendgridReady, fallback: { configured: fallbackReady } });
      return defaults(url, opts);
    });
    renderSettings({ authValue: { tenant, user: { role: "ADMIN" }, setTenant: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Integrations" }));
    const ads = screen.getByRole("button", { name: /AdsGPT.*Manage integration/i });
    const sendgrid = screen.getByRole("button", { name: /SendGrid.*Manage integration/i });
    expect(await within(ads).findByText(adsLabel)).toBeInTheDocument();
    expect(await within(sendgrid).findByText(sendgridLabel)).toBeInTheDocument();
    if (fallbackReady) expect(within(sendgrid).getByText("Connected")).toHaveAttribute("title", "Using the backend default SendGrid account");
  });

  it.each([["generic", true], ["generic", false], ["wellness", true], ["wellness", false]])("shows each %s integration badge from its saved status (connected %s)", async (vertical, connected) => {
    const tenant = { ...baseTenant, vertical };
    const defaults = buildDefaultFetch({ tenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/integrations/adsgpt/config") return Promise.resolve({ configured: connected, adsgptLogin: connected ? "saved@example.test" : "" });
      if (url === "/api/integrations/callified/config") return Promise.resolve({ isActive: connected });
      if (url === "/api/settings/google-maps") return Promise.resolve({ configured: connected, enabled: connected });
      if (url === "/api/sms/config") return Promise.resolve([{ provider: "twilio", isActive: connected, apiKey: { configured: connected }, authToken: { configured: connected }, senderId: "+15551234567" }]);
      if (url === "/api/whatsapp/config/status") return Promise.resolve({ configured: true, status: { status: connected ? "CONNECTED" : "DISCONNECTED" }, config: {}, ours: {} });
      if (url === "/api/generic/email-provider" || url === "/api/wellness/email-provider") return Promise.resolve({ configured: connected, fallback: { configured: false } });
      return defaults(url, opts);
    });
    renderSettings({ authValue: { tenant, user: { role: "ADMIN" }, setTenant: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Integrations" }));
    const names = vertical === "generic"
      ? ["AdsGPT", "Callified", "WhatsApp / Meta", "Twilio", "Google Maps", "SendGrid"]
      : vertical === "wellness" ? ["AdsGPT", "Callified", "WhatsApp / Meta", "SendGrid"] : ["AdsGPT", "Callified"];
    for (const name of names) {
      const tile = screen.getByRole("button", { name: new RegExp(`${name}.*Manage integration`, "i") });
      expect(await within(tile).findByText(connected ? "Connected" : "Not connected")).toBeInTheDocument();
    }
    for (const endpoint of ["/api/settings/google-maps", "/api/sms/config"]) {
      expect(fetchApiMock.mock.calls.filter(([url]) => url === endpoint)).toHaveLength(vertical === "generic" ? 1 : 0);
    }
    expect(fetchApiMock.mock.calls.filter(([url]) => url === "/api/whatsapp/config/status"))
      .toHaveLength(vertical === "travel" ? 0 : 1);
  });

  it("keeps Generic integration badges unknown when configuration requests fail", async () => {
    const tenant = baseTenant;
    const defaults = buildDefaultFetch({ tenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (["/api/integrations/adsgpt/config", "/api/integrations/callified/config", "/api/settings/google-maps", "/api/sms/config", "/api/whatsapp/config/status", "/api/generic/email-provider"].includes(url)) return Promise.reject(new Error("Unavailable"));
      return defaults(url, opts);
    });
    renderSettings({ authValue: { tenant, user: { role: "ADMIN" }, setTenant: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Integrations" }));
    const directory = screen.getByLabelText("Available integrations");
    await waitFor(() => expect(within(directory).getAllByText("Status unavailable")).toHaveLength(6));
    expect(within(directory).queryByText("Not connected")).not.toBeInTheDocument();
  });

  it("updates the AdsGPT badge only after a successful save, not while typing a draft", async () => {
    const tenant = { ...baseTenant, vertical: "travel" };
    const defaults = buildDefaultFetch({ tenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/integrations/adsgpt/config" && !opts?.method) return Promise.resolve({ configured: false, adsgptLogin: "" });
      return defaults(url, opts);
    });
    renderSettings({ authValue: { tenant, user: { role: "ADMIN" }, setTenant: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Integrations" }));
    const adsTile = () => screen.getByRole("button", { name: /AdsGPT.*Manage integration/i });
    await within(adsTile()).findByText("Not connected");
    fireEvent.click(adsTile());
    fireEvent.change(screen.getByPlaceholderText(/Username or email/), { target: { value: "saved@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "All integrations" }));
    expect(within(adsTile()).getByText("Not connected")).toBeInTheDocument();
    fireEvent.click(adsTile());
    fireEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/integrations/adsgpt/config", expect.objectContaining({ method: "PUT", body: JSON.stringify({ adsgptLogin: "saved@example.test" }) })));
    fireEvent.click(screen.getByRole("button", { name: "All integrations" }));
    expect(await within(adsTile()).findByText("Connected")).toBeInTheDocument();
  });

  it.each([false, true])("refreshes the SendGrid badge after removing tenant credentials (backend default %s)", async (fallbackReady) => {
    const tenant = { ...baseTenant, vertical: "travel" };
    const defaults = buildDefaultFetch({ tenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/travel/email-provider") return Promise.resolve(opts?.method === "DELETE" ? { configured: false, fallback: { configured: fallbackReady } } : { configured: true, fromEmail: "sender@example.test", fromName: "Travel team" });
      return defaults(url, opts);
    });
    renderSettings({ authValue: { tenant, user: { role: "ADMIN" }, setTenant: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Integrations" }));
    const tile = () => screen.getByRole("button", { name: /SendGrid.*Manage integration/i });
    await within(tile()).findByText("Connected");
    fireEvent.click(tile());
    fireEvent.click(screen.getByRole("button", { name: "Use Backend Default" }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/travel/email-provider", { method: "DELETE" }));
    fireEvent.click(screen.getByRole("button", { name: "All integrations" }));
    expect(await within(tile()).findByText(fallbackReady ? "Connected" : "Not connected")).toBeInTheDocument();
  });

  it("shows unknown badge status when Travel integration configuration fails to load", async () => {
    const tenant = { ...baseTenant, vertical: "travel" };
    const defaults = buildDefaultFetch({ tenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/integrations/adsgpt/config" || url === "/api/travel/email-provider") return Promise.reject(new Error("Unavailable"));
      return defaults(url, opts);
    });
    renderSettings({ authValue: { tenant, user: { role: "ADMIN" }, setTenant: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Integrations" }));
    for (const name of [/AdsGPT.*Manage integration/i, /SendGrid.*Manage integration/i]) {
      const tile = screen.getByRole("button", { name });
      expect(await within(tile).findByText("Status unavailable")).toBeInTheDocument();
      expect(within(tile).queryByText("Not connected")).not.toBeInTheDocument();
    }
  });

  it('renders the generic page description from the header info control', async () => {
    renderSettings();
    expect(
      screen.getByRole("heading", { name: /Organization Settings/i, level: 1 }),
    ).toBeInTheDocument();
    const info = screen.getByRole('button', { name: 'About this page' });
    expect(
      screen.queryByText(/Manage team members, roles, and administrative security/i),
    ).not.toBeInTheDocument();
    fireEvent.mouseEnter(info);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Manage team members, roles, and administrative security.');
  });

  // 2 — Initial fetches on mount
  it("fires the load-settings fetchApi calls on initial mount", async () => {
    renderSettings();
    await waitFor(() => {
      const calledUrls = fetchApiMock.mock.calls.map(([url]) => url);
      expect(calledUrls).toContain("/api/tenants/current");
      expect(calledUrls).toContain("/api/wellness/branding");
      expect(calledUrls).toContain("/api/notifications/preferences");
    });
    // Access Control Roster now lives on /roles — Settings must NOT fetch users.
    expect(fetchApiMock.mock.calls.map(([url]) => url)).not.toContain(
      "/api/auth/users",
    );
    expect(fetchApiMock.mock.calls.map(([url]) => url)).not.toContain(
      "/api/pipeline_stages",
    );
  });

  it("lists the Generic CRM lead-tracking cookie keys below reCAPTCHA", async () => {
    renderSettings({
      authValue: {
        tenant: baseTenant,
        user: { role: "ADMIN" },
        setTenant: vi.fn(),
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Forms & tracking" }));
    const recaptchaHeading = await screen.findByRole("heading", {
      name: "Web Form reCAPTCHA",
    });
    const trackingCard = screen.getByTestId(
      "generic-web-form-automatic-tracking",
    );
    expect(trackingCard).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Cookie Setup Required" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/add these keys to the page url/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/add it once to your website header or footer/i),
    ).toBeInTheDocument();
    expect(screen.getByText("utm_source")).toBeInTheDocument();
    expect(screen.getByText("utm_medium")).toBeInTheDocument();
    expect(screen.getByText("utm_campaign")).toBeInTheDocument();
    expect(screen.getByText("utm_id")).toBeInTheDocument();
    expect(screen.getByText("utm_term")).toBeInTheDocument();
    expect(screen.getByText("utm_content")).toBeInTheDocument();
    expect(screen.getByText("gclid")).toBeInTheDocument();
    expect(screen.getByText("gbraid")).toBeInTheDocument();
    expect(screen.getByText("wbraid")).toBeInTheDocument();
    expect(screen.getByText("fbclid")).toBeInTheDocument();
    expect(screen.getByText("fbc")).toBeInTheDocument();
    expect(screen.getByText("fbp")).toBeInTheDocument();
    expect(screen.getByText("campaign_id")).toBeInTheDocument();
    expect(screen.getByText("adset_id")).toBeInTheDocument();
    expect(screen.getByText("ad_id")).toBeInTheDocument();
    expect(screen.getByText("campaign_name")).toBeInTheDocument();
    expect(screen.getByText("adset_name")).toBeInTheDocument();
    expect(screen.getByText("ad_name")).toBeInTheDocument();
    expect(screen.getByText("placement")).toBeInTheDocument();
    expect(screen.getByText("site_source_name")).toBeInTheDocument();
    expect(screen.getByText("landing_page")).toBeInTheDocument();
    expect(screen.getByText("referrer")).toBeInTheDocument();
    expect(screen.queryByText("gbs_utm_source")).not.toBeInTheDocument();
    expect(screen.queryByText("gbs_landing_url")).not.toBeInTheDocument();
    expect(screen.queryByText("gbs_landing_title")).not.toBeInTheDocument();
    expect(
      screen.getByText(/landing page and referrer are also detected automatically/i),
    ).toBeInTheDocument();
    expect(
      recaptchaHeading.closest(".card").compareDocumentPosition(trackingCard) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("copies the Generic CRM cookie setup function", async () => {
    const user = userEvent.setup();
    const writeTextMock = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      writable: true,
      configurable: true,
    });

    renderSettings({
      authValue: {
        tenant: baseTenant,
        user: { role: "ADMIN" },
        setTenant: vi.fn(),
      },
    });

    await user.click(screen.getByRole("button", { name: "Forms & tracking" }));
    await user.click(await screen.findByRole("button", {
      name: "Get cookie setup function",
    }));
    expect(screen.getByRole("dialog", { name: "Cookie setup function" })).toBeInTheDocument();
    expect(
      screen.getByText(/choose the website domain first/i),
    ).toBeInTheDocument();
    const domainInput = screen.getByRole("textbox", { name: "Website cookie domain" });
    await user.type(domainInput, "https://poweradspy.com/landing");
    await user.click(screen.getByRole("button", { name: "Validate and generate" }));
    expect(screen.getByText("poweradspy.com")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Cookie setup function" }).value)
      .toContain("function saveGlobussoftTrackingCookies()");

    await user.click(screen.getByRole("button", { name: "Copy function" }));

    await waitFor(() => expect(writeTextMock).toHaveBeenCalledTimes(1));
    const copiedCode = writeTextMock.mock.calls[0][0];
    expect(copiedCode).toContain("function saveGlobussoftTrackingCookies()");
    expect(copiedCode).toContain('"utm_source"');
    expect(copiedCode).toContain('"gclid"');
    expect(copiedCode).toContain('"gbs_" + key');
    expect(copiedCode).toContain("Domain=poweradspy.com");
    expect(copiedCode).toContain("90 * 24 * 60 * 60");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog", { name: "Cookie setup function" })).not.toBeInTheDocument();
  }, 20000); // Settings page rendering is slow in full CI shards.

  it("does not show Generic CRM tracking cookie keys for travel tenants", async () => {
    const travelTenant = { ...baseTenant, vertical: "travel" };
    fetchApiMock.mockImplementation(
      buildDefaultFetch({ tenant: travelTenant }),
    );

    renderSettings({
      authValue: {
        tenant: travelTenant,
        user: { role: "ADMIN" },
        setTenant: vi.fn(),
      },
    });

    await screen.findByText(
      /Configure Google reCAPTCHA v2 checkbox keys for Travel web forms/i,
    );
    expect(
      screen.queryByTestId("generic-web-form-automatic-tracking"),
    ).not.toBeInTheDocument();
  });

  it("keeps the Generic WhatsApp configuration together as one settings card", async () => {
    renderSettings({
      authValue: {
        tenant: baseTenant,
        user: { role: "ADMIN" },
        setTenant: vi.fn(),
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Integrations", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: /WhatsApp \/ Meta.*Manage integration/i }));
    const heading = await screen.findByRole("heading", {
      name: /WhatsApp \/ Meta Configuration/i,
    });
    const card = heading.closest(".card");
    expect(card).toBeInTheDocument();
    expect(card?.parentElement).toHaveClass("gs-section");
    expect(card).toBeVisible();
  });

  it("shows Twilio settings only in Generic CRM", async () => {
    const genericView = renderSettings({
      authValue: {
        tenant: baseTenant,
        user: { role: "ADMIN" },
        setTenant: vi.fn(),
      },
    });
    expect(await screen.findByTestId("generic-twilio-settings")).toBeInTheDocument();
    genericView.unmount();

    const wellnessTenant = { ...baseTenant, vertical: "wellness" };
    fetchApiMock.mockImplementation(buildDefaultFetch({ tenant: wellnessTenant }));
    renderSettings({
      authValue: {
        tenant: wellnessTenant,
        user: { role: "ADMIN" },
        setTenant: vi.fn(),
      },
    });
    await screen.findByRole("heading", { name: "Organization Settings" });
    expect(screen.queryByTestId("generic-twilio-settings")).not.toBeInTheDocument();
  });

  it("shows Google Maps configuration only to Generic CRM admins", async () => {
    const genericView = renderSettings({
      authValue: {
        tenant: baseTenant,
        user: { role: "ADMIN" },
        setTenant: vi.fn(),
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Integrations", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: /Google Maps.*Manage integration/i }));
    expect(await screen.findByRole("heading", { name: "Google Maps Address Search" })).toBeInTheDocument();
    genericView.unmount();

    const travelTenant = { ...baseTenant, vertical: "travel" };
    fetchApiMock.mockImplementation(buildDefaultFetch({ tenant: travelTenant }));
    renderSettings({
      authValue: {
        tenant: travelTenant,
        user: { role: "ADMIN" },
        setTenant: vi.fn(),
      },
    });
    await screen.findByText(/Configure Google reCAPTCHA v2 checkbox keys for Travel web forms/i);
    expect(screen.queryByRole("heading", { name: "Google Maps Address Search" })).not.toBeInTheDocument();
  });

  it("explains that web form reCAPTCHA requires a v2 checkbox key pair", () => {
    renderSettings({
      authValue: {
        tenant: baseTenant,
        user: { role: "ADMIN" },
        setTenant: vi.fn(),
      },
    });

    expect(
      screen.getByText(/matching Site Key and Secret Key from the same/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /v3 score-based, invisible, Android, and Enterprise keys/i,
      ),
    ).toBeInTheDocument();
  });

  it("keeps Callified fallback credentials blank and opts out of login autofill", async () => {
    const defaultFetch = buildDefaultFetch();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/integrations/callified/config") {
        return Promise.resolve({
          isActive: true,
          apiKey: "••••••••••••••••",
          email: "wellness-user@example.com",
          password: "••••••••••••••••",
          baseUrl: "https://tenant.callified.example.com",
        });
      }
      return defaultFetch(url, opts);
    });

    renderSettings();
    await screen.findByRole("heading", { name: /Callified Integration/i });

    expect(await screen.findByDisplayValue("https://tenant.callified.example.com")).toBeInTheDocument();
    const email = document.getElementById("callified-fallback-email");
    const password = document.getElementById("callified-fallback-password");
    expect(email).toHaveValue("");
    expect(password).toHaveValue("");
    expect(email).toHaveAttribute("autocomplete", "off");
    expect(email).toHaveAttribute("data-form-type", "other");
    expect(password).toHaveAttribute("autocomplete", "new-password");
    expect(password).toHaveAttribute("data-1p-ignore", "true");
    expect(email.closest("form")).toHaveAttribute("autocomplete", "off");
    const passwordToggle = password.parentElement.querySelector("button");
    expect(password).toHaveAttribute("type", "password");
    expect(passwordToggle.querySelector("svg")).toHaveClass("lucide-eye-off");
    fireEvent.click(passwordToggle);
    expect(password).toHaveAttribute("type", "text");
    expect(passwordToggle.querySelector("svg")).toHaveClass("lucide-eye");

    const webhookSecret = screen.getByPlaceholderText("HMAC secret for inbound Callified webhooks");
    const webhookToggle = webhookSecret.parentElement.querySelector("button");
    expect(webhookSecret).toHaveAttribute("type", "password");
    expect(webhookToggle.querySelector("svg")).toHaveClass("lucide-eye-off");
    fireEvent.click(webhookToggle);
    expect(webhookSecret).toHaveAttribute("type", "text");
    expect(webhookToggle.querySelector("svg")).toHaveClass("lucide-eye");
  });

  it("defaults the Wellness Callified base URL and saves an edited URL with the API key", async () => {
    const wellnessTenant = { ...baseTenant, vertical: "wellness" };
    const defaults = buildDefaultFetch({ tenant: wellnessTenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/integrations/callified/config" && !opts?.method) {
        return Promise.resolve({ isActive: false, baseUrl: "https://app.callified.ai" });
      }
      return defaults(url, opts);
    });

    renderSettings({ authValue: { tenant: wellnessTenant, user: { role: "ADMIN" }, setTenant: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Integrations", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: /Callified.*Manage integration/i }));

    const apiKey = await screen.findByLabelText("API Key");
    const baseUrl = screen.getByLabelText("Base URL");
    expect(baseUrl).toHaveValue("https://app.callified.ai");
    expect(baseUrl).toHaveAttribute("placeholder", "https://app.callified.ai");

    fireEvent.change(apiKey, { target: { value: "ck_wellness_example_key" } });
    fireEvent.change(baseUrl, { target: { value: "https://clinic.callified.example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect to Callified" }));

    await waitFor(() => {
      const saved = fetchApiMock.mock.calls.find(
        ([url, options]) => url === "/api/integrations/callified/config" && options?.method === "PUT",
      );
      expect(saved).toBeDefined();
      expect(JSON.parse(saved[1].body)).toEqual({
        apiKey: "ck_wellness_example_key",
        baseUrl: "https://clinic.callified.example.com",
      });
    });
    expect(fetchApiMock.mock.calls.some(([url]) => url === "/api/integrations/connect")).toBe(false);
  });

  it("lets a connected Wellness Callified account save a base URL change without replacing its API key", async () => {
    const wellnessTenant = { ...baseTenant, vertical: "wellness" };
    const defaults = buildDefaultFetch({ tenant: wellnessTenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/integrations/callified/config" && !opts?.method) {
        return Promise.resolve({
          isActive: true,
          apiKey: "••••••••••••••••",
          baseUrl: "https://old.clinic.callified.example.com",
        });
      }
      return defaults(url, opts);
    });

    renderSettings({ authValue: { tenant: wellnessTenant, user: { role: "ADMIN" }, setTenant: vi.fn() } });
    fireEvent.click(screen.getByRole("button", { name: "Integrations", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: /Callified.*Manage integration/i }));

    const baseUrl = await screen.findByLabelText("Base URL");
    expect(baseUrl).toHaveValue("https://old.clinic.callified.example.com");
    fireEvent.change(baseUrl, { target: { value: "https://new.clinic.callified.example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect to Callified" }));

    await waitFor(() => {
      const saved = fetchApiMock.mock.calls.find(
        ([url, options]) => url === "/api/integrations/callified/config" && options?.method === "PUT",
      );
      expect(saved).toBeDefined();
      expect(JSON.parse(saved[1].body)).toEqual({
        apiKey: "••••••••••••••••",
        baseUrl: "https://new.clinic.callified.example.com",
      });
    });
  });

  it("preserves all five Generic Callified inputs and their save payload after section changes", async () => {
    renderSettings({ authValue: { tenant: baseTenant, user: { role: "ADMIN" }, setTenant: vi.fn() } });
    await screen.findByDisplayValue("Acme Corp");
    fireEvent.click(screen.getByRole("button", { name: "Integrations", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: /Callified.*Manage integration/i }));
    const form = screen.getByRole("heading", { name: "Callified Integration" }).closest(".card").querySelector("form");
    const inputs = [...form.querySelectorAll("input")];
    expect(inputs).toHaveLength(5);
    expect(inputs[1]).toHaveValue("https://app.callified.ai");
    const values = ["ck_example_test_key", "https://calls.example.test", "agent@example.test", "example-password", "example-webhook-secret"];
    inputs.forEach((input, index) => fireEvent.change(input, { target: { value: values[index] } }));
    fireEvent.click(screen.getByRole("button", { name: "General", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "Integrations", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: /Callified.*Manage integration/i }));
    inputs.forEach((input, index) => expect(input).toHaveValue(values[index]));
    expect(fetchApiMock.mock.calls.filter(([url]) => url === "/api/integrations/callified/config")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Connect to Callified" }));
    await waitFor(() => {
      const saved = fetchApiMock.mock.calls.find(([url, options]) => url === "/api/integrations/callified/config" && options?.method === "PUT");
      expect(saved).toBeDefined();
      expect(JSON.parse(saved[1].body)).toEqual({ apiKey: values[0], baseUrl: values[1], email: values[2], password: values[3], webhookSecret: values[4] });
    });
  });

  it("omits blank masked fallback credentials when updating another Callified field", async () => {
    const defaultFetch = buildDefaultFetch();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/integrations/callified/config" && (!opts || opts?.silent)) {
        return Promise.resolve({
          isActive: true,
          apiKey: "••••••••••••••••",
          hasFallbackAuth: true,
          baseUrl: "https://old.callified.example.com",
        });
      }
      if (
        url === "/api/integrations/callified/config" &&
        opts?.method === "PUT"
      ) {
        return Promise.resolve({ success: true, isActive: true });
      }
      return defaultFetch(url, opts);
    });

    renderSettings();
    const baseUrl = await screen.findByDisplayValue(
      "https://old.callified.example.com",
    );
    fireEvent.change(baseUrl, {
      target: { value: "https://new.callified.example.com" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Update Configuration/i }),
    );

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) =>
          url === "/api/integrations/callified/config" &&
          opts?.method === "PUT",
      );
      expect(call).toBeDefined();
      const body = JSON.parse(call[1].body);
      expect(body.baseUrl).toBe("https://new.callified.example.com");
      expect(body).not.toHaveProperty("email");
      expect(body).not.toHaveProperty("password");
    });
  });

  it("renders travel admin promotional hosting settings and saves the selected transfer mapping", async () => {
    const user = userEvent.setup();
    const travelTenant = { ...baseTenant, vertical: "travel" };
    const defaultFetch = buildDefaultFetch({ tenant: travelTenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (
        url === "/api/travel/promotional-website" &&
        (!opts || !opts.method || opts.method === "GET")
      ) {
        return Promise.resolve({
          websiteUrl: "https://client.example.com",
          configured: true,
          sftp: {
            protocol: "sftp",
            host: "sftp.client.example.com",
            port: 22,
            username: "deploy",
            hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
            remotePath: "/",
          },
        });
      }
      if (url === "/api/travel/promotional-website" && opts?.method === "PUT") {
        const body = JSON.parse(opts.body);
        return Promise.resolve({
          websiteUrl: body.websiteUrl,
          configured: true,
          sftp: { ...body.sftp, hasPassword: true },
        });
      }
      return defaultFetch(url, opts);
    });

    renderSettings({
      authValue: {
        tenant: travelTenant,
        user: { role: "ADMIN" },
        setTenant: vi.fn(),
      },
    });

    await waitFor(() =>
      expect(
        screen.getByTestId("travel-promotional-website-card"),
      ).toBeInTheDocument(),
    );
    expect(
      screen.getByDisplayValue("https://client.example.com"),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue("/")).toBeInTheDocument();
    expect(screen.getByLabelText("Transfer protocol")).toHaveValue("sftp");
    expect(screen.getByLabelText("SSH host key fingerprint")).toHaveValue(
      `SHA256:${"A".repeat(43)}`,
    );
    expect(
      screen.getByText(/New publishes will sync automatically/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Website hosting" }));
    const host = screen.getByLabelText("Host");
    await user.clear(host);
    await user.type(host, "sftp.updated.example.com");
    await user.click(
      screen.getByRole("button", { name: /Save Hosting Settings/i }),
    );

    await waitFor(() => {
      const save = fetchApiMock.mock.calls.find(
        ([url, opts]) =>
          url === "/api/travel/promotional-website" && opts?.method === "PUT",
      );
      expect(save).toBeTruthy();
      expect(JSON.parse(save[1].body)).toMatchObject({
        websiteUrl: "https://client.example.com",
        sftp: {
          protocol: "sftp",
          host: "sftp.updated.example.com",
          hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
          remotePath: "/",
        },
      });
    });

    await user.click(
      screen.getByRole("button", { name: /Test Transfer Connection/i }),
    );
    await waitFor(() => {
      const testCall = fetchApiMock.mock.calls.find(
        ([url, opts]) =>
          url === "/api/travel/promotional-website/test" &&
          opts?.method === "POST",
      );
      expect(testCall).toBeTruthy();
      expect(JSON.parse(testCall[1].body).sftp).toMatchObject({
        protocol: "sftp",
        host: "sftp.updated.example.com",
        remotePath: "/",
      });
    });
  });

  it("configures tenant SendGrid BYOK without restoring the saved API key", async () => {
    const user = userEvent.setup();
    const travelTenant = { ...baseTenant, vertical: "travel" };
    const defaultFetch = buildDefaultFetch({ tenant: travelTenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (
        url === "/api/travel/email-provider" &&
        (!opts || !opts.method || opts.method === "GET")
      ) {
        return Promise.resolve({
          configured: true,
          source: "tenant",
          fromEmail: "bookings@travel.test",
          fromName: "Acme Travel",
          apiKeyLast4: "****1234",
          fallback: { configured: true, fromEmail: "noreply@crm.test" },
        });
      }
      if (url === "/api/travel/email-provider" && opts?.method === "PUT") {
        const body = JSON.parse(opts.body);
        return Promise.resolve({
          configured: true,
          source: "tenant",
          ...body,
          apiKeyLast4: "****5678",
        });
      }
      return defaultFetch(url, opts);
    });

    renderSettings({
      authValue: {
        tenant: travelTenant,
        user: { role: "ADMIN" },
        setTenant: vi.fn(),
      },
    });

    await waitFor(() =>
      expect(
        screen.getByTestId("travel-email-provider-card"),
      ).toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: "Integrations" }));
    await user.click(screen.getByRole("button", { name: /SendGrid.*Manage integration/i }));
    const sendGridKey = screen.getByLabelText("SendGrid API key");
    expect(sendGridKey).toHaveValue("");
    expect(sendGridKey).toHaveAttribute(
      "type",
      "password",
    );
    const showSendGridKey = screen.getByRole("button", { name: "Show SendGrid API key" });
    expect(showSendGridKey.querySelector("svg")).toHaveClass("lucide-eye-off");
    await user.click(showSendGridKey);
    expect(sendGridKey).toHaveAttribute("type", "text");
    expect(screen.getByRole("button", { name: "Hide SendGrid API key" }).querySelector("svg"))
      .toHaveClass("lucide-eye");
    expect(screen.getByLabelText("Verified sender email")).toHaveValue(
      "bookings@travel.test",
    );
    expect(screen.getByLabelText("Sender name")).toHaveValue("Acme Travel");

    await user.type(
      screen.getByLabelText("SendGrid API key"),
      "SG.updated.key5678",
    );
    await user.clear(screen.getByLabelText("Verified sender email"));
    await user.type(
      screen.getByLabelText("Verified sender email"),
      "hello@acmetrips.test",
    );
    await user.click(screen.getByRole("button", { name: "Update SendGrid" }));

    await waitFor(() => {
      const save = fetchApiMock.mock.calls.find(
        ([url, opts]) =>
          url === "/api/travel/email-provider" && opts?.method === "PUT",
      );
      expect(JSON.parse(save[1].body)).toEqual({
        apiKey: "SG.updated.key5678",
        fromEmail: "hello@acmetrips.test",
        fromName: "Acme Travel",
      });
    });
    expect(notifyObj.success).toHaveBeenCalledWith(
      expect.stringMatching(/Travel CRM SendGrid settings saved/i),
    );
    fireEvent.click(screen.getByRole("button", { name: "All integrations" }));
    expect(await within(screen.getByRole("button", { name: /SendGrid.*Manage integration/i })).findByText("Connected")).toBeInTheDocument();
  });

  it("configures SendGrid from Generic CRM without exposing the backend fallback sender", async () => {
    const user = userEvent.setup();
    const defaultFetch = buildDefaultFetch({ tenant: baseTenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/generic/email-provider" && opts?.method === "PUT") {
        const body = JSON.parse(opts.body);
        return Promise.resolve({ configured: true, source: "tenant", ...body, apiKeyLast4: "****1234" });
      }
      return defaultFetch(url, opts);
    });

    renderSettings({
      authValue: { tenant: baseTenant, user: { role: "ADMIN" }, setTenant: vi.fn() },
    });

    await user.click(await screen.findByRole("button", { name: "Integrations" }));
    await user.click(screen.getByRole("button", { name: /SendGrid.*Manage integration/i }));
    expect(screen.queryByText(/Using backend default:/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use Backend Default" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("SendGrid API key"), {
      target: { value: "SG.generic.secret1234" },
    });
    fireEvent.change(screen.getByLabelText("Verified sender email"), {
      target: { value: "sales@generic.test" },
    });
    fireEvent.change(screen.getByLabelText("Sender name"), {
      target: { value: "Acme Sales" },
    });
    await user.click(screen.getByRole("button", { name: "Save SendGrid" }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      "/api/generic/email-provider",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({
          apiKey: "SG.generic.secret1234",
          fromEmail: "sales@generic.test",
          fromName: "Acme Sales",
        }),
      }),
    ));
    const updateButton = screen.getByRole("button", { name: "Update SendGrid" });
    await waitFor(() => expect(updateButton).toBeDisabled());
    const putCount = fetchApiMock.mock.calls.filter(([url, opts]) => url === "/api/generic/email-provider" && opts?.method === "PUT").length;
    const successToastCount = notifyObj.success.mock.calls.length;
    await user.click(updateButton);
    expect(fetchApiMock.mock.calls.filter(([url, opts]) => url === "/api/generic/email-provider" && opts?.method === "PUT")).toHaveLength(putCount);
    expect(notifyObj.success).toHaveBeenCalledTimes(successToastCount);
  }, 10000);

  it("configures Wellness SendGrid credentials and sender identity without exposing the API key", async () => {
    const user = userEvent.setup();
    const wellnessTenant = { ...baseTenant, vertical: "wellness" };
    const defaults = buildDefaultFetch({ tenant: wellnessTenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/wellness/email-provider" && opts?.method === "PUT") {
        const body = JSON.parse(opts.body);
        return Promise.resolve({
          configured: true,
          source: "tenant",
          fromEmail: body.fromEmail,
          fromName: body.fromName,
          apiKeyLast4: "****1234",
          fallback: { configured: true, fromEmail: "noreply@crm.test" },
        });
      }
      return defaults(url, opts);
    });

    renderSettings({ authValue: { tenant: wellnessTenant, user: { role: "ADMIN" }, setTenant: vi.fn() } });
    await user.click(await screen.findByRole("button", { name: "Integrations" }));
    await user.click(screen.getByRole("button", { name: /SendGrid.*Manage integration/i }));
    expect(screen.getByTestId("wellness-email-provider-card")).toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(([url]) => url === "/api/generic/email-provider" || url === "/api/travel/email-provider")).toBe(false);
    fireEvent.change(screen.getByLabelText("SendGrid API key"), { target: { value: "SG.wellness.secret1234" } });
    fireEvent.change(screen.getByLabelText("Verified sender email"), { target: { value: "appointments@wellness.test" } });
    fireEvent.change(screen.getByLabelText("Sender name"), { target: { value: "Acme Wellness" } });
    await user.click(screen.getByRole("button", { name: "Save SendGrid" }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      "/api/wellness/email-provider",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({
          apiKey: "SG.wellness.secret1234",
          fromEmail: "appointments@wellness.test",
          fromName: "Acme Wellness",
        }),
      }),
    ));
    expect(notifyObj.success).toHaveBeenCalledWith(expect.stringMatching(/Wellness CRM SendGrid settings saved/i));
    expect(screen.getByLabelText("SendGrid API key")).toHaveValue("");
  }, 10000);

  it("reloads Wellness sender details when the active tenant changes and ignores stale responses", async () => {
    const user = userEvent.setup();
    const firstTenant = { ...baseTenant, id: 51, vertical: "wellness" };
    const secondTenant = { ...baseTenant, id: 52, vertical: "wellness" };
    let resolveFirstStatus;
    let providerRequestCount = 0;
    const firstStatus = new Promise((resolve) => { resolveFirstStatus = resolve; });
    const defaults = buildDefaultFetch({ tenant: firstTenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/wellness/email-provider") {
        providerRequestCount += 1;
        if (providerRequestCount === 1) return firstStatus;
        return Promise.resolve({
          configured: true,
          source: "tenant",
          fromEmail: "second@wellness.test",
          fromName: "Second Practice",
          apiKeyLast4: "****2222",
        });
      }
      return defaults(url, opts);
    });

    const settingsPage = (activeTenant) => (
      <AuthContext.Provider value={{ tenant: activeTenant, user: { role: "ADMIN" }, setTenant: vi.fn() }}>
        <MemoryRouter><Settings /></MemoryRouter>
      </AuthContext.Provider>
    );
    const view = render(settingsPage(firstTenant));
    await user.click(await screen.findByRole("button", { name: "Integrations" }));
    await user.click(screen.getByRole("button", { name: /SendGrid.*Manage integration/i }));
    view.rerender(settingsPage(secondTenant));

    await waitFor(() => expect(screen.getByLabelText("Verified sender email")).toHaveValue("second@wellness.test"));
    resolveFirstStatus({
      configured: true,
      source: "tenant",
      fromEmail: "first@wellness.test",
      fromName: "First Practice",
      apiKeyLast4: "****1111",
    });
    await waitFor(() => {
      expect(screen.getByLabelText("Verified sender email")).toHaveValue("second@wellness.test");
      expect(screen.getByLabelText("Sender name")).toHaveValue("Second Practice");
    });
    expect(providerRequestCount).toBe(2);
  }, 10000);

  it("switches the transfer form to FTP and uses port 21", async () => {
    const user = userEvent.setup();
    const travelTenant = { ...baseTenant, vertical: "travel" };
    const defaultFetch = buildDefaultFetch({ tenant: travelTenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (
        url === "/api/travel/promotional-website" &&
        (!opts || !opts.method || opts.method === "GET")
      ) {
        return Promise.resolve({
          websiteUrl: "",
          configured: false,
          sftp: { protocol: "sftp", port: 22, remotePath: "/" },
        });
      }
      return defaultFetch(url, opts);
    });

    renderSettings({
      authValue: {
        tenant: travelTenant,
        user: { role: "ADMIN" },
        setTenant: vi.fn(),
      },
    });

    await waitFor(() =>
      expect(
        screen.getByTestId("travel-promotional-website-card"),
      ).toBeInTheDocument(),
    );
    await user.selectOptions(screen.getByLabelText("Transfer protocol"), "ftp");
    expect(screen.getByLabelText("Port")).toHaveValue(21);
    expect(
      screen.queryByLabelText("Private key (optional)"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText(/Existing website directory/i),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/No remote path is used/i)).toBeInTheDocument();
    expect(
      screen.getByText(/FTP sends credentials without TLS/i),
    ).toBeInTheDocument();
  });

  // 3 — Organization card renders inputs
  it("renders Organization card inputs after tenant load (Name + Slug + Owner Email + Plan)", async () => {
    renderSettings();
    await waitFor(() =>
      expect(screen.getByDisplayValue("Acme Corp")).toBeInTheDocument(),
    );
    expect(screen.getByDisplayValue("acme")).toBeInTheDocument();
    expect(screen.getByDisplayValue("admin@acme.com")).toBeInTheDocument();
    expect(screen.getByDisplayValue("starter")).toBeInTheDocument();
  });

  // 4 — Organization save PUTs name + ownerEmail (not slug)
  it.each(["generic", "wellness"])("saves %s timezone with the Organization settings", async (vertical) => {
    const user = userEvent.setup();
    renderSettings({ authValue: { tenant: { ...baseTenant, vertical }, user: { role: "ADMIN" }, setTenant: vi.fn() } });
    await waitFor(() =>
      expect(screen.getByDisplayValue("Acme Corp")).toBeInTheDocument(),
    );

    const nameInput = screen.getByDisplayValue("Acme Corp");
    await user.clear(nameInput);
    await user.type(nameInput, "Acme Wellness Ltd");
    const timezone = screen.getByLabelText(vertical === "generic" ? "Workspace timezone" : "Organization timezone");
    if (vertical === "wellness") {
      expect(timezone).toHaveValue("India (IST)");
      await user.type(timezone, "UTC");
      expect(screen.getByRole("listbox")).toHaveTextContent("UTC");
      await user.keyboard("{Enter}");
      expect(timezone).toHaveValue("UTC");
      expect(screen.queryByRole("listbox")).toBeNull();
    } else {
      expect(timezone).toHaveValue("Asia/Kolkata");
      await user.selectOptions(timezone, "UTC");
    }

    const saveBtn = screen.getByRole("button", {
      name: /Save Organization Details/i,
    });
    await user.click(saveBtn);

    await waitFor(() => {
      const puts = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          url === "/api/tenants/current" && opts?.method === "PUT",
      );
      expect(puts.length).toBeGreaterThan(0);
      const body = JSON.parse(puts[0][1].body);
      // Slug intentionally not in body — it's read-only.
      expect(body).toEqual({
        name: "Acme Wellness Ltd",
        ownerEmail: "admin@acme.com",
        timezone: "UTC",
      });
      expect("slug" in body).toBe(false);
    });
  });

  it("saves organization details when the blank review redirect has no override", async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (
        url === "/api/tenant-settings/travel.externalReviewUrl" &&
        opts?.method === "DELETE"
      ) {
        return Promise.reject(
          Object.assign(new Error("Tenant setting not found"), { status: 404 }),
        );
      }
      return buildDefaultFetch()(url, opts);
    });

    renderSettings();
    await screen.findByDisplayValue("Acme Corp");
    fireEvent.click(
      screen.getByRole("button", { name: /Save Organization Details/i }),
    );

    await waitFor(() =>
      expect(notifyObj.success).toHaveBeenCalledWith(
        "Organization details updated",
      ),
    );
    expect(fetchApiMock).toHaveBeenCalledWith(
      "/api/tenant-settings/travel.externalReviewUrl",
      expect.objectContaining({ method: "DELETE", silent: true }),
    );
    expect(notifyObj.error).not.toHaveBeenCalled();
  });

  // 5 — Appearance card theme radios
  it("renders the three theme options under the Appearance card and clicking one calls setTheme + notify.success", async () => {
    const user = userEvent.setup();
    renderSettings();
    expect(
      screen.getByRole("heading", { name: "Appearance" }).closest(".card"),
    ).toHaveAttribute("data-tour", "settings-appearance");
    await waitFor(() =>
      expect(screen.getByText("Light mode")).toBeInTheDocument(),
    );
    expect(screen.getByText("Dark mode")).toBeInTheDocument();
    expect(screen.getByText("Based on system preference")).toBeInTheDocument();

    const darkRadio = screen.getByRole("radio", { name: /Dark mode/i });
    await user.click(darkRadio);

    expect(setThemeMock).toHaveBeenCalledWith("dark");
    expect(notifyObj.success).toHaveBeenCalledWith(
      expect.stringMatching(/Theme set to Dark mode/i),
    );
  });

  // 8 — Invite user POSTs
  it("submitting the Invite Team Member form POSTs /api/staff with the selected organization role", async () => {
    const user = userEvent.setup();
    renderSettings();
    await waitFor(() =>
      expect(screen.getByTestId("invite-role-select")).toHaveValue("11"),
    );

    await user.type(screen.getByPlaceholderText(/Full Name/i), "Priya Kapoor");
    await user.type(
      screen.getByPlaceholderText(/Email Address/i),
      "priya@acme.com",
    );
    await user.type(
      screen.getByPlaceholderText(/Temporary Password/i),
      "tempPass123!",
    );

    const submitBtn = screen.getByRole("button", {
      name: /Send Invitation & Create Account/i,
    });
    await user.click(submitBtn);

    await waitFor(() => {
      const posts = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          url === "/api/staff" && opts?.method === "POST",
      );
      expect(posts.length).toBeGreaterThan(0);
      const body = JSON.parse(posts[0][1].body);
      expect(body.name).toBe("Priya Kapoor");
      expect(body.email).toBe("priya@acme.com");
      expect(body.password).toBe("tempPass123!");
      expect(body.role).toBe("USER"); // legacy access tier for the User role
      expect(body.rbacRoleId).toBe(11);
    });
  });

  // 9 — Access Control Roster has been moved to RolesAdmin — Settings must NOT
  // render the roster card or the "Loading team..." copy.
  it("does NOT render the Access Control Roster card (moved to RolesAdmin)", async () => {
    renderSettings();
    await waitFor(() =>
      expect(screen.getByDisplayValue("Acme Corp")).toBeInTheDocument(),
    );
    expect(
      screen.queryByText(/Access Control Roster/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Loading team/i)).not.toBeInTheDocument();
  });

  // 10 — Loading state (initial mount before fetches resolve)
  it('shows the "Loading organization details…" copy before tenant fetch resolves', async () => {
    // Make all fetches hang so the loading state stays visible.
    fetchApiMock.mockImplementation(() => new Promise(() => {}));
    renderSettings();
    expect(
      screen.getByText(/Loading organization details/i),
    ).toBeInTheDocument();
  });

  // 11 — Slug field is read-only
  it("renders the Slug input as read-only with helper text", async () => {
    renderSettings();
    await waitFor(() =>
      expect(screen.getByDisplayValue("acme")).toBeInTheDocument(),
    );
    const slugInput = screen.getByDisplayValue("acme");
    expect(slugInput).toHaveAttribute("readonly");
    expect(slugInput).toHaveAttribute("aria-readonly", "true");
    expect(
      screen.getByText(/Slug is read-only after organization creation/i),
    ).toBeInTheDocument();
  });

  // 12a — Consent Templates does NOT render for generic vertical
  it("does NOT render the Consent Templates card for generic vertical", async () => {
    renderSettings();
    await waitFor(() =>
      expect(screen.getByDisplayValue("Acme Corp")).toBeInTheDocument(),
    );
    expect(screen.queryByText(/Consent Templates/i)).not.toBeInTheDocument();
  });

  // 12b — Consent Templates DOES render when wellness
  it("does NOT render the WhatsApp / Meta Configuration card for travel vertical", async () => {
    fetchApiMock.mockImplementation(
      buildDefaultFetch({ tenant: { ...baseTenant, vertical: "travel" } }),
    );
    renderSettings();
    await waitFor(() =>
      expect(screen.getByDisplayValue("Acme Corp")).toBeInTheDocument(),
    );
    expect(
      screen.queryByRole("heading", {
        name: /WhatsApp \/ Meta Configuration/i,
      }),
    ).not.toBeInTheDocument();
  });

  it('renders the Consent Templates card when tenant.vertical === "wellness"', async () => {
    fetchApiMock.mockImplementation(
      buildDefaultFetch({ tenant: { ...baseTenant, vertical: "wellness" } }),
    );
    renderSettings();
    await waitFor(() =>
      expect(screen.getByTestId("consent-templates-card")).toBeInTheDocument(),
    );
  });
});

// ============================================================================
// EXTENSION WAVE — additional cases covering uncovered card sections:
// Branding (logo placeholder + brand color save), Email Messages (retention
// toggle pins), Notification Preferences
// (category + channel toggles, save, reset), Invite (role-select), Consent
// (create + delete), Public Booking URL copy. Same stable mock pattern;
// preserves the existing describe block above. Pure pin — no SUT changes.
// ============================================================================

describe("<Settings /> — extended card coverage", () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notifyObj.success.mockReset();
    notifyObj.error.mockReset();
    notifyObj.info.mockReset();
    notifyObj.confirm.mockReset();
    notifyObj.confirm.mockImplementation(() => Promise.resolve(true));
    setThemeMock.mockReset();
    fetchApiMock.mockImplementation(buildDefaultFetch());
  });

  // 13 — Branding: blank logo renders the placeholder icon (no <img>)
  it("Branding card shows the placeholder square when no logo is set", async () => {
    renderSettings();
    await waitFor(() =>
      expect(screen.getByText(/^Branding$/)).toBeInTheDocument(),
    );
    // No <img alt="Current logo"> should be present when logoUrl is null.
    expect(screen.queryByAltText(/Current logo/i)).not.toBeInTheDocument();
    // The file input accepts image/* mime types.
    const fileInput = document.querySelector('input[type="file"]');
    expect(fileInput).toBeTruthy();
    expect(fileInput.getAttribute("accept")).toMatch(/image\/png/);
  });

  // 14 — Branding: existing logo URL renders as an <img>
  it('Branding card renders <img alt="Current logo"> when logoUrl is set', async () => {
    fetchApiMock.mockImplementation(
      buildDefaultFetch({
        branding: {
          logoUrl: "https://cdn.example.com/logo.png",
          brandColor: "#265855",
        },
      }),
    );
    renderSettings();
    const img = await screen.findByAltText(/Current logo/i);
    expect(img).toHaveAttribute("src", "https://cdn.example.com/logo.png");
  });

  // 15 — Branding: Save color PUTs /api/wellness/branding/color with valid hex
  it("Save color button PUTs /api/wellness/branding/color with the 6-digit hex", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((url, opts) => {
      const method = opts?.method || "GET";
      if (url === "/api/wellness/branding/color" && method === "PUT") {
        const body = JSON.parse(opts.body);
        return Promise.resolve({ brandColor: body.brandColor });
      }
      return buildDefaultFetch()(url, opts);
    });
    renderSettings();
    await waitFor(() =>
      expect(screen.getByText(/^Branding$/)).toBeInTheDocument(),
    );

    // Both brand color + theme color inputs share the same placeholder — pick first (brand color)
    const hexInputs = screen.getAllByPlaceholderText("#3b82f6");
    const hexInput = hexInputs[0];
    await user.clear(hexInput);
    await user.type(hexInput, "#265855");

    // Both "Save color" buttons exist — first is brand color
    const saveBtns = screen.getAllByRole("button", { name: /Save color/i });
    await user.click(saveBtns[0]);

    await waitFor(() => {
      const puts = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          url === "/api/wellness/branding/color" && opts?.method === "PUT",
      );
      expect(puts.length).toBeGreaterThan(0);
      const body = JSON.parse(puts[0][1].body);
      expect(body).toEqual({ brandColor: "#265855" });
    });
    // Success message rendered
    await waitFor(() =>
      expect(screen.getByText(/Brand color saved/i)).toBeInTheDocument(),
    );
  });

  // 16 — Branding: invalid hex surfaces inline error WITHOUT calling PUT
  it("Save color rejects a non-6-hex value with an inline error and no PUT", async () => {
    const user = userEvent.setup();
    renderSettings();
    await waitFor(() =>
      expect(screen.getByText(/^Branding$/)).toBeInTheDocument(),
    );

    // Pick the first hex input (brand color)
    const hexInputs = screen.getAllByPlaceholderText("#3b82f6");
    await user.clear(hexInputs[0]);
    await user.type(hexInputs[0], "not-a-hex");

    const saveBtns = screen.getAllByRole("button", { name: /Save color/i });
    await user.click(saveBtns[0]);

    await waitFor(() =>
      expect(screen.getByText(/must be a 6-digit hex/i)).toBeInTheDocument(),
    );
    const puts = fetchApiMock.mock.calls.filter(
      ([url, opts]) =>
        url === "/api/wellness/branding/color" && opts?.method === "PUT",
    );
    expect(puts.length).toBe(0);
  });

  // 19 — Email Messages card: retention checkbox is checked when emailRetention !== false
  it("Email Messages retention checkbox reflects tenant.emailRetention state", async () => {
    renderSettings();
    const toggle = await screen.findByTestId("email-retention-toggle");
    expect(toggle).toBeChecked();
  });

  // 20 — Email Messages card: toggling OFF surfaces the warning + PUTs the new value
  it("Toggling email retention OFF PUTs /api/tenants/current with { emailRetention: false } + warning text appears", async () => {
    const user = userEvent.setup();
    renderSettings();
    const toggle = await screen.findByTestId("email-retention-toggle");
    await user.click(toggle);

    await waitFor(() => {
      const puts = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          url === "/api/tenants/current" &&
          opts?.method === "PUT" &&
          JSON.parse(opts.body).emailRetention === false,
      );
      expect(puts.length).toBeGreaterThan(0);
    });
    // Warning text only renders when emailRetention === false in local state
    await waitFor(() =>
      expect(screen.getByText(/Retention is OFF/i)).toBeInTheDocument(),
    );
  });

  // 21 — Notification Preferences: renders the 7 category labels + 4 channel labels
  it("Notification Preferences card renders all 7 categories + 4 channels", async () => {
    renderSettings();
    await waitFor(() =>
      expect(screen.getByText(/Notification Preferences/i)).toBeInTheDocument(),
    );

    // Categories
    expect(screen.getByText("Deals & Opportunities")).toBeInTheDocument();
    expect(screen.getByText("Tasks")).toBeInTheDocument();
    expect(screen.getByText("Support Tickets")).toBeInTheDocument();
    expect(screen.getByText("Leads")).toBeInTheDocument();
    expect(screen.getByText("Approvals")).toBeInTheDocument();
    expect(screen.getByText("Leave Requests")).toBeInTheDocument();
    expect(screen.getByText("Expense Reports")).toBeInTheDocument();

    // Channels (the Callified integration card also has an "Email" fallback
    // label, so use getAllByText to avoid a multiple-match error).
    expect(screen.getByText("In-App Bell")).toBeInTheDocument();
    expect(screen.getByText("Real-Time Updates")).toBeInTheDocument();
    expect(screen.getByText("Browser Push")).toBeInTheDocument();
    expect(screen.getAllByText("Email").length).toBeGreaterThanOrEqual(1);
  });

  it("saves a delivery channel immediately without Save Preferences", async () => {
    const user = userEvent.setup();
    renderSettings();
    const pushCheckbox = await screen.findByRole("checkbox", { name: "Browser Push" });

    await user.click(pushCheckbox);

    await waitFor(() => {
      const put = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === "/api/notifications/preferences" && opts?.method === "PUT",
      );
      expect(put).toBeDefined();
      expect(JSON.parse(put[1].body).channels.push).toBe(true);
    });
    expect(screen.getByText(/Changes save automatically/i)).toBeInTheDocument();
  });

  // 22 — Notification Preferences: Save PUTs /api/notifications/preferences with state
  it("Save Preferences PUTs /api/notifications/preferences with the toggled state", async () => {
    const user = userEvent.setup();
    renderSettings();
    await waitFor(() =>
      expect(screen.getByText(/Notification Preferences/i)).toBeInTheDocument(),
    );

    // Toggle the "Tasks" category off
    const tasksLabel = screen.getByText("Tasks").closest("label");
    const tasksCheckbox = tasksLabel.querySelector('input[type="checkbox"]');
    await user.click(tasksCheckbox);

    const saveBtn = screen.getByRole("button", { name: /Save Preferences/i });
    await user.click(saveBtn);

    await waitFor(() => {
      const puts = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          url === "/api/notifications/preferences" && opts?.method === "PUT",
      );
      expect(puts.length).toBeGreaterThan(0);
      const body = JSON.parse(puts[0][1].body);
      expect(body.categoryToggles.task).toBe(false);
      // Other categories remain on
      expect(body.categoryToggles.deal).toBe(true);
    });
    expect(notifyObj.success).toHaveBeenCalledWith(
      expect.stringMatching(/saved/i),
    );
  });

  // 23 — Notification Preferences: Reset POSTs /api/notifications/preferences/reset
  it("Reset to Defaults POSTs /api/notifications/preferences/reset after confirm", async () => {
    const user = userEvent.setup();
    renderSettings();
    await waitFor(() =>
      expect(screen.getByText(/Notification Preferences/i)).toBeInTheDocument(),
    );

    const resetBtn = screen.getByRole("button", { name: /Reset to Defaults/i });
    await user.click(resetBtn);

    await waitFor(() => {
      const posts = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          url === "/api/notifications/preferences/reset" &&
          opts?.method === "POST",
      );
      expect(posts.length).toBe(1);
    });
    expect(notifyObj.confirm).toHaveBeenCalled();
  });

  // 24 — Invite User: role-select changes POST role to MANAGER
  it("selecting Manager in invite role and submitting POSTs with role=MANAGER and its RBAC role ID", async () => {
    const user = userEvent.setup();
    renderSettings();
    await waitFor(() =>
      expect(screen.getByPlaceholderText(/Full Name/i)).toBeInTheDocument(),
    );

    await user.type(screen.getByPlaceholderText(/Full Name/i), "Vikram Shah");
    await user.type(
      screen.getByPlaceholderText(/Email Address/i),
      "vikram@acme.com",
    );
    await user.type(
      screen.getByPlaceholderText(/Temporary Password/i),
      "pass1234",
    );

    const inviteRoleSelect = await screen.findByTestId("invite-role-select");
    await waitFor(() =>
      expect(
        within(inviteRoleSelect).getByRole("option", { name: "Manager" }),
      ).toHaveValue("12"),
    );
    await user.selectOptions(inviteRoleSelect, "12");

    await user.click(
      screen.getByRole("button", { name: /Send Invitation & Create Account/i }),
    );

    await waitFor(() => {
      const posts = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          url === "/api/staff" && opts?.method === "POST",
      );
      expect(posts.length).toBeGreaterThan(0);
      const body = JSON.parse(posts[posts.length - 1][1].body);
      expect(body.role).toBe("MANAGER");
      expect(body.rbacRoleId).toBe(12);
      expect(body.name).toBe("Vikram Shah");
    });
  });

  it("uses Travel CRM staff roles from the organization role API and assigns a custom role by ID", async () => {
    const user = userEvent.setup();
    const travelTenant = { ...baseTenant, name: "Travel Stall", vertical: "travel" };
    const orgRoles = [
      { id: 21, key: "USER", name: "User", userType: "STAFF", isActive: true },
      { id: 44, key: "VISA_ADVISOR", name: "Visa Advisor", userType: "STAFF", isActive: true },
      { id: 45, key: "CUSTOMER", name: "Customer", userType: "CUSTOMER", isActive: true },
      { id: 46, key: "OLD_STAFF", name: "Archived Role", userType: "STAFF", isActive: false },
    ];
    const defaultFetch = buildDefaultFetch({ tenant: travelTenant });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === "/api/roles" && (opts?.method || "GET") === "GET") {
        return Promise.resolve({ roles: orgRoles, tenantId: 1 });
      }
      return defaultFetch(url, opts);
    });

    renderSettings({
      authValue: {
        user: { role: "ADMIN", isOwner: true, permissions: [] },
        tenant: travelTenant,
        setTenant: vi.fn(),
      },
    });
    await user.click(screen.getByRole("button", { name: "Members" }));
    const roleSelect = await screen.findByTestId("invite-role-select");
    await waitFor(() => expect(roleSelect).toHaveValue("21"));
    expect(
      Array.from(roleSelect.options).map((option) => option.textContent),
    ).toEqual(["User", "Visa Advisor"]);

    await user.selectOptions(roleSelect, "44");
    await user.type(screen.getByPlaceholderText(/Full Name/i), "Ravi Mehta");
    await user.type(
      screen.getByPlaceholderText(/Email Address/i),
      "ravi@travelstall.com",
    );
    await user.type(
      screen.getByPlaceholderText(/Temporary Password/i),
      "tempPass123!",
    );
    await user.click(
      screen.getByRole("button", {
        name: /Send Invitation & Create Account/i,
      }),
    );

    await waitFor(() => {
      const post = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === "/api/staff" && opts?.method === "POST",
      );
      expect(post).toBeTruthy();
      expect(JSON.parse(post[1].body)).toMatchObject({
        name: "Ravi Mehta",
        email: "ravi@travelstall.com",
        role: "USER",
        rbacRoleId: 44,
      });
    });
  });

  // 25/26 — Access Control Roster row controls (role-change PUT + delete) used
  // to live here; the roster moved to the RolesAdmin page (/roles) so those
  // assertions are no longer applicable. The roster's absence from Settings is
  // covered by test 9 above.

  // 27 — Consent Templates (wellness): seeded templates render + Add Template POSTs
  it("wellness Consent Templates card lists seeded rows and Add Template POSTs new row", async () => {
    const user = userEvent.setup();
    const seededTemplates = [
      {
        id: "ct1",
        key: "general",
        label: "General Consent",
        isActive: true,
        isSeed: true,
      },
      {
        id: "ct2",
        key: "aesthetic",
        label: "Aesthetic Procedure Consent",
        isActive: true,
        isSeed: true,
      },
    ];
    fetchApiMock.mockImplementation((url, opts) => {
      const method = opts?.method || "GET";
      if (url === "/api/wellness/consent-templates" && method === "GET") {
        return Promise.resolve(seededTemplates);
      }
      if (url === "/api/wellness/consent-templates" && method === "POST") {
        return Promise.resolve({ ok: true });
      }
      return buildDefaultFetch({
        tenant: { ...baseTenant, vertical: "wellness" },
      })(url, opts);
    });

    renderSettings();
    await waitFor(() =>
      expect(screen.getByTestId("consent-templates-card")).toBeInTheDocument(),
    );

    // Seeded labels render
    expect(screen.getByText("General Consent")).toBeInTheDocument();
    expect(screen.getByText("Aesthetic Procedure Consent")).toBeInTheDocument();
    // (starter) marker appears for seed rows — there are 2
    expect(screen.getAllByText(/\(starter\)/i).length).toBeGreaterThanOrEqual(
      2,
    );

    // Create a new template
    await user.type(
      screen.getByPlaceholderText(/Key \(e\.g\. paediatric\)/i),
      "paediatric",
    );
    await user.type(
      screen.getByPlaceholderText(/Label \(e\.g\. Paediatric Consent\)/i),
      "Paediatric Consent",
    );
    const addBtn = screen.getByRole("button", { name: /Add Template/i });
    await user.click(addBtn);

    await waitFor(() => {
      const posts = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          url === "/api/wellness/consent-templates" && opts?.method === "POST",
      );
      expect(posts.length).toBeGreaterThan(0);
      const body = JSON.parse(posts[0][1].body);
      expect(body.key).toBe("paediatric");
      expect(body.label).toBe("Paediatric Consent");
    });
    expect(notifyObj.success).toHaveBeenCalledWith(
      expect.stringMatching(/Consent template created/i),
    );
  });

  // 28 — Public Booking URL: Copy URL button writes to clipboard
  it("Copy URL button writes the booking URL to navigator.clipboard", async () => {
    const user = userEvent.setup();
    const writeTextMock = vi.fn(() => Promise.resolve());
    // jsdom marks navigator.clipboard as a getter-only prop; redefine the
    // property via Object.defineProperty so the test can inject a writeText
    // spy without TypeError.
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      writable: true,
      configurable: true,
    });

    fetchApiMock.mockImplementation(
      buildDefaultFetch({ tenant: { ...baseTenant, vertical: "wellness" } }),
    );

    renderSettings();
    await waitFor(() =>
      expect(screen.getByDisplayValue("acme")).toBeInTheDocument(),
    );

    const copyBtn = screen.getByRole("button", { name: /Copy URL/i });
    await user.click(copyBtn);

    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(
        expect.stringContaining("/book/acme"),
      );
    });
    expect(notifyObj.success).toHaveBeenCalledWith(
      expect.stringMatching(/copied/i),
    );
  });

  it("does not advertise the wellness booking URL for a generic tenant", async () => {
    renderSettings();
    await waitFor(() =>
      expect(screen.getByDisplayValue("acme")).toBeInTheDocument(),
    );

    expect(screen.queryByText("Public Booking URL")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Copy URL/i })).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue(/\/book\/acme$/i)).not.toBeInTheDocument();
  });
});

// ============================================================================
// EXTENSION WAVE 2 — error-path + boundary coverage. Pins SUT branches not
// previously exercised: failure-revert paths (tenant save / email retention /
// notification prefs load+save), confirm-decline branches (reset declines →
// no POST), boundary disabled states (first stage's Up button), quiet-hours
// selector wiring, consent template toggleActive PUT, and stage-name
// whitespace-only no-op. Each adds an assertion on the SUT-observable
// effect (notify.error / no fetchApi call / DOM state) — no SUT changes.
// ============================================================================

describe("<Settings /> — error paths + boundary states", () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notifyObj.success.mockReset();
    notifyObj.error.mockReset();
    notifyObj.info.mockReset();
    notifyObj.confirm.mockReset();
    notifyObj.confirm.mockImplementation(() => Promise.resolve(true));
    setThemeMock.mockReset();
    fetchApiMock.mockImplementation(buildDefaultFetch());
  });

  // 29 — Tenant save failure → notify.error('Failed to update organization')
  it("Organization save calls notify.error when PUT /api/tenants/current rejects", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((url, opts) => {
      const method = opts?.method || "GET";
      if (url === "/api/tenants/current" && method === "PUT") {
        return Promise.reject(new Error("backend down"));
      }
      return buildDefaultFetch()(url, opts);
    });

    renderSettings();
    await waitFor(() =>
      expect(screen.getByDisplayValue("Acme Corp")).toBeInTheDocument(),
    );

    await user.click(
      screen.getByRole("button", { name: /Save Organization Details/i }),
    );

    await waitFor(() => {
      expect(notifyObj.error).toHaveBeenCalledWith(
        expect.stringMatching(/backend down|Failed to update organization/i),
      );
    });
  });

  // 30 — Email retention toggle FAILURE reverts the checkbox + calls notify.error
  it("toggling email retention reverts the checkbox state when PUT fails", async () => {
    const user = userEvent.setup();
    let putCount = 0;
    fetchApiMock.mockImplementation((url, opts) => {
      const method = opts?.method || "GET";
      if (url === "/api/tenants/current" && method === "PUT") {
        putCount++;
        return Promise.reject(new Error("boom"));
      }
      return buildDefaultFetch()(url, opts);
    });

    renderSettings();
    const toggle = await screen.findByTestId("email-retention-toggle");
    expect(toggle).toBeChecked();
    await user.click(toggle);

    await waitFor(() => expect(putCount).toBeGreaterThan(0));
    await waitFor(() => {
      expect(notifyObj.error).toHaveBeenCalledWith(
        expect.stringMatching(/Failed to update email retention/i),
      );
    });
    // The optimistic flip must be reverted — toggle is checked again.
    await waitFor(() =>
      expect(screen.getByTestId("email-retention-toggle")).toBeChecked(),
    );
  });

  // 31 — Notification Preferences load FAILURE surfaces notify.error +
  // the card does NOT render (loading→null branch via the !prefs guard).
  it("Notification Preferences card calls notify.error when initial GET rejects", async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      const method = opts?.method || "GET";
      if (url === "/api/notifications/preferences" && method === "GET") {
        return Promise.reject(new Error("500"));
      }
      return buildDefaultFetch()(url, opts);
    });

    renderSettings();
    await waitFor(() => {
      expect(notifyObj.error).toHaveBeenCalledWith(
        expect.stringMatching(/Failed to load notification preferences/i),
      );
    });
    // The card returns null when prefs is null, so the section heading is
    // never rendered.
    expect(
      screen.queryByText(/Notification Preferences/i),
    ).not.toBeInTheDocument();
  });

  // 32 — Notification Preferences SAVE FAILURE surfaces notify.error
  it("Save Preferences calls notify.error when PUT /api/notifications/preferences rejects", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((url, opts) => {
      const method = opts?.method || "GET";
      if (url === "/api/notifications/preferences" && method === "PUT") {
        return Promise.reject(new Error("save failed"));
      }
      return buildDefaultFetch()(url, opts);
    });

    renderSettings();
    await waitFor(() =>
      expect(screen.getByText(/Notification Preferences/i)).toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: /Save Preferences/i }));

    await waitFor(() => {
      expect(notifyObj.error).toHaveBeenCalledWith(
        expect.stringMatching(/Failed to save notification preferences/i),
      );
    });
  });

  // 33 — Notification Preferences RESET DECLINE → no POST fires
  it("Reset to Defaults does NOT POST when confirm resolves false", async () => {
    const user = userEvent.setup();
    notifyObj.confirm.mockImplementation(() => Promise.resolve(false));

    renderSettings();
    await waitFor(() =>
      expect(screen.getByText(/Notification Preferences/i)).toBeInTheDocument(),
    );

    await user.click(
      screen.getByRole("button", { name: /Reset to Defaults/i }),
    );

    // Allow any microtasks to settle then verify NO POST fired
    await new Promise((r) => setTimeout(r, 50));
    const posts = fetchApiMock.mock.calls.filter(
      ([url, opts]) =>
        url === "/api/notifications/preferences/reset" &&
        opts?.method === "POST",
    );
    expect(posts.length).toBe(0);
    expect(notifyObj.confirm).toHaveBeenCalled();
  });

  // 34 — Quiet Hours: timezone select changes update the local state and
  // the next Save PUT includes the new timezone value.
  it("Quiet-hours timezone selection is persisted via the next Save Preferences PUT", async () => {
    const user = userEvent.setup();
    renderSettings();
    await waitFor(() =>
      expect(screen.getByText(/Notification Preferences/i)).toBeInTheDocument(),
    );

    const tzSelect = screen.getByRole("combobox", { name: "Timezone", exact: true });
    await user.selectOptions(tzSelect, "America/New_York");

    await user.click(screen.getByRole("button", { name: /Save Preferences/i }));

    await waitFor(() => {
      const puts = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          url === "/api/notifications/preferences" && opts?.method === "PUT",
      );
      expect(puts.length).toBeGreaterThan(0);
      const body = JSON.parse(puts[puts.length - 1][1].body);
      expect(body.timezone).toBe("America/New_York");
    });
  });

  // 36 — Consent Templates: clicking Disable on an active row PUTs
  // /api/wellness/consent-templates/:id with { isActive: false }.
  it("wellness Consent Templates Disable button PUTs the row with { isActive: false }", async () => {
    const user = userEvent.setup();
    const seededTemplates = [
      {
        id: "ct1",
        key: "general",
        label: "General Consent",
        isActive: true,
        isSeed: true,
      },
    ];
    fetchApiMock.mockImplementation((url, opts) => {
      const method = opts?.method || "GET";
      if (url === "/api/wellness/consent-templates" && method === "GET") {
        return Promise.resolve(seededTemplates);
      }
      if (
        /^\/api\/wellness\/consent-templates\/ct1$/.test(url) &&
        method === "PUT"
      ) {
        return Promise.resolve({ ok: true });
      }
      return buildDefaultFetch({
        tenant: { ...baseTenant, vertical: "wellness" },
      })(url, opts);
    });

    renderSettings();
    await waitFor(() =>
      expect(screen.getByTestId("consent-templates-card")).toBeInTheDocument(),
    );

    const disableBtn = await screen.findByRole("button", {
      name: /^Disable$/i,
    });
    await user.click(disableBtn);

    await waitFor(() => {
      const puts = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          /^\/api\/wellness\/consent-templates\/ct1$/.test(url) &&
          opts?.method === "PUT",
      );
      expect(puts.length).toBeGreaterThan(0);
      const body = JSON.parse(puts[0][1].body);
      expect(body).toEqual({ isActive: false });
    });
  });

  // 38 — Empty brand color save sends `brandColor: null` (not the empty string)
  it("Save color with an empty hex sends { brandColor: null } and shows the saved message", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((url, opts) => {
      const method = opts?.method || "GET";
      if (url === "/api/wellness/branding/color" && method === "PUT") {
        const body = JSON.parse(opts.body);
        return Promise.resolve({ brandColor: body.brandColor || null });
      }
      return buildDefaultFetch()(url, opts);
    });

    renderSettings();
    await waitFor(() =>
      expect(screen.getByText(/^Branding$/)).toBeInTheDocument(),
    );

    // hex text input starts empty (branding.brandColor: '' default) — pick brand color (index 0)
    const hexInputs = screen.getAllByPlaceholderText("#3b82f6");
    expect(hexInputs[0].value).toBe("");

    const saveBtns = screen.getAllByRole("button", { name: /Save color/i });
    await user.click(saveBtns[0]);

    await waitFor(() => {
      const puts = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          url === "/api/wellness/branding/color" && opts?.method === "PUT",
      );
      expect(puts.length).toBeGreaterThan(0);
      const body = JSON.parse(puts[0][1].body);
      expect(body).toEqual({ brandColor: null });
    });
  });
});

// ============================================================================
// EXTENSION WAVE 3 — Theme Color column (3rd branding column added in the
// wellness UI revamp). Pins the new /api/wellness/branding/theme-color endpoint
// contract, the "Reset to default" button surface, and the description copy.
// No SUT changes — pure pin against the shipped implementation.
// ============================================================================

describe("<Settings /> — Theme Color branding column", () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notifyObj.success.mockReset();
    notifyObj.error.mockReset();
    notifyObj.info.mockReset();
    notifyObj.confirm.mockReset();
    notifyObj.confirm.mockImplementation(() => Promise.resolve(true));
    setThemeMock.mockReset();
    fetchApiMock.mockImplementation(buildDefaultFetch());
  });

  // 39 — Theme color input renders in the Branding card with the correct
  // description copy (distinguishes it from the brand color input).
  it("renders the Theme color label + input in the Branding card", async () => {
    renderSettings();
    await waitFor(() =>
      expect(screen.getByText(/^Branding$/)).toBeInTheDocument(),
    );
    // The label "Theme color" should appear as a separate column from "Brand color"
    expect(screen.getByText(/Theme color/i)).toBeInTheDocument();
    // Three hex inputs exist: brand-color picker, brand-color text, theme-color text
    // At minimum two text inputs share the #3b82f6 placeholder
    expect(
      screen.getAllByPlaceholderText("#3b82f6").length,
    ).toBeGreaterThanOrEqual(2);
  });

  // 40 — Save theme color PUTs /api/wellness/branding/theme-color with valid hex
  it("Save color (theme) PUTs /api/wellness/branding/theme-color with the 6-digit hex", async () => {
    const user = userEvent.setup();
    renderSettings();
    await waitFor(() =>
      expect(screen.getByText(/Theme color/i)).toBeInTheDocument(),
    );

    // The theme hex input is the second text input with placeholder #3b82f6
    const hexInputs = screen.getAllByPlaceholderText("#3b82f6");
    const themeHexInput = hexInputs[hexInputs.length - 1];

    await user.clear(themeHexInput);
    await user.type(themeHexInput, "#A07C4A");

    // Multiple "Save color" buttons — theme one is the last
    const saveBtns = screen.getAllByRole("button", { name: /Save color/i });
    await user.click(saveBtns[saveBtns.length - 1]);

    await waitFor(() => {
      const puts = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          url === "/api/wellness/branding/theme-color" &&
          opts?.method === "PUT",
      );
      expect(puts.length).toBeGreaterThan(0);
      const body = JSON.parse(puts[0][1].body);
      expect(body).toHaveProperty("themeColor");
      expect(body.themeColor).toMatch(/^#[0-9a-fA-F]{6}$/);
    });
  });

  // 41 — "Reset to default" (exact text, lowercase d) is the theme-color reset button.
  // It must be absent when themeColor is falsy (null or empty string).
  // Note: "Reset to Defaults" (capital D, plural) is the Notification Prefs button —
  // a different element. We use exact-text matching to tell them apart.
  it('"Reset to default" button is absent when themeColor is null/empty', async () => {
    fetchApiMock.mockImplementation(
      buildDefaultFetch({
        branding: { logoUrl: null, brandColor: "", themeColor: null },
      }),
    );
    renderSettings();
    await waitFor(() =>
      expect(screen.getByText(/^Branding$/)).toBeInTheDocument(),
    );
    // queryAllByRole + exact text filter — avoids false-match with "Reset to Defaults"
    const exactReset = screen
      .queryAllByRole("button")
      .filter((btn) => btn.textContent.trim() === "Reset to default");
    expect(exactReset).toHaveLength(0);
  });

  it('"Reset to default" button IS rendered when branding.themeColor is a non-empty string', async () => {
    fetchApiMock.mockImplementation(
      buildDefaultFetch({
        branding: { logoUrl: null, brandColor: "", themeColor: "#A07C4A" },
      }),
    );
    renderSettings();
    await waitFor(() => {
      const btns = screen
        .queryAllByRole("button")
        .filter((btn) => btn.textContent.trim() === "Reset to default");
      expect(btns).toHaveLength(1);
    });
  });

  // 42 — Reset to default PUTs /api/wellness/branding/theme-color with { themeColor: null }
  it('"Reset to default" PUTs theme-color endpoint with { themeColor: null }', async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((url, opts) => {
      const method = opts?.method || "GET";
      if (url === "/api/wellness/branding/theme-color" && method === "PUT") {
        return Promise.resolve({ themeColor: null });
      }
      return buildDefaultFetch({
        branding: { logoUrl: null, brandColor: "", themeColor: "#A07C4A" },
      })(url, opts);
    });

    renderSettings();
    const resetBtn = await screen.findByText("Reset to default");
    await user.click(resetBtn);

    await waitFor(() => {
      const puts = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          url === "/api/wellness/branding/theme-color" &&
          opts?.method === "PUT",
      );
      expect(puts.length).toBeGreaterThan(0);
      const body = JSON.parse(puts[0][1].body);
      expect(body).toEqual({ themeColor: null });
    });
  });

  // 43 — Reset to default shows the "Reset to logo default." success message
  it('"Reset to default" surfaces the reset success message after PUT resolves', async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((url, opts) => {
      const method = opts?.method || "GET";
      if (url === "/api/wellness/branding/theme-color" && method === "PUT") {
        return Promise.resolve({ themeColor: null });
      }
      return buildDefaultFetch({
        branding: { logoUrl: null, brandColor: "", themeColor: "#A07C4A" },
      })(url, opts);
    });

    renderSettings();
    const resetBtn = await screen.findByText("Reset to default");
    await user.click(resetBtn);

    await waitFor(() =>
      expect(screen.getByText(/Reset to logo default/i)).toBeInTheDocument(),
    );
  });
});
