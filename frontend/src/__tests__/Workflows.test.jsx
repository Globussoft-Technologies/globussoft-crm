import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AuthContext } from "../appContexts";

const fetchApiMock = vi.fn();
vi.mock("../utils/api", () => ({ fetchApi: (...args) => fetchApiMock(...args) }));

const notify = { error: vi.fn(), info: vi.fn(), success: vi.fn(), confirm: vi.fn() };
vi.mock("../utils/notify", () => ({ useNotify: () => notify }));

import Workflows from "../pages/Workflows";

const existingWorkflow = {
  id: 7,
  name: "Welcome new leads",
  triggerType: "contact.created",
  actionType: "send_email",
  targetState: JSON.stringify({ module: "contact", actions: [{ type: "send_email", config: {} }] }),
  condition: null,
  isActive: true,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-20T00:00:00.000Z",
  lastRunAt: "2026-08-25T09:30:00.000Z",
  sortOrder: 0,
  lastError: null,
  autoDisabledAt: null,
  nextScheduledAt: null,
};

beforeEach(() => {
  fetchApiMock.mockReset();
  notify.error.mockReset();
  notify.success.mockReset();
  notify.info.mockReset();
  // The builder resolves email templates, sequences and assignable users so
  // the action config uses real pickers instead of free-text ID boxes.
  fetchApiMock.mockImplementation((path) => mockApi(path));
});

/**
 * Path-based mock router.
 *
 * These used to be expressed as `mockResolvedValueOnce(...)` chains, which bind
 * a response to a CALL INDEX rather than to a URL. That made every test
 * silently dependent on how many requests the page happens to fire on mount —
 * adding the GET /api/workflows/schema catalogue request shifted every queued
 * value by one and handed the email-template picker an object to `.map` over.
 * Routing on the path keeps the tests honest about what they are stubbing.
 */
function mockApi(path, overrides = {}) {
  if (Object.prototype.hasOwnProperty.call(overrides, path)) {
    return Promise.resolve(overrides[path]);
  }
  // null → the builder keeps its built-in fallback catalogue.
  if (path === "/api/workflows/schema") return Promise.resolve(null);
  if (path === "/api/table-column-prefs/leads") return Promise.resolve(null);
  if (path === "/api/workflows/email-templates") return Promise.resolve([{ id: 4, name: "Welcome email" }]);
  if (path === "/api/workflows/sequences") return Promise.resolve([{ id: 8, name: "Nurture", isActive: true }]);
  if (path === "/api/workflows/assignees") return Promise.resolve([{ id: 11, name: "Ada" }, { id: 12, name: "Grace" }]);
  if (path === "/api/contacts/filter-values/webForm") return Promise.resolve({ values: [] });
  if (path === "/api/workflows/stats/actions") return Promise.resolve({});
  return Promise.resolve([existingWorkflow]);
}

describe("Workflows page", () => {
  it("hides Test workflow and Apply to existing records in the webhook-only editor", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((path) => mockApi(path, {
      "/api/workflows": [{
        ...existingWorkflow,
        actionType: "send_webhook",
        targetState: JSON.stringify({
          module: "contact",
          actions: [{ type: "send_webhook", config: { url: "https://hooks.example.com/leads" } }],
        }),
      }],
    }));
    render(<Workflows webhookOnly embedded />);
    await user.click(await screen.findByRole("button", { name: "Welcome new leads" }));

    expect(screen.queryByRole("button", { name: /^test workflow$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /apply to existing records/i })).not.toBeInTheDocument();
  });

  it("reserves space between the webhook field-search icon and its text", () => {
    const css = readFileSync(join(process.cwd(), "src/styles/generic-global-scaling.css"), "utf8");
    expect(css).toMatch(/\.workflow-webhook-field-search\s*>\s*input\[type="search"\]\s*\{[^}]*padding-left:\s*36px\s*!important/s);
  });

  it("loads the workflow directory and exposes status controls", async () => {
    render(<Workflows />);
    expect(await screen.findByRole("heading", { name: "All workflows" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Welcome new leads" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /disable welcome new leads/i })).toBeInTheDocument();
    expect(fetchApiMock).toHaveBeenCalledWith("/api/workflows");
  });

  it("separates the Generic embedded webhook summary from the scrolling workflow rows", async () => {
    render(
      <AuthContext.Provider value={{ tenant: { vertical: "generic" }, user: null }}>
        <Workflows webhookOnly embedded />
      </AuthContext.Provider>,
    );

    const heading = await screen.findByRole("heading", { name: "All workflows" });
    const summary = heading.closest(".workflow-list-summary");
    const usage = summary.querySelector(".workflow-usage");
    const scrollRegion = summary.nextElementSibling;

    expect(summary).toBeInTheDocument();
    expect(summary).toHaveClass("workflow-list-summary--generic");
    expect(usage).toHaveTextContent(/active workflows/i);
    expect(scrollRegion).toHaveClass("workflow-list-scroll-region--generic");
  });

  it("shows Contact-backed records as Leads in the Generic CRM workflow type", async () => {
    fetchApiMock.mockImplementation((path) => mockApi(path, {
      "/api/workflows": [{
        ...existingWorkflow,
        condition: JSON.stringify({ groups: [{ match: "all", clauses: [{ entity: "contact", field: "status", op: "eq", value: "Lead" }] }] }),
      }],
    }));

    render(<AuthContext.Provider value={{ tenant: { vertical: "generic" }, user: null }}><Workflows /></AuthContext.Provider>);

    expect(await screen.findByText("Leads")).toBeInTheDocument();
    expect(screen.queryByText("Contacts")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /disable welcome new leads/i }).closest(".workflow-page--generic")).toBeInTheDocument();
  });

  it("opens the Freshsales-style builder with modules, conditions, and actions", async () => {
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    expect(screen.getByRole("textbox", { name: "Workflow name" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Leads" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Contacts" })).not.toBeInTheDocument();
    expect(screen.getByText("Run this workflow for").nextElementSibling.querySelectorAll("button")).toHaveLength(7);
    const triggerOptions = Array.from(screen.getByRole("combobox", { name: "Workflow trigger" }).options);
    expect(triggerOptions.map((option) => option.value)).toContain("lead.converted");
    expect(triggerOptions.map((option) => option.textContent)).toEqual(expect.arrayContaining([
      "When a lead is created",
      "When a lead is updated",
      "When a lead is created or updated",
    ]));
    expect(triggerOptions.some((option) => /contact/i.test(option.textContent))).toBe(false);
    expect(screen.getByRole("heading", { name: /what conditions should be met/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /what actions should be executed/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /add group/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /add action/i })).toBeInTheDocument();
  });

  it("supports template categories and opens a template in the builder", async () => {
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /qualify leads/i }));
    expect(await screen.findByRole("heading", { name: /selecting a workflow template/i })).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: /use template/i })[0]);
    expect(screen.getByRole("textbox", { name: "Workflow name" })).toHaveValue("Change contact status to Interested");
  });

  it("saves a new workflow as an inactive draft and enables it explicitly", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((path, options) => (path === "/api/workflows" && options?.method === "POST"
      ? Promise.resolve({ id: 8, ...existingWorkflow, isActive: false })
      : mockApi(path, { "/api/workflows": [] })));
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    const name = screen.getByRole("textbox", { name: "Workflow name" });
    await user.clear(name);
    await user.type(name, "Notify new leads");
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/workflows", expect.objectContaining({ method: "POST" })));
    const draftCall = fetchApiMock.mock.calls.find(([path, options]) => path === "/api/workflows" && options?.method === "POST");
    const body = JSON.parse(draftCall[1].body);
    expect(body.name).toBe("Notify new leads");
    expect(body.isActive).toBe(false);
    expect(JSON.parse(body.condition).groups).toHaveLength(1);
    expect(notify.success).toHaveBeenCalledWith("Workflow saved as draft");
  });

  it("blocks a duplicate workflow name before sending a create request", async () => {
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    const name = screen.getByRole("textbox", { name: "Workflow name" });
    await user.clear(name);
    await user.type(name, "  WELCOME NEW LEADS  ");
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    expect(notify.error).toHaveBeenCalledWith("A workflow with this name already exists");
    expect(fetchApiMock.mock.calls.some(([path, options]) => (
      path === "/api/workflows" && options?.method === "POST"
    ))).toBe(false);
  });

  it("calls the existing tenant-scoped toggle endpoint", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((path) => mockApi(path, {
      "/api/workflows/7/toggle": { ...existingWorkflow, isActive: false },
    }));
    render(<Workflows />);
    await user.click(await screen.findByRole("button", { name: /disable welcome new leads/i }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/workflows/7/toggle", { method: "PUT" }));
  });

  it("configures and tests a webhook action", async () => {
    const user = userEvent.setup();
    render(<AuthContext.Provider value={{ tenant: { vertical: "generic" } }}><Workflows /></AuthContext.Provider>);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Action 1" }), "send_webhook");
    const editWebhookButton = screen.getByRole("button", { name: /edit webhook settings/i });
    expect(editWebhookButton).toBeVisible();
    expect(editWebhookButton).toHaveClass("workflow-webhook-edit-button");
    await user.click(editWebhookButton);

    expect(screen.getByRole("dialog", { name: "Webhook settings" })).toBeInTheDocument();
    const requiredMarks = screen
      .getByRole("dialog", { name: "Webhook settings" })
      .querySelectorAll(".required-mark");
    expect(requiredMarks).toHaveLength(1);
    expect(requiredMarks[0].parentElement).toHaveTextContent("Callback URL");
    expect(screen.getByRole("textbox", { name: "Webhook callback URL" }))
      .toHaveAccessibleName("Webhook callback URL");
    const defaultWebhookFields = [
      "name", "email", "phone", "source", "utm_source", "utm_medium", "utm_campaign", "utm_id", "utm_term", "utm_content",
    ];
    defaultWebhookFields.forEach((field) => expect(screen.getByRole("checkbox", { name: field })).toBeChecked());
    expect(screen.getByRole("checkbox", { name: "company" })).not.toBeChecked();
    const fieldPicker = screen.getByLabelText("Webhook fields");
    const initiallyOrderedFields = within(fieldPicker).getAllByRole("checkbox");
    defaultWebhookFields.forEach((field, index) => expect(initiallyOrderedFields[index]).toHaveAccessibleName(field));
    await user.click(screen.getByRole("checkbox", { name: "email" }));
    const reorderedFields = within(fieldPicker).getAllByRole("checkbox");
    const firstUncheckedIndex = reorderedFields.findIndex((checkbox) => !checkbox.checked);
    expect(firstUncheckedIndex).toBe(defaultWebhookFields.length - 1);
    expect(reorderedFields.slice(0, firstUncheckedIndex).every((checkbox) => checkbox.checked)).toBe(true);
    expect(reorderedFields.slice(firstUncheckedIndex).every((checkbox) => !checkbox.checked)).toBe(true);
    const fieldSearch = screen.getByRole("searchbox", { name: "Search webhook fields" });
    await user.type(fieldSearch, "status");
    expect(screen.getByRole("checkbox", { name: "status" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "callifiedLeadStatus" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "email" })).not.toBeInTheDocument();
    await user.clear(fieldSearch);
    expect(screen.getByRole("checkbox", { name: "email" })).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Webhook callback URL" }), "https://hooks.example.com/meta-feedback");
    await user.click(screen.getByRole("button", { name: /add custom header/i }));
    await user.type(screen.getByRole("textbox", { name: "Webhook header 1 name" }), "X-Webhook-Secret");
    const headerValue = screen.getByLabelText("Webhook header 1 value");
    const secretCheckbox = screen.getByRole("checkbox", { name: "Secret" });
    expect(secretCheckbox).toBeChecked();
    expect(headerValue).toHaveAttribute("type", "password");
    await user.type(headerValue, "secret-value");
    await user.click(secretCheckbox);
    expect(headerValue).toHaveAttribute("type", "text");
    await user.click(secretCheckbox);
    expect(headerValue).toHaveAttribute("type", "password");
    fetchApiMock.mockImplementation((path, options) => {
      if (path === "/api/workflows/test-webhook") return Promise.resolve({ success: true, result: {
        status: 202,
        statusText: "Accepted",
        request: { url: "https://hooks.example.com/meta-feedback", method: "POST", headers: { "X-Webhook-Secret": "[redacted]" }, body: "{\"contactId\":0}" },
        responseHeaders: { "content-type": "application/json" },
        response: "{\"received\":true}",
        attempts: 1,
      } });
      if (path === "/api/workflows" && options?.method === "POST") {
        const body = JSON.parse(options.body);
        const target = JSON.parse(JSON.stringify(body.targetState));
        target.actions[0].config.headers[0].value = "****alue";
        return Promise.resolve({
          ...existingWorkflow,
          ...body,
          id: 8,
          actionType: "send_webhook",
          targetState: JSON.stringify(target),
        });
      }
      return mockApi(path);
    });
    await user.click(screen.getByRole("button", { name: /test this webhook/i }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/workflows/test-webhook", expect.objectContaining({ method: "POST" })));
    const testWebhookCall = fetchApiMock.mock.calls.find(([path]) => path === "/api/workflows/test-webhook");
    expect(JSON.parse(testWebhookCall[1].body).config.selectedFields).toEqual(expect.not.arrayContaining(["email", "company"]));
    expect(screen.getByRole("dialog", { name: "Test webhook result" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Received success response (HTTP 202)");
    expect(screen.getByLabelText("Webhook request sent")).toHaveTextContent("https://hooks.example.com/meta-feedback");
    expect(screen.getByLabelText("Webhook request sent")).toHaveTextContent("[redacted]");
    expect(screen.getByLabelText("Webhook response received")).toHaveTextContent("received");
    expect(notify.success).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /back to webhook settings/i }));
    expect(screen.getByRole("dialog", { name: "Webhook settings" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /save settings/i }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Webhook settings" })).not.toBeInTheDocument());
    const createCall = fetchApiMock.mock.calls.find(([path, options]) => path === "/api/workflows" && options?.method === "POST");
    expect(createCall).toBeDefined();
    const savedConfig = JSON.parse(createCall[1].body).targetState.actions[0].config;
    expect(savedConfig.headers[0]).toMatchObject({ key: "X-Webhook-Secret", value: "secret-value", secret: true });
    expect(notify.success).toHaveBeenCalledWith("Webhook settings saved");
    expect(screen.getByRole("textbox", { name: "Action 1 webhook URL" })).toHaveValue("https://hooks.example.com/meta-feedback");
    await user.click(screen.getByRole("button", { name: /edit webhook settings/i }));
    expect(screen.getByRole("checkbox", { name: "Secret" })).toBeChecked();
    expect(screen.getByLabelText("Webhook header 1 value")).toHaveValue("****alue");
    expect(screen.getByLabelText("Webhook header 1 value")).toHaveAttribute("type", "password");
  });

  it("persists Secret checkbox changes while retaining the custom header value", async () => {
    const user = userEvent.setup();
    const secretValue = "initial-secret-value";
    let persistedSecret = secretValue;
    let savedRule = {
      ...existingWorkflow,
      id: 8,
      name: "Partner webhook",
      actionType: "send_webhook",
      isActive: false,
      targetState: JSON.stringify({
        module: "contact",
        actions: [{
          type: "send_webhook",
          config: {
            url: "https://hooks.example.com/leads",
            method: "POST",
            encoding: "json",
            headers: [{ key: "X-Webhook-Secret", value: "****alue", secret: true }],
          },
        }],
      }),
    };
    fetchApiMock.mockImplementation((path, options) => {
      if (path === "/api/workflows") return Promise.resolve([savedRule]);
      if (path === "/api/workflows/stats/actions") return Promise.resolve({});
      if (path === "/api/workflows/8" && options?.method === "PUT") {
        const body = JSON.parse(options.body);
        const target = JSON.parse(JSON.stringify(body.targetState));
        const header = target.actions[0].config.headers[0];
        if (!header.value.startsWith("****")) persistedSecret = header.value;
        header.value = header.secret ? "****alue" : persistedSecret;
        savedRule = { ...savedRule, ...body, targetState: JSON.stringify(target) };
        return Promise.resolve(savedRule);
      }
      return mockApi(path);
    });

    render(<Workflows webhookOnly />);
    await user.click(await screen.findByRole("button", { name: "Partner webhook" }));
    await user.click(screen.getByRole("button", { name: /edit webhook settings/i }));

    const secretCheckbox = screen.getByRole("checkbox", { name: "Secret" });
    const headerValue = screen.getByLabelText("Webhook header 1 value");
    expect(secretCheckbox).toBeChecked();
    expect(headerValue).toHaveValue("****alue");
    expect(headerValue).toHaveAttribute("type", "password");

    await user.click(secretCheckbox);
    expect(secretCheckbox).not.toBeChecked();
    expect(headerValue).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: /save settings/i }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Webhook settings" })).not.toBeInTheDocument());

    let updateCalls = fetchApiMock.mock.calls.filter(([path, callOptions]) => path === "/api/workflows/8" && callOptions?.method === "PUT");
    let savedHeader = JSON.parse(updateCalls[0][1].body).targetState.actions[0].config.headers[0];
    expect(savedHeader).toMatchObject({ value: "****alue", secret: false });

    await user.click(screen.getByRole("button", { name: /edit webhook settings/i }));
    expect(screen.getByRole("checkbox", { name: "Secret" })).not.toBeChecked();
    expect(screen.getByLabelText("Webhook header 1 value")).toHaveValue(secretValue);
    expect(screen.getByLabelText("Webhook header 1 value")).toHaveAttribute("type", "text");

    await user.click(screen.getByRole("checkbox", { name: "Secret" }));
    await user.click(screen.getByRole("button", { name: /save settings/i }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Webhook settings" })).not.toBeInTheDocument());

    updateCalls = fetchApiMock.mock.calls.filter(([path, callOptions]) => path === "/api/workflows/8" && callOptions?.method === "PUT");
    savedHeader = JSON.parse(updateCalls[1][1].body).targetState.actions[0].config.headers[0];
    expect(savedHeader).toMatchObject({ value: secretValue, secret: true });

    await user.click(screen.getByRole("button", { name: /edit webhook settings/i }));
    expect(screen.getByRole("checkbox", { name: "Secret" })).toBeChecked();
    expect(screen.getByLabelText("Webhook header 1 value")).toHaveValue("****alue");
    expect(screen.getByLabelText("Webhook header 1 value")).toHaveAttribute("type", "password");
  });

  it("keeps the existing compact webhook-test notification outside Generic CRM", async () => {
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Action 1" }), "send_webhook");
    await user.click(screen.getByRole("button", { name: /edit webhook settings/i }));
    expect(
      screen
        .getByRole("dialog", { name: "Webhook settings" })
        .querySelector(".required-mark"),
    ).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Webhook callback URL" }), "https://hooks.example.com/test");
    fetchApiMock.mockImplementation((path) => mockApi(path, {
      "/api/workflows/test-webhook": { success: true, result: { status: 204 } },
    }));

    await user.click(screen.getByRole("button", { name: /test this webhook/i }));

    await waitFor(() => expect(notify.success).toHaveBeenCalledWith("Webhook responded with HTTP 204"));
    expect(screen.queryByRole("dialog", { name: "Test webhook result" })).not.toBeInTheDocument();
  });

  // ── Parity-wave coverage ─────────────────────────────────────────────

  it("shows real last-updated / last-run timestamps instead of 'Not run yet'", async () => {
    // The row rendered `updatedAt || createdAt` against a model that carried
    // NEITHER column, so every workflow permanently read "Not run yet".
    render(<Workflows />);
    await screen.findByRole("button", { name: "Welcome new leads" });
    expect(screen.getByText(/Last updated/)).toBeInTheDocument();
    expect(screen.queryByText(/Last run never/)).not.toBeInTheDocument();
  });

  it("surfaces an auto-disabled workflow in the editor instead of leaving it a mystery", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((path) => {
      if (path === "/api/workflows") {
        return Promise.resolve([{
          ...existingWorkflow,
          isActive: false,
          autoDisabledAt: "2026-08-26T00:00:00.000Z",
          consecutiveFailures: 10,
          lastError: "Webhook responded 500",
        }]);
      }
      return Promise.resolve([]);
    });
    render(<Workflows />);
    await user.click(await screen.findByRole("button", { name: "Welcome new leads" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/paused automatically/i);
    expect(alert).toHaveTextContent(/Webhook responded 500/);
  });

  it("offers the operators that were implemented but unreachable from the builder", async () => {
    // `nin` and `exists` worked in the engine and passed API validation but
    // were missing from the operator dropdown, so nobody could select them.
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    const operators = screen.getByRole("combobox", { name: "Condition 1 operator 1" });
    const values = Array.from(operators.options).map((option) => option.value);
    expect(values).toEqual(expect.arrayContaining([
      "exists", "not_exists", "nin", "changed", "changed_to", "changed_from",
      "date_within_next", "endsWith",
    ]));
  });

  it("hides the value box for operators that take no operand", async () => {
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    expect(screen.getByRole("textbox", { name: "Condition 1 value 1" })).toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "Condition 1 operator 1" }), "not_exists");
    expect(screen.queryByRole("textbox", { name: "Condition 1 value 1" })).not.toBeInTheDocument();
    expect(screen.getByText(/no value needed/i)).toBeInTheDocument();
  });

  it("shows every generic CRM web form in a dynamic condition-value dropdown", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((path) => mockApi(path, {
      "/api/contacts/filter-values/webForm": {
        values: [
          { value: "Contact Us", label: "Contact Us", count: 4 },
          { value: "Newsletter Signup", label: "Newsletter Signup", count: 0 },
        ],
      },
    }));

    render(<AuthContext.Provider value={{ tenant: { vertical: "generic" }, user: null }}><Workflows /></AuthContext.Provider>);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/contacts/filter-values/webForm"));
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    await user.click(screen.getByRole("combobox", { name: "Condition 1 field 1" }));
    await user.click(within(screen.getByRole("listbox", { name: "Condition 1 field 1" })).getByRole("option", { name: "webForm" }));

    const valuePicker = screen.getByRole("combobox", { name: "Condition 1 value 1" });
    expect(Array.from(valuePicker.options).map((option) => option.textContent)).toEqual([
      "Select web form",
      "Contact Us",
      "Newsletter Signup",
    ]);
    await user.selectOptions(valuePicker, "Newsletter Signup");
    expect(valuePicker).toHaveValue("Newsletter Signup");
  });

  it("does not load or render the web-form dropdown outside Generic CRM", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((path) => mockApi(path));

    render(<AuthContext.Provider value={{ tenant: { vertical: "wellness" }, user: null }}><Workflows /></AuthContext.Provider>);
    await user.click(await screen.findByRole("button", { name: /create workflow/i }));
    await user.click(screen.getByRole("combobox", { name: "Condition 1 field 1" }));
    await user.click(within(screen.getByRole("listbox", { name: "Condition 1 field 1" })).getByRole("option", { name: "webForm" }));

    expect(fetchApiMock).not.toHaveBeenCalledWith("/api/contacts/filter-values/webForm");
    expect(screen.getByRole("textbox", { name: "Condition 1 value 1" })).toBeInTheDocument();
  });

  it("exposes deal stage-change fields so 'changed from X to Y' is buildable", async () => {
    // fromStage/toStage rode on every deal.stage_changed payload but were
    // absent from the field list, making the condition impossible to express.
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    await user.click(screen.getByRole("button", { name: "Deals" }));
    await user.click(screen.getByRole("combobox", { name: "Condition 1 field 1" }));
    const fields = screen.getByRole("listbox", { name: "Condition 1 field 1" });
    expect(within(fields).getByRole("option", { name: "fromStage" })).toBeInTheDocument();
    expect(within(fields).getByRole("option", { name: "toStage" })).toBeInTheDocument();
  });

  it("shows the complete field set for every selected Generic CRM module", async () => {
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));

    const expectedField = {
      Deals: "pipelineId",
      Tasks: "projectId",
      Tickets: "slaResolveDue",
      Invoices: "nextRecurDate",
      Payments: "plotPaymentReference",
      Leads: "lifecycleStageKey",
      Approvals: "approvedAt",
    };

    for (const [module, field] of Object.entries(expectedField)) {
      await user.click(screen.getByRole("button", { name: module }));
      await user.click(screen.getByRole("combobox", { name: "Condition 1 field 1" }));
      const fields = screen.getByRole("listbox", { name: "Condition 1 field 1" });
      expect(within(fields).getByRole("option", { name: field })).toBeInTheDocument();
    }
  });

  it("keeps condition rows in sync with the selected Generic CRM module", async () => {
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));

    await user.click(screen.getByRole("button", { name: "Deals" }));
    await user.click(screen.getByRole("combobox", { name: "Condition 1 field 1" }));
    await user.click(screen.getByRole("option", { name: "stage" }));
    expect(screen.getByRole("combobox", { name: "Condition 1 entity 1" })).toHaveValue("deal");

    await user.click(screen.getByRole("button", { name: "Tickets" }));

    expect(screen.getByRole("combobox", { name: "Condition 1 entity 1" })).toHaveValue("ticket");
    expect(screen.getByRole("combobox", { name: "Condition 1 field 1" })).toHaveValue("Select field");
  });

  it("builds a time-based workflow and posts its schedule", async () => {
    // Time-based triggers are the half of the feature that did not exist:
    // every trigger was record-event driven.
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    await user.click(screen.getByRole("button", { name: "Deals" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Workflow trigger" }), "schedule.date_field");

    expect(screen.getByRole("combobox", { name: "Schedule date field" })).toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "Schedule offset direction" }), "before");

    await user.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(
      fetchApiMock.mock.calls.some(([path, options]) => path === "/api/workflows" && options?.method === "POST"),
    ).toBe(true));

    const call = fetchApiMock.mock.calls.find(([path, options]) => path === "/api/workflows" && options?.method === "POST");
    const body = JSON.parse(call[1].body);
    expect(body.triggerType).toBe("schedule.date_field");
    expect(body.scheduleConfig).toMatchObject({ mode: "date_field", entity: "deal" });
  });

  it("clears the schedule when a rule is converted back to an event trigger", async () => {
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Workflow trigger" }), "schedule.recurring");
    expect(screen.getByRole("combobox", { name: "Schedule frequency" })).toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "Workflow trigger" }), "contact.created");
    expect(screen.queryByRole("combobox", { name: "Schedule frequency" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^save$/i }));
    const call = await waitFor(() => {
      const found = fetchApiMock.mock.calls.find(([path, options]) => path === "/api/workflows" && options?.method === "POST");
      expect(found).toBeTruthy();
      return found;
    });
    expect(JSON.parse(call[1].body).scheduleConfig).toBeNull();
  });

  it("offers the new action types with real pickers rather than raw ID boxes", async () => {
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    const actions = screen.getByRole("combobox", { name: "Action 1" });
    const values = Array.from(actions.options).map((option) => option.value);
    expect(values).toEqual(expect.arrayContaining([
      "add_tag", "remove_tag", "create_appointment", "create_deal",
      "add_to_sequence", "wait", "delete_record",
    ]));

    await user.selectOptions(actions, "add_to_sequence");
    const picker = await screen.findByRole("combobox", { name: "Action 1 sequence" });
    expect(Array.from(picker.options).map((option) => option.textContent)).toContain("Nurture");
  });

  it("offers owner-rotation modes for assign_agent", async () => {
    // Ownership used to be a single hardcoded user ID — no rotation at all.
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Action 1" }), "assign_agent");
    const mode = await screen.findByRole("combobox", { name: "Action 1 assignment mode" });
    const values = Array.from(mode.options).map((option) => option.value);
    expect(values).toEqual(["specific", "round_robin", "least_busy", "record_owner"]);

    await user.selectOptions(mode, "round_robin");
    expect(await screen.findByRole("listbox", { name: "Action 1 assignee pool" })).toBeInTheDocument();
  });

  it("requires a delete_record confirmation before it can do anything", async () => {
    const user = userEvent.setup();
    render(<Workflows />);
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Action 1" }), "delete_record");
    const confirm = await screen.findByRole("checkbox", { name: "Action 1 delete confirmation" });
    expect(confirm).not.toBeChecked();
  });

  it("fetches history server-side, scoped to the workflow", async () => {
    // The old panel pulled the last 50 rows for the WHOLE tenant and filtered
    // client-side, so a real workflow's history often rendered empty.
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((path) => {
      if (String(path).startsWith("/api/workflows/history")) {
        return Promise.resolve({
          total: 1,
          logs: [{
            id: 1, workflowId: 7, actionType: "send_email", triggerType: "contact.created",
            status: "SUCCESS", contactLabel: "Ada Lovelace", durationMs: 12,
            createdAt: "2026-08-26T10:00:00.000Z", error: null, isTest: false,
          }],
        });
      }
      if (path === "/api/workflows") return Promise.resolve([existingWorkflow]);
      return Promise.resolve([]);
    });

    render(<Workflows />);
    await user.click(await screen.findByRole("button", { name: /view history/i }));

    await waitFor(() => expect(
      fetchApiMock.mock.calls.some(([path]) => String(path).includes("workflowId=7")),
    ).toBe(true));
    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText("Successful")).toBeInTheDocument();
  });

  it("scopes the opaque single-line history toolbar to Generic CRM", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((path) => {
      if (String(path).startsWith("/api/workflows/history")) {
        return Promise.resolve({ total: 0, logs: [] });
      }
      return mockApi(path);
    });

    const { unmount } = render(
      <AuthContext.Provider value={{ tenant: { vertical: "generic" } }}>
        <Workflows />
      </AuthContext.Provider>,
    );
    await user.click(await screen.findByRole("button", { name: /view history/i }));
    expect(screen.getByRole("button", { name: /close history/i }).closest(".workflow-history-overlay"))
      .toHaveClass("workflow-history-overlay--generic");
    expect(screen.getByRole("combobox", { name: "Filter by leads" })).toHaveDisplayValue("All leads");
    expect(screen.queryByRole("combobox", { name: "Filter by contact" })).not.toBeInTheDocument();

    unmount();
    render(
      <AuthContext.Provider value={{ tenant: { vertical: "wellness" } }}>
        <Workflows />
      </AuthContext.Provider>,
    );
    await user.click(await screen.findByRole("button", { name: /view history/i }));
    expect(screen.getByRole("button", { name: /close history/i }).closest(".workflow-history-overlay"))
      .not.toHaveClass("workflow-history-overlay--generic");
    expect(screen.getByRole("combobox", { name: "Filter by contact" })).toHaveDisplayValue("All contacts");
  });

  it("previews 'apply to existing records' before firing anything", async () => {
    // Nobody should discover the blast radius by emailing 4,000 contacts.
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    fetchApiMock.mockImplementation((path, options) => {
      if (path === "/api/workflows/7/run-now") {
        return Promise.resolve({ matched: 12, message: "12 of 40 existing contact records match.", dryRun: JSON.parse(options.body).dryRun });
      }
      if (path === "/api/workflows") return Promise.resolve([existingWorkflow]);
      return Promise.resolve([]);
    });

    render(<Workflows />);
    await user.click(await screen.findByRole("button", { name: /actions for welcome new leads/i }));
    await user.click(await screen.findByRole("button", { name: /apply to existing records/i }));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    const runCalls = fetchApiMock.mock.calls.filter(([path]) => path === "/api/workflows/7/run-now");
    // Declining the confirm must NOT fire a second, non-dry-run call.
    expect(runCalls).toHaveLength(1);
    expect(JSON.parse(runCalls[0][1].body).dryRun).toBe(true);
    confirmSpy.mockRestore();
  });

  it("loads live field catalogs for Leads and every other Generic CRM tab", async () => {
    const user = userEvent.setup();
    const leadColumns = Array.from({ length: 199 }, (_, index) => ({
      key: index === 0 ? "name" : index === 1 ? "utm_source" : `cf_field_${index}`,
      label: index === 0 ? "Name" : index === 1 ? "UTM Source" : `Custom field ${index}`,
      ...(index < 2 ? {} : { filterField: `custom_${index}` }),
    }));
    const serverFields = {
      contact: [{ value: "name", label: "Name", type: "string" }],
      deal: [{ value: "serverDealField", label: "Server deal field", type: "string" }],
      task: [{ value: "serverTaskField", label: "Server task field", type: "string" }],
      ticket: [{ value: "serverTicketField", label: "Server ticket field", type: "string" }],
      invoice: [{ value: "serverInvoiceField", label: "Server invoice field", type: "string" }],
      payment: [{ value: "serverPaymentField", label: "Server payment field", type: "string" }],
      approval: [{ value: "serverApprovalField", label: "Server approval field", type: "string" }],
    };
    fetchApiMock.mockImplementation((path) => {
      // Deliberately omit `vertical` to pin rolling-deploy compatibility: the
      // tenant field endpoint is authoritative and already vertical-gated.
      if (path === "/api/workflows/schema") return Promise.resolve({ fields: serverFields });
      if (path === "/api/table-column-prefs/leads") return Promise.resolve({ availableColumns: leadColumns, visible: [] });
      return mockApi(path);
    });

    render(<Workflows />);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/table-column-prefs/leads", { silent: true }));
    await user.click(screen.getByRole("button", { name: /create workflow/i }));

    const expectedByTab = {
      Deals: "Server deal field",
      Tasks: "Server task field",
      Tickets: "Server ticket field",
      Invoices: "Server invoice field",
      Payments: "Server payment field",
      Approvals: "Server approval field",
    };
    for (const [tab, expected] of Object.entries(expectedByTab)) {
      await user.click(screen.getByRole("button", { name: tab }));
      await user.click(screen.getByRole("combobox", { name: "Condition 1 field 1" }));
      const fieldList = screen.getByRole("listbox", { name: "Condition 1 field 1" });
      expect(within(fieldList).getByRole("option", { name: expected })).toBeInTheDocument();
    }

    await user.click(screen.getByRole("button", { name: "Leads" }));
    await user.click(screen.getByRole("combobox", { name: "Condition 1 field 1" }));
    const leadOptions = within(screen.getByRole("listbox", { name: "Condition 1 field 1" })).getAllByRole("option");
    expect(leadOptions).toHaveLength(200); // 199 live fields + Select field placeholder.
    expect(leadOptions.map((option) => option.textContent)).toContain("Custom field 198");

    await user.selectOptions(screen.getByRole("combobox", { name: "Action 1" }), "send_webhook");
    await user.click(screen.getByRole("button", { name: /edit webhook settings/i }));
    expect(screen.getByRole("checkbox", { name: "Custom field 198" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "custom_198" })).not.toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "Search webhook fields" }), "utm");
    expect(screen.getByRole("checkbox", { name: "UTM Source" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Custom field 198" })).not.toBeInTheDocument();
  });

  it("offers Lead ID and audit actors in Generic CRM workflow webhook fields", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((path) => {
      if (path === "/api/table-column-prefs/leads") {
        return Promise.resolve({
          availableColumns: [
            { key: "id", label: "Lead ID", webhookField: "contactId", filterField: "id", filterKind: "number" },
            { key: "name", label: "Name" },
            { key: "createdBy", label: "Created By", webhookField: "createdBy" },
            { key: "updatedBy", label: "Updated By", webhookField: "updatedBy" },
          ],
          visible: ["name"],
        });
      }
      return mockApi(path);
    });

    render(<AuthContext.Provider value={{ tenant: { vertical: "generic" } }}><Workflows /></AuthContext.Provider>);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/table-column-prefs/leads", { silent: true }));
    await user.click(screen.getByRole("button", { name: /create workflow/i }));
    await user.click(screen.getByRole("combobox", { name: "Condition 1 field 1" }));
    expect(within(screen.getByRole("listbox", { name: "Condition 1 field 1" }))
      .getByRole("option", { name: "Lead ID" })).toBeInTheDocument();

    await user.selectOptions(screen.getByRole("combobox", { name: "Action 1" }), "send_webhook");
    await user.click(screen.getByRole("button", { name: /edit webhook settings/i }));
    expect(screen.getByRole("checkbox", { name: "Lead ID" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Created By" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Updated By" })).toBeInTheDocument();
  });
});
