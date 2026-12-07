import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import TmcCataloguePublicForm from "../pages/public/TmcCataloguePublicForm";

const API_ROOT = "/api/portal/tmc/public/catalogues/travel-stall";
const catalogues = [
  {
    driveFileId: "pdf-nepal",
    fileName: "Nepal School Trip.pdf",
    folderPath: "TMC/Schools",
    indexed: true,
    driveViewLink: "https://drive.google.com/file/d/pdf-nepal/view",
  },
  {
    driveFileId: "pdf-mysore",
    fileName: "Mysore Heritage.pdf",
    folderPath: "TMC/Schools",
    indexed: false,
    driveViewLink: "https://drive.google.com/file/d/pdf-mysore/view",
  },
];

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

function renderForm(
  initialEntry = "/tmc/catalogue-form/tmc?tenant=travel-stall",
) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route
          path="/tmc/catalogue-form/:tenantSlug"
          element={<TmcCataloguePublicForm />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe("TmcCataloguePublicForm", () => {
  afterEach(() => vi.restoreAllMocks());

  it("loads the shared TMC catalogue library and submits a public selection", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((url, options = {}) => {
        if (url === API_ROOT) {
          return Promise.resolve(
            jsonResponse({
              tenant: { slug: "travel-stall", name: "Travel Stall" },
              connected: true,
              catalogues,
            }),
          );
        }
        if (url === `${API_ROOT}/response` && options.method === "POST") {
          return Promise.resolve(jsonResponse({ ok: true }, 201));
        }
        return Promise.resolve(
          jsonResponse({ error: "Unexpected request" }, 404),
        );
      });

    renderForm();

    expect(
      await screen.findByRole("heading", {
        name: "Travel Stall catalogue request",
      }),
    ).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledWith(API_ROOT);
    expect(screen.getByRole("main").firstElementChild.style.width).toBe("100%");
    const responsiveStyles = document.querySelector(
      "style[data-tmc-public-form-styles]",
    );
    expect(responsiveStyles).toHaveTextContent("@media (max-width: 600px)");
    expect(responsiveStyles).toHaveTextContent("height: auto !important");
    expect(responsiveStyles).toHaveTextContent("overflow: visible !important");
    expect(responsiveStyles).toHaveTextContent(
      ".tmc-public-form-catalogue-controls button",
    );
    expect(responsiveStyles).toHaveTextContent("width: 100% !important");
    expect(responsiveStyles).toHaveTextContent(
      ".tmc-public-form-catalogues [data-tmc-public-catalogue-scroll]",
    );
    expect(responsiveStyles).toHaveTextContent("@media (max-height: 720px)");
    expect(responsiveStyles).toHaveTextContent(
      "--tmc-public-card-height: 182px",
    );
    expect(responsiveStyles).toHaveTextContent(
      "--tmc-public-card-height: 184px",
    );
    expect(
      screen.queryByText(
        "Tell us who is making this catalogue request. No teacher portal account is needed.",
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Your details" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: /Name/ }),
    ).not.toBeInTheDocument();
    const catalogueSection = screen.getByRole("region", {
      name: "Available catalogues",
    });
    const catalogueTitleRow = catalogueSection.querySelector(
      "[data-tmc-public-catalogue-title='true']",
    );
    const catalogueControls = catalogueSection.querySelector(
      "[data-tmc-public-catalogue-controls='true']",
    );
    expect(catalogueTitleRow).toContainElement(
      within(catalogueSection).getByRole("heading", {
        name: "Available catalogues",
      }),
    );
    expect(catalogueControls.style.justifyContent).toBe("space-between");
    const searchInput = within(catalogueSection).getByRole("textbox", {
      name: "Search catalogues",
    });
    expect(searchInput.closest("label").style.maxWidth).toBe("420px");
    expect(catalogueControls).toContainElement(searchInput);
    expect(catalogueTitleRow).not.toContainElement(searchInput);
    const scrollRegion = catalogueSection.querySelector(
      "[data-tmc-public-catalogue-scroll='true']",
    );
    expect(scrollRegion).toBeInTheDocument();
    expect(scrollRegion.style.overflowY).toBe("auto");
    expect(scrollRegion.style.minHeight).toBe("0px");
    expect(scrollRegion).toContainElement(
      screen.getByText("Nepal School Trip.pdf"),
    );
    expect(scrollRegion).not.toContainElement(searchInput);
    expect(screen.getByRole("main").style.overflow).toBe("hidden");
    expect(screen.getByText("Mysore Heritage.pdf")).toBeInTheDocument();
    const nepalCard = screen
      .getByText("Nepal School Trip.pdf")
      .closest("article");
    fireEvent.click(
      within(nepalCard).getByRole("checkbox", {
        name: "Select Nepal School Trip.pdf",
      }),
    );
    const submitButton = screen.getByRole("button", {
      name: "Submit 1 selected catalogue",
    });
    expect(submitButton.style.width).toBe("136px");
    expect(catalogueControls).toContainElement(submitButton);
    expect(scrollRegion).not.toContainElement(submitButton);
    fireEvent.click(submitButton);
    const detailsDialog = await screen.findByRole("dialog", {
      name: "Your details",
    });
    expect(fetchSpy).not.toHaveBeenCalledWith(
      `${API_ROOT}/response`,
      expect.anything(),
    );
    fireEvent.change(
      within(detailsDialog).getByRole("textbox", { name: /Name/ }),
      { target: { value: "Asha Teacher" } },
    );
    fireEvent.change(
      within(detailsDialog).getByRole("textbox", { name: /Email/ }),
      { target: { value: "asha@example.test" } },
    );
    fireEvent.change(
      within(detailsDialog).getByRole("textbox", { name: /Phone/ }),
      { target: { value: "+91 99999 12345" } },
    );
    fireEvent.click(
      within(detailsDialog).getByRole("button", {
        name: "Submit catalogue request",
      }),
    );

    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        `${API_ROOT}/response`,
        expect.objectContaining({
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Asha Teacher",
            email: "asha@example.test",
            phone: "+91 99999 12345",
            selectedFileIds: ["pdf-nepal"],
          }),
        }),
      ),
    );
    expect(
      await screen.findByRole("heading", {
        name: "Your catalogue request has been received",
      }),
    ).toBeInTheDocument();
  });

  it("blocks malformed optional phone numbers before submitting", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((url, options = {}) => {
        if (url === API_ROOT) {
          return Promise.resolve(
            jsonResponse({
              tenant: { slug: "travel-stall", name: "Travel Stall" },
              connected: true,
              catalogues,
            }),
          );
        }
        if (url === `${API_ROOT}/response` && options.method === "POST") {
          return Promise.resolve(jsonResponse({ ok: true }, 201));
        }
        return Promise.resolve(
          jsonResponse({ error: "Unexpected request" }, 404),
        );
      });

    renderForm();
    await screen.findByRole("heading", {
      name: "Travel Stall catalogue request",
    });
    const nepalCard = screen
      .getByText("Nepal School Trip.pdf")
      .closest("article");
    fireEvent.click(
      within(nepalCard).getByRole("checkbox", {
        name: "Select Nepal School Trip.pdf",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Submit 1 selected catalogue" }),
    );

    const detailsDialog = await screen.findByRole("dialog", {
      name: "Your details",
    });
    fireEvent.change(
      within(detailsDialog).getByRole("textbox", { name: /Name/ }),
      { target: { value: "Asha Teacher" } },
    );
    fireEvent.change(
      within(detailsDialog).getByRole("textbox", { name: /Email/ }),
      { target: { value: "asha@example.test" } },
    );
    const phoneInput = within(detailsDialog).getByRole("textbox", {
      name: /Phone/,
    });
    fireEvent.change(phoneInput, { target: { value: "poilufggdcgh" } });
    fireEvent.click(
      within(detailsDialog).getByRole("button", {
        name: "Submit catalogue request",
      }),
    );

    expect(await within(detailsDialog).findByRole("alert")).toHaveTextContent(
      "Enter a valid phone number",
    );
    expect(fetchSpy).not.toHaveBeenCalledWith(
      `${API_ROOT}/response`,
      expect.anything(),
    );

    fireEvent.change(phoneInput, { target: { value: "+91 99999 12345" } });
    fireEvent.click(
      within(detailsDialog).getByRole("button", {
        name: "Submit catalogue request",
      }),
    );
    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        `${API_ROOT}/response`,
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining('"phone":"+91 99999 12345"'),
        }),
      ),
    );
  });

  it("shows an unavailable message when the tenant slug does not resolve", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ error: "Travel tenant not found" }, 404),
    );

    renderForm("/tmc/catalogue-form/travel-stall");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Travel tenant not found",
    );
  });
});
