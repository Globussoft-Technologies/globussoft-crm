import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
  useContext,
} from "react";
import { Bell, Check, CheckCheck, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { io } from "socket.io-client";
import { fetchApi } from "../utils/api";
import { resolveNotificationLink } from "../utils/notificationLinks";
import { AuthContext } from "../App";
import IconTooltipScope from "./ui/IconTooltipScope";

const getNotificationTime = (notification) => {
  const value =
    notification?.createdAt ||
    notification?.created_at ||
    notification?.time ||
    notification?.timestamp;
  const time = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(time) ? time : 0;
};

const sortNewestFirst = (list) =>
  [...list].sort((a, b) => getNotificationTime(b) - getNotificationTime(a));

const PAGE_SIZE = 25;

const NotificationBell = () => {
  const navigate = useNavigate();
  const { user, tenant } = useContext(AuthContext);
  const tenantVertical = tenant?.vertical || user?.tenant?.vertical || user?.vertical || "generic";
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const ref = useRef(null);
  const requestGeneration = useRef(0);
  const loadingRef = useRef(false);

  const getPriorityColor = (priority) => {
    switch (priority) {
      case 'critical':
        return '#ef4444';
      case 'high':
        return '#f59e0b';
      case 'normal':
        return '#3b82f6';
      case 'low':
        return '#6b7280';
      default:
        return '#3b82f6';
    }
  };

  const fetchUnreadCount = useCallback(async () => {
    try {
      const data = await fetchApi("/api/notifications/unread-count");
      setUnreadCount(data.count);
    } catch (err) {
      // silently fail
    }
  }, []);

  const fetchNotifications = useCallback(async (generation) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setLoadError(false);
    try {
      const data = await fetchApi(`/api/notifications?page=1&limit=${PAGE_SIZE}`);
      if (generation !== requestGeneration.current) return;
      // Backend returns { notifications, total, page, limit, pages }; tolerate the
      // older array shape too in case any other consumer is still on it. Crashed the
      // whole app pre-fix when state became an object and .map() was called on it (#113).
      const list = Array.isArray(data)
        ? data
        : Array.isArray(data?.notifications)
          ? data.notifications
          : [];
      setNotifications(sortNewestFirst(list).slice(0, PAGE_SIZE));
      // The unread badge represents all pages, not just the loaded rows.
      const unread = Number.isFinite(data?.unreadTotal)
        ? data.unreadTotal
        : null;
      if (unread !== null) setUnreadCount(unread);
      else setUnreadCount(list.filter((n) => !n.isRead).length);
    } catch (err) {
      if (generation === requestGeneration.current) setLoadError(true);
    } finally {
      if (generation === requestGeneration.current) {
        loadingRef.current = false;
        setLoading(false);
      }
    }
  }, []);

  // #345: previously polled /api/notifications/unread-count on a setInterval
  // (originally ~800ms, later 30s) which produced a steady stream of HTTP
  // requests visible in the network tab even when nothing changed. Socket.IO
  // is already mounted via Presence; the backend emits `notification_new`
  // (notificationService.js) and `notifications_cleared` (routes/notifications.js)
  // so we can update the count locally on push.
  //
  // We keep ONE initial HTTP fetch on mount to populate the count without
  // waiting for the next push, then rely on socket events for updates. If
  // the socket fails to connect (nginx not proxying /socket.io, etc.), the
  // count stays accurate on the next page load — acceptable degradation
  // and still vastly better than 1.5x/sec polling.
  // #622 — invalidate the panel + badge whenever the auth user changes
  // (role switch, impersonation, logout/login). Pre-fix the previous
  // identity's notifications + count hung around until the dropdown was
  // opened, so a manager-role bell could briefly show a user-role's
  // unread items. The next mount-effect / dropdown-open will repopulate
  // from the correct identity.
  const userId = user?.id;
  useEffect(() => {
    setNotifications([]);
    setUnreadCount(0);
  }, [userId]);

  useEffect(() => {
    fetchUnreadCount();

    if (!user) return;

    let socketToken;
    try {
      socketToken = sessionStorage.getItem("token") || localStorage.getItem("token") || undefined;
    } catch (_err) {
      socketToken = undefined;
    }
    const socket = io("/", {
      auth: { token: socketToken },
      reconnection: false,
      timeout: 5000,
    });
    socket.on("connect_error", () => {
      /* nginx may not proxy socket.io — silent */
    });
    socket.on("error", () => {
      /* silent */
    });

    // New notification → bump the local count if it's for this user.
    // The server broadcasts globally with { userId, notification }; we filter
    // client-side so other users' notifications don't inflate our badge.
    socket.on("notification_new", (payload) => {
      if (!payload) return;
      if (payload.userId && user.id && payload.userId !== user.id) return;
      setUnreadCount((c) => c + 1);
      // If the dropdown happens to be open, prepend the new notification so
      // it shows up without a re-fetch.
      if (payload.notification) {
        setNotifications((prev) =>
          sortNewestFirst([payload.notification, ...prev]).slice(0, PAGE_SIZE),
        );
      }
    });

    // Server signals all-cleared (mark-all-read, bulk delete) for a user.
    socket.on("notifications_cleared", (payload) => {
      if (payload?.userId && user.id && payload.userId !== user.id) return;
      setUnreadCount(0);
    });

    return () => {
      socket.disconnect();
    };
  }, [fetchUnreadCount, user]);

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const generation = ++requestGeneration.current;
    loadingRef.current = false;
    setNotifications([]);
    fetchNotifications(generation);
    return () => {
      requestGeneration.current += 1;
      loadingRef.current = false;
    };
  }, [open, userId, fetchNotifications]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const markAsRead = async (id) => {
    try {
      await fetchApi(`/api/notifications/${id}/read`, { method: "PUT" });
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)),
      );
      setUnreadCount((c) => Math.max(0, c - 1));
    } catch (err) {
      // silently fail
    }
  };

  const markAllRead = async () => {
    try {
      await fetchApi("/api/notifications/read-all", { method: "PUT" });
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
    } catch (err) {
      // silently fail
    }
  };

  const deleteNotification = async (e, id) => {
    e.stopPropagation();
    try {
      await fetchApi(`/api/notifications/${id}`, { method: "DELETE" });
      const removed = notifications.find((n) => n.id === id);
      setNotifications((prev) => prev.filter((n) => n.id !== id));
      if (removed && !removed.isRead) setUnreadCount((c) => Math.max(0, c - 1));
    } catch (err) {
      // silently fail
    }
  };

  const timeAgo = (dateStr) => {
    const seconds = Math.floor(
      (Date.now() - new Date(dateStr).getTime()) / 1000,
    );
    if (seconds < 60) return "just now";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  };

  const typeColor = (type) => {
    switch (type) {
      case "success":
        return "#10b981";
      case "warning":
        return "#f59e0b";
      case "error":
        return "#ef4444";
      default:
        return "var(--accent-color)";
    }
  };

  return (
    <IconTooltipScope style={{ display: "contents" }}>
    <div ref={ref} data-tour="welcome-notifications" style={{ position: "relative" }}>
      <button
        onClick={() => setOpen(!open)}
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ""}`}
        aria-expanded={open}
        data-icon-tip="Open notifications"
        data-tip-position="below"
        style={{
          background: "none",
          border: "none",
          cursor: "pointer",
          position: "relative",
          padding: "8px",
          color: "var(--text-primary)",
          display: "flex",
          alignItems: "center",
        }}
      >
        <Bell size={20} />
        {unreadCount > 0 && (
          <span
            style={{
              position: "absolute",
              top: 2,
              right: 2,
              background: "#ef4444",
              color: "#fff",
              borderRadius: "50%",
              width: 18,
              height: 18,
              fontSize: 11,
              fontWeight: 700,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              lineHeight: 1,
            }}
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          className="travel-notification-panel"
          aria-label="Notification list"
          style={{
            position: isMobile ? "fixed" : "absolute",
            ...(isMobile
              ? {
                  top: ref.current
                    ? ref.current.getBoundingClientRect().bottom + 8
                    : "auto",
                  left: "50%",
                  transform: "translateX(-50%)",
                }
              : {
                  top: "100%",
                  right: 0,
                }),
            width: isMobile ? "calc(100vw - 16px)" : 360,
            maxHeight: 460,
            overflowY: tenantVertical === "generic" ? "hidden" : "auto",
            overflowX: "hidden",
            ...(tenantVertical === "generic"
              ? { display: "flex", flexDirection: "column" }
              : {}),
            background: "var(--modal-bg)",
            border: "1px solid var(--border-color)",
            borderRadius: 12,
            boxShadow: "0 8px 32px rgba(0,0,0,0.25)",
            zIndex: 9999,
            ...(isMobile ? {} : { marginTop: 8 }),
          }}
        >
          {/* Header */}
          <div
            style={{
              padding: "14px 16px",
              borderBottom: "1px solid var(--border-color)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              ...(tenantVertical === "generic" ? { flex: "0 0 auto" } : {}),
            }}
          >
            <span
              style={{
                fontWeight: 600,
                fontSize: 15,
                color: "var(--text-primary)",
              }}
            >
              Notifications
            </span>
            {unreadCount > 0 && (
              <button
                onClick={markAllRead}
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--accent-color)",
                  cursor: "pointer",
                  fontSize: 13,
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <Check size={14} /> Mark all as read
              </button>
            )}
          </div>

          {/* Notification List */}
          <div
            aria-label="Notification items"
            style={tenantVertical === "generic"
              ? {
                  flex: "1 1 auto",
                  minHeight: 0,
                  overflowY: "auto",
                  overflowX: "hidden",
                }
              : {}}
          >
            {notifications.length === 0 && !loading && !loadError ? (
              <div
                style={{
                  padding: "32px 16px",
                  textAlign: "center",
                  color: "var(--text-secondary)",
                  fontSize: 14,
                }}
              >
                No notifications
              </div>
            ) : (
              notifications.map((n) => {
                const notificationLink = resolveNotificationLink(n, tenantVertical);
                return (
                <div
                  className="travel-notification-row"
                  key={n.id}
                  data-icon-tip={tenantVertical === "generic" ? undefined : n.message}
                  data-tip-position="below"
                  data-tip-gap="8"
                  data-tip-wrap="true"
                  onClick={() => {
                    if (!n.isRead) markAsRead(n.id);
                    setNotifications((prev) => prev.filter((item) => item.id !== n.id));
                    if (notificationLink) {
                      navigate(notificationLink);
                      setOpen(false);
                    }
                  }}
                  style={{
                    padding: "12px 16px",
                    borderBottom: "1px solid var(--border-color)",
                    cursor: notificationLink ? "pointer" : "default",
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 10,
                    background: n.isRead
                      ? "transparent"
                      : "rgba(59,130,246,0.06)",
                    transition: "background 0.15s",
                  }}
                  onMouseEnter={(e) =>
                    (e.currentTarget.style.background = "rgba(255,255,255,0.04)")
                  }
                  onMouseLeave={(e) =>
                    (e.currentTarget.style.background = n.isRead
                      ? "transparent"
                      : "rgba(59,130,246,0.06)")
                  }
                >
                {/* Priority indicator dot */}
                <div style={{ paddingTop: 5, minWidth: 10 }}>
                  <div
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: "50%",
                      background: getPriorityColor(n.priority),
                      opacity: n.isRead ? 0.5 : 1,
                    }}
                  />
                </div>

                {/* Content */}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: 2,
                    }}
                  >
                    <span
                      style={{
                        fontWeight: 600,
                        fontSize: 13,
                        color: "var(--text-primary)",
                        borderLeft: `3px solid ${typeColor(n.type)}`,
                        paddingLeft: 6,
                      }}
                    >
                      {n.title}
                    </span>
                    <span
                      style={{
                        fontSize: 11,
                        color: "var(--text-secondary)",
                        whiteSpace: "nowrap",
                        marginLeft: 8,
                      }}
                    >
                      {timeAgo(n.createdAt)}
                    </span>
                  </div>
                  <p
                    style={{
                      margin: 0,
                      fontSize: 12,
                      color: "var(--text-secondary)",
                      lineHeight: 1.4,
                      overflow: "hidden",
                      display: "-webkit-box",
                      WebkitBoxOrient: "vertical",
                      WebkitLineClamp: 4,
                      whiteSpace: "normal",
                    }}
                  >
                    {n.message}
                  </p>
                </div>

                {/* Per-row actions (#815 / NOT-002):
                  *   - Mark as Read (CheckCheck): only rendered for unread rows.
                  *     Fires PUT /api/notifications/:id/read; the row paints as
                  *     read but stays in the panel so the user can still see
                  *     what was just acknowledged.
                  *   - Resolve / Dismiss (X): rendered on every row. Fires
                  *     DELETE /api/notifications/:id and removes the row.
                  * Both are stopPropagation'd so clicking them does NOT also
                  * fire the row-level navigate/markAsRead. */}
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 2,
                  }}
                >
                  {!n.isRead && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        markAsRead(n.id);
                      }}
                      aria-label={`Mark "${n.title}" as read`}
                      data-icon-tip="Mark as read"
                      data-tip-position="below"
                      style={{
                        background: "none",
                        border: "none",
                        cursor: "pointer",
                        color: "var(--accent-color)",
                        padding: 4,
                        opacity: 0.7,
                        transition: "opacity 0.15s",
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
                      onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.7")}
                    >
                      <CheckCheck size={14} />
                    </button>
                  )}
                  <button
                    onClick={(e) => deleteNotification(e, n.id)}
                    aria-label={`Resolve "${n.title}"`}
                    data-icon-tip="Resolve / dismiss"
                    data-tip-position="below"
                    style={{
                      background: "none",
                      border: "none",
                      cursor: "pointer",
                      color: "var(--text-secondary)",
                      padding: 4,
                      opacity: 0.5,
                      transition: "opacity 0.15s",
                    }}
                    onMouseEnter={(e) => (e.currentTarget.style.opacity = "1")}
                    onMouseLeave={(e) => (e.currentTarget.style.opacity = "0.5")}
                  >
                    <X size={14} />
                  </button>
                </div>
                </div>
              );
            })
            )}

            {loading && (
              <div role="status" style={{ padding: 12, textAlign: "center", color: "var(--text-secondary)" }}>
                Loading notifications...
              </div>
            )}
            {loadError && (
              <div style={{ padding: 12, textAlign: "center" }}>
                <button
                  type="button"
                  onClick={() => fetchNotifications(requestGeneration.current)}
                >
                  Could not load notifications. Retry
                </button>
              </div>
            )}
          </div>

          {/* #853 — Footer "View all" link deep-links to the full
              NotificationsCenter inbox page (paginated history + filters).
              Hidden when the panel is empty since there's nothing to "view all
              of" yet. */}
          {(tenantVertical === "generic" || tenantVertical === "travel") && notifications.length > 0 && (
            <div
              style={{
                borderTop: "1px solid var(--border-color)",
                padding: "10px 16px",
                textAlign: "center",
                ...(tenantVertical === "generic" ? { flex: "0 0 auto" } : {}),
              }}
            >
              <button
                type="button"
                onClick={() => {
                  navigate("/notifications");
                  setOpen(false);
                }}
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--primary-color, var(--accent-color))",
                  cursor: "pointer",
                  fontSize: 13,
                  fontWeight: 500,
                }}
                aria-label="View all notifications"
              >
                View all notifications →
              </button>
            </div>
          )}
        </div>
      )}
    </div>
    </IconTooltipScope>
  );
};

export default NotificationBell;
