import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useContext,
  useRef,
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { createPortal } from "react-dom";
import { fetchApi } from "../utils/api";
import { useNotify } from "../utils/notify";
import {
  UsersRound,
  Trash2,
  Shield,
  ShieldCheck,
  Edit3,
  UserX,
  UserCheck,
  Key,
  MailPlus,
  X,
  UserPlus,
  Search,
  Filter as FilterIcon,
  ChevronDown,
  Eye,
  EyeOff,
} from "lucide-react";
import { AuthContext } from "../App";
import { DashboardBackLink } from "../components/PageHeader";
import PageHeaderInfo from "../components/PageHeaderInfo";
import { usePermissions } from "../hooks/usePermissions";
import { useActiveSubBrand } from "../utils/subBrand";
import { formatDate } from "../utils/date";
import {
  sanitizeGenericCrmPhoneInput,
  validateGenericCrmPhone,
} from "../utils/genericCrmPhoneValidation";
import {
  defaultSubBrandFor,
  SUB_BRAND_IDS,
  SUB_BRAND_LABEL,
} from "../utils/travelSubBrand";

const STAFF_PAGE_SIZE = 12;
// The generic directory has a taller header and four KPI cards above its
// table. Keep its independently scrollable row viewport short enough to fit
// inside a laptop-height workspace without introducing a second page scroll.
// Wellness and travel use different page chrome and retain their existing cap.
const GENERIC_STAFF_TABLE_MAX_HEIGHT = "min(52dvh, 480px)";
const GENERIC_STAFF_COLUMN_WIDTHS = [150, 190, 170, 130, 100, 100, 100, 160];
const WELLNESS_STAFF_COLUMN_WIDTHS = [
  "15%",
  "26%",
  "15%",
  "13%",
  "8%",
  "13%",
  "10%",
];

function parseSubBrandAccessValue(value) {
  if (value === null || value === undefined || value === "") return [];
  try {
    const parsed = Array.isArray(value) ? value : JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id) => SUB_BRAND_IDS.includes(id));
  } catch {
    return [];
  }
}

// Travel-only sub-brand access picker for Add/Edit Staff modals.
// Empty selection means full access (all travel sub-brands).
function SubBrandAccessPicker({ value, onChange }) {
  const scope = Array.isArray(value) ? value : [];
  const labels = scope.map((id) => SUB_BRAND_LABEL[id] || id);

  const toggle = (id) => {
    const next = scope.includes(id)
      ? scope.filter((item) => item !== id)
      : [...scope, id];
    onChange(next);
  };

  return (
    <div
      style={{
        fontSize: "0.78rem",
        color: "var(--text-secondary)",
        marginTop: "0.3rem",
        lineHeight: 1.4,
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "0.4rem",
          margin: "0.35rem 0 0.55rem",
        }}
      >
        {SUB_BRAND_IDS.map((id) => {
          const active = scope.includes(id);
          return (
            <button
              key={id}
              type="button"
              aria-pressed={active}
              onClick={() => toggle(id)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                padding: "0.28rem 0.62rem",
                borderRadius: "999px",
                border: `1px solid ${active ? "rgba(99, 123, 255, 0.55)" : "var(--border-color)"}`,
                background: active ? "rgba(99, 123, 255, 0.16)" : "transparent",
                color: active ? "var(--text-primary)" : "var(--text-secondary)",
                fontWeight: 600,
                whiteSpace: "nowrap",
                cursor: "pointer",
              }}
            >
              {SUB_BRAND_LABEL[id] || id}
            </button>
          );
        })}
      </div>
      <div>
        Access limited to:{" "}
        {labels.length ? labels.join(", ") : "all sub-brands"}.
      </div>
    </div>
  );
}

// Geo-tagged attendance (wellness only). Toggle-chip picker for assigning a
// staff member to one or more clinic Locations — mirrors SubBrandAccessPicker
// above. An empty selection means "no geofence" (the staff member can clock
// in/out from anywhere; see backend/lib/attendanceGeofence.js's "[] = not
// enforced" rule), unlike sub-brand access where empty means "all brands" —
// worth calling out since the two pickers look identical but empty means
// opposite things.
function LocationAccessPicker({ value, onChange, locations }) {
  const toggle = (id) =>
    onChange(
      value.includes(id) ? value.filter((x) => x !== id) : [...value, id],
    );
  return (
    <div style={{ marginTop: "0.35rem" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem" }}>
        {locations.map((loc) => {
          const on = value.includes(loc.id);
          return (
            <button
              key={loc.id}
              type="button"
              onClick={() => toggle(loc.id)}
              aria-pressed={on}
              data-testid={`location-${loc.id}`}
              style={{
                fontSize: "0.78rem",
                padding: "0.3rem 0.7rem",
                borderRadius: "999px",
                cursor: "pointer",
                whiteSpace: "nowrap",
                display: "inline-flex",
                alignItems: "center",
                gap: "0.3rem",
                // Deliberately --accent-color, not --primary-color: on this
                // tenant's wellness theme --primary-color resolves to a dark
                // charcoal (#1F2220) that's nearly invisible against the
                // modal's own dark background, making "selected" chips look
                // identical to "unselected" ones. --accent-color (gold) reads
                // clearly against that same dark backdrop.
                border: `1px solid ${on ? "var(--accent-color)" : "var(--border-color)"}`,
                background: on ? "var(--accent-color)" : "transparent",
                color: on ? "#1a1a1a" : "var(--text-secondary)",
                fontWeight: on ? 700 : 500,
                boxShadow: on ? "0 0 0 2px rgba(217,164,104,0.35)" : "none",
              }}
            >
              {on && <span aria-hidden="true">✓</span>}
              {loc.name}
              {loc.city ? ` (${loc.city})` : ""}
            </button>
          );
        })}
      </div>
      <div
        style={{
          fontSize: "0.72rem",
          color: "var(--text-secondary)",
          marginTop: "0.35rem",
        }}
      >
        {value.length === 0
          ? "No clinic selected → check-in allowed from anywhere."
          : `Must check in within range of: ${locations
              .filter((l) => value.includes(l.id))
              .map((l) => l.name)
              .join(", ")}.`}
      </div>
    </div>
  );
}

const ROLE_CONFIG = {
  ADMIN: { color: "#a855f7", bg: "rgba(168,85,247,0.1)" },
  MANAGER: { color: "#3b82f6", bg: "rgba(59,130,246,0.1)" },
  USER: { color: "#6b7280", bg: "rgba(107,114,128,0.1)" },
};

const genericStaffTableStyles = `
  .staff-generic-resizable-table th,
  .staff-generic-resizable-table td {
    box-sizing: border-box;
    min-width: 0;
    border-right: 1px solid var(--border-color);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .staff-generic-resizable-table td:last-child {
    overflow: visible;
    white-space: normal;
  }
`;

// Access-tier keys mirrored in the RBAC catalog. Picking one of these from
// the unified Role dropdown maps 1:1 onto User.role; any other RBAC role
// (DOCTOR / NURSE / RECEPTIONIST / custom) defaults the access tier to USER.
const ACCESS_TIER_KEYS = new Set(["ADMIN", "MANAGER", "USER"]);

function deriveAccessTier(rbacRole) {
  if (!rbacRole) return "USER";
  const k = String(rbacRole.key || "").toUpperCase();
  return ACCESS_TIER_KEYS.has(k) ? k : "USER";
}

// If the picked RBAC role's key matches a wellness role catalog entry
// (case-insensitive — RBAC keys are uppercase, catalog keys are lowercase),
// auto-assign that wellnessRole so reports/auto-routing keep working without
// the admin having to pick it separately.
function deriveWellnessRole(rbacRole, wellnessRoleTypes) {
  if (!rbacRole || !Array.isArray(wellnessRoleTypes)) return null;
  const lc = String(rbacRole.key || "").toLowerCase();
  if (!lc) return null;
  const match = wellnessRoleTypes.find((r) => r.key === lc);
  return match ? match.key : null;
}

// #236 + role consolidation: show the assigned RBAC role's name when it
// exists (Doctor / Nurse / Receptionist / custom); otherwise fall back to
// the wellnessRole label (legacy tenants), then to the access tier.
function displayRole(member) {
  if (member.primaryRole?.name) return member.primaryRole.name;
  if (member.wellnessRole) {
    return (
      member.wellnessRole.charAt(0).toUpperCase() + member.wellnessRole.slice(1)
    );
  }
  return member.role;
}

// #618 — palette for the per-row action buttons. Each kind picks a hue
// that matches the action's intent (edit=neutral, deactivate=amber,
// reset=blue, invite=teal, delete=red).
const ACTION_PALETTE = {
  edit: {
    fg: "var(--text-primary)",
    bg: "var(--subtle-bg-3)",
    bd: "var(--border-color)",
  },
  deactivate: {
    fg: "#f59e0b",
    bg: "rgba(245,158,11,0.1)",
    bd: "rgba(245,158,11,0.25)",
  },
  reactivate: {
    fg: "#10b981",
    bg: "rgba(16,185,129,0.1)",
    bd: "rgba(16,185,129,0.25)",
  },
  reset: {
    fg: "#3b82f6",
    bg: "rgba(59,130,246,0.1)",
    bd: "rgba(59,130,246,0.25)",
  },
  invite: {
    fg: "#0ea5e9",
    bg: "rgba(14,165,233,0.1)",
    bd: "rgba(14,165,233,0.25)",
  },
  delete: {
    fg: "#ef4444",
    bg: "rgba(239,68,68,0.1)",
    bd: "rgba(239,68,68,0.25)",
  },
  // RBAC per-row "Permissions" button — matches the ADMIN role badge hue at
  // line 9 above (purple #a855f7) so the action visually signals "admin /
  // security tooling" without duplicating any other palette entry.
  permissions: {
    fg: "#a855f7",
    bg: "rgba(168,85,247,0.1)",
    bd: "rgba(168,85,247,0.25)",
  },
};
function actionButtonStyle(kind) {
  const p = ACTION_PALETTE[kind] || ACTION_PALETTE.edit;
  return {
    background: p.bg,
    color: p.fg,
    border: `1px solid ${p.bd}`,
    borderRadius: "6px",
    padding: "0.3rem 0.55rem",
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    gap: "0.3rem",
    fontSize: "0.72rem",
    fontWeight: 500,
    whiteSpace: "nowrap",
  };
}

function GenericStaffActionsMenu({
  member,
  canUpdateStaff,
  canDeleteStaff,
  canViewPermissions,
  anchor,
  onClose,
  onEdit,
  onToggle,
  onReset,
  showResendInvite,
  onInvite,
  onDelete,
  onPermissions,
}) {
  const menuRef = useRef(null);
  const [menuPosition, setMenuPosition] = useState(null);

  useLayoutEffect(() => {
    if (!anchor || !menuRef.current) return;
    const gap = 4;
    const margin = 8;
    const menu = menuRef.current.getBoundingClientRect();
    const availableBelow = window.innerHeight - anchor.bottom - gap - margin;
    const availableAbove = anchor.top - gap - margin;
    const openAbove =
      menu.height > availableBelow && availableAbove > availableBelow;
    const top = openAbove
      ? anchor.top - menu.height - gap
      : anchor.bottom + gap;
    setMenuPosition({
      top: Math.max(
        margin,
        Math.min(top, window.innerHeight - menu.height - margin),
      ),
      left: Math.max(
        margin,
        Math.min(anchor.left, window.innerWidth - menu.width - margin),
      ),
    });
  }, [anchor]);

  const run = (callback) => {
    onClose();
    callback();
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Actions for ${member.name || member.email}`}
      data-staff-generic-actions="true"
      onMouseDown={(event) => event.stopPropagation()}
      style={{
        position: "fixed",
        top: menuPosition?.top ?? (anchor?.bottom || 0) + 4,
        left: menuPosition?.left ?? anchor?.left ?? 0,
        visibility: menuPosition ? "visible" : "hidden",
        zIndex: 2000,
        minWidth: "9.5rem",
        maxHeight: "min(70vh, 20rem, calc(100dvh - 16px))",
        overflowY: "auto",
        display: "flex",
        flexDirection: "column",
        gap: "0.3rem",
        padding: "0.45rem",
        alignItems: "stretch",
        background: "var(--surface-color, #fff)",
        border: "1px solid var(--border-color, #ddd)",
        borderRadius: "0.5rem",
        boxShadow: "0 10px 26px rgba(15, 23, 42, 0.2)",
      }}
    >
      {canUpdateStaff && (
        <>
          <button
            type="button"
            onClick={() => run(() => onEdit(member))}
            data-testid={`staff-action-edit-${member.id}`}
            title="Edit user"
            style={actionButtonStyle("edit")}
          >
            <Edit3 size={13} /> Edit
          </button>
          {member.role !== "ADMIN" && (
            <button
              type="button"
              onClick={() => run(() => onToggle(member))}
              data-testid={`staff-action-deactivate-${member.id}`}
              title={
                member.deactivatedAt ? "Reactivate user" : "Deactivate user"
              }
              style={actionButtonStyle(
                member.deactivatedAt ? "reactivate" : "deactivate",
              )}
            >
              {member.deactivatedAt ? (
                <UserCheck size={13} />
              ) : (
                <UserX size={13} />
              )}
              {member.deactivatedAt ? "Reactivate" : "Deactivate"}
            </button>
          )}
          <button
            type="button"
            onClick={() => run(() => onReset(member))}
            data-testid={`staff-action-reset-password-${member.id}`}
            title="Send password reset link"
            style={actionButtonStyle("reset")}
          >
            <Key size={13} /> Reset Password
          </button>
          {showResendInvite && (
            <button
              type="button"
              onClick={() => run(() => onInvite(member))}
              data-testid={`staff-action-resend-invite-${member.id}`}
              title="Re-send the original invite email"
              style={actionButtonStyle("invite")}
            >
              <MailPlus size={13} /> Resend Invite
            </button>
          )}
        </>
      )}
      {canDeleteStaff && member.role !== "ADMIN" && (
        <button
          type="button"
          onClick={() =>
            run(() => onDelete(member.id, member.name || member.email))
          }
          data-testid={`staff-action-delete-${member.id}`}
          title="Delete user"
          style={actionButtonStyle("delete")}
        >
          <Trash2 size={13} /> Delete
        </button>
      )}
      {canViewPermissions && (
        <button
          type="button"
          onClick={() => run(() => onPermissions(member))}
          data-testid={`staff-action-permissions-${member.id}`}
          title="View effective permissions for this user"
          style={actionButtonStyle("permissions")}
        >
          <ShieldCheck size={13} /> Permissions
        </button>
      )}
    </div>
  );
}

// Unified role badge. Prefers the assigned RBAC role's name (Doctor / Nurse /
// Receptionist / custom) and falls back to the legacy access tier so every
// row renders a single, non-stacked badge — keeps the Role column clean even
// for staff whose RBAC backfill hasn't run yet.
function RoleBadge({ member }) {
  const name = member.primaryRole?.name || member.role || "—";
  const key = String(
    member.primaryRole?.key || member.role || "",
  ).toUpperCase();
  const tierCfg = ROLE_CONFIG[key];
  const isDarkMode =
    typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-theme") === "dark";
  const cfg = tierCfg || {
    color: "var(--primary-color, #265855)",
    bg: "rgba(38,88,85,0.1)",
  };
  return (
    <span
      style={{
        padding: "0.2rem 0.6rem",
        borderRadius: "999px",
        fontSize: "0.7rem",
        fontWeight: "bold",
        backgroundColor: cfg.bg,
        color: isDarkMode ? "var(--accent-text, #F5F1E8)" : cfg.color,
        border: isDarkMode
          ? "1px solid rgba(245,241,232,0.14)"
          : `1px solid ${cfg.color}33`,
        whiteSpace: "nowrap",
        textTransform: tierCfg ? "uppercase" : "capitalize",
      }}
    >
      {name}
    </span>
  );
}

function RoleSelect({
  value,
  onChange,
  options,
  testId,
  required = false,
  placeholder = "— Select a role —",
}) {
  const [open, setOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDocClick = (e) => {
      const insideTrigger = ref.current && ref.current.contains(e.target);
      const insideMenu = menuRef.current && menuRef.current.contains(e.target);
      if (!insideTrigger && !insideMenu) setOpen(false);
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const updateMenuPosition = () => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === "undefined") return;

    const rect = trigger.getBoundingClientRect();
    const viewportPadding = 12;
    const gap = 4;
    const desiredHeight = 260;
    const availableBelow = Math.max(
      0,
      window.innerHeight - rect.bottom - viewportPadding - gap,
    );
    const availableAbove = Math.max(0, rect.top - viewportPadding - gap);
    const opensUp =
      availableBelow < desiredHeight && availableAbove > availableBelow;
    const availableHeight = opensUp ? availableAbove : availableBelow;
    const width = Math.min(
      Math.max(rect.width, 160),
      Math.max(0, window.innerWidth - viewportPadding * 2),
    );

    setMenuPosition({
      left: Math.max(
        viewportPadding,
        Math.min(rect.left, window.innerWidth - width - viewportPadding),
      ),
      top: opensUp ? undefined : rect.bottom + gap,
      bottom: opensUp ? window.innerHeight - rect.top + gap : undefined,
      width,
      maxHeight: Math.min(desiredHeight, availableHeight),
      opensUp,
    });
  };

  useLayoutEffect(() => {
    if (!open) {
      setMenuPosition(null);
      return undefined;
    }
    updateMenuPosition();
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", updateMenuPosition, true);
    return () => {
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", updateMenuPosition, true);
    };
  }, [open, options.length]);

  const selected = options.find((o) => String(o.id) === String(value));
  const label = selected
    ? `${selected.name}${selected.description ? ` — ${selected.description}` : ""}`
    : placeholder;

  // Selected highlight uses the theme's accent token so the colour swap
  // happens automatically with the rest of the palette — avoids the
  // hardcoded teal-on-light-grey clash that showed up in light mode.
  const selectedBg = "color-mix(in srgb, var(--accent-color) 14%, transparent)";
  const hoverBg = "var(--subtle-bg-3)";

  return (
    <div ref={ref} style={{ position: "relative", marginTop: "0.25rem" }}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid={testId}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-required={required}
        className="input-field"
        style={{
          width: "100%",
          textAlign: "left",
          padding: "0.55rem 0.75rem",
          cursor: "pointer",
          color: selected ? "var(--text-primary)" : "var(--text-secondary)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.5rem",
          // Override .input-field's --input-bg (navy in dark mode) so the
          // trigger matches the dropdown panel + modal card tone instead of
          // standing out as a saturated blue rectangle.
          background:
            "linear-gradient(var(--surface-color), var(--surface-color)), var(--bg-color)",
        }}
      >
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {label}
        </span>
        <ChevronDown
          size={14}
          style={{
            opacity: 0.6,
            flexShrink: 0,
            transform: open ? "rotate(180deg)" : "none",
            transition: "transform 0.15s",
          }}
        />
      </button>
      {open &&
        menuPosition &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              position: "fixed",
              boxSizing: "border-box",
              left: menuPosition.left,
              top: menuPosition.top,
              bottom: menuPosition.bottom,
              width: menuPosition.width,
              maxHeight: menuPosition.maxHeight,
              overflowY: "auto",
              // Layered background: --surface-color (the same charcoal/white
              // tone the modal card uses) painted over an opaque --bg-color
              // base. Picking --surface-color alone would let the modal show
              // through at 60% opacity; layering it preserves the modal hue
              // while keeping the panel fully readable.
              background:
                "linear-gradient(var(--surface-color), var(--surface-color)), var(--bg-color)",
              backdropFilter: "blur(12px)",
              WebkitBackdropFilter: "blur(12px)",
              border: "1px solid var(--border-color)",
              borderRadius: 8,
              boxShadow: menuPosition.opensUp
                ? "0 -8px 24px rgba(0, 0, 0, 0.18)"
                : "0 8px 24px rgba(0, 0, 0, 0.18)",
              padding: "0.25rem",
              zIndex: 1400,
            }}
          >
            {options.map((opt) => {
              const isSel = String(opt.id) === String(value);
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="option"
                  aria-selected={isSel}
                  onClick={() => {
                    onChange(String(opt.id));
                    setOpen(false);
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = hoverBg;
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = isSel
                      ? selectedBg
                      : "transparent";
                  }}
                  style={{
                    width: "100%",
                    textAlign: "left",
                    padding: "0.5rem 0.7rem",
                    marginBottom: "2px",
                    background: isSel ? selectedBg : "transparent",
                    color: "var(--text-primary)",
                    border: "none",
                    borderRadius: 6,
                    cursor: "pointer",
                    fontSize: "0.85rem",
                    fontWeight: isSel ? 600 : 400,
                    display: "block",
                  }}
                >
                  {opt.name}
                  {opt.description && (
                    <span
                      style={{
                        color: "var(--text-secondary)",
                        fontWeight: 400,
                      }}
                    >
                      {" — "}
                      {opt.description}
                    </span>
                  )}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </div>
  );
}

export default function Staff() {
  const notify = useNotify();
  const { activeSubBrand } = useActiveSubBrand();
  // Wellness staff controls mirror the action grants enforced by the API.
  const { user, tenant } = useContext(AuthContext) || {};
  const isWellness = tenant?.vertical === "wellness";
  // Travel-only: the sub-brand access picker (Q25) appears only for travel
  // tenants. Generic/wellness never render it and never send the field.
  const isTravel = tenant?.vertical === "travel";
  const isGeneric = !isWellness && !isTravel;
  // #618 + RBAC: the Permissions button is gated on the granular roles.read
  // permission (not the legacy ADMIN role), so a custom non-ADMIN role with
  // roles.read granted can still view permission sheets. Falls through to
  // the same AccessDenied card the rest of the RBAC pages use.
  const { hasPermission, isReady: permissionsReady } = usePermissions();
  const legacyStaffAdmin = !isWellness && user?.role === "ADMIN";
  const canManageStaff = isWellness
    ? permissionsReady &&
      (hasPermission("staff", "write") ||
        hasPermission("staff", "update") ||
        hasPermission("staff", "delete") ||
        hasPermission("staff", "manage"))
    : legacyStaffAdmin ||
      (permissionsReady &&
        (hasPermission("staff", "write") ||
          hasPermission("staff", "update") ||
          hasPermission("staff", "delete") ||
          hasPermission("staff", "manage")));
  const canCreateStaff = isWellness
    ? permissionsReady && hasPermission("staff", "write")
    : canManageStaff;
  const canUpdateStaff = isWellness
    ? permissionsReady && hasPermission("staff", "update")
    : canManageStaff;
  const canDeleteStaff = isWellness
    ? permissionsReady && hasPermission("staff", "delete")
    : canManageStaff;
  const canViewAvailability = isWellness
    ? permissionsReady && hasPermission("leave", "read")
    : canManageStaff;
  const canViewPermissions = hasPermission("roles", "read");
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const highlightedStaffId = searchParams.get("highlight") || "";
  const [staff, setStaff] = useState([]);
  const [staffColumnWidths, setStaffColumnWidths] = useState(() => {
    try {
      const saved = JSON.parse(
        localStorage.getItem("generic-crm-staff-column-widths") || "null",
      );
      return Array.isArray(saved) &&
        saved.length === GENERIC_STAFF_COLUMN_WIDTHS.length &&
        saved.every(
          (width) => Number.isFinite(Number(width)) && Number(width) >= 60,
        )
        ? saved.map(Number)
        : [...GENERIC_STAFF_COLUMN_WIDTHS];
    } catch {
      return [...GENERIC_STAFF_COLUMN_WIDTHS];
    }
  });
  const resizeStaffColumn = (index, event) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = staffColumnWidths[index];
    const move = (moveEvent) =>
      setStaffColumnWidths((widths) =>
        widths.map((width, i) =>
          i === index
            ? Math.max(60, startWidth + moveEvent.clientX - startX)
            : width,
        ),
      );
    const stop = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", stop);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", stop);
  };
  useEffect(() => {
    if (!isTravel && !isWellness)
      localStorage.setItem(
        "generic-crm-staff-column-widths",
        JSON.stringify(staffColumnWidths),
      );
  }, [staffColumnWidths, isTravel, isWellness]);
  const [salesTeams, setSalesTeams] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState(null);
  // Free-text search across name + email. Trimmed + lower-cased at match time.
  const [searchQuery, setSearchQuery] = useState("");
  // 'all' | 'active' | 'inactive'. Deactivated staff are visible by default in
  // the table (with the Inactive badge), so the default here stays 'all'.
  const [statusFilter, setStatusFilter] = useState("all");
  // Wellness vertical only. '' = no filter; otherwise filters by wellnessRole key.
  const [wellnessRoleFilter, setWellnessRoleFilter] = useState("");
  // Filter dropdown open state + click-outside ref so the panel closes when
  // the user clicks elsewhere on the page.
  const [filterOpen, setFilterOpen] = useState(false);
  const [visibleStaffCount, setVisibleStaffCount] = useState(STAFF_PAGE_SIZE);
  const filterPanelRef = useRef(null);
  // #618 — edit-modal state. null when closed; { id, name, email, role,
  // wellnessRole } when an admin clicked Edit on a row.
  const [editing, setEditing] = useState(null);
  const [openGenericActions, setOpenGenericActions] = useState(null);
  const [genericActionsAnchor, setGenericActionsAnchor] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  // Reset-password modal state. Keeps the existing email flow and adds a
  // direct password-setting path from the same staff-row action.
  const [resettingPassword, setResettingPassword] = useState(null);
  const [resetPasswordValue, setResetPasswordValue] = useState("");
  const [showResetPassword, setShowResetPassword] = useState(false);
  // Add-Staff modal state. null when closed; the form draft when open.
  // POSTs to /api/staff which creates a user inside the current tenant.
  // The created user lands on the role-aware Dashboard variant on first login.
  const [creating, setCreating] = useState(null);
  const [showCreatePassword, setShowCreatePassword] = useState(false);
  const [savingCreate, setSavingCreate] = useState(false);
  // PRD Gap §1.5 — commission profiles are listed in the edit modal as a
  // dropdown so admins can assign payroll rules per staff member.
  const [commissionProfiles, setCommissionProfiles] = useState([]);
  // RBAC roles available in the current tenant. Populates the "Job role"
  // dropdown in both Add Staff + Edit Staff modals so admins can assign
  // any custom role (Doctor / Nurse / Receptionist / Telecaller / …)
  // without going through a separate Roles & Permissions step.
  const [availableRoles, setAvailableRoles] = useState([]);
  // Per-tenant wellness role catalog (doctor / professional / nurse / …
  // plus any custom rows the admin added via Settings → Wellness Role
  // Types). Populates the "Wellness role" dropdown in both modals so
  // POST /api/staff doesn't reject a hardcoded value that isn't in the
  // tenant's catalog (the cause of the "Unknown wellness role for this
  // tenant" toast on freshly-signed-up wellness tenants).
  const [wellnessRoleTypes, setWellnessRoleTypes] = useState([]);
  // Geo-tagged attendance (wellness only) — clinic locations for the
  // multi-select assignment picker in the Edit Staff modal, plus a
  // saving/loading flag for that picker's own Save button (kept separate
  // from savingEdit since location assignment is a distinct PUT call, not
  // part of the staff-fields payload — see PUT /api/wellness/location-assignments/:userId).
  // (Namespaced under /location-assignments, not /staff — the wellness API
  // reserves /wellness/staff/* for a 410 redirect to /api/staff per #348.)
  const [clinicLocations, setClinicLocations] = useState([]);
  const [savingLocations, setSavingLocations] = useState(false);
  // Staff availability tracking
  const [availDate, setAvailDate] = useState(new Date());
  const [availability, setAvailability] = useState([]);
  const [availLoading, setAvailLoading] = useState(false);
  const [showAvailability, setShowAvailability] = useState(false);
  const highlightedRowRef = useRef(null);

  useEffect(() => {
    loadStaff();
    loadCommissionProfiles();
    loadAvailableRoles();
    if (!isWellness && !isTravel) loadSalesTeams();
    if (isWellness) {
      loadWellnessRoleTypes();
      loadClinicLocations();
    }
  }, [isWellness, isTravel, canManageStaff]);

  const loadSalesTeams = async () => {
    try {
      const data = await fetchApi("/api/sales-teams", { silent: true });
      setSalesTeams(Array.isArray(data) ? data : []);
    } catch {
      setSalesTeams([]);
    }
  };

  // Load availability when date changes or showAvailability is toggled
  useEffect(() => {
    if (showAvailability) {
      loadAvailability();
    }
  }, [availDate, showAvailability]);

  const clearHighlightedStaff = () => {
    if (!highlightedStaffId) return;
    const next = new URLSearchParams(searchParams);
    next.delete("highlight");
    setSearchParams(next, { replace: true });
  };

  // Close the filter dropdown when the user clicks anywhere outside it.
  useEffect(() => {
    if (!filterOpen) return undefined;
    const onDocClick = (e) => {
      if (
        filterPanelRef.current &&
        !filterPanelRef.current.contains(e.target)
      ) {
        setFilterOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [filterOpen]);

  // Generic and wellness staff actions use one shared, row-aware menu.
  // Keeping only the active row's menu open lets it escape the table's
  // overflow container without crowding each row with action buttons.
  useEffect(() => {
    if (openGenericActions === null) return undefined;
    const closeMenu = (event) => {
      const target = event.target;
      if (
        target?.closest?.(
          "[data-staff-action-trigger], [data-staff-generic-actions]",
        )
      ) {
        return;
      }
      setOpenGenericActions(null);
      setGenericActionsAnchor(null);
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        setOpenGenericActions(null);
        setGenericActionsAnchor(null);
      }
    };
    document.addEventListener("mousedown", closeMenu);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", closeMenu);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openGenericActions]);

  const loadCommissionProfiles = async () => {
    if (!canManageStaff) return;
    try {
      const data = await fetchApi("/api/staff/commission-profiles", {
        silent: true,
      });
      setCommissionProfiles(
        Array.isArray(data) ? data.filter((p) => p.isActive !== false) : [],
      );
    } catch {
      // Non-fatal — the dropdown just shows "(none)" + the assigned profile
      // is preserved on save because we only send commissionProfileId when
      // it actually changed.
      setCommissionProfiles([]);
    }
  };

  // Geo-tagged attendance (wellness only) — clinic locations for the
  // assignment picker. Non-fatal on failure: the picker just shows nothing
  // to select, same degrade-gracefully pattern as commission profiles.
  const loadClinicLocations = async () => {
    try {
      const data = await fetchApi("/api/wellness/locations");
      setClinicLocations(
        Array.isArray(data) ? data.filter((l) => l.isActive !== false) : [],
      );
    } catch {
      setClinicLocations([]);
    }
  };

  // Fetch the list of roles in the current tenant. Filtered to STAFF (no
  // CUSTOMER, no platform OWNER) since this page only manages staff. The
  // dropdown options populate from /api/roles so a new Custom role becomes
  // immediately assignable from the Add Staff modal — no code change needed.
  const loadAvailableRoles = async () => {
    if (!canManageStaff) return;
    try {
      const res = await fetchApi("/api/roles", { silent: true });
      const all = Array.isArray(res?.roles) ? res.roles : [];
      const staffOnly = all.filter(
        (r) => (!r.userType || r.userType === "STAFF") && r.isActive !== false,
      );
      // Sort: System roles first (ADMIN / MANAGER), then Custom alphabetical
      // so the dropdown reads predictably across sessions.
      staffOnly.sort((a, b) => {
        if (a.isSystem !== b.isSystem) return a.isSystem ? -1 : 1;
        return (a.name || "").localeCompare(b.name || "");
      });
      setAvailableRoles(staffOnly);
    } catch {
      // Non-fatal — the dropdown just hides if the catalog can't be loaded.
      setAvailableRoles([]);
    }
  };

  // Wellness-vertical only. The backend GET endpoint auto-seeds the
  // default catalog (doctor / professional / nurse / stylist / telecaller
  // / helper) the first time a wellness tenant hits it with an empty
  // table, so a freshly-signed-up tenant gets sensible defaults without
  // any admin setup.
  const loadWellnessRoleTypes = async () => {
    try {
      const data = await fetchApi("/api/wellness/role-types?activeOnly=1");
      setWellnessRoleTypes(Array.isArray(data) ? data : []);
    } catch {
      // Non-fatal — the dropdown collapses to "— None —" if the catalog
      // can't be loaded, and the admin can still pick a non-wellness
      // role for the user.
      setWellnessRoleTypes([]);
    }
  };

  const loadStaff = async () => {
    try {
      setLoading(true);
      const data = await fetchApi("/api/staff");
      setStaff(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error("Failed to load staff:", err);
    } finally {
      setLoading(false);
    }
  };

  const loadAvailability = async () => {
    try {
      setAvailLoading(true);
      const dateStr = availDate.toISOString().split("T")[0];
      const data = await fetchApi(`/api/leave/availability?date=${dateStr}`);
      if (!isGeneric) {
        setAvailability(Array.isArray(data) ? data : []);
        return;
      }

      // Generic CRM should show the same complete staff directory as the
      // Staff page. The availability endpoint intentionally omits deactivated
      // rows, so merge those directory rows back in without changing the
      // shared Travel/Wellness availability behavior.
      const directory = await fetchApi("/api/staff");
      const availabilityById = new Map(
        (Array.isArray(data) ? data : []).map((member) => [
          String(member.id),
          member,
        ]),
      );
      const merged = (Array.isArray(directory) ? directory : []).map(
        (member) => {
          const current = availabilityById.get(String(member.id));
          if (current) {
            return { ...current, inactive: Boolean(member.deactivatedAt) };
          }
          return {
            id: member.id,
            name: member.name,
            email: member.email,
            role: member.role,
            primaryRole: member.primaryRole || null,
            available: false,
            inactive: true,
            leave: null,
          };
        },
      );
      setAvailability(merged);
    } catch (err) {
      console.error("Failed to load availability:", err);
    } finally {
      setAvailLoading(false);
    }
  };

  // #618 — Edit / Deactivate / Reset Password / Resend Invite handlers.
  const openEdit = (member) => {
    const rbacRoleId = member.primaryRole?.id
      ? String(member.primaryRole.id)
      : "";
    setEditing({
      id: member.id,
      name: member.name || "",
      email: member.email || "",
      jobTitle: member.jobTitle || "",
      workNumber: member.workNumber || "",
      mobileNumber: member.phone || "",
      monthlySalary: member.monthlySalary ?? "",
      dateOfJoining: member.dateOfJoining
        ? String(member.dateOfJoining).slice(0, 10)
        : "",
      reportingTo: member.reportingToId ? String(member.reportingToId) : "",
      teams: member.teamMemberships?.[0]?.team?.id
        ? String(member.teamMemberships[0].team.id)
        : "",
      teamIds: (member.teamMemberships || [])
        .map((membership) => membership.team?.id)
        .filter(Boolean)
        .map(String),
      pipeline: member.defaultPipelineId
        ? String(member.defaultPipelineId)
        : "Default Pipeline",
      // PRD Gap §1.5 — current commission-profile assignment (null = unassigned).
      commissionProfileId:
        member.commissionProfileId == null
          ? ""
          : String(member.commissionProfileId),
      // Pre-populate the single Role dropdown from the member's current
      // primary RBAC role (surfaced by GET /api/staff). Empty string = unset
      // so admins must explicitly pick a role before saving.
      rbacRoleId,
      // Wellness role is editable independently of the RBAC role so admins
      // can tag a manager/professional as bookable, or clear a stale tag.
      wellnessRole: member.wellnessRole || "",
      wellnessRoleTouched: false,
      // Travel-only: pre-fill the sub-brand picker from the member's current scope.
      subBrandAccess: parseSubBrandAccessValue(member.subBrandAccess),
      // Travel-only: pre-fill the sub-brand picker from the member's current scope.
      // Geo-tagged attendance (wellness only) — filled in async below once
      // GET /staff/:userId/locations returns; empty until then so the
      // picker renders with nothing checked rather than stale data.
      password: "",
      locationIds: [],
    });
    if (isWellness) {
      fetchApi(`/api/wellness/location-assignments/${member.id}`)
        .then((res) => {
          const ids = Array.isArray(res?.locations)
            ? res.locations.map((l) => l.id)
            : [];
          setEditing((prev) =>
            prev && prev.id === member.id
              ? { ...prev, locationIds: ids }
              : prev,
          );
        })
        .catch(() => {
          /* picker just stays empty — non-fatal */
        });
    }
  };

  // Geo-tagged attendance (wellness only) — saved independently of saveEdit
  // since it's a separate join-table endpoint, not a field on the User row.
  const saveLocations = async () => {
    if (!editing) return;
    setSavingLocations(true);
    try {
      await fetchApi(`/api/wellness/location-assignments/${editing.id}`, {
        method: "PUT",
        body: JSON.stringify({ locationIds: editing.locationIds }),
      });
      notify.success("Clinic assignments updated.");
    } catch (err) {
      if (!err.status)
        notify.error(err.message || "Failed to update clinic assignments.");
    } finally {
      setSavingLocations(false);
    }
  };

  const saveEdit = async () => {
    if (!editing) return;
    if (!editing.rbacRoleId) {
      notify.error("Please choose a role.");
      return;
    }
    const manualPassword = (editing.password || "").trim();
    if (manualPassword && manualPassword.length < 6) {
      notify.error("Manual password must be at least 6 characters.");
      return;
    }
    // Same single-pick ? 3-field derivation as saveCreate. The backend
    // contract still accepts role + wellnessRole + rbacRoleId independently;
    // we just stop asking the admin to fill them out separately.
    const rbacRole = availableRoles.find(
      (r) => String(r.id) === String(editing.rbacRoleId),
    );
    const accessTier = deriveAccessTier(rbacRole);
    const derivedWellnessRole = deriveWellnessRole(rbacRole, wellnessRoleTypes);
    const wellnessRole = editing.wellnessRoleTouched
      ? editing.wellnessRole || null
      : derivedWellnessRole || editing.wellnessRole || null;
    setSavingEdit(true);
    try {
      await fetchApi(`/api/staff/${editing.id}`, {
        method: "PUT",
        body: JSON.stringify({
          name: editing.name,
          email: editing.email,
          ...(!isTravel && !isWellness
            ? {
                jobTitle: editing.jobTitle,
                workNumber: editing.workNumber,
                mobileNumber: editing.mobileNumber,
                reportingToId: editing.reportingTo || null,
                defaultPipelineId:
                  editing.pipeline === "Default Pipeline"
                    ? null
                    : editing.pipeline,
              }
            : {}),
          ...(isWellness
            ? {
                mobileNumber: editing.mobileNumber,
                monthlySalary:
                  editing.monthlySalary === ""
                    ? null
                    : Number(editing.monthlySalary),
                dateOfJoining: editing.dateOfJoining || null,
              }
            : {}),
          role: accessTier,
          wellnessRole,
          // Travel-only: empty array means unrestricted / all sub-brands.
          subBrandAccess: isTravel
            ? editing.subBrandAccess && editing.subBrandAccess.length
              ? editing.subBrandAccess
              : null
            : undefined,
          // PRD Gap ?1.5 ? number or null. '' becomes null (clear assignment).
          commissionProfileId:
            editing.commissionProfileId === ""
              ? null
              : Number(editing.commissionProfileId),
          rbacRoleId: parseInt(editing.rbacRoleId, 10),
          ...(manualPassword ? { password: manualPassword } : {}),
        }),
      });
      if (!isTravel && !isWellness) {
        const previousTeamIds = Array.isArray(editing.teamIds)
          ? editing.teamIds.map(String)
          : [];
        const nextTeamId = editing.teams ? String(editing.teams) : "";
        const affectedTeamIds = [
          ...new Set([...previousTeamIds, ...(nextTeamId ? [nextTeamId] : [])]),
        ];
        for (const teamId of affectedTeamIds) {
          const team = salesTeams.find((item) => String(item.id) === teamId);
          if (!team) continue;
          const existingMemberIds = (team.members || [])
            .map((member) => member.userId || member.user?.id)
            .filter(Boolean)
            .map(Number);
          const memberIds =
            nextTeamId === teamId
              ? [...new Set([...existingMemberIds, Number(editing.id)])]
              : existingMemberIds.filter(
                  (memberId) => memberId !== Number(editing.id),
                );
          await fetchApi(`/api/sales-teams/${team.id}`, {
            method: "PUT",
            body: JSON.stringify({ name: team.name, memberIds }),
          });
        }
      }
      notify.success("Staff member updated.");
      setEditing(null);
      loadStaff();
    } catch (err) {
      // fetchApi already auto-toasts 4xx errors (including SINGLE_ADMIN_LIMIT 409).
      // Only show a fallback toast for cases where fetchApi didn't surface one.
      if (!err.status)
        notify.error(err.message || "Failed to update staff member.");
    } finally {
      setSavingEdit(false);
    }
  };

  // Open the Add-Staff modal with empty defaults. After the role-consolidation
  // there's a single rbacRoleId field — saveCreate derives the legacy access
  // tier (ADMIN/MANAGER/USER) and wellnessRole from the picked role's key.
  const openCreate = () => {
    setShowCreatePassword(false);
    const defaultTravelSubBrand = isTravel
      ? defaultSubBrandFor(user, activeSubBrand)
      : null;
    setCreating({
      name: "",
      email: "",
      password: "",
      jobTitle: "",
      workNumber: "",
      mobileNumber: "",
      monthlySalary: "",
      dateOfJoining: "",
      reportingTo: "",
      teams: "",
      pipeline: "Default Pipeline",
      rbacRoleId: "",
      wellnessRole: "",
      wellnessRoleTouched: false,
      subBrandAccess:
        isTravel && defaultTravelSubBrand ? [defaultTravelSubBrand] : [],
    });
  };

  const saveCreate = async () => {
    if (!creating) return;
    // Quick client-side gate so we don't ask the backend for a round-trip
    // on obviously-incomplete forms. Backend still re-validates everything.
    const name = (creating.name || "").trim();
    const email = (creating.email || "").trim();
    const password = creating.password || "";
    if (!name) {
      notify.error("Please enter the staff member’s name.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      notify.error("Please enter a valid work email address.");
      return;
    }
    if (password.length < 6) {
      notify.error("Password must be at least 6 characters.");
      return;
    }
    if (isGeneric) {
      if (!String(creating.mobileNumber || "").trim()) {
        notify.error("Mobile number is required.");
        return;
      }
      const workNumberError = validateGenericCrmPhone(
        creating.workNumber,
        "Work number",
      );
      if (workNumberError) {
        notify.error(workNumberError);
        return;
      }
      const mobileNumberError = validateGenericCrmPhone(
        creating.mobileNumber,
        "Mobile number",
      );
      if (mobileNumberError) {
        notify.error(mobileNumberError);
        return;
      }
    }
    if (!creating.rbacRoleId) {
      notify.error("Please choose a role.");
      return;
    }
    // Derive the legacy access tier from the single Role pick. If the admin
    // has not explicitly touched the wellness-role dropdown, auto-derive it
    // from the RBAC role key (Doctor ? doctor, etc.) so the user lands in the
    // right booking dropdown automatically. The dropdown is still editable for
    // cases where a manager/professional needs a different clinical tag.
    const rbacRole = availableRoles.find(
      (r) => String(r.id) === String(creating.rbacRoleId),
    );
    const accessTier = deriveAccessTier(rbacRole);
    const derivedWellnessRole = deriveWellnessRole(rbacRole, wellnessRoleTypes);
    const wellnessRole = creating.wellnessRoleTouched
      ? creating.wellnessRole || null
      : derivedWellnessRole || creating.wellnessRole || null;
    if (!isTravel && !isWellness && accessTier === "ADMIN") {
      const confirmed = await notify.confirm({
        title: "Full Admin access",
        message:
          "This staff member will have full access to all CRM features and organization data. Only continue if you trust this person with complete administrative access.",
        confirmText: "Continue and add Admin",
        cancelText: "Cancel",
        destructive: true,
      });
      if (!confirmed) return;
    }
    setSavingCreate(true);
    try {
      const created = await fetchApi("/api/staff", {
        method: "POST",
        body: JSON.stringify({
          name,
          email,
          password,
          role: accessTier,
          ...(!isTravel && !isWellness
            ? {
                jobTitle: creating.jobTitle,
                workNumber: creating.workNumber,
                mobileNumber: creating.mobileNumber,
                reportingToId: creating.reportingTo,
                defaultPipelineId:
                  creating.pipeline === "Default Pipeline"
                    ? null
                    : creating.pipeline,
              }
            : {}),
          ...(isWellness
            ? {
                mobileNumber: creating.mobileNumber,
                monthlySalary:
                  creating.monthlySalary === ""
                    ? null
                    : Number(creating.monthlySalary),
                dateOfJoining: creating.dateOfJoining || null,
              }
            : {}),
          wellnessRole,
          // Travel-only: empty array means unrestricted / all sub-brands.
          subBrandAccess: isTravel
            ? creating.subBrandAccess && creating.subBrandAccess.length
              ? creating.subBrandAccess
              : null
            : undefined,
          rbacRoleId: parseInt(creating.rbacRoleId, 10),
        }),
      });
      if (!isTravel && !isWellness && creating.teams && created?.id) {
        const team = salesTeams.find(
          (item) => String(item.id) === String(creating.teams),
        );
        if (team)
          await fetchApi(`/api/sales-teams/${team.id}`, {
            method: "PUT",
            body: JSON.stringify({
              name: team.name,
              memberIds: [
                ...new Set([
                  ...(team.members || []).map((member) => member.userId),
                  created.id,
                ]),
              ],
            }),
          });
      }
      notify.success(`${name} added to the team.`);
      setCreating(null);
      loadStaff();
    } catch (err) {
      // fetchApi already auto-toasts 4xx errors (including SINGLE_ADMIN_LIMIT 409).
      if (!err.status)
        notify.error(err.message || "Failed to add staff member.");
    } finally {
      setSavingCreate(false);
    }
  };
  const toggleActive = async (member) => {
    const goingInactive = !member.deactivatedAt;
    const verb = goingInactive ? "Deactivate" : "Reactivate";
    const target = member.name || member.email || "this user";
    if (
      !(await notify.confirm({
        title: `${verb} staff member`,
        message: goingInactive
          ? `Deactivate ${target}? They will lose access until you reactivate them. This is reversible.`
          : `Reactivate ${target}? They will regain access immediately.`,
        confirmText: verb,
        cancelText: "Cancel",
        destructive: goingInactive,
      }))
    )
      return;
    try {
      await fetchApi(`/api/staff/${member.id}`, {
        method: "PATCH",
        body: JSON.stringify({ active: !goingInactive }),
      });
      notify.success(
        `${target} ${goingInactive ? "deactivated" : "reactivated"}.`,
      );
      loadStaff();
    } catch (err) {
      notify.error(err.message || `Failed to ${verb.toLowerCase()} user.`);
    }
  };

  const resetPassword = (member) => {
    setResettingPassword(member);
    setResetPasswordValue("");
  };

  const closeResetPassword = () => {
    setResettingPassword(null);
    setResetPasswordValue("");
    setShowResetPassword(false);
  };

  const sendResetLink = async () => {
    if (!resettingPassword) return;
    const target =
      resettingPassword.name || resettingPassword.email || "this user";
    try {
      await fetchApi(`/api/staff/${resettingPassword.id}/reset-password`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      notify.success(`Password reset link sent to ${target}.`);
      closeResetPassword();
    } catch (err) {
      notify.error(err.message || "Failed to send password reset.");
    }
  };

  const saveManualPassword = async () => {
    if (!resettingPassword) return;
    const target =
      resettingPassword.name || resettingPassword.email || "this user";
    const password = (resetPasswordValue || "").trim();
    if (password.length < 6) {
      notify.error("Manual password must be at least 6 characters.");
      return;
    }
    try {
      await fetchApi(`/api/staff/${resettingPassword.id}`, {
        method: "PUT",
        body: JSON.stringify({ password }),
      });
      notify.success(`Password updated for ${target}.`);
      closeResetPassword();
    } catch (err) {
      if (!err.status)
        notify.error(err.message || "Failed to update password.");
    }
  };

  const resendInvite = async (member) => {
    const target = member.name || member.email || "this user";
    if (
      !(await notify.confirm({
        title: "Resend invite",
        message: `Re-send the welcome invite email to ${member.email}? The link is valid for 24 hours.`,
        confirmText: "Resend invite",
        cancelText: "Cancel",
      }))
    )
      return;
    try {
      await fetchApi(`/api/staff/${member.id}/resend-invite`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      notify.success(`Invite resent to ${target}.`);
    } catch (err) {
      notify.error(err.message || "Failed to resend invite.");
    }
  };

  const deleteUser = async (id, name) => {
    // #340: this used to be a string-form notify.confirm, which renders as a
    // generic modal with a neutral "Confirm" button. The Staff Delete control
    // is genuinely destructive (hard delete on the User row + cascading
    // ownership reassignments), so we use the structured form so the modal:
    //   1. has a clear destructive title
    //   2. shows a red "Delete" button (notify.confirm honours `destructive`)
    //   3. echoes the staff member's name back to the operator so they can
    //      sanity-check who they're about to remove before clicking
    const target = name || "this user";
    if (
      !(await notify.confirm({
        title: "Delete staff member",
        message: `Permanently delete ${target}? This cannot be undone.`,
        confirmText: "Delete",
        cancelText: "Keep",
        destructive: true,
      }))
    )
      return;
    try {
      await fetchApi(`/api/staff/${id}`, { method: "DELETE" });
      loadStaff();
    } catch (err) {
      notify.error(err.message || "Failed to delete user.");
    }
  };

  const adminCount = staff.filter((s) => s.role === "ADMIN").length;

  // When the RBAC role changes and the admin hasn't manually picked a
  // wellness role, auto-derive it from the role key (Doctor → doctor). The
  // dropdown below still lets the admin override.
  const deriveDefaultWellnessRole = (rbacRoleId) => {
    const rbacRole = availableRoles.find(
      (r) => String(r.id) === String(rbacRoleId),
    );
    return deriveWellnessRole(rbacRole, wellnessRoleTypes) || "";
  };
  const handleCreateRoleChange = (v) => {
    setCreating((prev) => ({
      ...prev,
      rbacRoleId: v,
      wellnessRole: prev.wellnessRoleTouched
        ? prev.wellnessRole
        : deriveDefaultWellnessRole(v),
    }));
  };
  const handleEditRoleChange = (v) => {
    setEditing((prev) => ({
      ...prev,
      rbacRoleId: v,
      wellnessRole: prev.wellnessRoleTouched
        ? prev.wellnessRole
        : deriveDefaultWellnessRole(v),
    }));
  };
  const managerCount = staff.filter((s) => s.role === "MANAGER").length;
  const userCount = staff.filter((s) => s.role === "USER").length;
  const genericStatCardStyle = isGeneric
    ? {
        height: "38px",
        minHeight: "38px",
        minWidth: 0,
        padding: "0 0.85rem",
        borderRadius: "999px",
        flex: "0 0 auto",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: "0.38rem",
        boxSizing: "border-box",
        boxShadow: "none",
        whiteSpace: "nowrap",
      }
    : {};

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredStaff = staff.filter((s) => {
    if (filter) {
      const matchesRole =
        s.role === filter ||
        s.primaryRole?.key === filter ||
        String(s.primaryRole?.id || "") === String(filter);
      if (!matchesRole) return false;
    }
    if (statusFilter === "active" && s.deactivatedAt) return false;
    if (statusFilter === "inactive" && !s.deactivatedAt) return false;
    if (wellnessRoleFilter && s.wellnessRole !== wellnessRoleFilter)
      return false;
    if (normalizedQuery) {
      const name = (s.name || "").toLowerCase();
      const email = (s.email || "").toLowerCase();
      if (!name.includes(normalizedQuery) && !email.includes(normalizedQuery))
        return false;
    }
    return true;
  });
  useEffect(
    () => setVisibleStaffCount(STAFF_PAGE_SIZE),
    [filteredStaff.length],
  );
  const visibleStaff = filteredStaff.slice(0, visibleStaffCount);
  const activeGenericMember = !isTravel
    ? visibleStaff.find((member) => member.id === openGenericActions)
    : null;
  const highlightedStaffIndex = highlightedStaffId
    ? filteredStaff.findIndex(
        (member) => String(member.id) === highlightedStaffId,
      )
    : -1;
  useEffect(() => {
    if (!highlightedStaffId || loading || highlightedStaffIndex < 0) return;

    if (highlightedStaffIndex >= visibleStaffCount) {
      setVisibleStaffCount(
        Math.min(highlightedStaffIndex + 1, filteredStaff.length),
      );
      return;
    }

    highlightedRowRef.current?.scrollIntoView?.({
      behavior: "smooth",
      block: "center",
    });
    const timer = window.setTimeout(() => {
      const next = new URLSearchParams(searchParams);
      next.delete("highlight");
      setSearchParams(next, { replace: true });
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [
    filteredStaff.length,
    highlightedStaffId,
    highlightedStaffIndex,
    loading,
    searchParams,
    setSearchParams,
    visibleStaffCount,
  ]);
  const handleStaffTableScroll = (event) => {
    const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
    if (scrollHeight - scrollTop - clientHeight < 80) {
      setVisibleStaffCount((count) =>
        Math.min(count + STAFF_PAGE_SIZE, filteredStaff.length),
      );
    }
  };
  // Counts ONLY the filters that live inside the dropdown panel — drives the
  // numeric badge on the Filter button. Search lives outside the dropdown and
  // Generic CRM role filtering lives in this panel; non-generic role controls
  // remain in the stats bar above.
  const activeFilterCount =
    (filter ? 1 : 0) +
    (statusFilter !== "all" ? 1 : 0) +
    (wellnessRoleFilter ? 1 : 0);
  const hasActiveFilters =
    Boolean(filter) || activeFilterCount > 0 || Boolean(normalizedQuery);
  const clearFilters = () => {
    setSearchQuery("");
    setFilter(null);
    setStatusFilter("all");
    setWellnessRoleFilter("");
  };

  const renderStaffControls = () =>
    staff.length > 0 && (
      <div
        className={
          isTravel
            ? "travel-staff-controls"
            : isGeneric
              ? "staff-team-controls staff-team-controls--generic"
              : "staff-team-controls"
        }
        style={{
          display: "flex",
          alignItems: "center",
          gap: "0.75rem",
          flexWrap: "wrap",
          marginLeft: isGeneric ? "auto" : undefined,
        }}
      >
        {/* Inline search â€” name + email, case-insensitive substring match. */}
        <div
          className={
            isTravel
              ? "travel-staff-search"
              : isGeneric
                ? "staff-team-search staff-team-search--generic"
                : "staff-team-search"
          }
          style={{ position: "relative", width: 260 }}
        >
          <Search
            size={14}
            style={{
              position: "absolute",
              left: 10,
              top: "50%",
              transform: "translateY(-50%)",
              color: "var(--text-secondary)",
              pointerEvents: "none",
            }}
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by name or email…"
            aria-label="Search staff by name or email"
            data-testid="staff-search-input"
            className="input-field staff-search-input"
            style={{
              width: "100%",
              padding: "0.45rem 0.6rem 0.45rem 2rem",
              fontSize: "0.85rem",
            }}
          />
        </div>
        <span style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>
          Showing {filteredStaff.length} of {staff.length}
        </span>
        {/* Filter button + popover. Click toggles; click-outside closes.
                      Badge surfaces the count of active in-panel filters so the
                      user can see at a glance that the dropdown is narrowing the
                      table beyond the inline search. */}
        <div
          ref={filterPanelRef}
          className={
            isTravel ? "travel-staff-filter-anchor" : "staff-team-filter-anchor"
          }
          style={{ position: "relative" }}
        >
          <button
            type="button"
            onClick={() => setFilterOpen((v) => !v)}
            aria-haspopup="true"
            aria-expanded={filterOpen}
            data-testid="staff-filter-button"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "0.4rem",
              padding: "0.45rem 0.85rem",
              borderRadius: "6px",
              background:
                filterOpen || activeFilterCount > 0
                  ? "rgba(38,88,85,0.12)"
                  : "var(--subtle-bg-3)",
              color:
                activeFilterCount > 0
                  ? "var(--primary-color, var(--accent-color))"
                  : "var(--text-primary)",
              border: `1px solid ${
                activeFilterCount > 0
                  ? "var(--primary-color, var(--accent-color))"
                  : "var(--border-color)"
              }`,
              cursor: "pointer",
              fontSize: "0.85rem",
              fontWeight: 500,
            }}
          >
            <FilterIcon size={14} /> Filter
            {activeFilterCount > 0 && (
              <span
                data-testid="staff-filter-badge"
                style={{
                  background: "var(--primary-color, var(--accent-color))",
                  color: "#fff",
                  borderRadius: "999px",
                  padding: "0 0.4rem",
                  fontSize: "0.7rem",
                  fontWeight: 700,
                  lineHeight: "1.25rem",
                  minWidth: "1.25rem",
                  textAlign: "center",
                }}
              >
                {activeFilterCount}
              </span>
            )}
          </button>
          {filterOpen && (
            <div
              data-testid="staff-filter-panel"
              className={
                isTravel
                  ? "travel-staff-filter-panel"
                  : "staff-team-filter-panel"
              }
              style={{
                position: "absolute",
                top: "calc(100% + 0.4rem)",
                right: 0,
                width: 300,
                zIndex: 50,
                // Solid page background + subtle blur so the panel doesn't
                // bleed table content through. --bg-color is the only
                // fully-opaque token in the theme; --subtle-bg-* are all
                // semi-transparent and were causing the readability bug.
                background: "var(--bg-color)",
                backdropFilter: "blur(8px)",
                WebkitBackdropFilter: "blur(8px)",
                border: "1px solid var(--border-color)",
                borderRadius: "8px",
                boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
                padding: "1rem",
                display: "flex",
                flexDirection: "column",
                gap: "0.85rem",
              }}
            >
              {!isWellness && !isTravel && (
                <label
                  style={{
                    fontSize: "0.75rem",
                    color: "var(--text-secondary)",
                    fontWeight: 600,
                  }}
                >
                  Role
                  <select
                    value={filter || ""}
                    onChange={(e) => setFilter(e.target.value || null)}
                    aria-label="Filter by role"
                    data-testid="staff-role-filter"
                    className="input-field"
                    style={{
                      width: "100%",
                      padding: "0.4rem 0.6rem",
                      fontSize: "0.85rem",
                      marginTop: "0.3rem",
                    }}
                  >
                    <option value="">All roles</option>
                    {availableRoles.map((role) => (
                      <option key={role.id} value={role.key || role.id}>
                        {role.name || role.key}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label
                style={{
                  fontSize: "0.75rem",
                  color: "var(--text-secondary)",
                  fontWeight: 600,
                }}
              >
                Status
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  aria-label="Filter by status"
                  data-testid="staff-status-filter"
                  className="input-field"
                  style={{
                    width: "100%",
                    padding: "0.4rem 0.6rem",
                    fontSize: "0.85rem",
                    marginTop: "0.3rem",
                  }}
                >
                  <option value="all">All statuses</option>
                  <option value="active">Active only</option>
                  <option value="inactive">Inactive only</option>
                </select>
              </label>
              {isWellness && wellnessRoleTypes.length > 0 && (
                <label
                  style={{
                    fontSize: "0.75rem",
                    color: "var(--text-secondary)",
                    fontWeight: 600,
                  }}
                >
                  Wellness role
                  <select
                    value={wellnessRoleFilter}
                    onChange={(e) => setWellnessRoleFilter(e.target.value)}
                    aria-label="Filter by wellness role"
                    data-testid="staff-wellness-role-filter"
                    className="input-field"
                    style={{
                      width: "100%",
                      padding: "0.4rem 0.6rem",
                      fontSize: "0.85rem",
                      marginTop: "0.3rem",
                    }}
                  >
                    <option value="">All wellness roles</option>
                    {wellnessRoleTypes.map((r) => (
                      <option key={r.id} value={r.key}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: "0.5rem",
                  borderTop: "1px solid var(--border-color)",
                  paddingTop: "0.75rem",
                }}
              >
                <button
                  type="button"
                  onClick={clearFilters}
                  disabled={!hasActiveFilters}
                  data-testid="staff-clear-filters"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.3rem",
                    padding: "0.35rem 0.7rem",
                    borderRadius: "6px",
                    background: "transparent",
                    color: "var(--text-secondary)",
                    border: "1px solid var(--border-color)",
                    cursor: hasActiveFilters ? "pointer" : "not-allowed",
                    opacity: hasActiveFilters ? 1 : 0.5,
                    fontSize: "0.8rem",
                  }}
                >
                  <X size={12} /> Clear all
                </button>
                <button
                  type="button"
                  onClick={() => setFilterOpen(false)}
                  style={{
                    padding: "0.35rem 0.8rem",
                    borderRadius: "6px",
                    background: "var(--primary-color, var(--accent-color))",
                    color: "#fff",
                    border:
                      "1px solid var(--primary-color, var(--accent-color))",
                    cursor: "pointer",
                    fontSize: "0.8rem",
                    fontWeight: 600,
                  }}
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );

  return (
    <div
      className={
        isTravel
          ? "travel-admin-page travel-staff-page"
          : isWellness
            ? "wellness-staff-page staff-directory-page"
            : "staff-directory-page staff-directory-page--generic"
      }
      style={{
        padding: isGeneric ? 0 : "2rem",
        height: "100%",
        boxSizing: "border-box",
        minWidth: isTravel ? 0 : undefined,
        overflowY: isTravel || isWellness ? "auto" : "visible",
        overflowX: isTravel ? "hidden" : undefined,
        animation: "fadeIn 0.5s ease-out",
      }}
    >
      <DashboardBackLink />
      <header
        style={{
          marginBottom: isGeneric ? "1rem" : "2rem",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-end",
          gap: "1rem",
          flexWrap: "wrap",
        }}
      >
        <div>
          <h1
            style={{
              fontSize: "2rem",
              fontWeight: "bold",
              display: "flex",
              alignItems: "center",
              gap: "0.75rem",
            }}
          >
            <UsersRound size={26} color="var(--accent-color)" /> Staff Directory
            {isGeneric && (
              <PageHeaderInfo popover description="Manage team members, roles, and access levels." />
            )}
          </h1>
          {!isGeneric && (
            <p style={{ color: "var(--text-secondary)", marginTop: "0.25rem" }}>
              Manage team members, roles, and access levels.
            </p>
          )}
        </div>
        {isGeneric && canManageStaff && (
          <div
            className="staff-directory-availability-toggle"
            style={{ marginLeft: "auto", marginRight: "0.25rem" }}
          >
            <button
              onClick={() => setShowAvailability(!showAvailability)}
              style={{
                padding: "0.4rem 1rem",
                borderRadius: "999px",
                background: showAvailability
                  ? "rgba(34,197,94,0.2)"
                  : "rgba(34,197,94,0.1)",
                color: "#22c55e",
                fontSize: "0.8rem",
                fontWeight: "600",
                border: "1px solid rgba(34,197,94,0.3)",
                cursor: "pointer",
                transition: "all 0.2s",
              }}
            >
              {showAvailability ? "✓ Availability" : "Availability"}
            </button>
          </div>
        )}
        {/* Admin-only Add Staff CTA. Uses the wellness teal token first and
            falls back to the generic accent color — matches the standing
            rule for primary CTAs (CLAUDE.md). Non-admins never see it. */}
        {canCreateStaff && (
          <button
            type="button"
            onClick={openCreate}
            data-testid="staff-add-button"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "0.45rem",
              padding: "0.55rem 1rem",
              borderRadius: "8px",
              background: "var(--primary-color, var(--accent-color))",
              color: "var(--accent-text, #fff)",
              border: "1px solid var(--primary-color, var(--accent-color))",
              fontSize: "0.875rem",
              fontWeight: 600,
              cursor: "pointer",
              boxShadow: "0 2px 8px rgba(38,88,85,0.25)",
              transition: "filter 0.15s",
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.filter = "brightness(1.1)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.filter = "none";
            }}
            title="Add a new staff member to this organization"
          >
            <UserPlus size={16} /> Add Staff
          </button>
        )}
      </header>

      {/* Stats bar */}
      {staff.length > 0 && (
        <div
          className={
            isGeneric
              ? "tasks-summary-cards staff-directory-stats"
              : isTravel
                ? "travel-staff-stats"
                : "staff-directory-stats"
          }
          style={{
            display: "flex",
            gridTemplateColumns: isGeneric ? undefined : undefined,
            gap: "0.75rem",
            marginBottom: isGeneric ? "0.75rem" : "1.75rem",
            flexWrap: "wrap",
            alignItems: "center",
          }}
        >
          <button
            className={
              isGeneric
                ? "tasks-summary-card tasks-summary-card--all"
                : undefined
            }
            onClick={() => setFilter(filter === "ADMIN" ? null : "ADMIN")}
            aria-pressed={filter === "ADMIN"}
            style={{
              padding: "0.4rem 1rem",
              borderRadius: "999px",
              background: isGeneric
                ? "linear-gradient(135deg, rgba(99,102,241,0.07), var(--surface-color, #fff))"
                : filter === "ADMIN"
                  ? "rgba(168,85,247,0.2)"
                  : "rgba(168,85,247,0.1)",
              color: "#a855f7",
              fontSize: "0.8rem",
              fontWeight: "600",
              border: isGeneric
                ? "1px solid rgba(99,102,241,0.35)"
                : "1px solid rgba(168,85,247,0.3)",
              display: "flex",
              alignItems: "center",
              gap: "0.3rem",
              cursor: "pointer",
              transition: "all 0.2s",
              ...genericStatCardStyle,
              ...(isGeneric && filter === "ADMIN"
                ? {
                    boxShadow:
                      "0 0 0 3px rgba(99,102,241,0.18), 0 8px 22px rgba(15,23,42,0.1)",
                  }
                : {}),
            }}
          >
            {isGeneric ? (
              <>
                <span className="tasks-summary-card__label">ADMINS</span>
                <strong style={{ fontSize: "1.65rem", lineHeight: 1 }}>
                  {adminCount}
                </strong>
              </>
            ) : (
              <>
                <Shield size={12} /> {adminCount} Admins
              </>
            )}
          </button>
          <button
            className={
              isGeneric
                ? "tasks-summary-card tasks-summary-card--progress"
                : undefined
            }
            onClick={() => setFilter(filter === "MANAGER" ? null : "MANAGER")}
            aria-pressed={filter === "MANAGER"}
            style={{
              padding: "0.4rem 1rem",
              borderRadius: "999px",
              background: isGeneric
                ? "linear-gradient(135deg, rgba(14,165,233,0.07), var(--surface-color, #fff))"
                : filter === "MANAGER"
                  ? "rgba(59,130,246,0.2)"
                  : "rgba(59,130,246,0.1)",
              color: "#3b82f6",
              fontSize: "0.8rem",
              fontWeight: "600",
              border: isGeneric
                ? "1px solid rgba(14,165,233,0.35)"
                : "1px solid rgba(59,130,246,0.3)",
              cursor: "pointer",
              transition: "all 0.2s",
              display: "flex",
              ...genericStatCardStyle,
              ...(isGeneric && filter === "MANAGER"
                ? {
                    boxShadow:
                      "0 0 0 3px rgba(14,165,233,0.18), 0 8px 22px rgba(15,23,42,0.1)",
                  }
                : {}),
            }}
          >
            {isGeneric ? (
              <>
                <span className="tasks-summary-card__label">MANAGERS</span>
                <strong style={{ fontSize: "1.65rem", lineHeight: 1 }}>
                  {managerCount}
                </strong>
              </>
            ) : (
              <>{managerCount} Managers</>
            )}
          </button>
          <button
            className={
              isGeneric
                ? "tasks-summary-card tasks-summary-card--completed"
                : undefined
            }
            onClick={() => setFilter(filter === "USER" ? null : "USER")}
            aria-pressed={filter === "USER"}
            style={{
              padding: "0.4rem 1rem",
              borderRadius: "999px",
              background: isGeneric
                ? "linear-gradient(135deg, rgba(16,185,129,0.07), var(--surface-color, #fff))"
                : filter === "USER"
                  ? "var(--subtle-bg-3)"
                  : "var(--subtle-bg-4)",
              color:
                filter === "USER"
                  ? "var(--text-primary)"
                  : "var(--text-secondary)",
              fontSize: "0.8rem",
              fontWeight: "600",
              border: isGeneric
                ? "1px solid rgba(16,185,129,0.35)"
                : "1px solid var(--border-color)",
              cursor: "pointer",
              transition: "all 0.2s",
              display: "flex",
              ...genericStatCardStyle,
              ...(isGeneric && filter === "USER"
                ? {
                    boxShadow:
                      "0 0 0 3px rgba(16,185,129,0.18), 0 8px 22px rgba(15,23,42,0.1)",
                  }
                : {}),
            }}
          >
            {isGeneric ? (
              <>
                <span className="tasks-summary-card__label">USERS</span>
                <strong style={{ fontSize: "1.65rem", lineHeight: 1 }}>
                  {userCount}
                </strong>
              </>
            ) : (
              <>{userCount} Users</>
            )}
          </button>
          <button
            className={isGeneric ? "tasks-summary-card" : undefined}
            onClick={() => setFilter(null)}
            aria-pressed={!filter}
            style={{
              padding: "0.4rem 1rem",
              borderRadius: "999px",
              background: isGeneric
                ? "var(--surface-color, #fff)"
                : !filter
                  ? "var(--subtle-bg-3)"
                  : "var(--subtle-bg-4)",
              color: !filter ? "var(--text-primary)" : "var(--text-secondary)",
              fontSize: "0.8rem",
              fontWeight: "600",
              border: "1px solid var(--border-color)",
              cursor: "pointer",
              transition: "all 0.2s",
              display: "flex",
              ...genericStatCardStyle,
              ...(isGeneric && !filter
                ? {
                    boxShadow:
                      "0 0 0 3px color-mix(in srgb, var(--text-secondary) 14%, transparent), 0 8px 22px rgba(15,23,42,0.1)",
                  }
                : {}),
            }}
          >
            {isGeneric ? (
              <>
                <span className="tasks-summary-card__label">TOTAL STAFF</span>
                <strong style={{ fontSize: "1.65rem", lineHeight: 1 }}>
                  {staff.length}
                </strong>
              </>
            ) : (
              <>{staff.length} total</>
            )}
          </button>
          {isGeneric && renderStaffControls()}
          {/* Wellness availability follows the leave read grant. */}
          {(isWellness ? canViewAvailability : canManageStaff) && !isGeneric && (
            <div
              className={
                isTravel
                  ? "travel-staff-availability-toggle"
                  : "staff-directory-availability-toggle"
              }
              style={{ marginLeft: "auto" }}
            >
              <button
                onClick={() => setShowAvailability(!showAvailability)}
                style={{
                  padding: "0.4rem 1rem",
                  borderRadius: "999px",
                  background: showAvailability
                    ? "rgba(34,197,94,0.2)"
                    : "rgba(34,197,94,0.1)",
                  color: "#22c55e",
                  fontSize: "0.8rem",
                  fontWeight: "600",
                  border: "1px solid rgba(34,197,94,0.3)",
                  cursor: "pointer",
                  transition: "all 0.2s",
                }}
              >
                {showAvailability ? "✓ Availability" : "Availability"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Availability panel follows the tenant's permission grant. */}
      {showAvailability &&
        (isWellness ? canViewAvailability : canManageStaff) && (
          <div
            className="staff-availability-modal-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="Staff Availability"
            onClick={(event) => {
              if (event.target === event.currentTarget)
                setShowAvailability(false);
            }}
            style={{
              position: isGeneric ? "fixed" : "static",
              inset: isGeneric ? 0 : undefined,
              zIndex: 1100,
              display: isGeneric ? "flex" : "block",
              alignItems: isGeneric ? "center" : undefined,
              justifyContent: isGeneric ? "center" : undefined,
              padding: isGeneric ? "1rem" : 0,
              marginBottom: isGeneric ? 0 : "2rem",
              background: isGeneric
                ? "var(--overlay-bg, rgba(0, 0, 0, 0.6))"
                : "transparent",
              backdropFilter: isGeneric ? "blur(3px)" : undefined,
            }}
          >
            <div
              className={`card staff-availability-panel${isGeneric ? " staff-availability-panel--generic" : ""}`}
              style={{
                width: isGeneric ? "min(1100px, 100%)" : undefined,
                maxHeight: isGeneric ? "85vh" : undefined,
                overflowY: isGeneric ? "auto" : undefined,
                boxSizing: "border-box",
                padding: "1.5rem",
                margin: isGeneric ? 0 : undefined,
                marginBottom: isGeneric ? 0 : "2rem",
                position: isGeneric ? "relative" : undefined,
                background: isGeneric
                  ? "var(--modal-bg, var(--surface-color))"
                  : "var(--subtle-bg-1)",
                color: isGeneric ? "var(--text-primary)" : undefined,
                border: isGeneric ? "1px solid var(--border-color)" : undefined,
                boxShadow: isGeneric
                  ? "0 20px 60px rgba(0, 0, 0, 0.28)"
                  : undefined,
              }}
            >
              <div
                className="staff-availability-header"
                style={{
                  display: "flex",
                  flexDirection: isGeneric ? "column" : undefined,
                  justifyContent: "space-between",
                  alignItems: isGeneric ? "stretch" : "center",
                  gap: isGeneric ? "0.75rem" : undefined,
                  marginBottom: "1rem",
                }}
              >
                <h3 style={{ fontSize: "1rem", fontWeight: "600" }}>
                  Staff Availability
                </h3>
                {isGeneric && (
                  <button
                    type="button"
                    aria-label="Close staff availability"
                    onClick={() => setShowAvailability(false)}
                    style={{
                      position: "absolute",
                      top: "1rem",
                      right: "1rem",
                      padding: "0.2rem 0.55rem",
                      borderRadius: "6px",
                      border: "1px solid var(--border-color)",
                      background: "var(--subtle-bg-2)",
                      cursor: "pointer",
                      fontSize: "1.1rem",
                      lineHeight: 1.2,
                    }}
                  >
                    ×
                  </button>
                )}
                {!isGeneric && (
                  <div
                    className="staff-availability-date-controls"
                    style={{
                      display: "flex",
                      justifyContent: "flex-end",
                      gap: "0.5rem",
                      alignItems: "center",
                      flexWrap: isGeneric ? "wrap" : undefined,
                    }}
                  >
                    <button
                      className="staff-availability-prev"
                      onClick={() =>
                        setAvailDate(new Date(availDate.getTime() - 86400000))
                      }
                      style={{
                        padding: "0.3rem 0.6rem",
                        borderRadius: "4px",
                        border: "1px solid var(--border-color)",
                        background: "var(--subtle-bg-2)",
                        cursor: "pointer",
                        fontSize: "0.8rem",
                      }}
                    >
                      ← Prev
                    </button>
                    <span
                      className="staff-availability-date"
                      style={{
                        fontSize: "0.85rem",
                        fontWeight: "500",
                        minWidth: "120px",
                        textAlign: "center",
                      }}
                    >
                      {availDate.toLocaleDateString("en-US", {
                        weekday: "short",
                        month: "short",
                        day: "numeric",
                      })}
                    </span>
                    <button
                      className="staff-availability-next"
                      onClick={() =>
                        setAvailDate(new Date(availDate.getTime() + 86400000))
                      }
                      style={{
                        padding: "0.3rem 0.6rem",
                        borderRadius: "4px",
                        border: "1px solid var(--border-color)",
                        background: "var(--subtle-bg-2)",
                        cursor: "pointer",
                        fontSize: "0.8rem",
                      }}
                    >
                      Next →
                    </button>
                    <button
                      className="staff-availability-today"
                      onClick={() => setAvailDate(new Date())}
                      style={{
                        padding: "0.3rem 0.6rem",
                        borderRadius: "4px",
                        border: "1px solid var(--border-color)",
                        background: "var(--subtle-bg-2)",
                        cursor: "pointer",
                        fontSize: "0.75rem",
                      }}
                    >
                      Today
                    </button>
                  </div>
                )}
              </div>

              {/* Summary bar */}
              {!availLoading && availability.length > 0 && (
                <div
                  className="staff-availability-summary"
                  style={{
                    display: "flex",
                    gap: "2rem",
                    marginBottom: "1.25rem",
                    padding: "0.75rem 0",
                    borderBottom: "1px solid var(--border-color)",
                  }}
                >
                  <div style={{ fontSize: "0.85rem" }}>
                    <span style={{ color: "var(--text-secondary)" }}>
                      Available:{" "}
                    </span>
                    <span style={{ fontWeight: "600", color: "#22c55e" }}>
                      {availability.filter((a) => a.available).length}
                    </span>
                  </div>
                  <div style={{ fontSize: "0.85rem" }}>
                    <span style={{ color: "var(--text-secondary)" }}>
                      On Leave:{" "}
                    </span>
                    <span style={{ fontWeight: "600", color: "#ef4444" }}>
                      {availability.filter((a) => !a.available).length}
                    </span>
                  </div>
                  {isGeneric && (
                    <div style={{ fontSize: "0.85rem" }}>
                      <span style={{ color: "var(--text-secondary)" }}>
                        Total Staff:{" "}
                      </span>
                      <span
                        style={{
                          fontWeight: "600",
                          color: "var(--text-primary)",
                        }}
                      >
                        {availability.length}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Staff availability list */}
              {availLoading ? (
                <p
                  style={{
                    color: "var(--text-secondary)",
                    textAlign: "center",
                    padding: "1rem",
                  }}
                >
                  Loading availability...
                </p>
              ) : availability.length === 0 ? (
                <p
                  style={{
                    color: "var(--text-secondary)",
                    textAlign: "center",
                    padding: "1rem",
                  }}
                >
                  No staff data available.
                </p>
              ) : (
                <div
                  className="staff-availability-cards"
                  style={{
                    display: "grid",
                    gridTemplateColumns:
                      "repeat(auto-fill, minmax(250px, 1fr))",
                    gap: "1rem",
                  }}
                >
                  {availability.map((member) => (
                    <div
                      key={member.id}
                      className={
                        isGeneric
                          ? "staff-availability-card--generic"
                          : undefined
                      }
                      style={{
                        padding: "0.75rem",
                        borderRadius: "6px",
                        background: member.available
                          ? "rgba(34,197,94,0.08)"
                          : "rgba(239,68,68,0.08)",
                        border: `1px solid ${member.available ? "rgba(34,197,94,0.2)" : "rgba(239,68,68,0.2)"}`,
                        transition: isGeneric ? "none" : "all 0.2s",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "start",
                        }}
                      >
                        <div>
                          <div
                            style={{
                              fontWeight: "500",
                              fontSize: "0.85rem",
                              marginBottom: "0.25rem",
                            }}
                          >
                            {member.name || "—"}
                          </div>
                          <div
                            style={{
                              fontSize: "0.75rem",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {displayRole(member)}
                          </div>
                        </div>
                        <div
                          style={{
                            padding: "0.2rem 0.5rem",
                            borderRadius: "4px",
                            fontSize: "0.7rem",
                            fontWeight: "600",
                            background: member.available
                              ? "rgba(34,197,94,0.2)"
                              : "rgba(239,68,68,0.2)",
                            color: member.available ? "#22c55e" : "#ef4444",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {member.available ? "● Available" : "✕ On Leave"}
                        </div>
                      </div>
                      {!member.available && member.leave && (
                        <div
                          style={{
                            marginTop: "0.5rem",
                            fontSize: "0.7rem",
                            color: "var(--text-secondary)",
                          }}
                        >
                          <div>{member.leave.leaveType}</div>
                          <div>
                            {new Date(
                              member.leave.startDate,
                            ).toLocaleDateString("en-US", {
                              month: "short",
                              day: "numeric",
                            })}
                            {" – "}
                            {new Date(member.leave.endDate).toLocaleDateString(
                              "en-US",
                              { month: "short", day: "numeric" },
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

      {/* Staff Table */}
      <div
        className={isTravel ? "card travel-staff-card" : "card staff-team-card"}
        style={{
          padding: isGeneric
            ? "0.5rem 0.75rem 0.75rem"
            : "clamp(0.75rem, 2vw, 2rem)",
          minWidth: isTravel ? 0 : undefined,
          // The generic Filter panel is anchored inside this card. When a
          // role filter leaves only a few rows, the card becomes shorter than
          // the panel; allow the panel to extend beyond the card instead of
          // inheriting the global .card { overflow: hidden } clipping.
          overflow: isTravel ? "hidden" : isGeneric ? "visible" : undefined,
        }}
      >
        {!isGeneric && (
          <div
            className={isTravel ? "travel-staff-toolbar" : "staff-team-toolbar"}
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "1rem",
              marginBottom: "1.25rem",
              flexWrap: "wrap",
            }}
          >
            {!isGeneric && (
              <h3
                style={{
                  fontSize: "1.15rem",
                  fontWeight: "600",
                  margin: 0,
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                }}
              >
                <UsersRound size={20} color="var(--accent-color)" /> Team
                Members
              </h3>
            )}
            {renderStaffControls()}
          </div>
        )}

        {loading ? (
          <p
            style={{
              color: "var(--text-secondary)",
              textAlign: "center",
              padding: "2rem",
            }}
          >
            Loading...
          </p>
        ) : staff.length === 0 ? (
          <p
            style={{
              color: "var(--text-secondary)",
              textAlign: "center",
              padding: "2rem",
            }}
          >
            No staff members found.
          </p>
        ) : filteredStaff.length === 0 ? (
          <p
            style={{
              color: "var(--text-secondary)",
              textAlign: "center",
              padding: "2rem",
            }}
          >
            No staff members match the current search or filters.
          </p>
        ) : (
          <div
            className={
              isTravel
                ? "travel-staff-table-scroll"
                : isWellness
                  ? "staff-team-table-scroll"
                  : "staff-team-table-scroll staff-team-table-scroll--generic"
            }
            role="region"
            aria-label="Team members table"
            tabIndex={0}
            onScroll={handleStaffTableScroll}
            style={
              isTravel || isWellness
                ? {
                    width: "100%",
                    minWidth: 0,
                    maxHeight:
                      filteredStaff.length > STAFF_PAGE_SIZE
                        ? "min(60dvh, 560px)"
                        : "none",
                    // The row window advances when this container scrolls, so it
                    // must have a bounded height whenever more rows are available.
                    overflowY: isTravel || isWellness ? "auto" : "visible",
                    overflowX: "hidden",
                  }
                : {
                    width: "100%",
                    minWidth: 0,
                    maxHeight:
                      filteredStaff.length > STAFF_PAGE_SIZE
                        ? GENERIC_STAFF_TABLE_MAX_HEIGHT
                        : "none",
                    overflowX: "auto",
                    overflowY:
                      filteredStaff.length > STAFF_PAGE_SIZE ? "auto" : "clip",
                    overscrollBehavior: "contain",
                  }
            }
          >
            {!isTravel && !isWellness && (
              <style>{genericStaffTableStyles}</style>
            )}
            <table
              className={
                isWellness
                  ? "staff-wellness-table"
                  : !isTravel
                    ? "staff-generic-resizable-table"
                    : undefined
              }
              style={{
                width: "100%",
                minWidth: !isTravel && !isWellness ? 1000 : undefined,
                tableLayout:
                  isWellness || (!isTravel && !isWellness)
                    ? "fixed"
                    : undefined,
                borderCollapse: "collapse",
                fontSize: "0.875rem",
              }}
            >
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border-color)" }}>
                  {(!isTravel && !isWellness
                    ? [
                        "User",
                        "Email",
                        "Reporting manager",
                        "Role",
                        "Territories",
                        "Teams",
                        "Joined",
                        "Actions",
                      ]
                    : isWellness
                      ? [
                          "Name",
                          "Email",
                          "Phone",
                          "Role",
                          "Salary",
                          "Joined",
                          "Actions",
                        ]
                      : ["Name", "Email", "Role", "Joined", "Actions"]
                  ).map((h, index) => (
                    <th
                      key={h}
                      style={{
                        padding: "0.75rem 0.5rem",
                        textAlign: "left",
                        color: "var(--text-secondary)",
                        fontSize: "0.75rem",
                        fontWeight: "600",
                        textTransform: "uppercase",
                        letterSpacing: "0.05em",
                        position: "sticky",
                        top: 0,
                        zIndex: 2,
                        background: "var(--bg-color)",
                        width: isWellness
                          ? WELLNESS_STAFF_COLUMN_WIDTHS[index]
                          : !isTravel
                            ? staffColumnWidths[index]
                            : undefined,
                        minWidth: !isTravel && !isWellness ? 60 : undefined,
                      }}
                    >
                      {h}
                      {!isTravel && !isWellness && (
                        <span
                          role="separator"
                          aria-orientation="vertical"
                          aria-label={`Resize ${h} column`}
                          title={`Drag to resize ${h}`}
                          onMouseDown={(event) =>
                            resizeStaffColumn(index, event)
                          }
                          style={{
                            position: "absolute",
                            top: 0,
                            right: 0,
                            width: 8,
                            height: "100%",
                            cursor: "col-resize",
                            touchAction: "none",
                            borderRight: "2px solid var(--border-color)",
                          }}
                        />
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visibleStaff.map((member) => (
                  <tr
                    key={member.id}
                    ref={
                      String(member.id) === highlightedStaffId
                        ? highlightedRowRef
                        : undefined
                    }
                    onClick={
                      String(member.id) === highlightedStaffId
                        ? clearHighlightedStaff
                        : undefined
                    }
                    style={{
                      borderBottom: "1px solid var(--border-color)",
                      transition: "0.15s",
                      background:
                        String(member.id) === highlightedStaffId
                          ? "color-mix(in srgb, var(--primary-color) 10%, transparent)"
                          : "transparent",
                      boxShadow:
                        String(member.id) === highlightedStaffId
                          ? "inset 4px 0 0 var(--primary-color)"
                          : "none",
                    }}
                    onMouseEnter={
                      isGeneric
                        ? undefined
                        : (e) =>
                            (e.currentTarget.style.background =
                              String(member.id) === highlightedStaffId
                                ? "color-mix(in srgb, var(--primary-color) 14%, transparent)"
                                : "var(--subtle-bg-2)")
                    }
                    onMouseLeave={
                      isGeneric
                        ? undefined
                        : (e) =>
                            (e.currentTarget.style.background =
                              String(member.id) === highlightedStaffId
                                ? "color-mix(in srgb, var(--primary-color) 10%, transparent)"
                                : "transparent")
                    }
                  >
                    <td
                      data-label={!isTravel && !isWellness ? "User" : undefined}
                      style={{
                        padding: "0.75rem 0.5rem",
                        fontWeight:
                          String(member.id) === highlightedStaffId
                            ? "700"
                            : "500",
                      }}
                    >
                      {member.name || "—"}
                    </td>
                    <td
                      data-label={
                        !isTravel && !isWellness ? "Email" : undefined
                      }
                      style={{
                        padding: "0.75rem 0.5rem",
                        color: "var(--text-secondary)",
                        ...(isWellness
                          ? {
                              minWidth: 0,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }
                          : {}),
                      }}
                      title={isWellness ? member.email : undefined}
                    >
                      {member.email}
                    </td>
                    {isWellness && (
                      <td
                        style={{
                          padding: "0.75rem 0.5rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {member.phone || "—"}
                      </td>
                    )}
                    {!isTravel && !isWellness && (
                      <>
                        <td
                          data-label="Reporting manager"
                          style={{
                            padding: "0.75rem 0.5rem",
                            color: "var(--text-secondary)",
                          }}
                        >
                          {staff.find(
                            (manager) =>
                              String(manager.id) ===
                              String(member.reportingToId),
                          )?.name || "--"}
                        </td>
                        <td
                          data-label="Role"
                          style={{ padding: "0.75rem 0.5rem" }}
                        >
                          {member.primaryRole?.name || member.role || "--"}
                        </td>
                        <td
                          data-label="Territories"
                          style={{
                            padding: "0.75rem 0.5rem",
                            color: "var(--text-secondary)",
                          }}
                        >
                          {member.territories
                            ?.map((territory) => territory.name)
                            .filter(Boolean)
                            .join(", ") || "--"}
                        </td>
                        <td
                          data-label="Teams"
                          style={{
                            padding: "0.75rem 0.5rem",
                            color: "var(--text-secondary)",
                          }}
                        >
                          {member.teamMemberships
                            ?.map((membership) => membership.team?.name)
                            .filter(Boolean)
                            .join(", ") || "--"}
                        </td>
                      </>
                    )}
                    {(isTravel || isWellness) && (
                      <td style={{ padding: "0.75rem 0.5rem" }}>
                        <RoleBadge member={member} />
                      </td>
                    )}
                    {isWellness && (
                      <td
                        style={{
                          padding: "0.75rem 0.5rem",
                          color: "var(--text-secondary)",
                          whiteSpace: "nowrap",
                          minWidth: 0,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {member.monthlySalary == null
                          ? "—"
                          : "₹" +
                            Number(member.monthlySalary).toLocaleString(
                              "en-IN",
                            )}
                      </td>
                    )}
                    <td
                      data-label={
                        !isTravel && !isWellness ? "Joined" : undefined
                      }
                      style={{
                        padding: "0.75rem 0.5rem",
                        color: "var(--text-secondary)",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {formatDate(
                        isWellness
                          ? member.dateOfJoining || member.createdAt
                          : member.createdAt,
                      )}
                      {member.deactivatedAt && (
                        <div
                          data-testid="staff-inactive-badge"
                          style={{
                            display: "inline-block",
                            marginLeft: "0.5rem",
                            padding: "1px 8px",
                            borderRadius: "8px",
                            fontSize: "0.65rem",
                            fontWeight: 600,
                            background: "rgba(239,68,68,0.12)",
                            color: "#ef4444",
                            border: "1px solid rgba(239,68,68,0.3)",
                          }}
                        >
                          Inactive
                        </div>
                      )}
                    </td>
                    <td
                      data-label={
                        !isTravel && !isWellness ? "Actions" : undefined
                      }
                      style={{
                        padding: "0.75rem 0.5rem",
                        position: "relative",
                      }}
                      data-testid={`staff-actions-${member.id}`}
                    >
                      {canUpdateStaff ||
                      canDeleteStaff ||
                      canViewPermissions ? (
                        <>
                          {!isTravel && (
                            <button
                              type="button"
                              onClick={(event) => {
                                const rect =
                                  event.currentTarget.getBoundingClientRect();
                                if (openGenericActions === member.id) {
                                  setOpenGenericActions(null);
                                  setGenericActionsAnchor(null);
                                } else {
                                  setGenericActionsAnchor({
                                    top: rect.top,
                                    bottom: rect.bottom,
                                    left: rect.left,
                                  });
                                  setOpenGenericActions(member.id);
                                }
                              }}
                              data-testid={`staff-action-more-${member.id}`}
                              aria-label="More staff actions"
                              aria-haspopup="menu"
                              aria-expanded={openGenericActions === member.id}
                              data-staff-action-trigger="true"
                              style={{
                                ...actionButtonStyle("edit"),
                                minWidth: "7.5rem",
                                justifyContent: "space-between",
                              }}
                            >
                              <span>More</span>
                              <ChevronDown
                                size={13}
                                aria-hidden="true"
                                style={{
                                  transform:
                                    openGenericActions === member.id
                                      ? "rotate(180deg)"
                                      : "none",
                                  transition: "transform 0.15s ease",
                                }}
                              />
                            </button>
                          )}
                          {isTravel && (
                            <div
                              style={{
                                display: "flex",
                                gap: "0.3rem",
                                flexWrap: "wrap",
                              }}
                            >
                              {canManageStaff && (
                                <>
                                  <button
                                    onClick={() => {
                                      setOpenGenericActions(null);
                                      setGenericActionsAnchor(null);
                                      openEdit(member);
                                    }}
                                    data-testid={`staff-action-edit-${member.id}`}
                                    title="Edit user"
                                    style={actionButtonStyle("edit")}
                                  >
                                    <Edit3 size={13} /> Edit
                                  </button>
                                  {member.role !== "ADMIN" && (
                                    <button
                                      onClick={() => {
                                        setOpenGenericActions(null);
                                        setGenericActionsAnchor(null);
                                        toggleActive(member);
                                      }}
                                      data-testid={`staff-action-deactivate-${member.id}`}
                                      title={
                                        member.deactivatedAt
                                          ? "Reactivate user"
                                          : "Deactivate user"
                                      }
                                      style={actionButtonStyle(
                                        member.deactivatedAt
                                          ? "reactivate"
                                          : "deactivate",
                                      )}
                                    >
                                      {member.deactivatedAt ? (
                                        <UserCheck size={13} />
                                      ) : (
                                        <UserX size={13} />
                                      )}
                                      {member.deactivatedAt
                                        ? "Reactivate"
                                        : "Deactivate"}
                                    </button>
                                  )}
                                  <button
                                    onClick={() => {
                                      setOpenGenericActions(null);
                                      setGenericActionsAnchor(null);
                                      resetPassword(member);
                                    }}
                                    data-testid={`staff-action-reset-password-${member.id}`}
                                    title="Send password reset link"
                                    style={actionButtonStyle("reset")}
                                  >
                                    <Key size={13} /> Reset Password
                                  </button>
                                  <button
                                    onClick={() => {
                                      setOpenGenericActions(null);
                                      setGenericActionsAnchor(null);
                                      resendInvite(member);
                                    }}
                                    data-testid={`staff-action-resend-invite-${member.id}`}
                                    title="Re-send the original invite email"
                                    style={actionButtonStyle("invite")}
                                  >
                                    <MailPlus size={13} /> Resend Invite
                                  </button>
                                  {member.role !== "ADMIN" && (
                                    <button
                                      onClick={() => {
                                        setOpenGenericActions(null);
                                        setGenericActionsAnchor(null);
                                        deleteUser(
                                          member.id,
                                          member.name || member.email,
                                        );
                                      }}
                                      data-testid={`staff-action-delete-${member.id}`}
                                      title="Delete user"
                                      style={actionButtonStyle("delete")}
                                    >
                                      <Trash2 size={13} /> Delete
                                    </button>
                                  )}
                                </>
                              )}
                              {canViewPermissions && (
                                <button
                                  onClick={() => {
                                    setOpenGenericActions(null);
                                    setGenericActionsAnchor(null);
                                    navigate(`/staff/${member.id}/permissions`);
                                  }}
                                  data-testid={`staff-action-permissions-${member.id}`}
                                  title="View effective permissions for this user"
                                  style={actionButtonStyle("permissions")}
                                >
                                  <ShieldCheck size={13} /> Permissions
                                </button>
                              )}
                            </div>
                          )}
                        </>
                      ) : (
                        <span
                          style={{
                            color: "var(--text-secondary)",
                            fontSize: "0.75rem",
                          }}
                        >
                          —
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {activeGenericMember &&
        typeof document !== "undefined" &&
        createPortal(
          <GenericStaffActionsMenu
            member={activeGenericMember}
            canUpdateStaff={canUpdateStaff}
            canDeleteStaff={canDeleteStaff}
            canViewPermissions={canViewPermissions}
            anchor={genericActionsAnchor}
            onClose={() => {
              setOpenGenericActions(null);
              setGenericActionsAnchor(null);
            }}
            onEdit={openEdit}
            onToggle={toggleActive}
            onReset={resetPassword}
            showResendInvite={!isGeneric}
            onInvite={resendInvite}
            onDelete={deleteUser}
            onPermissions={(member) =>
              navigate(`/staff/${member.id}/permissions`)
            }
          />,
          document.body,
        )}

      {/* Add-Staff modal. Mirrors the edit-modal shape so both share the
          same overlay/card chrome. On success the new user can log in with
          the chosen email + password; their role decides the dashboard
          variant rendered on first nav to /dashboard. */}
      {creating &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            data-testid="staff-create-modal"
            onClick={(e) => {
              if (e.target === e.currentTarget) setCreating(null);
            }}
            style={{
              position: "fixed",
              inset: 0,
              background: "rgba(0,0,0,0.5)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              overflow: "hidden",
              zIndex: 1000,
              padding: "1rem",
              boxSizing: "border-box",
            }}
          >
            <div
              className={`card staff-create-card${isGeneric ? " staff-create-card--generic" : ""}`}
              style={{
                width: "min(720px, 100%)",
                maxHeight: "calc(100vh - 2rem)",
                overflowY: "auto",
                padding: "2rem 2.25rem",
                borderRadius: 16,
                boxSizing: "border-box",
                background: isGeneric ? "var(--modal-bg, #fff)" : undefined,
                opacity: isGeneric ? 1 : undefined,
                backdropFilter: isGeneric ? "none" : undefined,
                WebkitBackdropFilter: isGeneric ? "none" : undefined,
                boxShadow: "0 16px 36px rgba(15, 23, 42, 0.18)",
              }}
            >
              <div className="staff-create-card__header">
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: "0.25rem",
                  }}
                >
                  <h3
                    style={{
                      margin: 0,
                      fontSize: "1.1rem",
                      fontWeight: 600,
                      display: "flex",
                      alignItems: "center",
                      gap: "0.5rem",
                    }}
                  >
                    <UserPlus
                      size={18}
                      color="var(--primary-color, var(--accent-color))"
                    />{" "}
                    Add staff member
                  </h3>
                  <button
                    onClick={() => setCreating(null)}
                    aria-label="Close"
                    style={{
                      background: "transparent",
                      border: "none",
                      color: "var(--text-secondary)",
                      cursor: "pointer",
                    }}
                  >
                    <X size={18} />
                  </button>
                </div>
                <p
                  style={{
                    margin: "0 0 1rem",
                    fontSize: "0.8rem",
                    color: "var(--text-secondary)",
                  }}
                >
                  The new member will be added to your organization and can sign
                  in immediately with the credentials below.
                </p>
              </div>
              <div className="staff-create-card__body">
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "0.75rem",
                  }}
                >
                  <label
                    style={{
                      fontSize: "0.8rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Working name
                    {isGeneric && <span style={{ color: "#ef4444" }}> *</span>}
                    <input
                      type="text"
                      required={isGeneric}
                      className="input-field"
                      value={creating.name}
                      onChange={(e) =>
                        setCreating({ ...creating, name: e.target.value })
                      }
                      placeholder={
                        isTravel
                          ? "e.g. Aisha Khan"
                          : isWellness
                            ? "e.g. Dr. Priyambada"
                            : "e.g. Jane Smith"
                      }
                      data-testid="staff-create-name"
                      autoFocus
                      style={{ width: "100%", marginTop: "0.25rem" }}
                    />
                  </label>
                  <label
                    style={{
                      fontSize: "0.8rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Work email
                    {isGeneric && (
                      <span style={{ color: "#ef4444" }}> *</span>
                    )}{" "}
                    <span
                      style={{
                        color: "var(--text-secondary)",
                        fontWeight: 400,
                      }}
                    >
                      (not a personal address)
                    </span>
                    <input
                      type="email"
                      required={isGeneric}
                      className="input-field"
                      value={creating.email}
                      onChange={(e) =>
                        setCreating({ ...creating, email: e.target.value })
                      }
                      placeholder={
                        isTravel
                          ? "name@youragency.com"
                          : isWellness
                            ? "name@yourclinic.com"
                            : "name@yourcompany.com"
                      }
                      data-testid="staff-create-email"
                      style={{ width: "100%", marginTop: "0.25rem" }}
                    />
                  </label>
                  <label
                    style={{
                      fontSize: "0.8rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Temporary password
                    {isGeneric && (
                      <span style={{ color: "#ef4444" }}> *</span>
                    )}{" "}
                    <span
                      style={{
                        color: "var(--text-secondary)",
                        fontWeight: 400,
                      }}
                    >
                      (min 6 characters)
                    </span>
                    <div style={{ position: "relative", marginTop: "0.25rem" }}>
                      <input
                        type={showCreatePassword ? "text" : "password"}
                        required={isGeneric}
                        className="input-field"
                        value={creating.password}
                        onChange={(e) =>
                          setCreating({ ...creating, password: e.target.value })
                        }
                        placeholder="Share securely with the new staff member"
                        data-testid="staff-create-password"
                        autoComplete="new-password"
                        name="staff-temporary-password"
                        inputMode="text"
                        spellCheck={false}
                        data-lpignore="true"
                        data-1p-ignore="true"
                        data-form-type="other"
                        style={{ width: "100%", paddingRight: "2.5rem" }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowCreatePassword((value) => !value)}
                        aria-label={
                          showCreatePassword
                            ? "Hide temporary password"
                            : "Show temporary password"
                        }
                        title={
                          showCreatePassword ? "Hide password" : "Show password"
                        }
                        style={{
                          position: "absolute",
                          right: "0.65rem",
                          top: "50%",
                          transform: "translateY(-50%)",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          width: 28,
                          height: 28,
                          border: "none",
                          background: "transparent",
                          color: "var(--text-secondary)",
                          cursor: "pointer",
                          padding: 0,
                        }}
                      >
                        {showCreatePassword ? (
                          <Eye size={16} />
                        ) : (
                          <EyeOff size={16} />
                        )}
                      </button>
                    </div>
                  </label>
                  {!isTravel && !isWellness && (
                    <>
                      {" "}
                      <label
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        Job title
                        <input
                          className="input-field"
                          value={creating.jobTitle}
                          onChange={(e) =>
                            setCreating({
                              ...creating,
                              jobTitle: e.target.value,
                            })
                          }
                          placeholder="e.g. SDR"
                        />
                      </label>
                      <label
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        Work number
                        <input
                          className="input-field"
                          inputMode="tel"
                          pattern="[+0-9\s().-]+"
                          aria-label="Work number"
                          value={creating.workNumber}
                          onChange={(e) =>
                            setCreating({
                              ...creating,
                              workNumber: sanitizeGenericCrmPhoneInput(
                                e.target.value,
                              ),
                            })
                          }
                          onBlur={() => {
                            const error = validateGenericCrmPhone(
                              creating.workNumber,
                              "Work number",
                            );
                            if (error) notify.error(error);
                          }}
                          placeholder="Staff official contact number"
                        />
                      </label>
                      <label
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        Mobile number
                        {isGeneric && (
                          <span style={{ color: "#ef4444" }}> *</span>
                        )}
                        <input
                          className="input-field"
                          required={isGeneric}
                          inputMode="tel"
                          pattern="[+0-9\s().-]+"
                          aria-label="Mobile number"
                          value={creating.mobileNumber}
                          onChange={(e) =>
                            setCreating({
                              ...creating,
                              mobileNumber: sanitizeGenericCrmPhoneInput(
                                e.target.value,
                              ),
                            })
                          }
                          onBlur={() => {
                            const error = validateGenericCrmPhone(
                              creating.mobileNumber,
                              "Mobile number",
                            );
                            if (error) notify.error(error);
                          }}
                          placeholder="Staff personal mobile number"
                        />
                      </label>
                      <label
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        Reporting to
                        <select
                          className="input-field"
                          value={creating.reportingTo}
                          onChange={(e) =>
                            setCreating({
                              ...creating,
                              reportingTo: e.target.value,
                            })
                          }
                        >
                          <option value="">Click to select</option>
                          {staff
                            .filter(
                              (member) =>
                                member.role === "MANAGER" ||
                                member.role === "ADMIN",
                            )
                            .map((member) => (
                              <option key={member.id} value={member.id}>
                                {member.name || member.email}
                              </option>
                            ))}
                        </select>
                      </label>
                      <label
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        Teams
                        <select
                          className="input-field"
                          value={creating.teams}
                          onChange={(e) =>
                            setCreating({ ...creating, teams: e.target.value })
                          }
                        >
                          <option value="">Click to select</option>
                          {salesTeams.map((team) => (
                            <option key={team.id} value={team.id}>
                              {team.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </>
                  )}
                  {isWellness && (
                    <>
                      <label
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        Mobile number
                        <input
                          className="input-field"
                          type="tel"
                          inputMode="tel"
                          value={creating.mobileNumber}
                          onChange={(e) =>
                            setCreating({
                              ...creating,
                              mobileNumber: e.target.value,
                            })
                          }
                          placeholder="Staff contact number"
                        />
                      </label>
                      <label
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        Monthly salary (₹)
                        <input
                          className="input-field"
                          type="number"
                          min="0"
                          step="0.01"
                          value={creating.monthlySalary}
                          onChange={(e) =>
                            setCreating({
                              ...creating,
                              monthlySalary: e.target.value,
                            })
                          }
                          placeholder="Optional"
                        />
                      </label>
                      <label
                        style={{
                          fontSize: "0.8rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        Joining date
                        <input
                          className="input-field"
                          type="date"
                          value={creating.dateOfJoining}
                          onChange={(e) =>
                            setCreating({
                              ...creating,
                              dateOfJoining: e.target.value,
                            })
                          }
                        />
                      </label>
                    </>
                  )}
                  {/* Single Role dropdown — replaces the prior 3-way split
                  (access tier + job role + wellness role). The picked RBAC
                  role's key drives all three values via saveCreate's
                  deriveAccessTier + deriveWellnessRole helpers, so admins
                  see one decision instead of three. RoleSelect positions its
                  portal menu against the available viewport space. */}
                  <label
                    style={{
                      fontSize: "0.8rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Role
                    {isGeneric && <span style={{ color: "#ef4444" }}> *</span>}
                    <RoleSelect
                      value={creating.rbacRoleId}
                      onChange={handleCreateRoleChange}
                      options={availableRoles}
                      required={isGeneric}
                      testId="staff-create-role"
                    />
                  </label>
                  {isWellness && wellnessRoleTypes.length > 0 && (
                    <label
                      style={{
                        fontSize: "0.8rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      Wellness role{" "}
                      <span style={{ fontWeight: 400 }}>
                        (controls booking dropdown visibility)
                      </span>
                      <select
                        className="input-field"
                        value={creating.wellnessRole}
                        onChange={(e) =>
                          setCreating({
                            ...creating,
                            wellnessRole: e.target.value,
                            wellnessRoleTouched: true,
                          })
                        }
                        data-testid="staff-create-wellness-role"
                        style={{ width: "100%", marginTop: "0.25rem" }}
                      >
                        <option value="">— None —</option>
                        {wellnessRoleTypes.map((r) => (
                          <option key={r.id} value={r.key}>
                            {r.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {isTravel && (
                    <label
                      style={{
                        fontSize: "0.8rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      Sub-brand access
                      <SubBrandAccessPicker
                        value={creating.subBrandAccess || []}
                        onChange={(next) =>
                          setCreating({ ...creating, subBrandAccess: next })
                        }
                      />
                    </label>
                  )}
                </div>
              </div>
              <div
                className="staff-create-card__footer"
                style={{
                  display: "flex",
                  gap: "0.5rem",
                  justifyContent: "flex-end",
                  marginTop: "1.25rem",
                }}
              >
                <button
                  onClick={() => setCreating(null)}
                  disabled={savingCreate}
                  style={{
                    background: "transparent",
                    color: "var(--text-secondary)",
                    border: "1px solid var(--border-color)",
                    borderRadius: "6px",
                    padding: "0.4rem 0.9rem",
                    cursor: "pointer",
                    fontSize: "0.85rem",
                  }}
                >
                  Cancel
                </button>
                <button
                  onClick={saveCreate}
                  disabled={savingCreate}
                  data-testid="staff-create-save"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.4rem",
                    background: "var(--primary-color, var(--accent-color))",
                    color: "#fff",
                    border:
                      "1px solid var(--primary-color, var(--accent-color))",
                    borderRadius: "6px",
                    padding: "0.4rem 0.9rem",
                    cursor: savingCreate ? "wait" : "pointer",
                    fontSize: "0.85rem",
                    fontWeight: 600,
                  }}
                >
                  {savingCreate ? (
                    "Adding…"
                  ) : (
                    <>
                      <UserPlus size={14} /> Add staff member
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Reset-password modal. Keeps the existing email reset-link flow and
          adds a direct password-set path for admins who need immediate access. */}
      {resettingPassword && (
        <div
          data-testid="staff-reset-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeResetPassword();
          }}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.5)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
            padding: "1rem",
          }}
        >
          <div
            className={isGeneric ? "staff-reset-card--generic" : "card"}
            style={{ width: "100%", maxWidth: 460, padding: "1.5rem" }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "0.75rem",
              }}
            >
              <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 600 }}>
                Reset password
              </h3>
              <button
                onClick={closeResetPassword}
                aria-label="Close"
                style={{
                  background: "transparent",
                  border: "none",
                  color: "var(--text-secondary)",
                  cursor: "pointer",
                }}
              >
                <X size={18} />
              </button>
            </div>
            <p
              style={{
                margin: "0 0 1rem",
                fontSize: "0.85rem",
                color: "var(--text-secondary)",
                lineHeight: 1.5,
              }}
            >
              Send a password-reset link to {resettingPassword.email}? The link
              is valid for 1 hour.
            </p>
            <label
              style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}
            >
              Manual password{" "}
              <span style={{ fontWeight: 400 }}>
                (optional, set a new password immediately)
              </span>
              <div style={{ position: "relative", marginTop: "0.25rem" }}>
                <input
                  type="text"
                  className="input-field"
                  value={resetPasswordValue}
                  onChange={(e) => setResetPasswordValue(e.target.value)}
                  placeholder="Type a new password"
                  data-testid="staff-reset-password-input"
                  autoComplete="off"
                  name="staff-manual-reset-password-no-autofill"
                  inputMode="text"
                  spellCheck={false}
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-form-type="other"
                  style={{
                    width: "100%",
                    paddingRight: "2.5rem",
                    WebkitTextSecurity: showResetPassword ? "none" : "disc",
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowResetPassword((v) => !v)}
                  aria-label={
                    showResetPassword
                      ? "Hide manual password"
                      : "Show manual password"
                  }
                  title={showResetPassword ? "Hide password" : "Show password"}
                  style={{
                    position: "absolute",
                    right: "0.65rem",
                    top: "50%",
                    transform: "translateY(-50%)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: 28,
                    height: 28,
                    border: "none",
                    background: "transparent",
                    color: "var(--text-secondary)",
                    cursor: "pointer",
                    padding: 0,
                  }}
                >
                  {showResetPassword ? <Eye size={16} /> : <EyeOff size={16} />}
                </button>
              </div>
            </label>
            <div
              style={{
                display: "flex",
                gap: "0.5rem",
                justifyContent: "flex-end",
                marginTop: "1.25rem",
                flexWrap: "wrap",
              }}
            >
              <button
                onClick={closeResetPassword}
                style={{
                  background: "transparent",
                  color: "var(--text-secondary)",
                  border: "1px solid var(--border-color)",
                  borderRadius: "6px",
                  padding: "0.4rem 0.9rem",
                  cursor: "pointer",
                  fontSize: "0.85rem",
                }}
              >
                Cancel
              </button>
              <button
                onClick={sendResetLink}
                className="btn-primary"
                style={{ padding: "0.4rem 0.9rem", fontSize: "0.85rem" }}
              >
                Send reset link
              </button>
              <button
                onClick={saveManualPassword}
                className="btn-primary"
                data-testid="staff-reset-password-save"
                style={{ padding: "0.4rem 0.9rem", fontSize: "0.85rem" }}
              >
                Set password
              </button>
            </div>
          </div>
        </div>
      )}

      {/* #618 — edit modal. Opens when an admin clicks Edit on a row. */}
      {editing && (
        <div
          data-testid="staff-edit-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditing(null);
          }}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.5)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
            padding: "1rem",
          }}
        >
          <div
            className={`card${isGeneric ? " staff-edit-card--generic" : ""}`}
            style={{ width: "100%", maxWidth: 460, padding: "1.5rem" }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "1rem",
              }}
            >
              <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 600 }}>
                Edit staff member
              </h3>
              <button
                onClick={() => setEditing(null)}
                aria-label="Close"
                style={{
                  background: "transparent",
                  border: "none",
                  color: "var(--text-secondary)",
                  cursor: "pointer",
                }}
              >
                <X size={18} />
              </button>
            </div>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "0.75rem",
              }}
            >
              <label
                style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}
              >
                Name
                {isGeneric && (
                  <span aria-hidden="true" style={{ color: "#ef4444" }}>
                    {" "}
                    *
                  </span>
                )}
                <input
                  type="text"
                  className="input-field"
                  required={isGeneric}
                  value={editing.name}
                  onChange={(e) =>
                    setEditing({ ...editing, name: e.target.value })
                  }
                  style={{ width: "100%", marginTop: "0.25rem" }}
                />
              </label>
              <label
                style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}
              >
                Email
                {isGeneric && (
                  <span aria-hidden="true" style={{ color: "#ef4444" }}>
                    {" "}
                    *
                  </span>
                )}
                <input
                  type="email"
                  className="input-field"
                  required={isGeneric}
                  value={editing.email}
                  onChange={(e) =>
                    setEditing({ ...editing, email: e.target.value })
                  }
                  style={{ width: "100%", marginTop: "0.25rem" }}
                />
              </label>
              {!isTravel && !isWellness && (
                <>
                  <label
                    style={{
                      fontSize: "0.8rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Job title
                    <input
                      className="input-field"
                      value={editing.jobTitle}
                      onChange={(e) =>
                        setEditing({ ...editing, jobTitle: e.target.value })
                      }
                    />
                  </label>
                  <label
                    style={{
                      fontSize: "0.8rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Work number
                    <input
                      className="input-field"
                      value={editing.workNumber}
                      onChange={(e) =>
                        setEditing({ ...editing, workNumber: e.target.value })
                      }
                    />
                  </label>
                  <label
                    style={{
                      fontSize: "0.8rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Mobile number
                    <input
                      className="input-field"
                      value={editing.mobileNumber}
                      onChange={(e) =>
                        setEditing({ ...editing, mobileNumber: e.target.value })
                      }
                    />
                  </label>
                  <label
                    style={{
                      fontSize: "0.8rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Reporting to
                    <select
                      className="input-field"
                      value={editing.reportingTo}
                      onChange={(e) =>
                        setEditing({ ...editing, reportingTo: e.target.value })
                      }
                    >
                      <option value="">Click to select</option>
                      {staff
                        .filter(
                          (member) =>
                            member.id !== editing.id &&
                            (member.role === "MANAGER" ||
                              member.role === "ADMIN"),
                        )
                        .map((member) => (
                          <option key={member.id} value={member.id}>
                            {member.name || member.email}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label
                    style={{
                      fontSize: "0.8rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Teams
                    <select
                      className="input-field"
                      value={editing.teams}
                      onChange={(e) =>
                        setEditing({ ...editing, teams: e.target.value })
                      }
                    >
                      <option value="">Click to select</option>
                      {salesTeams.map((team) => (
                        <option key={team.id} value={team.id}>
                          {team.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {isWellness && (
                <>
                  <label
                    style={{
                      fontSize: "0.8rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Mobile number
                    <input
                      className="input-field"
                      type="tel"
                      inputMode="tel"
                      value={editing.mobileNumber}
                      onChange={(e) =>
                        setEditing({ ...editing, mobileNumber: e.target.value })
                      }
                      placeholder="Staff contact number"
                    />
                  </label>
                  <label
                    style={{
                      fontSize: "0.8rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Monthly salary (₹)
                    <input
                      className="input-field"
                      type="number"
                      min="0"
                      step="0.01"
                      value={editing.monthlySalary}
                      onChange={(e) =>
                        setEditing({
                          ...editing,
                          monthlySalary: e.target.value,
                        })
                      }
                      placeholder="Optional"
                    />
                  </label>
                  <label
                    style={{
                      fontSize: "0.8rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Joining date
                    <input
                      className="input-field"
                      type="date"
                      value={editing.dateOfJoining}
                      onChange={(e) =>
                        setEditing({
                          ...editing,
                          dateOfJoining: e.target.value,
                        })
                      }
                    />
                  </label>
                </>
              )}
              {/* Single Role dropdown — replaces Access tier + Job role +
                  Wellness role. saveEdit's derivation maps the picked RBAC
                  key onto User.role + wellnessRole so the existing backend
                  contract keeps working. RoleSelect positions its portal menu
                  against the available viewport space. */}
              <label
                style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}
              >
                Role
                {isGeneric && (
                  <span aria-hidden="true" style={{ color: "#ef4444" }}>
                    {" "}
                    *
                  </span>
                )}
                <RoleSelect
                  value={editing.rbacRoleId}
                  onChange={handleEditRoleChange}
                  options={availableRoles}
                  testId="staff-edit-role"
                />
              </label>
              {isWellness && wellnessRoleTypes.length > 0 && (
                <label
                  style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}
                >
                  Wellness role{" "}
                  <span style={{ fontWeight: 400 }}>
                    (controls booking dropdown visibility)
                  </span>
                  <select
                    className="input-field"
                    value={editing.wellnessRole}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        wellnessRole: e.target.value,
                        wellnessRoleTouched: true,
                      })
                    }
                    data-testid="staff-edit-wellness-role"
                    style={{ width: "100%", marginTop: "0.25rem" }}
                  >
                    <option value="">— None —</option>
                    {wellnessRoleTypes.map((r) => (
                      <option key={r.id} value={r.key}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {isTravel && (
                <label
                  style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}
                >
                  Sub-brand access
                  <SubBrandAccessPicker
                    value={editing.subBrandAccess || []}
                    onChange={(next) =>
                      setEditing({ ...editing, subBrandAccess: next })
                    }
                  />
                </label>
              )}
              {/* PRD Gap §1.5 — assign a commission profile. Hidden when
                  the tenant has zero profiles defined so admins aren't
                  prompted to fill an empty dropdown; once they create
                  profiles elsewhere, the field reappears automatically. */}
              {commissionProfiles.length > 0 && (
                <label
                  style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}
                >
                  Commission profile{" "}
                  <span
                    style={{ color: "var(--text-secondary)", fontWeight: 400 }}
                  >
                    (optional)
                  </span>
                  <select
                    className="input-field"
                    value={editing.commissionProfileId}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        commissionProfileId: e.target.value,
                      })
                    }
                    data-testid="staff-edit-commission-profile"
                    style={{ width: "100%", marginTop: "0.25rem" }}
                  >
                    <option value="">— None —</option>
                    {commissionProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {isWellness && clinicLocations.length > 0 && (
                <label
                  style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}
                >
                  Clinic locations{" "}
                  <span style={{ fontWeight: 400 }}>
                    (geofenced check-in — leave empty for no location
                    restriction)
                  </span>
                  <LocationAccessPicker
                    value={editing.locationIds || []}
                    onChange={(v) => setEditing({ ...editing, locationIds: v })}
                    locations={clinicLocations}
                  />
                  <button
                    type="button"
                    onClick={saveLocations}
                    disabled={savingLocations}
                    style={{
                      marginTop: "0.5rem",
                      fontSize: "0.78rem",
                      padding: "0.3rem 0.7rem",
                      borderRadius: "6px",
                      border: "1px solid var(--border-color)",
                      background: "transparent",
                      color: "var(--text-primary)",
                      cursor: savingLocations ? "not-allowed" : "pointer",
                    }}
                  >
                    {savingLocations ? "Saving…" : "Save clinic assignments"}
                  </button>
                </label>
              )}
            </div>
            <div
              style={{
                display: "flex",
                gap: "0.5rem",
                justifyContent: "flex-end",
                marginTop: "1.25rem",
              }}
            >
              <button
                onClick={() => setEditing(null)}
                disabled={savingEdit}
                style={{
                  background: "transparent",
                  color: "var(--text-secondary)",
                  border: "1px solid var(--border-color)",
                  borderRadius: "6px",
                  padding: "0.4rem 0.9rem",
                  cursor: "pointer",
                  fontSize: "0.85rem",
                }}
              >
                Cancel
              </button>
              <button
                onClick={saveEdit}
                disabled={savingEdit}
                data-testid="staff-edit-save"
                className="btn-primary"
                style={{ padding: "0.4rem 0.9rem", fontSize: "0.85rem" }}
              >
                {savingEdit ? "Saving..." : "Save changes"}
              </button>
            </div>
          </div>
        </div>
      )}

      <style>{`@keyframes fadeIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }`}</style>
    </div>
  );
}
