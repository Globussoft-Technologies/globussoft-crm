import { useState, useEffect, useRef, useCallback, useContext } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Mail,
  Search,
  RefreshCw,
  MoreVertical,
  ChevronLeft,
  ChevronRight,
  ArrowRight,
  User,
  Send,
  Calendar,
  X,
  Paperclip,
  Sparkles,
  Lightbulb,
} from "lucide-react";
import MultiSelectDropdown from "../components/MultiSelectDropdown";
import PageHeaderInfo from "../components/PageHeaderInfo";
import { AuthContext } from "../App";
import { fetchApi } from "../utils/api";
import { useNotify } from "../utils/notify";
import { usePermissions } from "../hooks/usePermissions";
import { isRichTextMarkup, richTextToPlainText, RichText } from "../utils/richText";

function getInboxPageSize() {
  // Keep the page size fixed so pagination represents a predictable batch.
  // The inbox card is independently scrollable, so viewport height should not
  // reduce the number of records fetched from the server.
  return 50;
}

function formatMobileInboxDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function getInboxPreviewText(body) {
  const value = String(body ?? "");
  const text = isRichTextMarkup(value)
    ? richTextToPlainText(value.replace(/<\/(?:p|div|li|h[1-6]|tr|blockquote)>/gi, " ").replace(/<br\s*\/?\s*>/gi, " "))
    : value;
  return text.replace(/\s+/g, " ").trim();
}

function mergeUniqueById(previous, next) {
  const seen = new Set();
  const merged = [];
  for (const item of [...previous, ...next]) {
    if (!item || item.id == null || seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged;
}

function extractPagedRows(payload, primaryKey) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.[primaryKey])) return payload[primaryKey];
  if (Array.isArray(payload?.messages)) return payload.messages;
  return [];
}

function extractPagination(payload, fallbackPage, fallbackLimit, rows) {
  const meta = payload?.pagination || {};
  const limit = Number.isFinite(meta.limit) && meta.limit > 0 ? meta.limit : fallbackLimit;
  const page = Number.isFinite(meta.page) && meta.page > 0 ? meta.page : fallbackPage;
  const total = Number.isFinite(meta.total) && meta.total >= 0 ? meta.total : rows.length;
  const hasMore =
    typeof meta.hasMore === "boolean"
      ? meta.hasMore
      : page * limit < total;
  return {
    page,
    limit,
    total,
    pages: Number.isFinite(meta.pages) && meta.pages > 0 ? meta.pages : Math.max(1, Math.ceil(total / limit)),
    hasMore,
  };
}

const URL_REGEX = /(https?:\/\/[^\s<>"')\]]+)/gi;

function renderTextWithLinks(text) {
  const input = String(text ?? "");
  if (!input) return input;

  const linkRegex = new RegExp(URL_REGEX.source, URL_REGEX.flags);
  const nodes = [];
  let lastIndex = 0;

  for (const match of input.matchAll(linkRegex)) {
    const url = match[0];
    const index = match.index ?? 0;

    if (index > lastIndex) {
      nodes.push(input.slice(lastIndex, index));
    }

    nodes.push(
      <a
        key={`${index}-${url}`}
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        style={{
          color: "var(--accent-color)",
          textDecoration: "underline",
          wordBreak: "break-word",
        }}
      >
        {url}
      </a>,
    );

    lastIndex = index + url.length;
  }

  if (nodes.length === 0) return input;
  if (lastIndex < input.length) {
    nodes.push(input.slice(lastIndex));
  }

  return nodes;
}

const COMPOSE_TONE_OPTIONS = [
  { value: "professional", label: "Professional" },
  { value: "friendly", label: "Friendly" },
  { value: "formal", label: "Formal" },
  { value: "casual", label: "Casual" },
];

function getRecipientQuery(rawValue) {
  const text = String(rawValue ?? "");
  const commaIndex = text.lastIndexOf(",");
  return (commaIndex >= 0 ? text.slice(commaIndex + 1) : text).trim();
}

function replaceRecipientQuery(rawValue, selectedEmail) {
  const text = String(rawValue ?? "");
  const commaIndex = text.lastIndexOf(",");
  if (commaIndex < 0) return selectedEmail;

  const prefix = text.slice(0, commaIndex + 1).trimEnd();
  return `${prefix} ${selectedEmail}`;
}

function buildFallbackSubject(toValue, bodyValue, tone) {
  const body = String(bodyValue ?? "").trim();
  if (body) {
    const firstLine = body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (firstLine) {
      return firstLine.slice(0, 72);
    }
  }

  const recipients = String(toValue ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (recipients.length > 0) {
    return `Following up with ${recipients[0]}`;
  }

  if (tone === "formal") return "Formal follow up";
  if (tone === "casual") return "Quick follow up";
  if (tone === "friendly") return "Friendly follow up";
  return "Following up";
}

function formatMeetingTime(time) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(time || ""));
  if (!match) return time;
  const hour = Number(match[1]);
  if (hour > 23) return time;
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}

function displayMeetingCopy(email, value) {
  if (!/^(Meeting assigned|Meeting invitation)\s*[—-]/i.test(String(email?.subject || ""))) return value;
  return String(value || "").replace(/\bat (\d{2}:\d{2})(?!\s*[AP]M)/g, (_match, time) => `at ${formatMeetingTime(time)}`);
}

function buildMeetingActivityDescription({ date, time, agenda, staffNames = [], recipientLabel }) {
  const parts = [
    `Scheduled Meeting for ${date} at ${formatMeetingTime(time)}.`,
    recipientLabel ? `Contact: ${recipientLabel}.` : null,
    staffNames.length > 0 ? `Assigned staff: ${staffNames.join(", ")}.` : null,
    agenda ? `Agenda: ${agenda}` : null,
  ].filter(Boolean);
  return parts.join(" ");
}

function buildContactMeetingEmail({ recipientLabel, date, time, agenda, staffNames = [] }) {
  return [
    `Hello ${recipientLabel},`,
    "",
    `Your meeting has been scheduled for ${date} at ${formatMeetingTime(time)}.`,
    staffNames.length > 0 ? `Assigned staff: ${staffNames.join(", ")}.` : null,
    agenda ? `Agenda: ${agenda}` : null,
    "",
    "Thank you.",
  ].filter(Boolean).join("\n");
}

function buildStaffMeetingEmail({ staffName, recipientLabel, date, time, agenda }) {
  return [
    `Hello ${staffName},`,
    "",
    `You have been assigned to a meeting with ${recipientLabel} on ${date} at ${formatMeetingTime(time)}.`,
    agenda ? `Agenda: ${agenda}` : null,
    "",
    "Please review the details and join on time.",
  ].filter(Boolean).join("\n");
}

function buildStaffMeetingNotification({ recipientLabel, date, time, agenda }) {
  return [
    `You have been assigned to a meeting with ${recipientLabel} on ${date} at ${formatMeetingTime(time)}.`,
    agenda ? `Agenda: ${agenda}` : null,
  ].filter(Boolean).join(" ");
}

function buildLocalMeetingStart(date, time) {
  const start = new Date(`${date}T${time}:00`);
  return Number.isFinite(start.getTime()) ? start : null;
}

function formatInboxDateKey(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function floorInboxDateToMinute(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return null;
  const copy = new Date(date);
  copy.setSeconds(0, 0);
  return copy;
}

function currentInboxTimeKey(date = new Date()) {
  const safe = floorInboxDateToMinute(date);
  if (!safe) return "";
  const hours = String(safe.getHours()).padStart(2, "0");
  const minutes = String(safe.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

function openInboxNativePicker(e) {
  const input = e?.currentTarget;
  if (!input || typeof input.showPicker !== "function") return;
  try {
    input.showPicker();
  } catch {
    // Some browsers expose showPicker but still reject the call.
  }
}

function blockInboxManualDateEntry(e) {
  if (e?.key === "Tab") return;
  if (e?.key === "Enter" || e?.key === " ") {
    e.preventDefault();
    openInboxNativePicker(e);
    return;
  }
  e.preventDefault();
}

function formatStaffOptionLabel(staff) {
  const name = staff?.name?.trim() || staff?.email?.trim() || `Staff ${staff?.id}`;
  return staff?.email ? `${name} — ${staff.email}` : name;
}

export default function Inbox({
  composeOnly = false,
  initialComposeTo: embeddedComposeTo = "",
  initialComposeContactId: embeddedComposeContactId = "",
  onComposeClose,
  onComposeSent,
} = {}) {
  const navigate = useNavigate();
  const [routeParams] = useSearchParams();
  const notify = useNotify();
  const { user, tenant } = useContext(AuthContext) || {};
  const { hasPermission, isReady: permissionsReady } = usePermissions();
  const isTravel = tenant?.vertical === "travel";
  const isWellness = tenant?.vertical === "wellness";
  const isGeneric = !isTravel && !isWellness;
  const genericComposeTo = isGeneric
    ? embeddedComposeTo || routeParams.get("composeTo") || ""
    : "";
  const genericComposeContactId = isGeneric
    ? String(embeddedComposeContactId || routeParams.get("composeContactId") || "")
    : "";
  const travelComposeTo = isTravel ? routeParams.get("travelComposeTo") || "" : "";
  const wellnessComposeTo = isWellness ? routeParams.get("wellnessComposeTo") || "" : "";
  const wellnessComposeReturnTo = isWellness ? routeParams.get("wellnessComposeReturnTo") || "" : "";
  const travelScheduleContactId = isTravel ? routeParams.get("travelScheduleContactId") || "" : "";
  const wellnessScheduleContactId = isWellness ? routeParams.get("wellnessScheduleContactId") || "" : "";
  const wellnessScheduleReturnTo = isWellness ? routeParams.get("wellnessScheduleReturnTo") || "" : "";
  const scheduleContactId = travelScheduleContactId || wellnessScheduleContactId;
  const canScheduleMeeting = isWellness
    ? permissionsReady && hasPermission("calendar", "write")
    : true;
  const canAssignMeetingStaff = isWellness
    ? canScheduleMeeting && hasPermission("staff", "manage")
    : user?.role === "ADMIN";
  const [emails, setEmails] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [patients, setPatients] = useState([]);
  const [staffMembers, setStaffMembers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [staffLoading, setStaffLoading] = useState(false);

  const initialComposeTo = genericComposeTo || travelComposeTo || wellnessComposeTo;
  const [showCompose, setShowCompose] = useState(Boolean(initialComposeTo));
  const [composeData, setComposeData] = useState(() => ({
    to: initialComposeTo,
    cc: "",
    bcc: "",
    subject: "",
    body: "",
  }));
  const [composeContactId, setComposeContactId] = useState(genericComposeContactId);
  const [composeTone, setComposeTone] = useState("professional");
  const [showCcBcc, setShowCcBcc] = useState(false);
  const [showRecipientSuggestions, setShowRecipientSuggestions] = useState(false);
  const [showSubjectSuggestions, setShowSubjectSuggestions] = useState(false);
  const [composeSubjectSuggestions, setComposeSubjectSuggestions] = useState([]);
  const [draftingEmail, setDraftingEmail] = useState(false);
  const [loadingSubjects, setLoadingSubjects] = useState(false);
  const [composeAttachments, setComposeAttachments] = useState([]);
  const composeFileInputRef = useRef(null);
  const MAX_ATTACHMENTS = 5;
  const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

  const [emailFolder, setEmailFolder] = useState("all");
  const [inboxSearch, setInboxSearch] = useState("");
  const [debouncedInboxSearch, setDebouncedInboxSearch] = useState("");
  const [inboxDateFrom, setInboxDateFrom] = useState("");
  const [inboxDateTo, setInboxDateTo] = useState("");
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [showInboxActions, setShowInboxActions] = useState(false);
  const [refreshingInbox, setRefreshingInbox] = useState(false);
  const [emailPagination, setEmailPagination] = useState(() => ({
    page: 0,
    limit: getInboxPageSize(),
    total: 0,
    pages: 0,
    hasMore: true,
    loading: false,
    loadingMore: false,
  }));
  const inboxScrollRef = useRef(null);
  const inboxActionsRef = useRef(null);
  const loadMoreLockRef = useRef(false);
  const pendingReadIdsRef = useRef(new Set());
  const emailPaginationRef = useRef(emailPagination);
  const inboxRequestSequenceRef = useRef(0);

  const [showMeet, setShowMeet] = useState(false);
  const [meetData, setMeetData] = useState({
    contactId: "",
    date: "",
    time: "",
    description: "",
    staffIds: [],
  });

  const [detail, setDetail] = useState(null);

  useEffect(() => {
    const composeTo = genericComposeTo || travelComposeTo || wellnessComposeTo;
    if (!composeTo) return;
    setComposeData((current) => ({
      ...current,
      to: composeTo,
    }));
    if (isGeneric) setComposeContactId(genericComposeContactId);
    setShowCompose(true);
  }, [genericComposeContactId, genericComposeTo, isGeneric, travelComposeTo, wellnessComposeTo]);

  useEffect(() => {
    const contactId = isTravel ? travelScheduleContactId : wellnessScheduleContactId;
    if ((!isTravel && !isWellness) || !contactId || !canScheduleMeeting) return;
    setMeetData((current) => ({ ...current, contactId }));
    setShowMeet(true);
  }, [canScheduleMeeting, isTravel, isWellness, travelScheduleContactId, wellnessScheduleContactId]);

  // Opening an email marks it read: optimistic local update (clears the
  // blue dot immediately) + persist via POST /api/communications/inbox/:id/read
  // so the dot stays cleared across reloads. Works for thread-less rows too
  // (threadId is null on most inbound/sent mail). Already-read rows skip both.
  const openEmail = async (email) => {
    if (!email) return;
    setDetail({ ...email, read: true });
    if (email.read) return;
    pendingReadIdsRef.current.add(email.id);
    setEmails((prev) => prev.map((e) => (e.id === email.id ? { ...e, read: true } : e)));
    if (isGeneric && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("crm:inbox-unread-changed", { detail: { delta: 1 } }));
    }
    try {
      await fetchApi(`/api/communications/inbox/${email.id}/read`, {
        method: 'POST',
        silent: true,
      });
    } catch (err) {
      // Do not leave the UI claiming an email is read when the database
      // update failed. The previous implementation swallowed this error,
      // so a refresh silently restored the unread state.
      console.error("Failed to persist inbox read state", err);
      setEmails((prev) => prev.map((e) => (e.id === email.id ? { ...e, read: false } : e)));
      setDetail((current) => current?.id === email.id ? { ...current, read: false } : current);
      if (isGeneric && typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("crm:inbox-unread-changed", { detail: { delta: -1 } }));
      }
    } finally {
      pendingReadIdsRef.current.delete(email.id);
    }
  };

  const inboxPath =
    (() => {
      const params = new URLSearchParams();
      if (emailFolder !== "all") params.set("folder", emailFolder);
      if (debouncedInboxSearch.trim()) {
        params.set("q", debouncedInboxSearch.trim());
      }
      if (inboxDateFrom) params.set("dateFrom", inboxDateFrom);
      if (inboxDateTo) params.set("dateTo", inboxDateTo);
      const query = params.toString();
      return `/api/communications/inbox${query ? `?${query}` : ""}`;
    })();
  const inboxPathRef = useRef(inboxPath);

  const didInitialLoadRef = useRef(false);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedInboxSearch(inboxSearch),
      250,
    );
    return () => window.clearTimeout(timer);
  }, [inboxSearch]);

  useEffect(() => {
    emailPaginationRef.current = emailPagination;
  }, [emailPagination]);

  useEffect(() => {
    inboxPathRef.current = inboxPath;
  }, [inboxPath]);

  useEffect(() => {
    if (!showInboxActions) return undefined;
    const handleOutsidePointerDown = (event) => {
      if (inboxActionsRef.current && !inboxActionsRef.current.contains(event.target)) {
        setShowInboxActions(false);
      }
    };
    document.addEventListener("pointerdown", handleOutsidePointerDown);
    return () => document.removeEventListener("pointerdown", handleOutsidePointerDown);
  }, [showInboxActions]);

  const loadEmailsPage = useCallback(async ({ page = 1, reset = false, fresh = false } = {}) => {
    const currentPagination = emailPaginationRef.current;
    const currentInboxPath = inboxPathRef.current;

    if (
      !reset &&
      ((page > 1 && !currentPagination.hasMore) ||
        currentPagination.loading ||
        currentPagination.loadingMore)
    ) {
      return [];
    }

    const requestSequence = ++inboxRequestSequenceRef.current;

    setEmailPagination((prev) => ({
      ...prev,
      loading: reset || page === 1,
      loadingMore: !reset && page > 1,
    }));

    const pageSize = currentPagination.limit;
    const pageUrl = `${currentInboxPath}${currentInboxPath.includes("?") ? "&" : "?"}page=${page}&limit=${pageSize}`;

    try {
      const data = await fetchApi(pageUrl, fresh ? { cache: "no-store", silent: true } : undefined);
      const rows = extractPagedRows(data, "emails").map((row) => (
        pendingReadIdsRef.current.has(row?.id) ? { ...row, read: true } : row
      ));
      const pagination = extractPagination(data, page, pageSize, rows);

      if (requestSequence !== inboxRequestSequenceRef.current) return [];

      setEmails((prev) => (reset || page === 1 ? rows : mergeUniqueById(prev, rows)));
      setEmailPagination((prev) => ({
        ...prev,
        ...pagination,
      }));

      return rows;
    } catch (err) {
      if (requestSequence === inboxRequestSequenceRef.current) console.error(err);
      if (fresh) throw err;
      return [];
    } finally {
      if (requestSequence === inboxRequestSequenceRef.current) {
        setEmailPagination((prev) => ({
          ...prev,
          loading: false,
          loadingMore: false,
        }));
      }
    }
  }, []);

  const refreshInbox = async () => {
    if (refreshingInbox) return;
    setRefreshingInbox(true);
    try {
      await Promise.all([
        loadEmailsPage({ page: emailPaginationRef.current.page || 1, reset: true, fresh: true }),
        new Promise((resolve) => window.setTimeout(resolve, 800)),
      ]);
    } catch (err) {
      notify.error(err?.message || "Could not refresh inbox. Please try again.");
    } finally {
      setRefreshingInbox(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    loadMoreLockRef.current = false;

    const bootstrap = async () => {
      try {
        setLoading(true);
        if (canAssignMeetingStaff) setStaffLoading(true);
        const [, contactData, patientData, staffData] = await Promise.all([
          composeOnly ? Promise.resolve([]) : loadEmailsPage({ page: 1, reset: true }),
          fetchApi("/api/contacts"),
          fetchApi("/api/wellness/patients", { silent: true }).catch(() => ({ patients: [] })),
          canAssignMeetingStaff
            ? fetchApi("/api/staff?fields=summary", { silent: true }).catch(() => [])
            : Promise.resolve([]),
        ]);

        if (cancelled) return;
        setContacts(Array.isArray(contactData) ? contactData : []);
        const patientList = patientData?.patients || patientData;
        setPatients(Array.isArray(patientList) ? patientList : []);
        setStaffMembers(Array.isArray(staffData) ? staffData : []);
      } catch (err) {
        if (!cancelled) console.error(err);
      } finally {
        if (!cancelled) {
          setLoading(false);
          setStaffLoading(false);
          didInitialLoadRef.current = true;
        }
      }
    };

    bootstrap();
    return () => {
      cancelled = true;
    };
  }, [loadEmailsPage, canAssignMeetingStaff, composeOnly]);

  useEffect(() => {
    if (!didInitialLoadRef.current) return;
    loadEmailsPage({ page: 1, reset: true }).catch((err) => console.error(err));
  }, [inboxPath, loadEmailsPage]);

  const handleInboxScroll = async (event) => {
    const el = event.currentTarget;
    if (el.scrollTop + el.clientHeight < el.scrollHeight - 140) return;
    if (loadMoreLockRef.current || !emailPagination.hasMore) return;

    loadMoreLockRef.current = true;
    try {
      await loadEmailsPage({ page: emailPagination.page + 1 });
    } finally {
      loadMoreLockRef.current = false;
    }
  };

  const closeCompose = (returnToOrigin = true) => {
    setShowCompose(false);
    setShowCcBcc(false);
    setShowRecipientSuggestions(false);
    setShowSubjectSuggestions(false);
    setComposeSubjectSuggestions([]);
    setComposeTone("professional");
    setDraftingEmail(false);
    setLoadingSubjects(false);
    setComposeData({ to: "", cc: "", bcc: "", subject: "", body: "" });
    setComposeContactId("");
    setComposeAttachments([]);
    composeFileInputRef.current = null;
    if (composeOnly) onComposeClose?.();
    if (returnToOrigin && isWellness && wellnessComposeReturnTo?.startsWith("/")) {
      navigate(wellnessComposeReturnTo);
    }
  };

  const closeMeet = (returnToOrigin = true) => {
    setShowMeet(false);
    setMeetData({ contactId: "", date: "", time: "", description: "", staffIds: [] });
    if (returnToOrigin && isWellness && wellnessScheduleReturnTo?.startsWith("/")) {
      navigate(wellnessScheduleReturnTo);
    }
  };

  const meetingStaffOptions = staffMembers
    .filter((staff) => staff && staff.email && !staff.deactivatedAt)
    .map((staff) => ({
      value: String(staff.id),
      label: formatStaffOptionLabel(staff),
    }));

  const visibleInboxEmails = emails;

  const markAllInboxEmailsRead = async () => {
    if (markingAllRead) return;
    setMarkingAllRead(true);
    try {
      await fetchApi("/api/communications/inbox/mark-all-read", { method: "POST", ...(isGeneric ? { silent: true } : {}) });
      if (!isGeneric) setEmails((prev) => prev.map((email) => ({ ...email, read: true })));
      pendingReadIdsRef.current.clear();
      await loadEmailsPage({
        page: emailPaginationRef.current.page || 1,
        reset: true,
        fresh: isGeneric,
      });
      if (typeof window !== "undefined") {
        // The endpoint updates every unread email in the tenant, not just
        // the current page. Re-fetch the sidebar count instead of applying a
        // page-local delta, which would leave the badge stale on paginated
        // inboxes.
        window.dispatchEvent(new CustomEvent("sidebar:counts-changed"));
      }
    } catch (err) {
      console.error(err);
      if (isGeneric) notify.error(err?.message || "Could not mark all inbox mail as read.");
    } finally {
      setMarkingAllRead(false);
      setShowInboxActions(false);
    }
  };

  const markAllInboxEmailsUnread = async () => {
    if (markingAllRead) return;
    setMarkingAllRead(true);
    try {
      await fetchApi("/api/communications/inbox/mark-all-unread", { method: "POST", ...(isGeneric ? { silent: true } : {}) });
      if (!isGeneric) setEmails((prev) => prev.map((email) => (
        email.direction === "INBOUND" ? { ...email, read: false } : email
      )));
      pendingReadIdsRef.current.clear();
      // Re-read the current page after the bulk update so the UI is aligned
      // with the persisted database state before the user can refresh again.
      await loadEmailsPage({
        page: emailPaginationRef.current.page || 1,
        reset: true,
        fresh: isGeneric,
      });
      if (typeof window !== "undefined") {
        // This bulk action affects all tenant emails, so let Sidebar read the
        // authoritative unread count from the server.
        window.dispatchEvent(new CustomEvent("sidebar:counts-changed"));
      }
    } catch (err) {
      console.error(err);
      if (isGeneric) notify.error(err?.message || "Could not mark all inbox mail as unread.");
    } finally {
      setMarkingAllRead(false);
      setShowInboxActions(false);
    }
  };

  const renderEmailRow = (email) => {
    const participant = emailFolder === "sent" ? email.to : email.from;
    const participantLabel = String(participant || "Unknown sender").trim();
    const summarySubject = getInboxPreviewText(isGeneric ? displayMeetingCopy(email, email.subject) : email.subject);
    const summaryBody = getInboxPreviewText(isGeneric ? displayMeetingCopy(email, email.body) : email.body);
    const showSummaryBody = summaryBody && summaryBody !== summarySubject;
    return (
    <div
      key={email.id}
      className={`inbox-email-row${email.read ? " is-read" : ""}`}
      onClick={() => openEmail(email)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openEmail(email);
        }
      }}
      style={{
        padding: "1.5rem",
        border: "1px solid var(--border-color)",
        borderRadius: "12px",
        background: email.read ? "var(--subtle-bg-4)" : "var(--subtle-bg-3)",
        display: "grid",
        gridTemplateColumns: "40px minmax(0, 1fr) auto",
        alignItems: "start",
        gap: "1.5rem",
        minWidth: 0,
        cursor: "pointer",
        transition: "background 0.18s ease, border-color 0.18s ease",
      }}
    >
      <div className="inbox-email-row__avatar" style={{ width: "40px", height: "40px", borderRadius: "50%", background: "var(--accent-color)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
        <User size={20} color="#fff" />
        <span className="inbox-email-row__avatar-letter" aria-hidden="true">{participantLabel.charAt(0).toUpperCase()}</span>
      </div>
      <div style={{ minWidth: 0, overflow: "hidden", display: "grid", gridTemplateRows: "auto auto", alignContent: "start" }}>
        <div className="inbox-email-row__meta" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", alignItems: "start", justifyContent: "normal", gap: "1rem", marginBottom: "0.5rem", minWidth: 0 }}>
          <p className="inbox-email-row__address" style={{ minWidth: 0, margin: 0, fontWeight: "bold", fontSize: "1.05rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            <span className="inbox-email-row__desktop-address">{email.from} <ArrowRight size={14} style={{ margin: "0 0.5rem" }} /> {email.to}</span>
            <span className="inbox-email-row__mobile-participant" title={participantLabel}>{participantLabel}</span>
          </p>
          <span className="inbox-email-row__date" style={{ fontSize: "0.8rem", color: "var(--text-secondary)", whiteSpace: "nowrap" }}>
            <span className="inbox-email-row__desktop-date">{new Date(email.createdAt).toLocaleString()}</span>
            <span className="inbox-email-row__mobile-date">{formatMobileInboxDate(email.createdAt)}</span>
          </span>
        </div>
        <p className="inbox-email-row__preview" style={{ margin: 0, color: "var(--text-secondary)", fontSize: "0.9rem", lineHeight: "1.5", overflowWrap: "normal", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {summarySubject && <span className="inbox-email-row__summary-subject" style={{ color: "var(--text-primary)", fontWeight: 600 }}>{summarySubject}</span>}
          {summarySubject && showSummaryBody ? " — " : ""}
          {showSummaryBody ? summaryBody : (!summarySubject ? summaryBody || "(No email content)" : "")}
        </p>
      </div>
      {!email.read && <div className="inbox-email-row__unread-dot" style={{ width: "10px", height: "10px", borderRadius: "50%", background: "var(--accent-color)", alignSelf: "center" }} />}
    </div>
    );
  };

  const renderTravelEmailRow = (email) => {
    const subject = getInboxPreviewText(email.subject);
    const preview = getInboxPreviewText(email.body);
    const showPreview = preview && preview !== subject;

    return (
      <div
        key={email.id}
        className={`travel-inbox-email-row${email.read ? " is-read" : ""}`}
        onClick={() => openEmail(email)}
        role="button"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openEmail(email);
          }
        }}
      >
        <div className="travel-inbox-email-row__avatar" aria-hidden="true">
          <User size={20} color="#fff" />
          {!email.read && <span className="travel-inbox-email-row__unread-dot" />}
        </div>
        <div className="travel-inbox-email-row__content">
          <div className="travel-inbox-email-row__meta">
            <div className="travel-inbox-email-row__addresses" title={`${email.from || ""} → ${email.to || ""}`}>
              <span>{email.from || "Unknown sender"}</span>
              <ArrowRight size={14} aria-hidden="true" />
              <span>{email.to || "Unknown recipient"}</span>
            </div>
            <time className="travel-inbox-email-row__date" dateTime={email.createdAt}>
              <span className="travel-inbox-email-row__date-full">{new Date(email.createdAt).toLocaleString()}</span>
              <span className="travel-inbox-email-row__date-short">{formatMobileInboxDate(email.createdAt)}</span>
            </time>
          </div>
          <p className="travel-inbox-email-row__summary">
            {subject && <strong title={subject}>{subject}</strong>}
            {subject && showPreview && <span className="travel-inbox-email-row__separator">—</span>}
            {(showPreview || !subject) && <span className="travel-inbox-email-row__preview">{preview || "(No email content)"}</span>}
          </p>
        </div>
      </div>
    );
  };

  const composeRecipientOptions = [
    ...contacts.map((contact) => ({
      key: `contact-${contact.id}`,
      email: contact.email || "",
      name: contact.name || "",
      contactId: /^\d+$/.test(String(contact.id)) ? String(contact.id) : "",
    })),
    ...patients.map((patient) => ({
      key: `patient-${patient.id}`,
      email: patient.email || "",
      name: patient.name || "",
      contactId: "",
    })),
  ].filter((entry) => entry.email || entry.name);

  const recipientQuery = getRecipientQuery(composeData.to);
  const filteredRecipientSuggestions = recipientQuery
    ? composeRecipientOptions.filter((entry) => {
        const haystack = `${entry.email} ${entry.name}`.toLowerCase();
        return haystack.includes(recipientQuery.toLowerCase());
      })
    : composeRecipientOptions;
  // Keep the full filtered directory available. The suggestion panel has a
  // bounded height and scrolls, so limiting this array would hide contacts
  // that are valid recipients but happen to sort after the first six.
  const visibleRecipientSuggestions = filteredRecipientSuggestions;
  const recipientSuggestionsOpen =
    showRecipientSuggestions && visibleRecipientSuggestions.length > 0;

  const handleRecipientSelect = (recipient) => {
    setComposeData((prev) => ({
      ...prev,
      to: replaceRecipientQuery(prev.to, recipient.email),
    }));
    setComposeContactId(recipient.contactId || "");
    setShowRecipientSuggestions(false);
  };

  const handleMeetingStaffChange = (selectedIds) => {
    setMeetData((prev) => ({
      ...prev,
      staffIds: selectedIds,
    }));
  };

  const handleLoadSubjects = useCallback(async () => {
    const context = composeData.subject.trim() || composeData.body.trim() || composeData.to.trim() || "follow up";
    setLoadingSubjects(true);
    try {
      const data = await fetchApi("/api/ai/subject-lines", {
        method: "POST",
        body: JSON.stringify({ context, count: 5 }),
      });
      const subjects = Array.isArray(data?.subjects) ? data.subjects.filter(Boolean) : [];
      setComposeSubjectSuggestions(subjects);
      setShowSubjectSuggestions(true);
      if (subjects.length > 0) {
        setComposeData((prev) => ({
          ...prev,
          subject: prev.subject?.trim() ? prev.subject : subjects[0],
        }));
      }
    } catch (err) {
      console.error(err);
      notify.error("Failed to load subject ideas.");
    } finally {
      setLoadingSubjects(false);
    }
  }, [composeData.body, composeData.subject, composeData.to, notify]);

  const handleComposeDraft = useCallback(async () => {
    const subject = composeData.subject.trim();
    // A subject is the explicit intent for this generation. Once an AI draft
    // has populated the body, preferring composeData.body here would feed that
    // previous draft back into the next request even when the user changed
    // the subject. Use the body only as a fallback for subject-less drafts.
    const context = subject || composeData.body.trim() || composeData.to.trim() || "follow up";
    const subjectContext = subject || context;
    setDraftingEmail(true);
    try {
      const [subjectData, draftData] = await Promise.all([
        fetchApi("/api/ai/subject-lines", {
          method: "POST",
          body: JSON.stringify({ context: subjectContext, count: 5 }),
        }),
        fetchApi("/api/ai/draft", {
          method: "POST",
          body: JSON.stringify({
            context,
            subject,
            tone: composeTone,
            contactId: composeContactId || undefined,
            recipientEmail: composeData.to.split(",")[0]?.trim() || "",
          }),
        }),
      ]);

      const subjects = Array.isArray(subjectData?.subjects) ? subjectData.subjects.filter(Boolean) : [];
      const draft = typeof draftData?.draft === "string" ? draftData.draft : "";

      setComposeSubjectSuggestions(subjects);
      setShowSubjectSuggestions(subjects.length > 0);
      setComposeData((prev) => ({
        ...prev,
        subject: prev.subject?.trim() || subjects[0] || buildFallbackSubject(prev.to, draft, composeTone),
        body: draft || prev.body,
      }));
    } catch (err) {
      console.error(err);
      notify.error("AI draft could not be generated right now.");
    } finally {
      setDraftingEmail(false);
    }
  }, [composeContactId, composeData.body, composeData.subject, composeData.to, composeTone, notify]);

  const formatAttachmentSize = (bytes) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const handlePickAttachments = (event) => {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;

    const slotsLeft = MAX_ATTACHMENTS - composeAttachments.length;
    if (slotsLeft <= 0) {
      notify.error(`You can attach up to ${MAX_ATTACHMENTS} files.`);
      event.target.value = "";
      return;
    }

    const accepted = [];
    let skippedLarge = 0;

    for (const file of files) {
      if (accepted.length >= slotsLeft) break;
      if (file.size > MAX_ATTACHMENT_BYTES) {
        skippedLarge += 1;
        continue;
      }
      accepted.push(file);
    }

    if (skippedLarge > 0) {
      notify.error(
        `Some files were skipped because they exceed ${formatAttachmentSize(MAX_ATTACHMENT_BYTES)}.`,
      );
    }

    if (accepted.length > 0) {
      setComposeAttachments((prev) => [...prev, ...accepted].slice(0, MAX_ATTACHMENTS));
    }

    event.target.value = "";
  };

  const handleRemoveAttachment = (index) => {
    setComposeAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSendEmail = async (e) => {
    e.preventDefault();

    if (isGeneric && !composeData.subject.trim()) {
      notify.error("Subject is required.");
      e.currentTarget.elements.namedItem("subject")?.focus();
      return;
    }

    try {
      const subject =
        composeData.subject.trim() ||
        composeSubjectSuggestions[0] ||
        buildFallbackSubject(composeData.to, composeData.body, composeTone);
      let requestBody;
      if (composeAttachments.length > 0) {
        const fd = new FormData();
        fd.append("to", composeData.to);
        if (composeData.cc) fd.append("cc", composeData.cc);
        if (composeData.bcc) fd.append("bcc", composeData.bcc);
        fd.append("subject", subject);
        fd.append("body", composeData.body);
        for (const file of composeAttachments) {
          fd.append("attachments", file, file.name);
        }
        requestBody = fd;
      } else {
        requestBody = JSON.stringify({
          ...composeData,
          subject,
        });
      }

      const result = await fetchApi("/api/communications/send-email", {
        method: "POST",
        body: requestBody,
        silent: true,
      });

      if (result?.delivered !== true) {
        if (isGeneric && result?.reason === "no_api_key") {
          throw new Error("Email was not sent because SendGrid is not configured. Add a SendGrid API key and verified sender in Settings.");
        }
        if (result?.reason === "sendgrid_error_403") {
          throw new Error("Email was not sent because the configured sender address is not verified in SendGrid.");
        }
        throw new Error(result?.error || "Email was not delivered.");
      }

      notify.success("Email sent successfully.");
      closeCompose(false);
      if (composeOnly) {
        onComposeSent?.();
      } else {
        await loadEmailsPage({ page: 1, reset: true });
      }
    } catch (err) {
      console.error(err);
      const message = err?.message || "Failed to send email. Please try again.";
      if (/sender address|verified in SendGrid|email provider/i.test(message)) {
        notify.info(message, { onClick: () => navigate("/settings") });
      } else {
        notify.error(message);
      }
    }
  };

  const handleScheduleMeeting = async (e) => {
    e.preventDefault();
    if (!canScheduleMeeting) {
      notify.error("Calendar write permission is required to schedule a meeting.");
      return;
    }
    if (!meetData.contactId) {
      notify.error("Please select a contact from the dropdown.");
      return;
    }

    const meetingStart = buildLocalMeetingStart(meetData.date, meetData.time);
    const now = floorInboxDateToMinute(new Date());
    if (!meetingStart) {
      notify.error("Please choose a valid meeting date and time.");
      return;
    }
    if (now && meetingStart < now) {
      notify.error("Meeting start time must be now or in the future.");
      return;
    }

    const displayTime = formatMeetingTime(meetData.time);

    try {
      const isPatient = String(meetData.contactId).startsWith("patient:");
      const rawId = isPatient ? meetData.contactId.slice("patient:".length) : meetData.contactId;
      const endpoint = isPatient
        ? `/api/wellness/patients/${rawId}/activities`
        : `/api/contacts/${rawId}/activities`;

      const selected = isPatient
        ? patients.find((p) => String(p.id) === String(rawId))
        : contacts.find((c) => String(c.id) === String(rawId));
      const recipientEmail = selected?.email || "";
      const recipientLabel = selected?.name || recipientEmail || "the selected contact";
      const selectedStaff = canAssignMeetingStaff
        ? staffMembers.filter(
            (staff) =>
              meetData.staffIds.includes(String(staff.id)) &&
              staff.email &&
              !staff.deactivatedAt,
          )
        : [];
      const selectedStaffEmails = [...new Set(selectedStaff.map((staff) => staff.email).filter(Boolean))];
      const selectedStaffNames = selectedStaff.map((staff) => staff.name || staff.email);

      const activity = await fetchApi(endpoint, {
        method: "POST",
        body: JSON.stringify({
          type: "Meeting",
          description: buildMeetingActivityDescription({
            date: meetData.date,
            time: meetData.time,
            agenda: meetData.description,
            staffNames: selectedStaffNames,
            recipientLabel,
          }),
        }),
      });

      const meetingEnd = meetingStart ? new Date(meetingStart) : null;
      if (meetingEnd) {
        meetingEnd.setMinutes(meetingEnd.getMinutes() + 30);
      }

      if (meetingStart && meetingEnd) {
        const calendarPayload = {
          title: `Meeting with ${recipientLabel}`,
          description: buildMeetingActivityDescription({
            date: meetData.date,
            time: meetData.time,
            agenda: meetData.description,
            staffNames: selectedStaffNames,
            recipientLabel,
          }),
          startTime: meetingStart.toISOString(),
          endTime: meetingEnd.toISOString(),
          attendees: [recipientEmail, ...selectedStaffEmails].filter(Boolean),
          contactId: activity?.contactId || (!isPatient ? rawId : undefined),
        };

        for (const provider of ["google", "outlook"]) {
          try {
            await fetchApi(`/api/calendar/${provider}/events`, {
              method: "POST",
              body: JSON.stringify(calendarPayload),
            });
            break;
          } catch (calendarErr) {
            const status = calendarErr?.status || calendarErr?.body?.status;
            const message = String(calendarErr?.message || calendarErr?.body?.error || "").toLowerCase();
            if (status === 404 || message.includes("not connected")) {
              continue;
            }
            console.warn("Meeting calendar sync failed:", calendarErr);
            break;
          }
        }
      }

      let contactEmailDelivered = false;
      let staffEmailDelivered = false;
      let staffNotificationsDelivered = 0;
      let staffNotificationsFailed = 0;

      if (recipientEmail) {
        try {
          await fetchApi("/api/communications/send-email", {
            method: "POST",
            body: JSON.stringify({
              to: recipientEmail,
              subject: `Meeting invitation — ${meetData.date} at ${displayTime}`,
              contactId: isPatient ? undefined : rawId,
              body: buildContactMeetingEmail({
                recipientLabel,
                date: meetData.date,
                time: meetData.time,
                agenda: meetData.description,
                staffNames: selectedStaffNames,
              }),
            }),
          });
          contactEmailDelivered = true;
        } catch (mailErr) {
          console.error("Meeting invite email failed:", mailErr);
        }
      }

      if (selectedStaffEmails.length > 0) {
        try {
          await fetchApi("/api/communications/send-email", {
            method: "POST",
            body: JSON.stringify({
              to: selectedStaffEmails.join(", "),
              subject: `Meeting assigned — ${meetData.date} at ${displayTime}`,
              body: buildStaffMeetingEmail({
                staffName: "Team",
                recipientLabel,
                date: meetData.date,
                time: meetData.time,
                agenda: meetData.description,
              }),
            }),
          });
          staffEmailDelivered = true;
        } catch (mailErr) {
          console.error("Meeting staff email failed:", mailErr);
        }

        const notificationResults = await Promise.allSettled(
          selectedStaff.map((staff) =>
            fetchApi("/api/notifications", {
              method: "POST",
              body: JSON.stringify({
                targetUserId: staff.id,
                title: `Meeting assigned — ${meetData.date} at ${displayTime}`,
                message: buildStaffMeetingNotification({
                  recipientLabel,
                  date: meetData.date,
                  time: meetData.time,
                  agenda: meetData.description,
                }),
                type: "info",
                link: "/calendar-sync",
                channels: ["db", "socket"],
              }),
            }),
          ),
        );
        for (const result of notificationResults) {
          if (result.status === "fulfilled") staffNotificationsDelivered += 1;
          else staffNotificationsFailed += 1;
        }
      }

      const hasDeliveryIssue =
        (recipientEmail && !contactEmailDelivered) ||
        (selectedStaffEmails.length > 0 && (!staffEmailDelivered || staffNotificationsFailed > 0));
      const parts = ["Meeting scheduled."];
      if (recipientEmail) {
        parts.push(
          contactEmailDelivered
            ? `Invite emailed to ${recipientEmail}.`
            : `The contact invite could not be emailed to ${recipientEmail}.`,
        );
      } else {
        parts.push("No email on file for the contact, so no contact invite was sent.");
      }
      if (selectedStaffEmails.length > 0) {
        parts.push(
          staffEmailDelivered
            ? `${selectedStaffEmails.length} staff member${selectedStaffEmails.length === 1 ? "" : "s"} emailed.`
            : "The staff invite email could not be sent.",
        );
        parts.push(
          staffNotificationsFailed > 0
            ? `${staffNotificationsDelivered} of ${selectedStaffEmails.length} staff notifications delivered.`
            : `${staffNotificationsDelivered} staff notification${staffNotificationsDelivered === 1 ? "" : "s"} delivered.`,
        );
      }

      notify[hasDeliveryIssue ? "info" : "success"](parts.join(" "));
      closeMeet(false);
    } catch (err) {
      console.error(err);
      notify.error("Failed to schedule meeting.");
    }
  };

  return (
    <div
      data-testid="inbox-page-shell"
      className={`inbox-page-shell${isGeneric ? " inbox-page-shell--generic" : ""}${isTravel && !composeOnly ? " inbox-page-shell--travel" : ""}`}
      style={{
        width: "100%",
        maxWidth: isGeneric ? "100%" : 1480,
        margin: isGeneric ? 0 : "0 auto",
        padding: isGeneric ? 0 : "2rem",
        boxSizing: "border-box",
        height: isGeneric || (isTravel && !composeOnly) ? "100%" : undefined,
        minHeight: isGeneric || (isTravel && !composeOnly) ? 0 : undefined,
        overflowX: "hidden",
        overflowY: isGeneric ? "hidden" : undefined,
        animation: "fadeIn 0.5s ease-out",
      }}
    >
      <div style={{ display: composeOnly ? "none" : "contents" }}>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "1rem",
          marginBottom: isGeneric ? "0.5rem" : "2.25rem",
        }}
      >
        <div style={{ minWidth: 0, flex: "1 1 240px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <h1 style={{ fontSize: "2rem", fontWeight: "bold" }}>Unified Inbox</h1>
            {isGeneric && <PageHeaderInfo popover description="Manage all client emails from one hub." />}
          </div>
          {!isGeneric && (
            <p style={{ color: "var(--text-secondary)", marginTop: "0.25rem" }}>
              Manage all client emails from one hub.
            </p>
          )}
        </div>

        <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
          {canScheduleMeeting && (
            <button
              onClick={() => setShowMeet(true)}
              className="btn-primary"
              style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}
            >
              <Calendar size={18} /> Schedule Meeting
            </button>
          )}
          <button
            onClick={() => setShowCompose(true)}
            className="btn-primary"
            style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}
          >
            <Mail size={18} /> Compose Email
          </button>
        </div>
      </header>

      <div
        className={`card inbox-list-card${isGeneric ? " inbox-list-card--generic" : ""}`}
        data-testid="inbox-list-card"
        ref={isGeneric || isTravel ? undefined : inboxScrollRef}
        onScroll={isGeneric || isTravel ? undefined : handleInboxScroll}
        style={{
          width: "100%",
          flex: isGeneric || isTravel ? "1 1 auto" : "0 0 auto",
          minHeight: isGeneric || isTravel ? 0 : undefined,
          maxHeight: isGeneric || isTravel ? "none" : "calc(100vh - 320px)",
          overflowY: isGeneric || isTravel ? "hidden" : "auto",
          overflowX: "hidden",
          padding: isTravel ? "0 1.25rem 1.25rem" : "1.25rem",
        }}
      >
        {loading ? (
          <p
            style={{
              textAlign: "center",
              padding: "2rem",
              color: "var(--text-secondary)",
            }}
          >
            Syncing communications...
          </p>
        ) : (
          <div className={isGeneric ? "inbox-list-content" : isTravel ? "travel-inbox-list-content" : undefined} style={{ display: "flex", flexDirection: "column", gap: "1rem", minWidth: 0 }}>
             <div className={`inbox-toolbar${isGeneric ? " inbox-toolbar--generic" : ""}`} style={{ position: isTravel ? "relative" : "sticky", top: isGeneric ? 0 : isTravel ? undefined : "-1.25rem", zIndex: 3, display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap", margin: isGeneric || isTravel ? 0 : "-1.25rem 0 0", padding: isGeneric || isTravel ? "0 0 0.75rem" : "1.25rem 0 0.75rem", background: "var(--modal-bg, #ffffff)" }}>
              <>
                <div className={`inbox-search${isGeneric ? " inbox-search--generic" : ""}`} style={{ display: "flex", alignItems: "center", gap: "0.6rem", flex: "0 1 320px", marginLeft: "auto", order: 2, padding: "0.55rem 0.75rem", border: "1px solid var(--border-color)", borderRadius: "8px", background: "var(--subtle-bg-2)" }}>
                  <Search size={18} color="var(--text-secondary)" />
                  <input
                    className="inbox-search-input"
                    type="search"
                    aria-label="Search mail"
                    placeholder="Search mail"
                    value={inboxSearch}
                    onChange={(event) => setInboxSearch(event.target.value)}
                    style={{ width: "100%", minWidth: 0, border: 0, outline: 0, boxShadow: "none", borderRadius: 0, appearance: "none", WebkitAppearance: "none", background: "transparent", color: "var(--text-primary)", fontSize: "0.9rem" }}
                  />
                </div>
              {!showMeet && (
                <div className={`inbox-date-filter${isGeneric ? " inbox-date-filter--generic" : ""}`} aria-label="Filter mail by date" style={{ display: "flex", alignItems: "center", gap: "0.4rem", flex: "0 1 auto", order: 2, color: "var(--text-secondary)", fontSize: "0.8rem" }}>
                  <span>From</span>
                  <input
                    type="date"
                    aria-label="From date"
                    value={inboxDateFrom}
                    max={inboxDateTo || undefined}
                    onChange={(event) => setInboxDateFrom(event.target.value)}
                    style={{ padding: "0.45rem 0.5rem", border: "1px solid var(--border-color)", borderRadius: "6px", background: "var(--modal-bg)", color: "var(--text-primary)", fontSize: "0.8rem" }}
                  />
                  <span>To</span>
                  <input
                    type="date"
                    aria-label="To date"
                    value={inboxDateTo}
                    min={inboxDateFrom || undefined}
                    onChange={(event) => setInboxDateTo(event.target.value)}
                    style={{ padding: "0.45rem 0.5rem", border: "1px solid var(--border-color)", borderRadius: "6px", background: "var(--modal-bg)", color: "var(--text-primary)", fontSize: "0.8rem" }}
                  />
                  {(inboxDateFrom || inboxDateTo) && (
                    <button type="button" aria-label="Clear date filter" onClick={() => { setInboxDateFrom(""); setInboxDateTo(""); }} title="Clear date filter" style={{ border: "none", background: "transparent", color: "var(--text-secondary)", cursor: "pointer", padding: "0.25rem" }}>
                      <X size={15} />
                    </button>
                  )}
                </div>
              )}
              <div
                role="tablist"
                aria-label="Email folder"
                className="inbox-folder-tabs"
                style={{ display: "flex", gap: "0.25rem", padding: "0.3rem", background: "var(--subtle-bg-2)", border: "1px solid var(--border-color)", borderRadius: "12px", alignSelf: "flex-start", order: 1 }}
              >
              {[
                { id: "all", label: "All" },
                { id: "inbox", label: "Inbox" },
                { id: "sent", label: "Sent" },
              ].map((folder) => (
                <button
                  key={folder.id}
                  role="tab"
                  aria-selected={emailFolder === folder.id}
                  onClick={() => setEmailFolder(folder.id)}
                  style={{
                    padding: "0.4rem 1rem",
                    border: "none",
                    background: emailFolder === folder.id ? (isTravel ? "#8f1109" : "var(--accent-color)") : "transparent",
                    color: emailFolder === folder.id ? "#fff" : "var(--text-secondary)",
                    fontWeight: emailFolder === folder.id ? 600 : 500,
                    borderRadius: "6px",
                    cursor: "pointer",
                    fontSize: "0.85rem",
                  }}
                >
                  {folder.label}
                </button>
              ))}
              </div>
              <div className="inbox-toolbar-actions" style={{ display: "flex", alignItems: "center", gap: "0.25rem", order: 3 }}>
                  <button type="button" aria-label="Refresh inbox" onClick={refreshInbox} disabled={markingAllRead || refreshingInbox} title={refreshingInbox ? "Refreshing inbox" : "Refresh"} style={{ border: "none", background: "transparent", color: "var(--text-secondary)", cursor: markingAllRead || refreshingInbox ? "not-allowed" : "pointer", opacity: markingAllRead ? 0.5 : 1, padding: "0.45rem" }}><RefreshCw size={17} className={refreshingInbox ? "inbox-refresh-spin" : undefined} /></button>
                  {refreshingInbox && <span role="status" className="inbox-refresh-status">Refreshing inbox…</span>}
                  <div ref={inboxActionsRef} style={{ position: "relative" }}>
                    <button type="button" aria-label="More inbox actions" title="More" onClick={() => setShowInboxActions((visible) => !visible)} style={{ border: "none", background: "transparent", color: "var(--text-secondary)", cursor: "pointer", padding: "0.45rem" }}><MoreVertical size={17} /></button>
                    {showInboxActions && (
                      <div className="inbox-actions-menu" role="menu" style={{ position: "absolute", right: 0, top: "calc(100% + 0.25rem)", zIndex: 5, minWidth: 190, padding: "0.35rem", border: "1px solid var(--border-color)", borderRadius: "8px", background: "var(--modal-bg)", boxShadow: "var(--glass-shadow)" }}>
                        <button type="button" role="menuitem" onClick={markAllInboxEmailsRead} disabled={markingAllRead} style={{ display: "block", width: "100%", padding: "0.55rem 0.65rem", border: "none", background: "transparent", color: "var(--text-primary)", textAlign: "left", cursor: "pointer" }}>Mark all as read</button>
                        <button type="button" role="menuitem" onClick={markAllInboxEmailsUnread} disabled={markingAllRead} style={{ display: "block", width: "100%", padding: "0.55rem 0.65rem", border: "none", background: "transparent", color: "var(--text-primary)", textAlign: "left", cursor: "pointer" }}>Mark all as unread</button>
                      </div>
                    )}
                  </div>
                  {emailPagination.pages > 1 && <>
                    <span style={{ color: "var(--text-secondary)", fontSize: "0.95rem", whiteSpace: "nowrap", fontWeight: 500 }}>{emailPagination.total === 0 ? 0 : (emailPagination.page - 1) * emailPagination.limit + 1}-{Math.min(emailPagination.page * emailPagination.limit, emailPagination.total)} of {emailPagination.total}</span>
                    <button type="button" aria-label="Previous page" disabled={emailPagination.page <= 1} onClick={() => loadEmailsPage({ page: emailPagination.page - 1, reset: true })} style={{ border: "none", background: "transparent", color: "var(--text-secondary)", cursor: emailPagination.page <= 1 ? "not-allowed" : "pointer", opacity: emailPagination.page <= 1 ? 0.4 : 1, padding: "0.25rem" }}><ChevronLeft size={21} strokeWidth={2.2} /></button>
                    <button type="button" aria-label="Next page" disabled={!emailPagination.hasMore} onClick={() => loadEmailsPage({ page: emailPagination.page + 1, reset: true })} style={{ border: "none", background: "transparent", color: "var(--text-secondary)", cursor: !emailPagination.hasMore ? "not-allowed" : "pointer", opacity: !emailPagination.hasMore ? 0.4 : 1, padding: "0.25rem" }}><ChevronRight size={21} strokeWidth={2.2} /></button>
                  </>}
              </div>
              </>
            </div>

            <div
              className={isGeneric ? "inbox-message-scroll--generic" : isTravel ? "travel-inbox-message-list" : undefined}
              ref={isGeneric || isTravel ? inboxScrollRef : undefined}
              onScroll={isGeneric || isTravel ? handleInboxScroll : undefined}
              style={{ display: "flex", flex: isGeneric || isTravel ? "1 1 auto" : undefined, flexDirection: "column", gap: "1rem", minWidth: 0, minHeight: isGeneric || isTravel ? 0 : undefined, overflowY: isGeneric || isTravel ? "auto" : undefined, overflowX: isGeneric || isTravel ? "hidden" : undefined }}
            >
            {emails.length === 0 ? (
              <p
                style={{
                  color: "var(--text-secondary)",
                  textAlign: "center",
                  padding: "2rem",
                }}
              >
                No emails yet.
              </p>
            ) : isGeneric ? (
              visibleInboxEmails.length > 0 ? visibleInboxEmails.map(renderEmailRow) : <p style={{ color: "var(--text-secondary)", textAlign: "center", padding: "2rem" }}>No matching emails.</p>
            ) : isTravel ? (
              emails.map(renderTravelEmailRow)
            ) : (
              emails.map((email) => (
                <div
                  key={email.id}
                  className="table-row-hover"
                  onClick={() => openEmail(email)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openEmail(email);
                    }
                  }}
                  style={{
                    padding: "1rem 1.25rem",
                    border: "1px solid var(--border-color)",
                    borderRadius: "12px",
                    background: email.read ? "var(--subtle-bg-4)" : "var(--subtle-bg-3)",
                    display: "flex",
                    gap: "1rem",
                    minWidth: 0,
                    flexWrap: "nowrap",
                    cursor: "pointer",
                    transition: "background 0.18s ease, border-color 0.18s ease",
                  }}
                >
                  <div
                    style={{
                      width: "40px",
                      height: "40px",
                      borderRadius: "50%",
                      background: "var(--accent-color)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    <User size={20} color="#fff" />
                  </div>

                  <div style={{ flex: 1, minWidth: 0, overflow: "hidden" }}>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: "1rem",
                        marginBottom: "0.5rem",
                        minWidth: 0,
                      }}
                    >
                      <p style={{ margin: 0, minWidth: 0, fontWeight: "bold", fontSize: "1.05rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {email.from} <ArrowRight size={14} style={{ margin: "0 0.5rem" }} /> {email.to}
                      </p>
                      <span
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--text-secondary)",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {new Date(email.createdAt).toLocaleString()}
                      </span>
                    </div>

                    <h4
                      style={{
                        fontWeight: "600",
                        margin: "0 0 0.5rem",
                        color: "var(--text-primary)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {email.subject}
                    </h4>

                    <p
                      style={{
                        color: "var(--text-secondary)",
                        fontSize: "0.9rem",
                        lineHeight: "1.5",
                        margin: 0,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {getInboxPreviewText(email.body)}
                    </p>
                  </div>

                  {!email.read && (
                    <div
                      style={{
                        width: "10px",
                        height: "10px",
                        borderRadius: "50%",
                        background: "var(--accent-color)",
                        alignSelf: "center",
                      }}
                    />
                  )}
                </div>
              ))
            )}

            {emailPagination.loadingMore && (
              <p style={{ textAlign: "center", color: "var(--text-secondary)", padding: "0.75rem 0" }}>
                Loading more emails...
              </p>
            )}
            </div>
          </div>
        )}
      </div>
      </div>

      {showCompose && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "var(--overlay-bg)",
            backdropFilter: "blur(8px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 100,
            padding: "1rem",
            animation: "fadeIn 0.2s ease-out",
          }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeCompose();
          }}
        >
          <div
            className={`card modal inbox-compose-modal${tenant?.vertical === "generic" ? " inbox-modal--generic" : ""}`}
            style={{
              padding: "1.5rem",
              width: "min(760px, calc(100vw - 2rem))",
              maxHeight: "90vh",
              overflowY: "auto",
              background: "var(--modal-bg)",
              color: "var(--text-primary)",
              border: "1px solid var(--border-color)",
              boxShadow: "var(--glass-shadow)",
              display: "flex",
              flexDirection: "column",
              gap: "1rem",
            }}
          >
            <div
              className="inbox-modal__header"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "1rem",
              }}
            >
              <h3
                style={{
                  margin: 0,
                  fontSize: "1.5rem",
                  fontWeight: 700,
                  display: "flex",
                  alignItems: "center",
                  gap: "0.6rem",
                }}
              >
                <Mail size={22} color="var(--accent-color)" /> New Message
              </h3>
              <button
                type="button"
                onClick={closeCompose}
                style={{
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                  color: "var(--text-secondary)",
                  padding: 0,
                  display: "inline-flex",
                  alignItems: "center",
                }}
                aria-label="Close compose"
              >
                <X size={24} />
              </button>
            </div>

            <form
              className="inbox-modal__form"
              onSubmit={handleSendEmail}
              style={{ display: "flex", flexDirection: "column", gap: "1rem", minHeight: 0 }}
            >
              <div className="inbox-modal__body">
              <div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "0.75rem",
                    marginBottom: "0.4rem",
                  }}
                >
                  <label
                    htmlFor="compose-to"
                    className={tenant?.vertical === "generic" ? "inbox-required-label" : undefined}
                    style={{
                      display: "block",
                      fontSize: "0.9rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    To:
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowCcBcc((value) => !value)}
                    style={{
                      background: "transparent",
                      border: "none",
                      color: "var(--accent-color)",
                      cursor: "pointer",
                      padding: 0,
                      fontWeight: 600,
                      fontSize: "0.9rem",
                    }}
                  >
                    Cc / Bcc
                  </button>
                </div>

                <div style={{ position: "relative" }}>
                  <input
                    id="compose-to"
                    type="text"
                    required
                    autoComplete="off"
                    role="combobox"
                    aria-autocomplete="list"
                    aria-expanded={recipientSuggestionsOpen}
                    aria-controls="compose-recipient-suggestions"
                    className="input-field"
                    value={composeData.to}
                    onFocus={() => setShowRecipientSuggestions(true)}
                    onBlur={() => {
                      window.setTimeout(() => setShowRecipientSuggestions(false), 120);
                    }}
                    onChange={(e) => {
                      setComposeData({ ...composeData, to: e.target.value });
                      setComposeContactId("");
                      setShowRecipientSuggestions(true);
                    }}
                    placeholder="client@company.com (comma-separated for multiple)"
                  />

                  {recipientSuggestionsOpen && (
                    <div
                      id="compose-recipient-suggestions"
                      role="listbox"
                      aria-label="Recipient suggestions"
                      className="compose-recipient-suggestions"
                      style={{
                        position: "absolute",
                        top: "calc(100% + 0.35rem)",
                        left: 0,
                        right: 0,
                        zIndex: 10,
                        background: "var(--modal-bg)",
                        border: "1px solid var(--border-color)",
                        borderRadius: "14px",
                        boxShadow: "var(--glass-shadow)",
                        maxHeight: "230px",
                        overflowY: "auto",
                      }}
                    >
                      {visibleRecipientSuggestions.map((entry, index) => (
                        <button
                          type="button"
                          key={entry.key || `${entry.email}-${index}`}
                          role="option"
                          aria-label={entry.email}
                          className="compose-recipient-option"
                          onMouseDown={(event) => {
                            event.preventDefault();
                            handleRecipientSelect(entry);
                          }}
                        >
                          <span className="compose-recipient-option__details">
                            <span className="compose-recipient-option__name">
                              {entry.name || entry.email}
                            </span>
                            {entry.name && (
                              <span className="compose-recipient-option__email">{entry.email}</span>
                            )}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {showCcBcc && (
                <div style={{ display: "grid", gap: "0.9rem" }}>
                  <div>
                    <label
                      htmlFor="compose-cc"
                      style={{
                        display: "block",
                        marginBottom: "0.4rem",
                        fontSize: "0.9rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      Cc:
                    </label>
                    <input
                      id="compose-cc"
                      type="text"
                      className="input-field"
                      value={composeData.cc}
                      onChange={(e) => setComposeData({ ...composeData, cc: e.target.value })}
                      placeholder="cc@company.com"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="compose-bcc"
                      style={{
                        display: "block",
                        marginBottom: "0.4rem",
                        fontSize: "0.9rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      Bcc:
                    </label>
                    <input
                      id="compose-bcc"
                      type="text"
                      className="input-field"
                      value={composeData.bcc}
                      onChange={(e) => setComposeData({ ...composeData, bcc: e.target.value })}
                      placeholder="bcc@company.com"
                    />
                  </div>
                </div>
              )}

              <div>
                <label
                  htmlFor="compose-subject"
                  className={tenant?.vertical === "generic" ? "inbox-required-label" : undefined}
                  style={{
                    display: "block",
                    marginBottom: "0.5rem",
                    fontSize: "0.875rem",
                    color: "var(--text-secondary)",
                  }}
                >
                  Subject:
                </label>
                <input
                  id="compose-subject"
                  name="subject"
                  type="text"
                  required={isGeneric}
                  className="input-field"
                  value={composeData.subject}
                  onChange={(e) => setComposeData({ ...composeData, subject: e.target.value })}
                  placeholder="Following up"
                />
              </div>

              <div>
                <label
                  htmlFor="compose-body"
                  className={tenant?.vertical === "generic" ? "inbox-required-label" : undefined}
                  style={{
                    display: "block",
                    marginBottom: "0.5rem",
                    fontSize: "0.875rem",
                    color: "var(--text-secondary)",
                  }}
                >
                  Message:
                </label>
                <textarea
                  id="compose-body"
                  required
                  className="input-field"
                  value={composeData.body}
                  onChange={(e) => setComposeData({ ...composeData, body: e.target.value })}
                  placeholder="Write your email here..."
                  rows={6}
                  style={{ resize: "vertical" }}
                />
              </div>

              <div>
                <input
                  ref={composeFileInputRef}
                  type="file"
                  multiple
                  onChange={handlePickAttachments}
                  style={{ display: "none" }}
                />
                <button
                  type="button"
                  onClick={() => composeFileInputRef.current?.click()}
                  disabled={composeAttachments.length >= MAX_ATTACHMENTS}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.4rem",
                    padding: "0.4rem 0.75rem",
                    background: "transparent",
                    border: "1px solid var(--border-color)",
                    borderRadius: "6px",
                    color: "var(--text-secondary)",
                    fontSize: "0.8rem",
                    cursor:
                      composeAttachments.length >= MAX_ATTACHMENTS ? "not-allowed" : "pointer",
                    opacity: composeAttachments.length >= MAX_ATTACHMENTS ? 0.6 : 1,
                  }}
                >
                  <Paperclip size={14} /> Attach files
                  {composeAttachments.length > 0 && (
                    <span style={{ color: "var(--accent-color)", fontWeight: 600 }}>
                      ({composeAttachments.length}/{MAX_ATTACHMENTS})
                    </span>
                  )}
                </button>

                {composeAttachments.length > 0 && (
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: "0.4rem",
                      marginTop: "0.6rem",
                    }}
                  >
                    {composeAttachments.map((file, index) => (
                      <div
                        key={`${file.name}-${index}`}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "0.4rem",
                          padding: "0.3rem 0.6rem",
                          background: "var(--subtle-bg-2)",
                          border: "1px solid var(--border-color)",
                          borderRadius: "14px",
                          fontSize: "0.75rem",
                          color: "var(--text-primary)",
                          maxWidth: "100%",
                        }}
                      >
                        <Paperclip size={12} color="var(--accent-color)" />
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            maxWidth: "180px",
                          }}
                        >
                          {file.name}
                        </span>
                        <span style={{ color: "var(--text-secondary)", fontSize: "0.7rem" }}>
                          {formatAttachmentSize(file.size)}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveAttachment(index)}
                          aria-label={`Remove ${file.name}`}
                          style={{
                            background: "transparent",
                            border: "none",
                            color: "var(--text-secondary)",
                            cursor: "pointer",
                            padding: 0,
                            display: "inline-flex",
                            alignItems: "center",
                          }}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {showSubjectSuggestions && (
                <div
                  style={{
                    borderTop: "1px solid var(--border-color)",
                    paddingTop: "0.9rem",
                    display: "flex",
                    flexDirection: "column",
                    gap: "0.75rem",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem" }}>
                    <div>
                      <p style={{ margin: 0, fontWeight: 700 }}>Subject ideas</p>
                      <p style={{ margin: "0.2rem 0 0", color: "var(--text-secondary)", fontSize: "0.85rem" }}>
                        Pick one or keep the currently selected subject.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowSubjectSuggestions(false)}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: "var(--text-secondary)",
                        cursor: "pointer",
                        fontWeight: 600,
                      }}
                    >
                      Hide
                    </button>
                  </div>

                  {loadingSubjects ? (
                    <p style={{ color: "var(--text-secondary)", margin: 0 }}>Loading subjects...</p>
                  ) : composeSubjectSuggestions.length > 0 ? (
                    <div style={{ display: "grid", gap: "0.5rem" }}>
                      {composeSubjectSuggestions.map((subject, index) => (
                        <button
                          key={`${subject}-${index}`}
                          type="button"
                          onMouseDown={(event) => {
                            event.preventDefault();
                            setComposeData((prev) => ({ ...prev, subject }));
                            setShowSubjectSuggestions(false);
                          }}
                          style={{
                            textAlign: "left",
                            background: "var(--subtle-bg-2)",
                            border: "1px solid var(--border-color)",
                            borderRadius: "10px",
                            padding: "0.75rem 0.9rem",
                            color: "var(--text-primary)",
                            cursor: "pointer",
                            fontWeight: 500,
                          }}
                        >
                          {subject}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p style={{ color: "var(--text-secondary)", margin: 0 }}>No subject ideas yet.</p>
                  )}
                </div>
              )}

              </div>

              <div
                className="inbox-modal__footer"
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "1rem",
                  paddingTop: "1rem",
                  borderTop: "1px solid var(--border-color)",
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
                  <select
                    value={composeTone}
                    onChange={(e) => setComposeTone(e.target.value)}
                    className="input-field"
                    style={{
                      width: "150px",
                      padding: "0.55rem 0.75rem",
                      fontSize: "0.9rem",
                    }}
                  >
                    {COMPOSE_TONE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleComposeDraft}
                    disabled={draftingEmail || loadingSubjects}
                    className="btn-secondary"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "0.45rem",
                    }}
                  >
                    <Sparkles size={14} /> {draftingEmail ? "Drafting..." : "AI Draft"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (showSubjectSuggestions) {
                        setShowSubjectSuggestions(false);
                      } else {
                        handleLoadSubjects();
                      }
                    }}
                    disabled={loadingSubjects || draftingEmail}
                    className="btn-secondary"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "0.45rem",
                    }}
                  >
                    <Lightbulb size={14} /> {loadingSubjects ? "Loading..." : "Subjects"}
                  </button>
                </div>

                <button
                  type="submit"
                  className="btn-primary"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.5rem",
                    padding: "0.6rem 1.15rem",
                    fontWeight: 600,
                  }}
                >
                  <Send size={16} /> Send Email
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showMeet && canScheduleMeeting && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: "var(--overlay-bg)",
            backdropFilter: "blur(8px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 100,
            animation: "fadeIn 0.2s ease-out",
          }}
        >
          <div
            className={`card modal inbox-meeting-modal${tenant?.vertical === "generic" ? " inbox-modal--generic" : ""}`}
            style={{
              padding: "2.5rem",
              width: "min(560px, calc(100vw - 2rem))",
              maxHeight: "90vh",
              overflowY: "auto",
              background: "var(--modal-bg)",
              color: "var(--text-primary)",
              border: "1px solid var(--border-color)",
              boxShadow: "var(--glass-shadow)",
            }}
          >
            <h3
              className="inbox-modal__header"
              style={{
                marginBottom: "1.5rem",
                fontSize: "1.5rem",
                fontWeight: "bold",
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
              }}
            >
              <Calendar size={24} color="var(--accent-color)" /> Schedule Meeting
            </h3>

            <form className="inbox-modal__form" onSubmit={handleScheduleMeeting} style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <div className="inbox-modal__body">
              <div>
                <label
                  className={tenant?.vertical === "generic" ? "inbox-required-label" : undefined}
                  style={{
                    display: "block",
                    marginBottom: "0.5rem",
                    fontSize: "0.875rem",
                    color: "var(--text-secondary)",
                  }}
                >
                  Select Contact:
                </label>
                <select
                  required
                  className="input-field"
                  value={meetData.contactId}
                  onChange={(e) => setMeetData({ ...meetData, contactId: e.target.value })}
                >
                  <option value="">-- Choose Contact --</option>
                  {contacts.filter((c) => c.email || String(c.id) === String(scheduleContactId)).length > 0 && (
                    <optgroup label="Contacts">
                      {contacts
                        .filter((c) => c.email || String(c.id) === String(scheduleContactId))
                        .map((c) => (
                          <option key={`c-${c.id}`} value={c.id}>
                            {c.email}
                          </option>
                        ))}
                    </optgroup>
                  )}
                  {patients.filter((p) => p.email).length > 0 && (
                    <optgroup label="Patients">
                      {patients
                        .filter((p) => p.email)
                        .map((p) => (
                          <option key={`p-${p.id}`} value={`patient:${p.id}`}>
                            {p.name} — {p.email}
                          </option>
                        ))}
                    </optgroup>
                  )}
                </select>
              </div>

              <div style={{ display: "flex", gap: "1rem" }}>
                <div style={{ flex: 1 }}>
                  <label
                    className={tenant?.vertical === "generic" ? "inbox-required-label" : undefined}
                  style={{
                    display: "block",
                    marginBottom: "0.5rem",
                    fontSize: "0.875rem",
                    color: "var(--text-secondary)",
                  }}
                >
                    Meeting Date:
                  </label>
                  <input
                    type="date"
                    required
                    className="input-field"
                    min={formatInboxDateKey(new Date())}
                    value={meetData.date}
                    onChange={(e) => setMeetData({ ...meetData, date: e.target.value })}
                    onClick={openInboxNativePicker}
                    onKeyDown={blockInboxManualDateEntry}
                    onPaste={(e) => e.preventDefault()}
                    onDrop={(e) => e.preventDefault()}
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label
                    className={tenant?.vertical === "generic" ? "inbox-required-label" : undefined}
                  style={{
                    display: "block",
                    marginBottom: "0.5rem",
                    fontSize: "0.875rem",
                    color: "var(--text-secondary)",
                  }}
                >
                    Meeting Time:
                  </label>
                  <input
                    type="time"
                    required
                    className="input-field"
                    min={meetData.date === formatInboxDateKey(new Date()) ? currentInboxTimeKey() : undefined}
                    value={meetData.time}
                    onChange={(e) => setMeetData({ ...meetData, time: e.target.value })}
                    onClick={openInboxNativePicker}
                    onKeyDown={blockInboxManualDateEntry}
                    onPaste={(e) => e.preventDefault()}
                    onDrop={(e) => e.preventDefault()}
                  />
                </div>
              </div>

              <div>
                <label
                  className={tenant?.vertical === "generic" ? "inbox-required-label" : undefined}
                  style={{
                    display: "block",
                    marginBottom: "0.5rem",
                    fontSize: "0.875rem",
                    color: "var(--text-secondary)",
                  }}
                >
                  Meeting Agenda & Conferencing Links:
                </label>
                <textarea
                  required
                  className="input-field"
                  value={meetData.description}
                  onChange={(e) => setMeetData({ ...meetData, description: e.target.value })}
                  placeholder="Zoom/Google Meet links and agenda..."
                  rows={3}
                  style={{ resize: "vertical" }}
                />
              </div>

              {canAssignMeetingStaff && (
                <div
                  style={{
                    border: "1px solid var(--border-color)",
                    borderRadius: "0.875rem",
                    padding: "1rem",
                    background: "var(--subtle-bg-2)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "0.75rem",
                  }}
                >
                  <div>
                    <label
                      style={{
                        display: "block",
                        marginBottom: "0.35rem",
                        fontSize: "0.875rem",
                        color: "var(--text-secondary)",
                        fontWeight: "600",
                      }}
                    >
                      Assign Staff Members:
                    </label>
                    <p
                      style={{
                        margin: 0,
                        fontSize: "0.8rem",
                        color: "var(--text-tertiary, var(--text-secondary))",
                        lineHeight: 1.45,
                      }}
                    >
                      Selected staff will receive the invite by email and a private notification in their bell icon.
                    </p>
                  </div>

                  {staffLoading ? (
                    <p style={{ margin: 0, color: "var(--text-secondary)", fontSize: "0.9rem" }}>
                      Loading staff members...
                    </p>
                  ) : meetingStaffOptions.length > 0 ? (
                    <MultiSelectDropdown
                      options={meetingStaffOptions}
                      selected={meetData.staffIds}
                      onChange={handleMeetingStaffChange}
                      placeholder="No staff selected"
                      searchable
                    />
                  ) : (
                    <p style={{ margin: 0, color: "var(--text-secondary)", fontSize: "0.9rem" }}>
                      No active staff members with email addresses are available to assign.
                    </p>
                  )}
                </div>
              )}

              </div>

              <div
                className="inbox-modal__footer"
                style={{
                  display: "flex",
                  justifyContent: "flex-end",
                  marginTop: "1rem",
                  gap: "1rem",
                }}
              >
                <button
                  type="button"
                  className={tenant?.vertical === "generic" ? "btn-secondary inbox-modal__cancel" : undefined}
                  onClick={() => closeMeet()}
                  style={tenant?.vertical === "generic" ? undefined : {
                    background: "transparent",
                    color: "var(--text-secondary)",
                    border: "none",
                    cursor: "pointer",
                    fontWeight: "500",
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.5rem",
                  }}
                >
                  <Calendar size={16} /> Send Invites
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {detail && (
        <div
          onClick={() => setDetail(null)}
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: "var(--overlay-bg)",
            backdropFilter: "blur(8px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 100,
            animation: "fadeIn 0.2s ease-out",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="card modal inbox-email-detail-modal"
            style={{
              padding: "2.5rem",
              width: "min(640px, calc(100vw - 2rem))",
              maxHeight: "80vh",
              boxSizing: "border-box",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              background: "var(--modal-bg)",
              color: "var(--text-primary)",
              border: "1px solid var(--border-color)",
              boxShadow: "var(--glass-shadow)",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "1.25rem",
              }}
            >
              <h3
                style={{
                  margin: 0,
                  fontSize: "1.25rem",
                  fontWeight: "bold",
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                }}
              >
                <Mail size={20} color="var(--accent-color)" /> Email
              </h3>
              <button
                onClick={() => setDetail(null)}
                style={{
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                  color: "var(--text-secondary)",
                }}
                aria-label="Close"
              >
                <X size={20} />
              </button>
            </div>

            <div className="inbox-email-detail-scroll" style={{ minHeight: 0, overflowY: "auto", overflowX: "hidden", overscrollBehavior: "contain", scrollbarGutter: "stable", paddingRight: "0.5rem" }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "1rem",
                  marginBottom: "1.25rem",
                }}
              >
                <div
                  style={{
                    width: "50px",
                    height: "50px",
                    borderRadius: "50%",
                    background: "var(--primary-color, var(--accent-color))",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  <User size={24} color="#fff" />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p
                    style={{
                      fontSize: "1.05rem",
                      fontWeight: "bold",
                      margin: 0,
                      marginBottom: "0.15rem",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    title={detail.from}
                  >
                    {detail.from}
                  </p>
                  <p
                    style={{
                      fontSize: "0.85rem",
                      color: "var(--text-secondary)",
                      margin: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    title={detail.to}
                  >
                    to {detail.to}
                  </p>
                </div>
              </div>

              <h2
                style={{
                  fontSize: "1.4rem",
                  fontWeight: "bold",
                  margin: 0,
                  marginBottom: "0.4rem",
                }}
              >
                {isGeneric ? displayMeetingCopy(detail, detail.subject) : detail.subject}
              </h2>
              <p
                style={{
                  fontSize: "0.85rem",
                  color: "var(--text-secondary)",
                  margin: 0,
                  marginBottom: "1.25rem",
                }}
              >
                {new Date(detail.createdAt).toLocaleString()}
              </p>

              <div
                className="inbox-email-body"
                style={{
                  borderTop: "1px solid var(--border-color)",
                  paddingTop: "1.25rem",
                  whiteSpace: (isTravel || isGeneric) && isRichTextMarkup(detail.body, true) ? "normal" : "pre-wrap",
                  wordWrap: "break-word",
                  overflowWrap: "anywhere",
                  minWidth: 0,
                  lineHeight: 1.65,
                  color: "var(--text-primary)",
                }}
              >
                {detail.body ? (
                  isRichTextMarkup(detail.body, isTravel || isGeneric) ? <RichText value={detail.body} emailLayout={isTravel || isGeneric} /> : renderTextWithLinks(isGeneric ? displayMeetingCopy(detail, detail.body) : detail.body)
                ) : (
                  <em style={{ color: "var(--text-secondary)" }}>(empty body)</em>
                )}
              </div>
            </div>

            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                marginTop: "1.25rem",
              }}
            >
              <button onClick={() => setDetail(null)} className="btn-secondary">
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
