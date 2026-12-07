import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import SuperAdminPageVisibility from "../pages/superadmin/SuperAdminPageVisibility";
import { superAdminFetch } from "../utils/superAdminApi";

const superAdminStyles = readFileSync(
  resolve(process.cwd(), "src/pages/superadmin/super-admin.css"),
  "utf8",
);

vi.mock("../utils/superAdminApi", () => ({ superAdminFetch: vi.fn() }));

const tenants = [
  { tenantId: 1, organization: "Acme Generic", vertical: "generic" },
  { tenantId: 2, organization: "Enhanced Wellness", vertical: "wellness" },
  { tenantId: 3, organization: "Travel Stall", vertical: "travel" },
];

const visibilityById = {
  1: {
    tenant: { id: 1, name: "Acme Generic", vertical: "generic" },
    vertical: "generic",
    hiddenPaths: ["/marketing"],
    pages: [
      { path: "/home", label: "Home", category: "Core" },
      { path: "/dashboard", label: "Dashboard", category: "Core" },
      { path: "/quotes", label: "Quotes", category: "Finance" },
      { path: "/marketing", label: "Marketing", category: "CRM" },
      { path: "/notifications", label: "Notifications", category: "User" },
      {
        path: "/notification-settings",
        label: "Notification Settings",
        category: "User",
      },
      { path: "/contacts", label: "Contacts", category: "CRM" },
    ],
  },
  2: {
    tenant: { id: 2, name: "Enhanced Wellness", vertical: "wellness" },
    vertical: "wellness",
    hiddenPaths: [],
    pages: [
      { path: "/home", label: "Home", category: "Core" },
      { path: "/wellness", label: "Wellness Dashboard", category: "Core" },
      {
        path: "/wellness/appointments",
        label: "Appointments",
        category: "Clinical",
      },
      {
        path: "/wellness/whatsapp",
        label: "WhatsApp",
        category: "Communication",
        description:
          "Control access to the WhatsApp Chatbox, Campaigns, Templates, and Automation.",
      },
      { path: "/notifications", label: "Notifications", category: "User" },
    ],
  },
  3: {
    tenant: { id: 3, name: "Travel Stall", vertical: "travel" },
    vertical: "travel",
    hiddenPaths: [],
    pages: [
      { path: "/home", label: "Home", category: "Core" },
      { path: "/travel", label: "Travel Dashboard", category: "Core" },
      { path: "/travel/links", label: "Links", category: "Administration" },
      { path: "/travel/reviews", label: "Reviews", category: "Communication" },
    ],
  },
};

beforeEach(() => {
  superAdminFetch.mockReset();
  superAdminFetch.mockImplementation((path, options) => {
    if (path === "/tenant-management/tenants")
      return Promise.resolve({ tenants });
    const id = path.match(/tenants\/(\d+)\/page-visibility/)?.[1];
    if (options?.method === "PUT") return Promise.resolve(visibilityById[id]);
    return Promise.resolve(visibilityById[id]);
  });
});

describe("SuperAdminPageVisibility", () => {
  test("selects a different scoped matrix palette when the document theme changes", async () => {
    const style = document.createElement("style");
    style.textContent = superAdminStyles;
    document.head.appendChild(style);

    const { container } = render(<SuperAdminPageVisibility />);
    await screen.findByRole("rowheader", { name: /Acme Generic/ });

    const page = container.querySelector(".super-admin-page-visibility");
    const paletteProperties = [
      "--page-visibility-text",
      "--page-visibility-border",
      "--page-visibility-surface",
      "--page-visibility-header-surface",
      "--page-visibility-enabled-surface",
      "--page-visibility-surface-muted",
      "--page-visibility-button-surface",
    ];

    document.documentElement.dataset.theme = "light";
    const lightPalette = paletteProperties.map((property) =>
      getComputedStyle(page).getPropertyValue(property).trim(),
    );

    document.documentElement.dataset.theme = "dark";
    const darkPalette = paletteProperties.map((property) =>
      getComputedStyle(page).getPropertyValue(property).trim(),
    );

    expect(lightPalette).toEqual([
      "#111827",
      "#e5e7eb",
      "#ffffff",
      "#f3f4f6",
      "#ecfdf5",
      "#f8fafc",
      "#111827",
    ]);
    expect(darkPalette).toEqual([
      "#f1f5ff",
      "#30394a",
      "#16181d",
      "#1d222b",
      "#122b24",
      "#202631",
      "#f1f5f9",
    ]);
    darkPalette.forEach((color, index) =>
      expect(color, paletteProperties[index]).not.toBe(lightPalette[index]),
    );

    style.remove();
    delete document.documentElement.dataset.theme;
  });

  test("routes every visible matrix surface through the scoped theme palette", () => {
    const style = document.createElement("style");
    style.textContent = superAdminStyles;
    document.head.appendChild(style);
    const rules = Array.from(style.sheet.cssRules);
    const normalizedSelector = (selector) =>
      selector.replace(/\s+/g, " ").trim();
    const declaration = (selector, property) =>
      [...rules]
        .reverse()
        .find(
          (rule) =>
            normalizedSelector(rule.selectorText || "") ===
            normalizedSelector(selector),
        )
        ?.style.getPropertyValue(property)
        .trim();

    const consumers = [
      [
        ".super-admin-page-visibility__title",
        "color",
        "var(--page-visibility-text)",
      ],
      [
        ".super-admin-page-visibility__description",
        "color",
        "var(--page-visibility-muted)",
      ],
      [
        ".super-admin-page-visibility__refresh",
        "background",
        "var(--page-visibility-surface)",
      ],
      [
        ".super-admin-page-visibility__message.is-success",
        "background",
        "var(--page-visibility-success-surface)",
      ],
      [
        ".super-admin-page-visibility__message.is-error",
        "background",
        "var(--page-visibility-error-surface)",
      ],
      [
        ".page-visibility-matrix-shell",
        "background",
        "var(--page-visibility-surface)",
      ],
      [
        ".page-visibility-matrix-toolbar",
        "background",
        "var(--page-visibility-surface)",
      ],
      [
        ".page-visibility-matrix-toolbar select",
        "background",
        "var(--page-visibility-surface)",
      ],
      [
        ".page-visibility-matrix-toolbar .super-admin-page-visibility__search-control",
        "background",
        "var(--page-visibility-surface)",
      ],
      [
        ".page-visibility-matrix th,\n.page-visibility-matrix td",
        "background",
        "var(--page-visibility-surface)",
      ],
      [
        ".page-visibility-matrix thead th",
        "background",
        "var(--page-visibility-header-surface)",
      ],
      [
        ".page-visibility-matrix__organization-cell",
        "background",
        "var(--page-visibility-surface)",
      ],
      [
        ".page-visibility-matrix td.is-enabled",
        "background",
        "var(--page-visibility-enabled-surface)",
      ],
      [
        ".page-visibility-matrix td.is-hidden",
        "background",
        "var(--page-visibility-surface-muted)",
      ],
      [
        ".page-visibility-matrix td.is-unavailable",
        "background",
        "var(--page-visibility-unavailable-surface)",
      ],
      [
        ".page-visibility-matrix-footer",
        "background",
        "var(--page-visibility-surface)",
      ],
      [
        ".page-visibility-matrix-footer button",
        "background",
        "var(--page-visibility-button-surface)",
      ],
    ];

    consumers.forEach(([selector, property, expected]) => {
      expect(declaration(selector, property), `${selector} ${property}`).toBe(
        expected,
      );
    });

    style.remove();
  });

  test("uses a scrollable matrix with sticky module headers and organization column", () => {
    expect(superAdminStyles).toMatch(
      /\.page-visibility-matrix-scroll\s*\{[^}]*overflow: auto;[^}]*scrollbar-gutter: stable;/,
    );
    expect(superAdminStyles).toMatch(
      /\.page-visibility-matrix thead th\s*\{[^}]*position: sticky;[^}]*top: 0;/,
    );
    expect(superAdminStyles).toMatch(
      /\.page-visibility-matrix__organization-heading,[\s\S]*?\.page-visibility-matrix__organization-cell\s*\{[^}]*position: sticky;[^}]*left: 0;/,
    );
  });

  test("shows organization rows and the selected vertical's modules side by side", async () => {
    render(<SuperAdminPageVisibility />);

    expect(
      await screen.findByRole("rowheader", { name: /Acme Generic/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: /Quotes/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("rowheader", { name: /Enhanced Wellness/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("rowheader", { name: /Travel Stall/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("columnheader", { name: /^Home/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("columnheader", { name: /Notification/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("columnheader", { name: /Contacts/ }),
    ).not.toBeInTheDocument();
  });

  test("filters organizations and module columns by vertical", async () => {
    render(<SuperAdminPageVisibility />);
    await screen.findByRole("rowheader", { name: /Acme Generic/ });

    expect(
      screen.queryByRole("option", { name: "All verticals" }),
    ).not.toBeInTheDocument();

    fireEvent.change(
      screen.getByRole("combobox", {
        name: "Filter organizations by vertical",
      }),
      { target: { value: "wellness" } },
    );

    expect(
      screen.getByRole("rowheader", { name: /Enhanced Wellness/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("rowheader", { name: /Acme Generic/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: /Appointments/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("columnheader", { name: /Quotes/ }),
    ).not.toBeInTheDocument();
  });

  test("includes Links in the Travel page visibility catalog", async () => {
    render(<SuperAdminPageVisibility />);
    await screen.findByRole("rowheader", { name: /Acme Generic/ });
    fireEvent.change(
      screen.getByRole("combobox", {
        name: "Filter organizations by vertical",
      }),
      {
        target: { value: "travel" },
      },
    );

    expect(
      screen.getByRole("rowheader", { name: /Travel Stall/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: /Links\/travel\/links/ }),
    ).toBeInTheDocument();
  });

  test("lets Super Admin hide the complete Wellness WhatsApp workspace", async () => {
    render(<SuperAdminPageVisibility />);
    await screen.findByRole("rowheader", { name: /Acme Generic/ });
    fireEvent.change(
      screen.getByRole("combobox", {
        name: "Filter organizations by vertical",
      }),
      {
        target: { value: "wellness" },
      },
    );

    const whatsapp = screen.getByRole("checkbox", {
      name: "Enhanced Wellness WhatsApp visibility",
    });
    expect(whatsapp).toBeChecked();
    fireEvent.click(whatsapp);
    expect(whatsapp).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Save Visibility" }));

    await waitFor(() =>
      expect(superAdminFetch).toHaveBeenCalledWith(
        "/tenant-management/tenants/2/page-visibility",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ hiddenPaths: ["/wellness/whatsapp"] }),
        }),
      ),
    );
  });

  test("filters module columns by checked or unchecked visibility", async () => {
    render(<SuperAdminPageVisibility />);
    await screen.findByRole("rowheader", { name: /Acme Generic/ });
    const visibilityFilter = screen.getByRole("combobox", {
      name: "Filter modules by visibility",
    });

    fireEvent.change(visibilityFilter, { target: { value: "unchecked" } });
    expect(
      screen.getByRole("columnheader", { name: /Marketing/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("columnheader", { name: /Quotes/ }),
    ).not.toBeInTheDocument();

    fireEvent.change(visibilityFilter, { target: { value: "checked" } });
    expect(
      screen.getByRole("columnheader", { name: /Quotes/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("columnheader", { name: /Marketing/ }),
    ).not.toBeInTheDocument();
  });

  test("uses a module header checkbox to select that page for every visible organization", async () => {
    const secondGeneric = {
      tenantId: 4,
      organization: "Beta Generic",
      vertical: "generic",
    };
    const secondVisibility = {
      ...visibilityById[1],
      tenant: { id: 4, name: "Beta Generic", vertical: "generic" },
      hiddenPaths: ["/quotes"],
    };
    superAdminFetch.mockImplementation((path, options) => {
      if (path === "/tenant-management/tenants")
        return Promise.resolve({ tenants: [tenants[0], secondGeneric] });
      const id = path.match(/tenants\/(\d+)\/page-visibility/)?.[1];
      if (options?.method === "PUT")
        return Promise.resolve(
          id === "4" ? secondVisibility : visibilityById[1],
        );
      return Promise.resolve(id === "4" ? secondVisibility : visibilityById[1]);
    });
    render(<SuperAdminPageVisibility />);

    const acmeQuotes = await screen.findByRole("checkbox", {
      name: "Acme Generic Quotes visibility",
    });
    const betaQuotes = screen.getByRole("checkbox", {
      name: "Beta Generic Quotes visibility",
    });
    expect(acmeQuotes).toBeChecked();
    expect(betaQuotes).not.toBeChecked();

    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Toggle Quotes for all organizations",
      }),
    );
    expect(acmeQuotes).toBeChecked();
    expect(betaQuotes).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Save Visibility" }));

    await waitFor(() =>
      expect(superAdminFetch).toHaveBeenCalledWith(
        "/tenant-management/tenants/4/page-visibility",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ hiddenPaths: [] }),
        }),
      ),
    );
  });

  test("keeps required modules locked and saves changes through the existing tenant endpoint", async () => {
    render(<SuperAdminPageVisibility />);
    const dashboard = await screen.findByRole("checkbox", {
      name: "Acme Generic Dashboard visibility",
    });
    const quotes = screen.getByRole("checkbox", {
      name: "Acme Generic Quotes visibility",
    });

    expect(dashboard).toBeDisabled();
    expect(
      screen.getByRole("checkbox", {
        name: "Toggle Dashboard for all organizations",
      }),
    ).toBeDisabled();
    expect(quotes).toBeChecked();
    fireEvent.click(quotes);
    fireEvent.click(screen.getByRole("button", { name: "Save Visibility" }));

    await waitFor(() =>
      expect(superAdminFetch).toHaveBeenCalledWith(
        "/tenant-management/tenants/1/page-visibility",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ hiddenPaths: ["/marketing", "/quotes"] }),
        }),
      ),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Page visibility updated for 1 organization.",
    );
  });
});
