import { useEffect, useState } from "react";
import {
  MessageCircle,
  Search,
  RefreshCw,
  Plus,
  Ban,
  UserCheck,
  CheckSquare,
  Trash2,
} from "lucide-react";
import { Link } from "react-router-dom";
import { useWhatsAppThreads } from "./WhatsAppThreadsContext";
import StatusPill from "./StatusPill";
import { timeAgo, STATUS_OPTIONS } from "./utils";
import { openImage } from "./ImageLightbox";

// Secondary line under the chat name: a real phone shows as-is; a group id
// (@g.us) shows "Group"; a privacy-id key (lid:… / @lid) is hidden (the name
// is already shown). Keeps raw ids out of the UI.
// eslint-disable-next-line react-refresh/only-export-components
export function prettyContactLine(phone) {
  const s = String(phone || "");
  if (s.includes("@g.us")) return "Group";
  if (s.startsWith("lid:") || s.includes("@lid")) return "";
  return s;
}

// Contact avatar (DP) — shows the WhatsApp profile picture when available,
// else coloured initials (deterministic colour from the label). Mirrors
// WhatsApp Web's chat-list avatars. `size` in px.
const AVATAR_COLORS = [
  "#ef4444",
  "#f59e0b",
  "#10b981",
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#14b8a6",
  "#f97316",
];
export function ThreadAvatar({ url, label, size = 42, clickable = false }) {
  const [imgError, setImgError] = useState(false);
  const text = String(label || "?").trim();
  const initials =
    text
      .replace(/^\+?\d+$/, "#") // pure number → a neutral glyph
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0])
      .join("")
      .toUpperCase() || "#";
  let hash = 0;
  for (let i = 0; i < text.length; i += 1)
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  const bg = AVATAR_COLORS[hash % AVATAR_COLORS.length];
  const common = {
    width: size,
    height: size,
    borderRadius: "50%",
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    objectFit: "cover",
  };
  // Clickable (header/profile) avatars with a real DP open the full image.
  const canOpen = clickable && url && !imgError;
  // Show the DP only if we have a URL and it loaded; otherwise coloured initials.
  if (url && !imgError) {
    return (
      <img
        src={url}
        alt=""
        referrerPolicy="no-referrer"
        onClick={canOpen ? () => openImage(url) : undefined}
        title={canOpen ? "View photo" : undefined}
        style={{
          ...common,
          background: "var(--border-color)",
          cursor: canOpen ? "pointer" : "default",
        }}
        onError={() => setImgError(true)}
      />
    );
  }
  return (
    <div
      style={{
        ...common,
        background: bg,
        color: "#fff",
        fontWeight: 700,
        fontSize: size * 0.4,
      }}
    >
      {initials}
    </div>
  );
}

export default function ThreadList() {
  const {
    threads,
    loadingList,
    selectedId,
    statusFilter,
    unreadOnly,
    q,
    canWriteWhatsApp,
    canDeleteWhatsApp,
    setSelectedId,
    setQ,
    setStatusFilter,
    setUnreadOnly,
    loadList,
    handleSearch,
    openBlockedThread,
    setShowNewModal,
    setNewError,
    // Hosts can route the templates link to their own surface. Wellness and
    // Generic CRM provide their paths; Travel uses its Wati template page.
    templatesPath,
    showTemplatesButton = true,
    // Bulk delete. Optional — a host that doesn't provide it simply gets no
    // Select affordance (travel's Wati chat is on a different backend).
    bulkDeleteThreads,
    bulkDeleting,
  } = useWhatsAppThreads();

  const tplPath = templatesPath || "/wellness/whatsapp/templates";

  // ── Multi-select for bulk delete ──────────────────────────────────────────
  // Off by default; the "Select" button in the header turns it on. While it is
  // on, clicking a row toggles its checkbox instead of opening the thread, so
  // there is no way to nuke a conversation with a stray click in normal use.
  const [selectMode, setSelectMode] = useState(false);
  const [checked, setChecked] = useState(() => new Set());
  const canBulkDelete =
    canDeleteWhatsApp && typeof bulkDeleteThreads === "function";

  // Only real threads are selectable. Blocked-number rows are synthetic
  // opt-out entries with a string id ("optout-12"), not conversations.
  const isSelectable = (t) => !t._blocked && Number.isFinite(Number(t.id));
  const selectable = threads.filter(isSelectable);
  const allSelected =
    selectable.length > 0 && selectable.every((t) => checked.has(t.id));

  // Drop checks for rows that scrolled out of the current filter/search. A
  // "Delete 12" button while only 3 rows are visible is a footgun — the user
  // can no longer see what they are about to destroy.
  useEffect(() => {
    setChecked((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(threads.map((t) => t.id));
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [threads]);

  const toggleOne = (id) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () =>
    setChecked(allSelected ? new Set() : new Set(selectable.map((t) => t.id)));
  const exitSelectMode = () => {
    setSelectMode(false);
    setChecked(new Set());
  };
  const runBulkDelete = async () => {
    // Only leave select mode on success — a cancelled confirm or a failed
    // request keeps the selection so the user doesn't have to rebuild it.
    if (await bulkDeleteThreads([...checked])) exitSelectMode();
  };

  return (
    <aside
      className="whatsapp-thread-list"
      style={{
        borderRight: "1px solid var(--border-color)",
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
      }}
    >
      <header
        className="whatsapp-thread-list-header"
        style={{
          padding: "1rem",
          borderBottom: "1px solid var(--border-color)",
        }}
      >
        <div
          className="whatsapp-thread-list-heading"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            marginBottom: "0.75rem",
          }}
        >
          <h2
            className="whatsapp-thread-list-title"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontSize: "1.15rem",
              fontWeight: 700,
              margin: 0,
            }}
          >
            <MessageCircle
              size={20}
              color="var(--primary-color, var(--accent-color))"
            />
            Chats
          </h2>
          {(showTemplatesButton || canWriteWhatsApp || canBulkDelete) && (
            <div
              className="whatsapp-thread-list-actions"
              style={{ display: "flex", gap: 6 }}
            >
              {showTemplatesButton && (
                <Link
                  to={tplPath}
                  title="Manage WhatsApp Templates"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "0.4rem 0.7rem",
                    background: "transparent",
                    color: "var(--text-primary)",
                    border: "1px solid var(--border-color)",
                    borderRadius: 6,
                    fontSize: "0.8rem",
                    fontWeight: 500,
                    textDecoration: "none",
                  }}
                >
                  Templates
                </Link>
              )}
              {canWriteWhatsApp && (
                <button
                  className="whatsapp-thread-new-button"
                  onClick={() => {
                    setShowNewModal(true);
                    setNewError(null);
                  }}
                  title="New conversation"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "0.4rem 0.75rem",
                    background: "var(--primary-color, #25D366)",
                    color: "#fff",
                    border: "none",
                    borderRadius: 6,
                    fontSize: "0.8rem",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  <Plus size={14} /> New
                </button>
              )}
              {canBulkDelete && (
                <button
                  type="button"
                  className="whatsapp-thread-selection-toggle"
                  aria-pressed={selectMode}
                  onClick={() =>
                    selectMode ? exitSelectMode() : setSelectMode(true)
                  }
                  title={
                    selectMode ? "Exit selection" : "Select chats to delete"
                  }
                  style={{
                    display: "flex",
                    alignItems: "center",
                    padding: "0.4rem 0.55rem",
                    background: "transparent",
                    color: "var(--text-primary)",
                    border: "1px solid var(--border-color)",
                    borderRadius: 6,
                    cursor: "pointer",
                  }}
                >
                  <CheckSquare size={14} />
                </button>
              )}
            </div>
          )}
        </div>
        <form
          className="whatsapp-thread-search-form"
          onSubmit={handleSearch}
          style={{ display: "flex", gap: 6, marginBottom: "0.65rem" }}
        >
          <div className="whatsapp-thread-search-wrap">
            <Search size={14} aria-hidden="true" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Phone or contact name"
              aria-label="Search WhatsApp threads"
              className="whatsapp-thread-search naked-input"
            />
          </div>
        </form>
        <div
          className="whatsapp-thread-filters"
          style={{
            display: "flex",
            gap: 8,
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          <button
            type="button"
            className={`whatsapp-filter-chip${!statusFilter && !unreadOnly ? " is-active" : ""}`}
            aria-pressed={!statusFilter && !unreadOnly}
            onClick={() => {
              setStatusFilter("");
              setUnreadOnly(false);
            }}
          >
            All
          </button>
          <button
            type="button"
            className={`whatsapp-filter-chip${unreadOnly ? " is-active" : ""}`}
            aria-pressed={unreadOnly}
            onClick={() => {
              setStatusFilter("");
              setUnreadOnly(!unreadOnly);
            }}
          >
            Unread
          </button>
          <button
            type="button"
            className={`whatsapp-filter-chip${statusFilter === "BLOCKED" ? " is-active" : ""}`}
            aria-pressed={statusFilter === "BLOCKED"}
            onClick={() => {
              setStatusFilter("BLOCKED");
              setUnreadOnly(false);
            }}
          >
            Blocked
          </button>
          <select
            value={
              statusFilter && statusFilter !== "BLOCKED" ? statusFilter : ""
            }
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setUnreadOnly(false);
            }}
            className="input-field"
            aria-label="Filter chats by status"
          >
            <option value="">Status</option>
            {STATUS_OPTIONS.filter(
              (opt) => opt.value && opt.value !== "BLOCKED",
            ).map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <button
            onClick={loadList}
            type="button"
            className="btn-secondary"
            style={{ padding: "0.35rem", display: "flex" }}
            title="Refresh"
          >
            <RefreshCw size={14} />
          </button>
        </div>

        {selectMode && (
          <div
            style={{
              marginTop: 8,
              padding: "0.5rem 0.6rem",
              border: "1px solid var(--border-color)",
              borderRadius: 6,
              background: "var(--card-bg-hover, rgba(59,130,246,0.06))",
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                fontSize: "0.8rem",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={allSelected}
                disabled={selectable.length === 0}
                onChange={toggleAll}
              />
              All
            </label>
            <span
              style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}
            >
              {checked.size} selected
            </span>
            <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
              <button
                onClick={exitSelectMode}
                className="btn-secondary"
                style={{ padding: "0.3rem 0.6rem", fontSize: "0.78rem" }}
              >
                Cancel
              </button>
              <button
                onClick={runBulkDelete}
                disabled={checked.size === 0 || bulkDeleting}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "0.3rem 0.7rem",
                  borderRadius: 6,
                  border: "none",
                  fontSize: "0.78rem",
                  fontWeight: 600,
                  color: "#fff",
                  background:
                    checked.size === 0 || bulkDeleting
                      ? "var(--border-color)"
                      : "var(--danger-color, #dc2626)",
                  cursor:
                    checked.size === 0 || bulkDeleting
                      ? "not-allowed"
                      : "pointer",
                }}
              >
                <Trash2 size={13} /> {bulkDeleting ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        )}
      </header>

      <div style={{ flex: 1, overflowY: "auto" }}>
        {loadingList ? (
          <p
            style={{
              padding: "1rem",
              color: "var(--text-secondary)",
              textAlign: "center",
            }}
          >
            Loading…
          </p>
        ) : threads.length === 0 ? (
          <div className="whatsapp-thread-empty">
            <span className="whatsapp-thread-empty-icon">
              <MessageCircle size={20} />
            </span>
            <strong>
              {q || unreadOnly || statusFilter
                ? "No chats found"
                : "No conversations yet"}
            </strong>
            <span>
              {q || unreadOnly || statusFilter
                ? "Try changing your search or filters."
                : "New WhatsApp conversations will appear here."}
            </span>
            {!q && !unreadOnly && !statusFilter && canWriteWhatsApp && (
              <button
                type="button"
                onClick={() => {
                  setNewError(null);
                  setShowNewModal(true);
                }}
              >
                <Plus size={14} /> Start a chat
              </button>
            )}
          </div>
        ) : (
          threads.map((t) => {
            const isSelected = t.id === selectedId;
            const displayName =
              t.contact?.name ||
              t.contactName ||
              t.patient?.name ||
              t.contactPhone;
            const selectableRow = isSelectable(t);
            const isChecked = checked.has(t.id);
            return (
              <div
                key={t.id}
                onClick={() => {
                  // In select mode a row click means "tick this", never "open
                  // this" — otherwise picking chats to delete would keep
                  // yanking the reading pane around.
                  if (selectMode) {
                    if (selectableRow) toggleOne(t.id);
                    return;
                  }
                  if (t._blocked) openBlockedThread(t.contactPhone);
                  else setSelectedId(t.id);
                }}
                style={{
                  padding: "0.85rem 1rem",
                  borderBottom: "1px solid var(--border-color)",
                  cursor: selectMode && !selectableRow ? "default" : "pointer",
                  background: (selectMode ? isChecked : isSelected)
                    ? "var(--card-bg-hover, rgba(59,130,246,0.08))"
                    : "transparent",
                  opacity: selectMode && !selectableRow ? 0.5 : 1,
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                }}
              >
                {selectMode && (
                  <input
                    type="checkbox"
                    checked={isChecked}
                    disabled={!selectableRow}
                    title={
                      selectableRow
                        ? undefined
                        : "Blocked numbers are not conversations"
                    }
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleOne(t.id)}
                    style={{ width: 16, height: 16, flexShrink: 0 }}
                  />
                )}
                <ThreadAvatar
                  url={t.contactAvatar}
                  label={displayName}
                  size={42}
                />
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 4,
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <span
                      style={{
                        fontWeight: t.unreadCount > 0 ? 700 : 500,
                        fontSize: "0.9rem",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      {displayName}
                    </span>
                    {t.unreadCount > 0 && (
                      <span
                        style={{
                          background:
                            "var(--primary-color, var(--accent-color))",
                          color: "#fff",
                          padding: "1px 7px",
                          borderRadius: 10,
                          fontSize: "0.7rem",
                          fontWeight: 700,
                        }}
                      >
                        {t.unreadCount}
                      </span>
                    )}
                  </div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <span
                      style={{
                        fontSize: "0.75rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {prettyContactLine(t.contactPhone)}
                    </span>
                    <span
                      style={{
                        fontSize: "0.7rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {timeAgo(t.lastMessageAt)}
                    </span>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <StatusPill status={t.status} />
                    {t._blocked ? (
                      <span
                        style={{
                          fontSize: "0.7rem",
                          color: "var(--text-secondary)",
                          display: "flex",
                          alignItems: "center",
                          gap: 3,
                        }}
                      >
                        <Ban size={11} /> {t._blocked.reason || "Blocked"}
                      </span>
                    ) : (
                      t.assignedTo && (
                        <span
                          style={{
                            fontSize: "0.7rem",
                            color: "var(--text-secondary)",
                            display: "flex",
                            alignItems: "center",
                            gap: 3,
                          }}
                        >
                          <UserCheck size={11} />{" "}
                          {t.assignedTo.name || t.assignedTo.email}
                        </span>
                      )
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
