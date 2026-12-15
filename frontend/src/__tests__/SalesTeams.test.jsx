import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SalesTeams from "../pages/SalesTeams";

const fetchApiMock = vi.fn();
const notifyMock = {
  confirm: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
};

vi.mock("../utils/api", () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

vi.mock("../utils/notify", () => ({
  useNotify: () => notifyMock,
}));

const STAFF = [
  { id: 1, name: "Ava Sales", email: "ava@example.com", role: "USER" },
  { id: 2, name: "Ben Sales", email: "ben@example.com", role: "USER" },
  { id: 3, name: "Jordan Manager", email: "jordan@example.com", role: "MANAGER" },
  { id: 4, name: "Alex Admin", email: "alex@example.com", role: "ADMIN" },
];

const TEAM = {
  id: 7,
  name: "North America Sales",
  managerId: 3,
  manager: { id: 3, name: "Jordan Manager" },
  members: [{ id: 11, user: { id: 1, name: "Ava Sales" } }],
  createdBy: { name: "Admin" },
  updatedBy: { name: "Admin" },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
};

describe("<SalesTeams />", () => {
  beforeEach(() => {
    localStorage.clear();
    fetchApiMock.mockReset();
    notifyMock.confirm.mockReset();
    notifyMock.confirm.mockResolvedValue(true);
    notifyMock.error.mockReset();
    notifyMock.success.mockReset();
    notifyMock.info.mockReset();
  });

  afterEach(() => {
    delete document.body.dataset.vertical;
  });

  it("validates generic names while typing and clears the automatic draft", async () => {
    document.body.dataset.vertical = "generic";
    fetchApiMock.mockImplementation((url) => Promise.resolve(url === "/api/staff?fields=summary" ? STAFF : []));
    render(<SalesTeams />);
    fireEvent.click(await screen.findByRole("button", { name: "Create team" }));
    const dialog = await screen.findByRole("dialog", { name: "Create team" });
    const input = within(dialog).getByRole("textbox", { name: /Team name/ });
    fireEvent.change(input, { target: { value: "123Team" } });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("start with a letter");
    fireEvent.change(input, { target: { value: "North Team" } });
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(localStorage.getItem("sales-team-draft:tenant:user")).toContain("North Team");
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear" }));
    expect(input).toHaveValue("");
    expect(localStorage.getItem("sales-team-draft:tenant:user")).toBeNull();
  });

  it("loads teams and renders the directory columns and team details", async () => {
    fetchApiMock.mockResolvedValue([TEAM]);

    render(<SalesTeams />);

    expect(screen.getByTestId("sales-teams-page")).not.toHaveClass("sales-teams-page--generic");
    expect(screen.getByTestId("sales-teams-page")).toHaveStyle({ padding: "0 28px 28px" });
    expect(fetchApiMock).toHaveBeenCalledWith("/api/sales-teams", { silent: true });
    expect(await screen.findByRole("button", { name: TEAM.name })).toBeInTheDocument();
    expect(screen.getByText("Jordan Manager")).toBeInTheDocument();
    expect(screen.getByText("Ava Sales")).toBeInTheDocument();

    for (const heading of [
      "Team name",
      "Team manager(s)",
      "Team members",
      "Created by",
      "Updated by",
      "Actions",
    ]) {
      expect(screen.getByRole("columnheader", { name: heading })).toBeInTheDocument();
    }
  });

  it("uses the simplified Generic CRM team columns", async () => {
    document.body.dataset.vertical = "generic";
    fetchApiMock.mockResolvedValue([{ ...TEAM, isActive: false }]);

    render(<SalesTeams />);

    expect(screen.getByTestId("sales-teams-page")).toHaveClass("sales-teams-page--generic");
    expect(screen.getByTestId("sales-teams-page")).toHaveStyle({ padding: "0" });
    for (const heading of ["Team name", "Team manager", "Members", "Created date", "Actions"]) {
      expect(await screen.findByRole("columnheader", { name: heading })).toBeInTheDocument();
    }
    expect(screen.queryByRole("columnheader", { name: "Status" })).not.toBeInTheDocument();
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `View ${TEAM.name}` })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `Edit ${TEAM.name}` })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Created by" })).not.toBeInTheDocument();
  });

  it("renders the empty state when no teams are returned", async () => {
    fetchApiMock.mockResolvedValue([]);

    render(<SalesTeams />);

    expect(await screen.findByText("No teams found.")).toBeInTheDocument();
    expect(screen.getByText("Showing 0 - 0 of 0")).toBeInTheDocument();
  });

  it("shows None when a team has no manager", async () => {
    fetchApiMock.mockResolvedValue([{ ...TEAM, managerId: null, manager: null }]);

    render(<SalesTeams />);

    expect(await screen.findByRole("button", { name: TEAM.name })).toBeInTheDocument();
    expect(screen.getByText("None")).toBeInTheDocument();
  });

  it("opens the create dialog, loads staff, and POSTs the selected members", async () => {
    fetchApiMock.mockImplementation((url, options = {}) => {
      if (url === "/api/staff?fields=summary") return Promise.resolve(STAFF);
      if (url === "/api/sales-teams" && options.method === "POST") return Promise.resolve({});
      return Promise.resolve([]);
    });

    render(<SalesTeams />);
    await screen.findByText("No teams found.");

    fireEvent.click(screen.getByRole("button", { name: /create team/i }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    const managerSelect = screen.getByRole("combobox", { name: "Team manager" });
    const memberSelect = screen.getByRole("combobox", { name: "Select a member to add" });
    expect(within(managerSelect).getByRole("option", { name: "Jordan Manager" })).toBeInTheDocument();
    expect(within(managerSelect).getByRole("option", { name: "Alex Admin" })).toBeInTheDocument();
    expect(within(managerSelect).queryByRole("option", { name: "Ava Sales" })).not.toBeInTheDocument();
    expect(within(memberSelect).getByRole("option", { name: "Ava Sales" })).toBeInTheDocument();
    expect(within(memberSelect).getByRole("option", { name: "Ben Sales" })).toBeInTheDocument();
    expect(within(memberSelect).queryByRole("option", { name: "Jordan Manager" })).not.toBeInTheDocument();
    expect(within(memberSelect).queryByRole("option", { name: "Alex Admin" })).not.toBeInTheDocument();
    expect(managerSelect).toHaveValue("");

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "  East Coast Sales  " } });
    fireEvent.change(screen.getByRole("combobox", { name: "Team manager" }), { target: { value: "3" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Select a member to add" }), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      const post = fetchApiMock.mock.calls.find(
        ([url, options]) => url === "/api/sales-teams" && options?.method === "POST",
      );
      expect(post).toBeTruthy();
      expect(JSON.parse(post[1].body)).toEqual({ name: "East Coast Sales", managerId: 3, memberIds: [2] });
    });
    expect(notifyMock.success).toHaveBeenCalledWith("Team saved successfully");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows Generic CRM team details and saves Staff-based manager and members", async () => {
    document.body.dataset.vertical = "generic";
    fetchApiMock.mockImplementation((url, options = {}) => {
      if (url === "/api/staff?fields=summary") return Promise.resolve(STAFF);
      if (url === "/api/sales-teams" && options.method === "POST") return Promise.resolve({});
      return Promise.resolve([]);
    });

    render(<SalesTeams />);
    await screen.findByText("No teams found.");
    fireEvent.click(screen.getByRole("button", { name: /create team/i }));

    const managerSelect = await screen.findByRole("combobox", { name: "Team manager" });
    const memberSelect = screen.getByRole("combobox", { name: "Select a member to add" });
    const dialog = screen.getByRole("dialog", { name: "Create team" });
    const editor = dialog.querySelector(".sales-teams-editor");
    const editorBody = dialog.querySelector(".sales-teams-editor-body");
    expect(editor).toHaveStyle({
      display: "grid",
      gridTemplateRows: "auto minmax(0, 1fr) auto",
      overflow: "hidden",
    });
    expect(editorBody).toHaveStyle({ minHeight: "0", overflowY: "auto" });
    expect(managerSelect).toBeInTheDocument();
    expect(memberSelect).toBeInTheDocument();
    expect(memberSelect).toHaveAttribute("aria-required", "true");
    const memberLabel = dialog.querySelector('label[for="sales-team-member-select"]');
    expect(memberLabel.tagName).toBe("LABEL");
    expect(memberLabel).toHaveTextContent("Team members *");
    expect(memberLabel.querySelector("span")).toHaveStyle({ color: "var(--danger-color, #dc2626)" });
    expect(memberLabel).toHaveAttribute("for", "sales-team-member-select");
    expect(memberLabel).toHaveStyle({ fontWeight: "600" });
    expect(within(managerSelect).getByRole("option", { name: "Jordan Manager (MANAGER)" })).toBeInTheDocument();
    expect(within(memberSelect).getByRole("option", { name: "Ava Sales (USER)" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Description" })).toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: /Team name/ }), { target: { value: "Bangalore Sales Team" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Team manager" }), { target: { value: "3" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Select a member to add" }), { target: { value: "1" } });
    expect(dialog.querySelector(".sales-teams-selected-members--generic")).toHaveStyle({
      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), { target: { value: "Supports customers" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      const post = fetchApiMock.mock.calls.find(([url, options]) => url === "/api/sales-teams" && options?.method === "POST");
      expect(JSON.parse(post[1].body)).toEqual({ name: "Bangalore Sales Team", description: "Supports customers", status: "Active", territoryMode: "individual", territoryId: null, managerId: 3, memberIds: [1] });
    });
  });

  it("requires at least one team member in Generic CRM", async () => {
    document.body.dataset.vertical = "generic";
    fetchApiMock.mockImplementation((url, options = {}) => {
      if (url === "/api/staff?fields=summary") return Promise.resolve(STAFF);
      if (url === "/api/territories?fields=summary") return Promise.resolve([]);
      if (url === "/api/sales-teams" && options.method === "POST") return Promise.resolve({});
      return Promise.resolve([]);
    });

    render(<SalesTeams />);
    await screen.findByText("No teams found.");
    fireEvent.click(screen.getByRole("button", { name: /create team/i }));
    fireEvent.change(await screen.findByRole("textbox", { name: /Team name/ }), { target: { value: "Required members" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(notifyMock.error).toHaveBeenCalledWith("Select at least one team member");
    expect(fetchApiMock.mock.calls.some(([url, options]) => url === "/api/sales-teams" && options?.method === "POST")).toBe(false);
  });

  it("opens the Generic CRM Team Details modal from the view action", async () => {
    document.body.dataset.vertical = "generic";
    fetchApiMock.mockImplementation((url) => url === "/api/staff?fields=summary" ? Promise.resolve(STAFF) : Promise.resolve([TEAM]));

    render(<SalesTeams />);
    fireEvent.click(await screen.findByRole("button", { name: `View ${TEAM.name}` }));

    const details = await screen.findByRole("dialog", { name: "Team details" });
    expect(within(details).getByRole("heading", { name: "Team: North America Sales" })).toBeInTheDocument();
    expect(details.querySelector(".sales-team-details-modal")).toHaveStyle({
      display: "grid",
      gridTemplateRows: "auto minmax(0, 1fr) auto",
      overflow: "hidden",
    });
    expect(details.querySelector(".sales-team-details-body")).toHaveStyle({ minHeight: "0", overflowY: "auto" });
    expect(within(details).getByText("Team manager")).toBeInTheDocument();
    expect(within(details).getByText("1 total")).toBeInTheDocument();
    expect(within(details).queryByText("Shared reports")).not.toBeInTheDocument();
    expect(within(details).queryByText("Shared activities & collaboration")).not.toBeInTheDocument();
    expect(within(details).queryByRole("button", { name: /remove/i })).not.toBeInTheDocument();
    expect(within(details).queryByRole("button", { name: "Add member" })).not.toBeInTheDocument();
    expect(within(details).queryByRole("combobox", { name: "Territory assignment mode" })).not.toBeInTheDocument();
  });

  it("saves Generic CRM edits from the details modal", async () => {
    document.body.dataset.vertical = "generic";
    fetchApiMock.mockImplementation((url, options = {}) => {
      if (url === "/api/staff") return Promise.resolve(STAFF);
      if (url === "/api/territories?fields=summary") return Promise.resolve([]);
      if (url === "/api/sales-teams/7" && options.method === "PUT") return Promise.resolve({ ...TEAM, name: "Updated Sales" });
      return Promise.resolve([TEAM]);
    });

    render(<SalesTeams />);
    fireEvent.click(await screen.findByRole("button", { name: `Edit ${TEAM.name}` }));
    const details = await screen.findByRole("dialog", { name: "Edit team" });
    expect(within(details).getByRole("heading", { name: "Edit team" })).toBeInTheDocument();
    const nameLabel = within(details).getByRole("textbox", { name: "Team name" }).closest("label");
    expect(nameLabel).toHaveTextContent("Team name *");
    expect(nameLabel.querySelector("span span")).toHaveStyle({ color: "var(--danger-color, #dc2626)" });
    const body = details.querySelector(".sales-team-details-body--editing");
    const description = within(details).getByRole("textbox", { name: "Description" });
    const territory = within(details).getByRole("combobox", { name: "Territory assignment mode" });
    const manager = within(details).getByRole("combobox", { name: "Team manager" });
    const members = within(details).getByRole("combobox", { name: "Add team member" });
    expect(body).toContainElement(description);
    expect(description.compareDocumentPosition(territory) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(territory.compareDocumentPosition(manager) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(manager.compareDocumentPosition(members) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.change(within(details).getByRole("textbox", { name: "Team name" }), { target: { value: "Updated Sales" } });
    fireEvent.click(within(details).getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      const put = fetchApiMock.mock.calls.find(([url, options]) => url === "/api/sales-teams/7" && options?.method === "PUT");
      expect(put).toBeTruthy();
      expect(JSON.parse(put[1].body)).toMatchObject({ name: "Updated Sales", managerId: 3, memberIds: [1] });
    });
  });

  it("opens an existing team for editing and PUTs the updated membership", async () => {
    fetchApiMock.mockImplementation((url, options = {}) => {
      if (url === "/api/staff?fields=summary") return Promise.resolve(STAFF);
      if (url === "/api/sales-teams/7" && options.method === "PUT") return Promise.resolve(TEAM);
      return Promise.resolve([TEAM]);
    });

    render(<SalesTeams />);
    await screen.findByRole("button", { name: TEAM.name });

    fireEvent.click(screen.getByRole("button", { name: `Edit ${TEAM.name}` }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Team manager" })).toHaveValue("3");
    fireEvent.change(screen.getByRole("combobox", { name: "Team manager" }), { target: { value: "4" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Select a member to add" }), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      const put = fetchApiMock.mock.calls.find(
        ([url, options]) => url === "/api/sales-teams/7" && options?.method === "PUT",
      );
      expect(put).toBeTruthy();
      expect(JSON.parse(put[1].body)).toEqual({ name: TEAM.name, managerId: 4, memberIds: [1, 2] });
    });
    expect(notifyMock.success).toHaveBeenCalledWith("Team saved successfully");
  });

  it("deletes a team, reloads the list, and confirms success", async () => {
    let deleted = false;
    fetchApiMock.mockImplementation((url, options = {}) => {
      if (url === "/api/sales-teams/7" && options.method === "DELETE") {
        deleted = true;
        return Promise.resolve({});
      }
      return Promise.resolve(deleted ? [] : [TEAM]);
    });

    render(<SalesTeams />);
    await screen.findByRole("button", { name: TEAM.name });

    fireEvent.click(screen.getByRole("button", { name: `Delete ${TEAM.name}` }));

    await waitFor(() => expect(notifyMock.confirm).toHaveBeenCalledWith({
      title: "Delete team",
      message: `Are you sure you want to delete "${TEAM.name}"? This action cannot be undone.`,
      confirmText: "Delete",
      destructive: true,
    }));
    await waitFor(() => expect(screen.getByText("No teams found.")).toBeInTheDocument());
    expect(notifyMock.success).toHaveBeenCalledWith("Team deleted");
  });

  it("keeps the team when deletion is cancelled", async () => {
    notifyMock.confirm.mockResolvedValue(false);
    fetchApiMock.mockResolvedValue([TEAM]);

    render(<SalesTeams />);
    await screen.findByRole("button", { name: TEAM.name });
    fireEvent.click(screen.getByRole("button", { name: `Delete ${TEAM.name}` }));

    await waitFor(() => expect(notifyMock.confirm).toHaveBeenCalled());
    expect(fetchApiMock.mock.calls.some(([url, options]) => url === "/api/sales-teams/7" && options?.method === "DELETE")).toBe(false);
    expect(screen.getByRole("button", { name: TEAM.name })).toBeInTheDocument();
    expect(notifyMock.success).not.toHaveBeenCalled();
  });

  it("notifies when the initial team load fails", async () => {
    fetchApiMock.mockRejectedValue(new Error("Teams unavailable"));

    render(<SalesTeams />);

    await waitFor(() => expect(notifyMock.error).toHaveBeenCalledWith("Teams unavailable"));
  });

  it("keeps page scrolling bounded to rendered content and the table horizontal axis", async () => {
    fetchApiMock.mockResolvedValue([TEAM]);

    render(<SalesTeams />);
    await screen.findByRole("button", { name: TEAM.name });

    expect(screen.getByTestId("sales-teams-page")).toHaveStyle({
      alignContent: "start",
      height: "fit-content",
      minHeight: "0",
      overflowY: "visible",
    });
    expect(screen.getByTestId("sales-teams-table")).toHaveClass("sales-teams-table");
    expect(screen.getByTestId("sales-teams-table")).toHaveStyle({
      maxWidth: "100%",
      minWidth: "0",
      overflowX: "hidden",
      overflowY: "hidden",
      width: "100%",
    });
    expect(screen.getByRole("table")).toHaveClass("stable-table");
    expect(screen.getByRole("table")).toHaveStyle({
      maxWidth: "100%",
      minWidth: "0",
      tableLayout: "fixed",
      width: "100%",
    });
  });
});
