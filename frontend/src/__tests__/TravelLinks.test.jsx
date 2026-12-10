import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import TravelLinks from "../pages/travel/Links";
import { AuthContext } from "../App";
import { fetchApi } from "../utils/api";

const notify = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const linkStyles = readFileSync(
  resolve(process.cwd(), "src/pages/travel/Links.css"),
  "utf8",
);

vi.mock("../utils/api", () => ({ fetchApi: vi.fn() }));
vi.mock("../utils/notify", () => ({ useNotify: () => notify }));

function renderPage(initialEntry = "/travel/links") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AuthContext.Provider
        value={{
          tenant: { slug: "travelstall", vertical: "travel" },
          user: { userId: 1, role: "ADMIN" },
        }}
      >
        <TravelLinks />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  fetchApi.mockReset();
  notify.success.mockReset();
  notify.error.mockReset();
  fetchApi.mockImplementation((url) => {
    if (url.includes("diagnostic-public-forms/tmc"))
      return Promise.resolve({ form: { isPublished: true } });
    if (url.includes("diagnostic-public-forms/"))
      return Promise.resolve({ form: { isPublished: false } });
    if (url === "/api/travel/meeting-forms") {
      return Promise.resolve([
        {
          id: 9,
          name: "Book a consultation",
          publicKey: "meeting-public-key",
          createZoom: true,
          isActive: true,
        },
        {
          id: 10,
          name: "Disabled meeting",
          publicKey: "meeting-disabled",
          createZoom: false,
          isActive: true,
        },
      ]);
    }
    if (url === "/api/landing-pages") {
      return Promise.resolve([
        {
          id: 22,
          title: "School trip page",
          status: "PUBLISHED",
          subBrand: "tmc",
        },
        { id: 23, title: "Draft trip page", status: "DRAFT", subBrand: "tmc" },
        {
          id: 24,
          title: "Published generic page",
          status: "PUBLISHED",
          subBrand: "generic",
        },
      ]);
    }
    return Promise.resolve([]);
  });
});

describe("TravelLinks", () => {
  it("shows the dashboard back link only for dashboard-origin navigation", async () => {
    const { unmount } = renderPage({
      pathname: "/travel/links",
      state: { fromTravelDashboard: true },
    });

    expect(
      await screen.findByRole("link", { name: "Back to dashboard" }),
    ).toHaveAttribute("href", "/travel");

    unmount();
    renderPage();
    expect(
      screen.queryByRole("link", { name: "Back to dashboard" }),
    ).not.toBeInTheDocument();
  });

  it("shows reusable public forms and published travel pages with current-origin URLs", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", { name: "Links" }),
    ).toBeInTheDocument();
    expect(
      screen
        .getByRole("heading", { name: "TMC catalogue request" })
        .closest("article")
        .querySelector("a").href,
    ).toBe(
      `${window.location.origin}/tmc/catalogue-form/tmc?tenant=travelstall`,
    );
    expect(
      screen
        .getByRole("heading", { name: "TMC readiness assessment" })
        .closest("article")
        .querySelector("a").href,
    ).toBe(`${window.location.origin}/p/tmc/readiness?tenant=travelstall`);
    expect(
      screen.getByRole("heading", { name: "Teacher registration" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Travel customer portal" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "TMC teacher portal" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "TMC parent portal" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Portal access" }),
    ).not.toBeInTheDocument();

    expect(
      await screen.findByRole("heading", {
        name: "TMC (School trips) diagnostic form",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Published")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Travel enquiry" }),
    ).not.toBeInTheDocument();
    expect(fetchApi).not.toHaveBeenCalledWith("/api/forms?scope=travel", {
      silent: true,
    });
    expect(
      screen.getByRole("heading", { name: "Book a consultation" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Disabled meeting" }),
    ).not.toBeInTheDocument();
    expect(
      screen
        .getByRole("heading", { name: "School trip page" })
        .closest("article")
        .querySelector("a").pathname,
    ).toBe("/trips/22");
    expect(
      screen.queryByRole("heading", { name: "Draft trip page" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Published generic page" }),
    ).not.toBeInTheDocument();
  });

  it("filters available links by their title, description, or URL", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Links" });

    fireEvent.change(screen.getByRole("searchbox", { name: "Search links" }), {
      target: { value: "consultation" },
    });

    expect(
      screen.getByRole("heading", { name: "Book a consultation" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "TMC catalogue request" }),
    ).not.toBeInTheDocument();
  });

  it("shows contextual tooltips for search, form status, and link actions", async () => {
    renderPage();

    const search = screen.getByRole("searchbox", { name: "Search links" });
    expect(search).toHaveAttribute(
      "data-icon-tip",
      "Search by link name, description, or URL.",
    );

    const formHeading = await screen.findByRole("heading", {
      name: "TMC (School trips) diagnostic form",
    });
    const formCard = formHeading.closest("article");
    expect(formHeading).toHaveAttribute("data-tip-gap", "8");
    expect(linkStyles).toMatch(
      /\.travel-links__card-title h3\s*\{[^}]*width:\s*fit-content/s,
    );
    expect(within(formCard).getByText("Published")).toHaveAttribute(
      "data-icon-tip",
      "This public diagnostic form is published and ready to share.",
    );
    expect(
      within(formCard).getByRole("button", { name: "Copy link" }),
    ).toHaveAttribute(
      "data-icon-tip",
      "Copy this reusable link to the clipboard.",
    );
    expect(
      within(formCard).getByRole("link", { name: "Open" }),
    ).toHaveAttribute("data-icon-tip", "Open this link in a new tab.");

    vi.spyOn(search, "getBoundingClientRect").mockReturnValue({
      left: 20,
      width: 250,
      top: 10,
      bottom: 50,
    });
    fireEvent.pointerOver(search);
    expect(
      await screen.findByText("Search by link name, description, or URL."),
    ).toHaveAttribute("aria-hidden", "true");
  });

  it("copies a reusable URL and uses fluid responsive card breakpoints", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    renderPage();
    const card = await screen
      .findByRole("heading", { name: "TMC readiness assessment" })
      .then((heading) => heading.closest("article"));
    fireEvent.click(within(card).getByRole("button", { name: "Copy link" }));

    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        `${window.location.origin}/p/tmc/readiness?tenant=travelstall`,
      ),
    );
    expect(notify.success).toHaveBeenCalledWith("Link copied to clipboard");
    expect(linkStyles).toMatch(
      /grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*390px\),\s*1fr\)\)/,
    );
    expect(linkStyles).toMatch(/@media\s*\(max-width:\s*700px\)/);
    expect(linkStyles).toMatch(/@media\s*\(max-width:\s*420px\)/);
    expect(linkStyles).toContain("var(--surface-color");
    expect(linkStyles).toContain("var(--text-primary");
    expect(linkStyles).toContain("var(--primary-color");
  });
});
