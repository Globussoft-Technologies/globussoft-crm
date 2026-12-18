// Use the shared contexts without importing the application's route tree.
vi.mock('../App', () => import('../appContexts'));

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { AuthContext } from "../App";

const fetchApiMock = vi.fn();
vi.mock("../utils/api", () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

const notifyError = vi.fn();
const notifyInfo = vi.fn();
const notifySuccess = vi.fn();
vi.mock("../utils/notify", () => ({
  useNotify: () => ({
    error: notifyError,
    info: notifyInfo,
    success: notifySuccess,
    confirm: () => Promise.resolve(true),
    prompt: () => Promise.resolve(""),
  }),
  NotifyProvider: ({ children }) => children,
}));

import Inbox from "../pages/Inbox";

const sampleSentEmail = {
  id: 100,
  from: "me@globussoft.com",
  to: "client@x.com",
  subject: "sample sent",
  body: "hello there",
  direction: "OUTBOUND",
  read: true,
  createdAt: new Date().toISOString(),
};

const sampleInboxEmail = {
  id: 101,
  from: "client@x.com",
  to: "me@globussoft.com",
  subject: "client itinerary update",
  body: "Please confirm the revised itinerary.",
  direction: "INBOUND",
  read: false,
  createdAt: new Date(Date.now() - 60_000).toISOString(),
};

const sampleLinkedEmail = {
  id: 102,
  from: "shiksha@blondmail.com",
  to: "konica@getairmail.com",
  subject: "Meeting invitation - 2026-08-01 at 14:00",
  body: "Hello,\n\nJoin the meeting here: https://meet.google.com/pfk-ghvu-ubk\n\nThank you.",
  direction: "INBOUND",
  read: false,
  createdAt: new Date(Date.now() - 120_000).toISOString(),
};

const sampleContact = {
  id: "c1",
  name: "Rishu Goyal",
  email: "rishu@x.in",
  phone: "+919876543210",
};

const sampleContactTwo = {
  id: "42",
  name: "Muralidhar",
  email: "muralidhar@travelstall.in",
};

const additionalSampleContacts = Array.from({ length: 6 }, (_, index) => ({
  id: `extra-${index + 1}`,
  name: `Additional Contact ${index + 1}`,
  email: `additional-${index + 1}@x.in`,
}));

const samplePatient = {
  id: "p1",
  name: "Konica Sharma",
  email: "konica@getairmail.com",
};

const sampleStaffMembers = [
  {
    id: "staff-1",
    name: "Travel Telecaller",
    email: "telecaller@travelstall.demo",
    role: "USER",
    deactivatedAt: null,
  },
  {
    id: "staff-2",
    name: "RFU Advisor",
    email: "rfu-advisor@travelstall.demo",
    role: "MANAGER",
    deactivatedAt: null,
  },
  {
    id: "staff-3",
    name: "Former Staff",
    email: "former@travelstall.demo",
    role: "USER",
    deactivatedAt: "2026-07-01T00:00:00.000Z",
  },
];

const adminUser = {
  id: "admin-1",
  userId: "admin-1",
  name: "Yasin (Owner)",
  email: "yasin@travelstall.in",
  role: "ADMIN",
};

function defaultFetch(url, opts) {
  if (!opts || !opts.method || opts.method === "GET") {
    if (url === "/api/communications/inbox" || url.startsWith("/api/communications/inbox?")) {
      if (url.includes("folder=sent")) return Promise.resolve([sampleSentEmail]);
      if (url.includes("folder=inbox")) return Promise.resolve([sampleInboxEmail]);
      if (url.includes("folder=all")) return Promise.resolve([sampleSentEmail, sampleInboxEmail]);
      return Promise.resolve([sampleSentEmail, sampleInboxEmail]);
    }
    if (url === "/api/contacts") return Promise.resolve([sampleContact, sampleContactTwo, ...additionalSampleContacts]);
    if (url === "/api/wellness/patients") return Promise.resolve({ patients: [samplePatient] });
    if (url === "/api/staff?fields=summary") return Promise.resolve(sampleStaffMembers);
  }
  if (opts?.method === "POST" && url === "/api/ai/subject-lines") {
    return Promise.resolve({
      subjects: [
        "Travel itinerary ready",
        "Quick follow-up for your trip",
        "Next steps for your booking",
      ],
    });
  }
  if (opts?.method === "POST" && url === "/api/ai/draft") {
    return Promise.resolve({
      draft: "Hello Konica,\n\nThanks for the update. I have shared the revised itinerary below.\n\nBest regards,\nTravel Stall",
    });
  }
  if (opts?.method === "POST" && url === "/api/communications/send-email") {
    return Promise.resolve({ success: true, delivered: true, email: { id: 999 } });
  }
  if (opts?.method === "POST" && url === "/api/calendar/google/events") {
    return Promise.resolve({ id: "cal-1" });
  }
  if (opts?.method === "POST" && url === "/api/calendar/outlook/events") {
    return Promise.resolve({ id: "cal-2" });
  }
  if (opts?.method === "POST" && url === "/api/notifications") {
    return Promise.resolve({
      success: true,
      notification: {
        id: 1000,
      },
    });
  }
  if (opts?.method === "POST" && url === "/api/contacts/c1/activities") {
    return Promise.resolve({ success: true });
  }
  return Promise.resolve([]);
}

function renderInbox({ user = adminUser, tenant = { vertical: "generic" }, initialEntries = ['/'] } = {}) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AuthContext.Provider value={{ user, tenant }}>
        <Inbox />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

function formatLocalDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatLocalTimeKey(date) {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

function setNativeInputValue(input, value) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, value);
  fireEvent.input(input, { target: { value } });
  fireEvent.change(input, { target: { value } });
}

describe("<Inbox />", () => {
  let previousTheme;

  beforeEach(() => {
    previousTheme = document.documentElement.getAttribute("data-theme");
    fetchApiMock.mockReset();
    notifyError.mockReset();
    notifyInfo.mockReset();
    notifySuccess.mockReset();
    fetchApiMock.mockImplementation(defaultFetch);
  });

  afterEach(() => {
    if (previousTheme == null) document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", previousTheme);
  });

  it("removes the nonfunctional call, SMS, and WhatsApp affordances from the inbox UI", async () => {
    renderInbox();

    await waitFor(() => expect(screen.getByText("Compose Email")).toBeInTheDocument());

    expect(screen.getByRole("heading", { name: "Unified Inbox" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /call dialer/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /compose sms/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /compose whatsapp/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /call logs/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /^sms$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /whatsapp/i })).not.toBeInTheDocument();
  });

  it("shows the Generic CRM inbox description from an info tooltip instead of inline copy", async () => {
    renderInbox();

    const description = "Manage all client emails from one hub.";
    const infoButton = await screen.findByRole("button", { name: "About this page" });
    expect(infoButton.querySelector("svg")).toBeInTheDocument();
    expect(screen.queryByText(description)).not.toBeInTheDocument();

    vi.spyOn(infoButton, "getBoundingClientRect").mockReturnValue({
      left: 12,
      width: 18,
      top: 12,
      bottom: 30,
    });
    fireEvent.mouseEnter(infoButton);

    expect(screen.getByRole('tooltip')).toHaveTextContent(description);
  });

  it.each(["wellness", "travel"])("keeps the inbox description inline for %s tenants", async (vertical) => {
    renderInbox({ tenant: { vertical } });

    expect(await screen.findByText("Manage all client emails from one hub.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "About this page" })).not.toBeInTheDocument();
  });

  it("reduces the Generic CRM gap between the inbox header and list", async () => {
    renderInbox();

    const heading = await screen.findByRole("heading", { name: "Unified Inbox" });
    expect(heading.closest("header")).toHaveStyle({ marginBottom: "0.5rem" });
  });

  it('opens the generic compose modal with the selected customer prefilled', async () => {
    renderInbox({
      initialEntries: ['/inbox?composeTo=rishu%40x.in&composeContactId=c1'],
    });

    expect(await screen.findByRole('heading', { name: 'New Message' })).toBeInTheDocument();
    expect(screen.getByLabelText('To:')).toHaveValue('rishu@x.in');
    expect(screen.getByText('To:')).toHaveClass('inbox-required-label');
    expect(screen.getByText('Message:')).toHaveClass('inbox-required-label');
    expect(screen.getByText('Subject:')).toHaveClass('inbox-required-label');
    expect(screen.getByLabelText('Subject:')).toBeRequired();
  });

  it('requires a typed subject only for Generic CRM email', async () => {
    renderInbox();
    fireEvent.click(await screen.findByText('Compose Email'));
    const subject = screen.getByLabelText('Subject:');
    fireEvent.change(screen.getByLabelText('To:'), { target: { value: 'client@x.com' } });
    fireEvent.change(screen.getByLabelText('Message:'), { target: { value: 'Hello' } });
    fireEvent.change(subject, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Email' }));
    expect(notifyError).toHaveBeenCalledWith('Subject is required.');
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/communications/send-email', expect.anything());
  });

  it('refreshes Generic CRM inbox messages with a fresh request', async () => {
    renderInbox();
    await screen.findByText(sampleInboxEmail.subject);
    const newEmail = { ...sampleInboxEmail, id: 777, subject: 'New reply after refresh' };
    fetchApiMock.mockImplementation((url, options) =>
      url.startsWith('/api/communications/inbox?') && options?.cache === 'no-store'
        ? Promise.resolve([newEmail])
        : defaultFetch(url, options));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh inbox' }));
    expect(screen.getByRole('status')).toHaveTextContent('Refreshing inbox');
    expect(await screen.findByText('New reply after refresh')).toBeInTheDocument();
    expect(fetchApiMock).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/communications\/inbox\?/), expect.objectContaining({ cache: 'no-store' }));
    expect(notifySuccess).not.toHaveBeenCalledWith('Inbox refreshed');
  });

  it('marks Generic CRM mail in both folders and on every page read and unread', async () => {
    const mail = Array.from({ length: 62 }, (_, index) => ({
      ...sampleInboxEmail,
      id: 1000 + index,
      subject: `Paged mail ${index + 1}`,
      direction: index < 52 ? 'INBOUND' : 'OUTBOUND',
      read: false,
    }));
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/communications/inbox/mark-all-read') {
        mail.forEach((email) => { email.read = true; });
        return Promise.resolve({ updated: 62, read: true });
      }
      if (url === '/api/communications/inbox/mark-all-unread') {
        mail.forEach((email) => { email.read = false; });
        return Promise.resolve({ updated: 62, read: false });
      }
      if (url.startsWith('/api/communications/inbox?')) {
        const params = new URLSearchParams(url.split('?')[1]);
        const page = Number(params.get('page'));
        const limit = Number(params.get('limit'));
        return Promise.resolve({
          emails: mail.slice((page - 1) * limit, page * limit).map((email) => ({ ...email })),
          pagination: { total: mail.length, page, limit, pages: 2, hasMore: page < 2 },
        });
      }
      return defaultFetch(url, options);
    });
    renderInbox();
    await screen.findByText('Paged mail 1');
    fireEvent.click(screen.getByRole('button', { name: 'More inbox actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark all as read' }));
    await waitFor(() => expect(mail.every((email) => email.read)).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    const lastPageMail = await screen.findByText('Paged mail 51');
    expect(lastPageMail.closest('.inbox-email-row')).toHaveClass('is-read');
    fireEvent.click(screen.getByRole('button', { name: 'More inbox actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark all as unread' }));
    await waitFor(() => expect(mail.every((email) => !email.read)).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    const firstPageMail = await screen.findByText('Paged mail 1');
    expect(firstPageMail.closest('.inbox-email-row')).not.toHaveClass('is-read');
  });

  it("persists an opened unread email as read", async () => {
    const user = userEvent.setup();
    renderInbox();

    const emailRow = await screen.findByText(sampleInboxEmail.subject);
    await user.click(emailRow);

    await waitFor(() => {
      expect(fetchApiMock.mock.calls.some(
        ([url, opts]) => url === `/api/communications/inbox/${sampleInboxEmail.id}/read` && opts?.method === "POST",
      )).toBe(true);
    });
  });

  it("shows one Generic CRM summary line below each sender and opens the full email from it", async () => {
    const user = userEvent.setup();
    renderInbox();

    const subject = await screen.findByText("client itinerary update");
    const summary = subject.closest(".inbox-email-row__preview");
    const row = summary.closest(".inbox-email-row");

    expect(row).toBeTruthy();
    expect(summary).toHaveTextContent(
      "client itinerary update — Please confirm the revised itinerary.",
    );
    expect(row.querySelectorAll(".inbox-email-row__preview")).toHaveLength(1);
    expect(row.querySelector(".inbox-email-row__subject")).toBeNull();

    await user.click(summary);

    expect(await screen.findByRole("heading", { name: "client itinerary update" })).toBeInTheDocument();
    expect(screen.getByText("Please confirm the revised itinerary.")).toBeInTheDocument();
  });

  it("shows a one-line fallback for Generic CRM emails without a subject or body", async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if ((!opts || !opts.method || opts.method === "GET") && typeof url === "string" && url.startsWith("/api/communications/inbox")) {
        return Promise.resolve([{ ...sampleInboxEmail, id: 103, subject: "", body: "" }]);
      }
      return defaultFetch(url, opts);
    });

    renderInbox();

    const fallback = await screen.findByText("(No email content)");
    expect(fallback).toHaveClass("inbox-email-row__preview");
    expect(fallback).toHaveStyle({ whiteSpace: "nowrap", textOverflow: "ellipsis" });
  });

  it("keeps branded HTML email media inside the detail modal", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((url, opts) => {
      if ((!opts || !opts.method || opts.method === "GET") && typeof url === "string" && url.startsWith("/api/communications/inbox")) {
        return Promise.resolve([{ ...sampleInboxEmail, body: '<p>Hi</p><img src="https://example.com/logo.png" style="max-width:180px;max-height:72px" alt="Brand logo">' }]);
      }
      return defaultFetch(url, opts);
    });

    renderInbox();
    await user.click(await screen.findByText(sampleInboxEmail.subject));

    const body = document.querySelector(".inbox-email-body");
    expect(body).toBeTruthy();
    expect(body.querySelector("img")).toHaveAttribute("alt", "Brand logo");
    expect(body.querySelector("img")).toHaveStyle({ maxWidth: "180px", maxHeight: "72px" });
    expect(body).toHaveClass("inbox-email-body");
    const dialog = body.closest(".inbox-email-detail-modal");
    expect(dialog).toHaveStyle({ display: "flex", overflow: "hidden" });
    expect(body.closest(".inbox-email-detail-scroll")).toHaveStyle({ overflowY: "auto", minHeight: "0" });
    expect(dialog.querySelector("button.btn-secondary")).toBeInTheDocument();
  });

  it("uses the shared full-width Generic CRM content shell", async () => {
    renderInbox();

    const shell = await screen.findByTestId("inbox-page-shell");
    expect(shell).toHaveStyle({
      padding: "0px",
      maxWidth: "100%",
      margin: "0px",
      height: "100%",
      minHeight: "0",
      overflowY: "hidden",
    });

    const listCard = screen.getByTestId("inbox-list-card");
    expect(listCard).toHaveStyle({
      width: "100%",
      flex: "1 1 auto",
      maxHeight: "none",
      minHeight: "0",
      overflowY: "hidden",
    });

    const messageScroll = listCard.querySelector(".inbox-message-scroll--generic");
    expect(messageScroll).toContainElement(await screen.findByText(sampleInboxEmail.subject));
    expect(messageScroll).not.toContainElement(screen.getByRole("searchbox", { name: "Search mail" }));
    expect(messageScroll).not.toContainElement(screen.getByRole("tablist", { name: "Email folder" }));
    expect(messageScroll).toHaveStyle({ flex: "1 1 auto", overflowY: "auto" });
    expect(listCard.querySelector(".inbox-toolbar--generic")).toBeTruthy();
  });

  it("keeps Generic CRM message rows stationary on hover", async () => {
    renderInbox();

    const row = (await screen.findByText(sampleInboxEmail.subject)).closest(".inbox-email-row");
    expect(row).toBeTruthy();
    expect(row).not.toHaveClass("table-row-hover");
  });

  it("opens the restored composer with autocomplete, Cc/Bcc, and theme-aware modal surfaces", async () => {
    document.documentElement.setAttribute("data-theme", "dark");
    const user = userEvent.setup();
    renderInbox();

    await waitFor(() => expect(screen.getByText("Compose Email")).toBeInTheDocument());
    await user.click(screen.getByText("Compose Email"));

    const heading = await screen.findByRole("heading", { name: /new message/i });
    const modal = heading.closest(".card.modal");
    expect(modal).toHaveStyle({ background: "var(--modal-bg)", color: "var(--text-primary)" });

    const toggle = screen.getByRole("button", { name: /cc \/ bcc/i });
    expect(screen.queryByLabelText(/^Cc:$/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Bcc:$/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Subject:$/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Following up")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Professional")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /ai draft/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /subjects/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /send email/i })).toBeInTheDocument();

    const toInput = screen.getByPlaceholderText(/client@company.com/i);
    expect(toInput).toHaveAttribute("aria-expanded", "false");
    await user.click(toInput);
    expect(screen.getByRole("listbox", { name: "Recipient suggestions" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "rishu@x.in" })).toBeInTheDocument();
    await user.type(toInput, "rishu");
    expect(toInput).toHaveAttribute("aria-expanded", "true");
    const suggestion = await screen.findByRole("option", { name: "rishu@x.in" });
    expect(suggestion).toHaveTextContent("Rishu Goyal");
    await user.click(suggestion);
    expect(toInput).toHaveValue("rishu@x.in");

    await user.click(toggle);
    expect(screen.getByLabelText(/^Cc:$/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Bcc:$/)).toBeInTheDocument();
  });

  it("keeps recipient suggestions beyond the first six available in the scrollable list", async () => {
    const user = userEvent.setup();
    renderInbox();

    await waitFor(() => expect(screen.getByText("Compose Email")).toBeInTheDocument());
    await user.click(screen.getByText("Compose Email"));
    const toInput = screen.getByPlaceholderText(/client@company.com/i);
    await user.click(toInput);

    expect(screen.getByRole("listbox", { name: "Recipient suggestions" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "additional-6@x.in" })).toBeInTheDocument();
  });

  it("sends the typed subject through /api/communications/send-email", async () => {
    const user = userEvent.setup();
    renderInbox();

    await waitFor(() => expect(screen.getByText("Compose Email")).toBeInTheDocument());
    await user.click(screen.getByText("Compose Email"));

    await user.type(screen.getByPlaceholderText(/client@company.com/i), "primary@x.com");
    await user.click(screen.getByRole("button", { name: /cc \/ bcc/i }));
    await user.type(screen.getByLabelText(/^Cc:$/), "cc1@x.com, cc2@x.com");
    await user.type(screen.getByLabelText(/^Bcc:$/), "bcc@x.com");
    await user.type(screen.getByLabelText(/^Subject:$/), "subject-here");
    await user.type(screen.getByPlaceholderText(/write your email here/i), "body-here");

    await user.click(screen.getByRole("button", { name: /send email/i }));

    await waitFor(() => {
      const sendCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === "/api/communications/send-email" && opts?.method === "POST",
      );
      expect(sendCall).toBeTruthy();
      const sentBody = JSON.parse(sendCall[1].body);
      expect(sentBody.to).toBe("primary@x.com");
      expect(sentBody.cc).toBe("cc1@x.com, cc2@x.com");
      expect(sentBody.bcc).toBe("bcc@x.com");
      expect(sentBody.subject).toBe("subject-here");
      expect(sentBody.body).toBe("body-here");
    });
  }, 15_000);

  it("does not show success when SendGrid rejects the sender identity", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((url, opts) => {
      if (opts?.method === "POST" && url === "/api/communications/send-email") {
        return Promise.resolve({
          success: true,
          delivered: false,
          reason: "sendgrid_error_403",
        });
      }
      return defaultFetch(url, opts);
    });
    renderInbox();

    await waitFor(() => expect(screen.getByText("Compose Email")).toBeInTheDocument());
    await user.click(screen.getByText("Compose Email"));
    await user.type(screen.getByPlaceholderText(/client@company.com/i), "failed@example.com");
    await user.type(screen.getByLabelText(/^Subject:$/), "sender identity check");
    await user.type(screen.getByPlaceholderText(/write your email here/i), "body");
    await user.click(screen.getByRole("button", { name: /send email/i }));

    await waitFor(() => {
      expect(notifyInfo).toHaveBeenCalledWith(
        "Email was not sent because the configured sender address is not verified in SendGrid.",
        expect.objectContaining({ onClick: expect.any(Function) }),
      );
    });
    expect(notifySuccess).not.toHaveBeenCalledWith("Email sent successfully.");
  }, 15_000);

  it("explains when Generic CRM email cannot send without SendGrid configuration", async () => {
    fetchApiMock.mockImplementation((url, opts) =>
      opts?.method === "POST" && url === "/api/communications/send-email"
        ? Promise.resolve({ success: true, delivered: false, reason: "no_api_key" })
        : defaultFetch(url, opts));
    renderInbox();
    fireEvent.click(await screen.findByText("Compose Email"));
    fireEvent.change(screen.getByLabelText("To:"), { target: { value: "client@example.com" } });
    fireEvent.change(screen.getByLabelText("Subject:"), { target: { value: "Follow up" } });
    fireEvent.change(screen.getByLabelText("Message:"), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send Email" }));
    await waitFor(() => expect(notifyError).toHaveBeenCalledWith(expect.stringContaining("SendGrid is not configured")));
    expect(notifySuccess).not.toHaveBeenCalled();
  });

  it("loads subject ideas and sends the restored AI draft flow with the selected subject", async () => {
    const user = userEvent.setup();
    renderInbox();

    await waitFor(() => expect(screen.getByText("Compose Email")).toBeInTheDocument());
    await user.click(screen.getByText("Compose Email"));

    const toInput = screen.getByPlaceholderText(/client@company.com/i);
    await user.type(toInput, "primary@x.com");
    await user.click(screen.getByRole("button", { name: /cc \/ bcc/i }));
    await user.type(screen.getByLabelText(/^Cc:$/), "cc1@x.com");
    await user.type(screen.getByLabelText(/^Bcc:$/), "bcc@x.com");
    await user.type(screen.getByPlaceholderText(/write your email here/i), "Draft me");
    await user.click(screen.getByRole("button", { name: /subjects/i }));

    expect(await screen.findByText("Subject ideas")).toBeInTheDocument();
    const subjectButton = await screen.findByRole("button", { name: "Travel itinerary ready" });
    await user.click(subjectButton);
    expect(screen.getByLabelText(/^Subject:$/)).toHaveValue("Travel itinerary ready");

    await user.click(screen.getByRole("button", { name: /ai draft/i }));
    await waitFor(() => {
      const draftCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === "/api/ai/draft" && opts?.method === "POST",
      );
      expect(draftCall).toBeTruthy();
      const draftRequest = JSON.parse(draftCall[1].body);
      expect(draftRequest.subject).toBe("Travel itinerary ready");
      expect(draftRequest.context).toBe("Travel itinerary ready");
      expect(draftRequest.recipientEmail).toBe("primary@x.com");
    });

    await waitFor(() =>
      expect(screen.getByPlaceholderText(/write your email here/i)).toHaveDisplayValue(
        /revised itinerary/i,
      ),
    );

    await user.click(screen.getByRole("button", { name: /send email/i }));

    await waitFor(() => {
      const sendCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === "/api/communications/send-email" && opts?.method === "POST",
      );
      expect(sendCall).toBeTruthy();
      const sentBody = JSON.parse(sendCall[1].body);
      expect(sentBody.to).toBe("primary@x.com");
      expect(sentBody.cc).toBe("cc1@x.com");
      expect(sentBody.bcc).toBe("bcc@x.com");
      expect(sentBody.subject).toBe("Travel itinerary ready");
      expect(sentBody.body).toMatch(/revised itinerary/);
    });
  }, 15_000);

  it("uses the updated subject instead of the previous AI body when drafting again", async () => {
    const user = userEvent.setup();
    renderInbox();

    await waitFor(() => expect(screen.getByText("Compose Email")).toBeInTheDocument());
    await user.click(screen.getByText("Compose Email"));

    const subjectInput = screen.getByLabelText(/^Subject:$/);
    const bodyInput = screen.getByPlaceholderText(/write your email here/i);
    await user.type(subjectInput, "Original subject");
    await user.click(screen.getByRole("button", { name: /ai draft/i }));
    await waitFor(() => expect(bodyInput).toHaveDisplayValue(/revised itinerary/i));

    await user.clear(subjectInput);
    await user.type(subjectInput, "Updated subject");
    await user.click(screen.getByRole("button", { name: /ai draft/i }));

    await waitFor(() => {
      const draftCalls = fetchApiMock.mock.calls.filter(
        ([url, opts]) => url === "/api/ai/draft" && opts?.method === "POST",
      );
      expect(draftCalls).toHaveLength(2);

      const secondDraftRequest = JSON.parse(draftCalls[1][1].body);
      expect(secondDraftRequest.subject).toBe("Updated subject");
      expect(secondDraftRequest.context).toBe("Updated subject");
      expect(secondDraftRequest.context).not.toContain("revised itinerary");
    });
  }, 15_000);

  it("keeps Cc/Bcc collapsed until the toggle is clicked", async () => {
    const user = userEvent.setup();
    renderInbox();

    await waitFor(() => expect(screen.getByText("Compose Email")).toBeInTheDocument());
    await user.click(screen.getByText("Compose Email"));

    const toggle = await screen.findByRole("button", { name: /cc \/ bcc/i });
    expect(toggle).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Cc:$/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Bcc:$/)).not.toBeInTheDocument();

    await user.click(toggle);

    expect(screen.getByLabelText(/^Cc:$/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Bcc:$/)).toBeInTheDocument();
  });

  it("passes the selected CRM contact to the AI draft request", async () => {
    const user = userEvent.setup();
    renderInbox();

    await waitFor(() => expect(screen.getByText("Compose Email")).toBeInTheDocument());
    await user.click(screen.getByText("Compose Email"));
    await user.type(screen.getByPlaceholderText(/client@company.com/i), "muralidhar");
    await user.click(await screen.findByRole("option", { name: "muralidhar@travelstall.in" }));
    await user.type(screen.getByLabelText(/^Subject:$/), "Travel booking confirmation");
    await user.click(screen.getByRole("button", { name: /ai draft/i }));

    await waitFor(() => {
      const draftCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === "/api/ai/draft" && opts?.method === "POST",
      );
      expect(draftCall).toBeTruthy();
      const draftRequest = JSON.parse(draftCall[1].body);
      expect(draftRequest.contactId).toBe("42");
      expect(draftRequest.recipientEmail).toBe("muralidhar@travelstall.in");
      expect(draftRequest.subject).toBe("Travel booking confirmation");
    });
  }, 15_000);

  it('renders "All / Inbox / Sent" and switches backend folder filters', async () => {
    const user = userEvent.setup();
    renderInbox();

    await waitFor(() => expect(screen.getByRole("tab", { name: "All" })).toBeInTheDocument());
    expect(screen.getByRole("tab", { name: "Inbox" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Sent" })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Sent" }));
    await waitFor(() => {
      const sentFetch = fetchApiMock.mock.calls.find(
        ([url]) => typeof url === "string" && url.startsWith("/api/communications/inbox?folder=sent&page=1&limit="),
      );
      expect(sentFetch).toBeTruthy();
    });

    await user.click(screen.getByRole("tab", { name: "Inbox" }));
    await waitFor(() => {
      const inboxFetch = fetchApiMock.mock.calls.find(
        ([url]) => typeof url === "string" && url.startsWith("/api/communications/inbox?folder=inbox&page=1&limit="),
      );
      expect(inboxFetch).toBeTruthy();
    });
  });

  it('adds a generic-only custom date range to inbox requests', async () => {
    const user = userEvent.setup();
    renderInbox();

    await waitFor(() => expect(screen.getByLabelText('From date')).toBeInTheDocument());
    await user.type(screen.getByLabelText('From date'), '2026-09-01');
    await user.type(screen.getByLabelText('To date'), '2026-09-04');

    await waitFor(() => {
      expect(fetchApiMock.mock.calls.some(([url]) => url === '/api/communications/inbox?dateFrom=2026-09-01&dateTo=2026-09-04&page=1&limit=50')).toBe(true);
    });
  });

  it('searches the complete Generic inbox on the server and ignores stale responses', async () => {
    const user = userEvent.setup();
    let resolveOlderSearch;
    const olderSearch = new Promise((resolve) => {
      resolveOlderSearch = resolve;
    });
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.includes('/api/communications/inbox?')) {
        if (url.includes('q=older')) return olderSearch;
        if (url.includes('q=newer')) {
          return Promise.resolve({
            emails: [{ ...sampleInboxEmail, id: 202, subject: 'newer server result' }],
            pagination: { total: 1, page: 1, limit: 12, pages: 1, hasMore: false },
          });
        }
      }
      return defaultFetch(url, opts);
    });

    renderInbox();
    const search = await screen.findByRole('searchbox', { name: 'Search mail' });
    await user.type(search, 'older');
    await waitFor(() => {
      expect(fetchApiMock.mock.calls.some(([url]) => typeof url === 'string' && url.includes('q=older'))).toBe(true);
    });

    await user.clear(search);
    await user.type(search, 'newer');
    expect(await screen.findByText('newer server result')).toBeInTheDocument();

    resolveOlderSearch({
      emails: [{ ...sampleInboxEmail, id: 201, subject: 'older stale result' }],
      pagination: { total: 1, page: 1, limit: 12, pages: 1, hasMore: false },
    });
    await waitFor(() => expect(screen.queryByText('older stale result')).not.toBeInTheDocument());
    expect(screen.getByText('newer server result')).toBeInTheDocument();
  });

  it('refreshes the global sidebar count after bulk read state changes', async () => {
    const user = userEvent.setup();
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
    renderInbox();

    await waitFor(() => expect(screen.getByRole('button', { name: /more inbox actions/i })).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /more inbox actions/i }));
    await user.click(screen.getByRole('menuitem', { name: /mark all as read/i }));

    await waitFor(() => {
      expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'sidebar:counts-changed' }));
    });
    dispatchSpy.mockRestore();
  });

  it.each(["wellness", "travel"])('shows the full inbox toolbar for %s tenants', async (vertical) => {
    const user = userEvent.setup();
    renderInbox({ tenant: { vertical } });

    expect(screen.getByTestId("inbox-page-shell")).not.toHaveClass("inbox-page-shell--generic");
    expect(screen.getByTestId("inbox-list-card")).not.toHaveClass("inbox-list-card--generic");
    expect(document.querySelector(".inbox-message-scroll--generic")).toBeNull();

    expect(await screen.findByRole('searchbox', { name: 'Search mail' })).toBeInTheDocument();
    expect(screen.getByLabelText('From date')).toBeInTheDocument();
    expect(screen.getByLabelText('To date')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh inbox' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More inbox actions' })).toBeInTheDocument();

    await user.type(screen.getByRole('searchbox', { name: 'Search mail' }), 'client');
    await waitFor(() => {
      expect(fetchApiMock.mock.calls.some(([url]) => typeof url === 'string' && url.includes('q=client'))).toBe(true);
    });
  });

  it('renders compact two-line Travel email rows in All, Inbox, and Sent', async () => {
    const user = userEvent.setup();
    renderInbox({ tenant: { vertical: 'travel' } });

    const inboxSubject = await screen.findByText('client itinerary update');
    expect(screen.getByTestId('inbox-page-shell')).toHaveClass('inbox-page-shell--travel');
    const listCard = screen.getByTestId('inbox-list-card');
    const toolbar = listCard.querySelector('.inbox-toolbar');
    const messageList = listCard.querySelector('.travel-inbox-message-list');
    expect(listCard).toHaveStyle({ maxHeight: 'none', overflowY: 'hidden' });
    expect(toolbar).toHaveStyle({ position: 'relative', background: 'var(--modal-bg, #ffffff)' });
    expect(messageList).toHaveStyle({ overflowY: 'auto', minHeight: '0' });
    expect(toolbar.parentElement).toBe(messageList.parentElement);
    expect(toolbar.compareDocumentPosition(messageList) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const inboxRow = inboxSubject.closest('.travel-inbox-email-row');
    expect(inboxRow.querySelector('.travel-inbox-email-row__addresses')).toHaveTextContent('client@x.com');
    expect(inboxRow.querySelector('.travel-inbox-email-row__addresses')).toHaveTextContent('me@globussoft.com');
    expect(inboxRow.querySelector('.travel-inbox-email-row__date')).toBeInTheDocument();
    const summary = inboxSubject.closest('.travel-inbox-email-row__summary');
    expect(summary.querySelector('.travel-inbox-email-row__separator')).toHaveTextContent('—');
    expect(summary.querySelector('.travel-inbox-email-row__preview')).toHaveTextContent('Please confirm the revised itinerary.');
    expect(inboxRow.querySelector('.travel-inbox-email-row__unread-dot')).toBeInTheDocument();
    expect(screen.getByText('sample sent').closest('.travel-inbox-email-row')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Inbox' }));
    expect(await screen.findByText('client itinerary update')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Sent' }));
    const sentSubject = await screen.findByText('sample sent');
    expect(sentSubject.closest('.travel-inbox-email-row__summary').querySelector('.travel-inbox-email-row__preview')).toHaveTextContent('hello there');
    await user.click(sentSubject);
    expect(await screen.findByRole('heading', { name: 'sample sent' })).toBeInTheDocument();
  });

  it('closes the inbox actions menu when clicking outside it', async () => {
    const user = userEvent.setup();
    renderInbox();

    await waitFor(() => expect(screen.getByRole('button', { name: /more inbox actions/i })).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /more inbox actions/i }));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    await user.click(screen.getByRole('heading', { name: 'Unified Inbox' }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it("shows theme-aware surfaces for the email list", async () => {
    document.documentElement.setAttribute("data-theme", "dark");

    renderInbox();
    await waitFor(() => expect(screen.getByRole("tablist", { name: /Email folder/i })).toBeInTheDocument());

    const folderTabs = screen.getByRole("tablist", { name: /Email folder/i });
    expect(folderTabs).toHaveStyle({ background: "var(--subtle-bg-2)" });

    const readRow = screen.getByText("sample sent").closest(".inbox-email-row");
    expect(readRow).toHaveStyle({ background: "var(--subtle-bg-4)" });
    expect(readRow.style.background).not.toContain("rgba(0,0,0,0.2)");

    const unreadRow = screen.getByText("client itinerary update").closest(".inbox-email-row");
    expect(unreadRow).toHaveStyle({ background: "var(--subtle-bg-3)" });
    expect(unreadRow.style.background).not.toContain("rgba(59, 130, 246, 0.05)");
  });

  it("uses the modal background token for the email detail dialog", async () => {
    const user = userEvent.setup();
    renderInbox();

    await waitFor(() => expect(screen.getByText("sample sent")).toBeInTheDocument());
    await user.click(screen.getByText("sample sent"));

    const emailHeading = await screen.findByRole("heading", { name: /^Email$/i });
    const modal = emailHeading.closest(".card.modal");
    expect(modal).toBeTruthy();
    expect(modal).toHaveStyle({ background: "var(--modal-bg)" });
    expect(modal).toHaveStyle({ color: "var(--text-primary)" });
  });

  it("linkifies URLs in the email detail modal body", async () => {
    const user = userEvent.setup();
    fetchApiMock.mockImplementation((url, opts) => {
      if (!opts || !opts.method || opts.method === "GET") {
        if (url === "/api/communications/inbox" || url.startsWith("/api/communications/inbox?")) {
          return Promise.resolve([sampleLinkedEmail]);
        }
        if (url === "/api/contacts") return Promise.resolve([sampleContact]);
        if (url === "/api/wellness/patients") return Promise.resolve({ patients: [] });
      }
      return Promise.resolve([]);
    });

    renderInbox();
    await waitFor(() => expect(screen.getByText(/Meeting invitation/i)).toBeInTheDocument());

    await user.click(screen.getByText(/Meeting invitation/i));

    const link = await screen.findByRole("link", { name: "https://meet.google.com/pfk-ghvu-ubk" });
    expect(link).toHaveAttribute("href", "https://meet.google.com/pfk-ghvu-ubk");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
  });

  it("renders meeting-confirmation HTML in travel inbox mail instead of showing markup", async () => {
    const user = userEvent.setup();
    const meetingEmail = {
      ...sampleInboxEmail,
      subject: "Your Conversation with TMC is Confirmed",
      body: `<table width="100%" cellpadding="0" cellspacing="0">
        <tr><td align="center"><img src="https://example.com/logo.png" width="160" alt="TMC logo" /></td></tr>
        <tr><td style="padding: 12px">
          <p>Hi Asim shaw,</p>
          <p>Your conversation is confirmed.</p>
          <a href="https://zoom.us/j/123">Join Meeting</a>
        </td></tr>
      </table>`,
    };
    fetchApiMock.mockImplementation((url, opts) => {
      if (!opts || !opts.method || opts.method === "GET") {
        if (url === "/api/communications/inbox" || url.startsWith("/api/communications/inbox?")) {
          return Promise.resolve([meetingEmail]);
        }
        if (url === "/api/contacts") return Promise.resolve([sampleContact]);
        if (url === "/api/wellness/patients") return Promise.resolve({ patients: [] });
      }
      return Promise.resolve([]);
    });

    renderInbox({ tenant: { vertical: "travel" } });
    await user.click(await screen.findByText(meetingEmail.subject));

    expect(await screen.findByText("Hi Asim shaw,")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Join Meeting" })).toHaveAttribute("href", "https://zoom.us/j/123");
    const logo = screen.getByRole("img", { name: "TMC logo" });
    expect(logo).toHaveAttribute("width", "160");
    expect(logo.closest("td")).toHaveAttribute("align", "center");
    expect(logo.closest(".inbox-email-body")).toHaveStyle({ whiteSpace: "normal" });
    expect(screen.getByText("Hi Asim shaw,").closest("td")).toHaveStyle({ padding: "12px" });
    expect(screen.queryByText(/<div style=/)).not.toBeInTheDocument();
  });

  it('shows AM/PM for previously stored Generic CRM meeting emails', async () => {
    const meetingEmail = {
      ...sampleInboxEmail,
      id: 808,
      subject: 'Meeting assigned — 2026-12-16 at 12:24',
      body: 'You have been assigned to a meeting on 2026-12-16 at 12:24.\nPlease join on time.',
    };
    fetchApiMock.mockImplementation((url, options) =>
      url.startsWith('/api/communications/inbox?') ? Promise.resolve([meetingEmail]) : defaultFetch(url, options));
    renderInbox();
    expect(await screen.findByText(/Meeting assigned — 2026-12-16 at 12:24 PM/)).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Meeting assigned — 2026-12-16 at 12:24 PM/));
    expect(screen.getByRole('heading', { name: 'Meeting assigned — 2026-12-16 at 12:24 PM' })).toBeInTheDocument();
    expect(document.querySelector('.inbox-email-body')).toHaveTextContent('meeting on 2026-12-16 at 12:24 PM');
  });

  it("submitting Schedule Meeting logs an activity for the selected contact", async () => {
    const user = userEvent.setup();
    renderInbox();

    await waitFor(() => expect(screen.getByRole("button", { name: /schedule meeting/i })).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /schedule meeting/i }));

    expect(await screen.findByRole("heading", { name: /Schedule Meeting/i })).toBeInTheDocument();
    expect(screen.getByText("Select Contact:")).toBeInTheDocument();
    expect(screen.getByText("Meeting Date:")).toBeInTheDocument();
    expect(screen.getByText("Meeting Time:")).toBeInTheDocument();
    expect(screen.getByText("Meeting Agenda & Conferencing Links:")).toBeInTheDocument();
    for (const label of ["Select Contact:", "Meeting Date:", "Meeting Time:", "Meeting Agenda & Conferencing Links:"]) {
      expect(screen.getByText(label)).toHaveClass('inbox-required-label');
    }
    expect(screen.getByText(/Assign Staff Members:/i)).not.toHaveClass('inbox-required-label');
    expect(screen.getByText(/Assign Staff Members:/i)).toBeInTheDocument();
    expect(screen.getByText(/Selected staff will receive the invite/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveClass("btn-secondary", "inbox-modal__cancel");

    const contactSelect = screen.getByRole("combobox");
    await user.selectOptions(contactSelect, "c1");

    const staffPicker = screen.getByRole("button", { name: /no staff selected/i });
    await user.click(staffPicker);
    await user.click(await screen.findByLabelText(/Travel Telecaller/i));
    await user.click(screen.getByLabelText(/RFU Advisor/i));
    expect(screen.getByRole("button", { name: /2 selected/i })).toBeInTheDocument();

    const dateInput = document.querySelector('input[type="date"]');
    const timeInput = document.querySelector('input[type="time"]');
    expect(dateInput).toBeTruthy();
    expect(timeInput).toBeTruthy();

    const datePicker = vi.fn();
    const timePicker = vi.fn();
    Object.defineProperty(dateInput, "showPicker", { value: datePicker, configurable: true });
    Object.defineProperty(timeInput, "showPicker", { value: timePicker, configurable: true });

    await user.click(dateInput);
    await user.click(timeInput);
    expect(datePicker).toHaveBeenCalled();
    expect(timePicker).toHaveBeenCalled();
    expect(fireEvent.keyDown(dateInput, { key: "1", code: "Digit1" })).toBe(false);
    expect(fireEvent.keyDown(timeInput, { key: "1", code: "Digit1" })).toBe(false);

    const start = new Date(Date.now() + 24 * 60 * 60 * 1000);
    setNativeInputValue(dateInput, formatLocalDateKey(start));
    setNativeInputValue(timeInput, '14:30');
    expect(dateInput).toHaveValue(formatLocalDateKey(start));
    expect(timeInput).toHaveValue('14:30');
    await user.type(screen.getByPlaceholderText(/Zoom\/Google Meet links/i), "product demo agenda");

    await user.click(screen.getByRole("button", { name: /send invites/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) => typeof url === "string" && url === "/api/contacts/c1/activities" && opts?.method === "POST",
      );
      expect(call).toBeTruthy();
      const body = JSON.parse(call[1].body);
      expect(body.type).toBe("Meeting");
      expect(body.description).toMatch(/product demo agenda/);
      expect(body.description).toContain('2:30 PM');
      expect(body.description).toMatch(/Assigned staff: Travel Telecaller, RFU Advisor\./);

      const calendarCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === "/api/calendar/google/events" && opts?.method === "POST",
      );
      expect(calendarCall).toBeTruthy();
      const calendarBody = JSON.parse(calendarCall[1].body);
      expect(calendarBody.title).toBe("Meeting with Rishu Goyal");
      expect(calendarBody.attendees).toEqual(
        expect.arrayContaining([sampleContact.email, "telecaller@travelstall.demo", "rfu-advisor@travelstall.demo"]),
      );
      expect(calendarBody.description).toContain('2:30 PM');

      const contactEmailCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === "/api/communications/send-email" && opts?.method === "POST" && JSON.parse(opts.body).to === sampleContact.email,
      );
      expect(contactEmailCall).toBeTruthy();
      expect(JSON.parse(contactEmailCall[1].body).subject).toContain('2:30 PM');
      expect(JSON.parse(contactEmailCall[1].body).body).toContain('2:30 PM');

      const staffEmailCall = fetchApiMock.mock.calls.find(
        ([url, opts]) =>
          url === "/api/communications/send-email" &&
          opts?.method === "POST" &&
          JSON.parse(opts.body).to === "telecaller@travelstall.demo, rfu-advisor@travelstall.demo",
      );
      expect(staffEmailCall).toBeTruthy();
      expect(JSON.parse(staffEmailCall[1].body).subject).toContain('2:30 PM');
      expect(JSON.parse(staffEmailCall[1].body).body).toContain('2:30 PM');

      const notificationCalls = fetchApiMock.mock.calls.filter(
        ([url, opts]) => url === "/api/notifications" && opts?.method === "POST",
      );
      expect(notificationCalls).toHaveLength(2);
      expect(JSON.parse(notificationCalls[0][1].body).title).toContain('2:30 PM');
      expect(JSON.parse(notificationCalls[0][1].body).message).toContain('2:30 PM');
      expect(
        notificationCalls.map(([, opts]) => JSON.parse(opts.body).targetUserId).sort(),
      ).toEqual(["staff-1", "staff-2"]);
    });
  }, 15_000);

  it("blocks meetings scheduled in the past", async () => {
    const user = userEvent.setup();
    renderInbox();

    await waitFor(() => expect(screen.getByRole("button", { name: /schedule meeting/i })).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /schedule meeting/i }));

    await user.selectOptions(screen.getByRole("combobox"), "c1");
    await user.type(screen.getByPlaceholderText(/Zoom\/Google Meet links/i), "past agenda");

    const past = new Date(Date.now() - 60 * 60 * 1000);
    const dateInput = document.querySelector('input[type="date"]');
    const timeInput = document.querySelector('input[type="time"]');
    setNativeInputValue(dateInput, formatLocalDateKey(past));
    setNativeInputValue(timeInput, formatLocalTimeKey(past));
    expect(dateInput).toHaveValue(formatLocalDateKey(past));
    expect(timeInput).toHaveValue(formatLocalTimeKey(past));
    dateInput.removeAttribute("min");
    timeInput.removeAttribute("min");

    await user.click(screen.getByRole("button", { name: /send invites/i }));

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith("Meeting start time must be now or in the future.");
      expect(
        fetchApiMock.mock.calls.some(
          ([url, opts]) => typeof url === "string" && url.includes("/activities") && opts?.method === "POST",
        ),
      ).toBe(false);
      expect(
        fetchApiMock.mock.calls.some(
          ([url, opts]) => typeof url === "string" && url.includes("/api/calendar/") && opts?.method === "POST",
        ),
      ).toBe(false);
    });
  }, 15_000);
});
