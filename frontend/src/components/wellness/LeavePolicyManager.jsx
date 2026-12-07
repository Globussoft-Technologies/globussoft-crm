import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Layers,
  Pencil,
  Plus,
  Search,
  X,
} from "lucide-react";
import { fetchApi } from "../../utils/api";
import { useNotify } from "../../utils/notify";

const TYPES = [
  { key: "CASUAL", label: "Casual" },
  { key: "SICK", label: "Sick" },
  { key: "EARNED", label: "Annual / Earned" },
];

function customLeaveTypeCode(name) {
  return `CUSTOM:${name.trim().normalize("NFKC").toLowerCase()}`;
}

function leaveTypeLabel(policy) {
  return (
    policy.displayName ||
    TYPES.find(({ key }) => key === policy.leaveType)?.label ||
    policy.leaveType
  );
}

function emptyDraft(basic = false) {
  return {
    name: basic ? "Basic Leave Policy" : "",
    scopeType: "ALL",
    targetIds: [],
    approverMode: "MANAGER",
    approverId: "",
    leaveTypes: Object.fromEntries(
      TYPES.map(({ key }) => [
        key,
        {
          enabled: basic,
          annualEntitlement: "",
          carryForwardCap: "",
        },
      ]),
    ),
    customTypes: [],
  };
}

function draftFromGroup(group) {
  const leaveTypes = emptyDraft().leaveTypes;
  const customTypes = [];
  (group.policies || []).forEach((policy) => {
    if (leaveTypes[policy.leaveType]) {
      leaveTypes[policy.leaveType] = {
        enabled: true,
        annualEntitlement: String(policy.annualEntitlement ?? ""),
        carryForwardCap:
          policy.carryForwardCap == null ? "" : String(policy.carryForwardCap),
      };
    } else if (policy.displayName) {
      const id = `custom-${policy.id}`;
      customTypes.push({ id, name: policy.displayName });
      leaveTypes[id] = {
        enabled: true,
        annualEntitlement: String(policy.annualEntitlement ?? ""),
        carryForwardCap:
          policy.carryForwardCap == null ? "" : String(policy.carryForwardCap),
      };
    }
  });
  return {
    name: group.name || "",
    scopeType: group.scopeType || "ALL",
    targetIds: (group.assignments || []).map((item) => String(item.targetId)),
    approverMode: group.approverMode || "MANAGER",
    approverId: group.approverId == null ? "" : String(group.approverId),
    leaveTypes,
    customTypes,
  };
}

function formatScope(group, employees, teams) {
  if (group.scopeType === "ALL") return "All staff";
  const ids = new Set(
    (group.assignments || []).map((item) => String(item.targetId)),
  );
  const source = group.scopeType === "TEAM" ? teams : employees;
  const selected = source
    .filter((item) => ids.has(String(item.id)))
    .map((item) => item.name);
  if (!selected.length)
    return group.scopeType === "TEAM" ? "Selected teams" : "Selected employees";
  return selected.join(", ");
}

function SearchableApproverSelect({ employees, mode, approverId, onChange }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [menuPosition, setMenuPosition] = useState(null);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const searchRef = useRef(null);
  const menuRef = useRef(null);
  const listboxId = "leave-approver-options";
  const selectedEmployee = employees.find(
    (employee) => String(employee.id) === String(approverId),
  );
  const selectedLabel =
    mode === "MANAGER"
      ? "Employee’s manager"
      : selectedEmployee?.name ||
        selectedEmployee?.email ||
        "Choose an approver";
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filteredEmployees = employees.filter((employee) =>
    `${employee.name || ""} ${employee.email || ""}`
      .toLocaleLowerCase()
      .includes(normalizedQuery),
  );

  useLayoutEffect(() => {
    if (!open) return undefined;
    const positionMenu = () => {
      const trigger = triggerRef.current;
      const menu = menuRef.current;
      if (!trigger || !menu) return;

      const triggerRect = trigger.getBoundingClientRect();
      const modalRect = trigger.closest(".leave-modal")?.getBoundingClientRect();
      const viewportTop = Math.max(8, modalRect?.top ?? 0);
      const viewportBottom = Math.min(
        window.innerHeight - 8,
        modalRect?.bottom ?? window.innerHeight,
      );
      const gap = 7;
      const availableAbove = Math.max(0, triggerRect.top - viewportTop - gap);
      const availableBelow = Math.max(
        0,
        viewportBottom - triggerRect.bottom - gap,
      );
      const menuHeight =
        menu.getBoundingClientRect().height || menu.scrollHeight || 320;
      const openAbove = availableBelow < menuHeight && availableAbove > availableBelow;
      const availableSpace = openAbove ? availableAbove : availableBelow;
      const options = menu.querySelector(".leave-search-select__options");
      const optionsHeight = options?.getBoundingClientRect().height || 250;
      const fixedMenuHeight = Math.max(64, menuHeight - optionsHeight);
      const optionsMaxHeight = Math.max(
        48,
        Math.min(250, availableSpace - fixedMenuHeight),
      );
      const maxHeight = Math.max(
        fixedMenuHeight + optionsMaxHeight,
        Math.min(menuHeight, availableSpace),
      );
      const width = Math.max(
        0,
        Math.min(triggerRect.width, window.innerWidth - 16),
      );
      const left = Math.max(
        8,
        Math.min(triggerRect.left, window.innerWidth - width - 8),
      );
      const top = openAbove
        ? Math.max(8, triggerRect.top - gap - maxHeight)
        : Math.min(
            triggerRect.bottom + gap,
            window.innerHeight - maxHeight - 8,
          );

      setMenuPosition({ top, left, width, maxHeight, optionsMaxHeight });
    };

    positionMenu();
    window.addEventListener("resize", positionMenu);
    document.addEventListener("scroll", positionMenu, true);
    return () => {
      window.removeEventListener("resize", positionMenu);
      document.removeEventListener("scroll", positionMenu, true);
    };
  }, [open, filteredEmployees.length]);

  useEffect(() => {
    if (!open) return undefined;
    searchRef.current?.focus();
    const closeOnOutsideClick = (event) => {
      if (!rootRef.current?.contains(event.target) && !menuRef.current?.contains(event.target)) {
        setOpen(false);
        setMenuPosition(null);
      }
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [open]);

  const selectManager = () => {
    onChange({ mode: "MANAGER", id: "" });
    setOpen(false);
    setQuery("");
    setMenuPosition(null);
    triggerRef.current?.focus();
  };

  const selectEmployee = (employee) => {
    onChange({ mode: "USER", id: String(employee.id) });
    setOpen(false);
    setQuery("");
    setMenuPosition(null);
    triggerRef.current?.focus();
  };

  const portalTarget = rootRef.current?.closest(".leave-modal-backdrop");

  return (
    <div className="leave-search-select" ref={rootRef}>
      <button
        type="button"
        ref={triggerRef}
        className="leave-select leave-search-select__trigger"
        aria-label="Approver"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        onClick={() => {
          setQuery("");
          setMenuPosition(null);
          setOpen((current) => !current);
        }}
      >
        <span className="leave-search-select__value">{selectedLabel}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && portalTarget && createPortal(
        <div
          ref={menuRef}
          className="leave-search-select__menu"
          style={{
            top: menuPosition?.top ?? 0,
            left: menuPosition?.left ?? 0,
            width:
              menuPosition?.width ??
              triggerRef.current?.getBoundingClientRect().width ??
              320,
            maxHeight: menuPosition?.maxHeight,
            visibility: menuPosition ? "visible" : "hidden",
          }}
        >
          <label className="leave-search-select__search-wrap">
            <Search size={16} aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              role="searchbox"
              aria-label="Search approvers"
              aria-controls={listboxId}
              placeholder="Search by name or email"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setOpen(false);
                  setMenuPosition(null);
                  triggerRef.current?.focus();
                }
              }}
              className="leave-search-select__search"
            />
          </label>
          <div
            id={listboxId}
            role="listbox"
            aria-label="Approver options"
            className="leave-search-select__options"
            style={
              menuPosition
                ? { maxHeight: menuPosition.optionsMaxHeight }
                : undefined
            }
          >
            <button
              type="button"
              role="option"
              aria-selected={mode === "MANAGER"}
              onClick={selectManager}
              className="leave-search-select__option"
            >
              <span className="leave-search-select__option-copy">
                <strong>Employee’s manager</strong>
                <small>Use each employee’s reporting manager</small>
              </span>
              {mode === "MANAGER" && <Check size={16} aria-hidden="true" />}
            </button>
            {filteredEmployees.map((employee) => {
              const selected =
                mode === "USER" && String(employee.id) === String(approverId);
              return (
                <button
                  key={employee.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => selectEmployee(employee)}
                  className="leave-search-select__option"
                >
                  <span className="leave-search-select__option-copy">
                    <strong>{employee.name}</strong>
                    <small>{employee.email}</small>
                  </span>
                  {selected && <Check size={16} aria-hidden="true" />}
                </button>
              );
            })}
            {filteredEmployees.length === 0 && (
              <div className="leave-search-select__empty">
                No employees match “{query}”.
              </div>
            )}
          </div>
        </div>,
        portalTarget,
      )}
    </div>
  );
}

export default function LeavePolicyManager({
  canManage,
  onSaved,
  compact = false,
  onManage,
}) {
  const notify = useNotify();
  const [groups, setGroups] = useState([]);
  const [legacyPolicies, setLegacyPolicies] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [teams, setTeams] = useState([]);
  const [loading, setLoading] = useState(false);
  const [optionsError, setOptionsError] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState(() => emptyDraft());
  const [saving, setSaving] = useState(false);
  const customTypeSequence = useRef(0);

  const load = useCallback(async () => {
    if (!canManage) return;
    setLoading(true);
    try {
      const [nextGroups, options, policies] = await Promise.all([
        fetchApi("/api/leave/policy-groups"),
        fetchApi("/api/leave/policy-groups/options"),
        fetchApi("/api/leave/policies"),
      ]);
      setGroups(Array.isArray(nextGroups) ? nextGroups : []);
      setLegacyPolicies(
        Array.isArray(policies)
          ? policies.filter((policy) => !policy.policyGroupId)
          : [],
      );
      setEmployees(Array.isArray(options?.employees) ? options.employees : []);
      setTeams(Array.isArray(options?.teams) ? options.teams : []);
      setOptionsError("");
    } catch (err) {
      setOptionsError(
        err?.body?.error ||
          "Could not load leave policy setup. Please try again.",
      );
    } finally {
      setLoading(false);
    }
  }, [canManage]);

  useEffect(() => {
    load();
  }, [load]);

  const openCreate = (basic = false) => {
    setEditingId(null);
    setDraft(emptyDraft(basic));
    setDialogOpen(true);
  };

  const openEdit = (group) => {
    setEditingId(group.id);
    setDraft(draftFromGroup(group));
    setDialogOpen(true);
  };

  const updateType = (type, changes) => {
    setDraft((current) => ({
      ...current,
      leaveTypes: {
        ...current.leaveTypes,
        [type]: { ...current.leaveTypes[type], ...changes },
      },
    }));
  };

  const addCustomType = () => {
    customTypeSequence.current += 1;
    const id = `custom-new-${customTypeSequence.current}`;
    setDraft((current) => ({
      ...current,
      customTypes: [...current.customTypes, { id, name: "" }],
      leaveTypes: {
        ...current.leaveTypes,
        [id]: { enabled: true, annualEntitlement: "", carryForwardCap: "" },
      },
    }));
  };

  const removeCustomType = (id) => {
    setDraft((current) => ({
      ...current,
      customTypes: current.customTypes.filter((item) => item.id !== id),
      leaveTypes: Object.fromEntries(
        Object.entries(current.leaveTypes).filter(([key]) => key !== id),
      ),
    }));
  };

  const toggleTarget = (targetId) => {
    const key = String(targetId);
    setDraft((current) => ({
      ...current,
      targetIds: current.targetIds.includes(key)
        ? current.targetIds.filter((id) => id !== key)
        : [...current.targetIds, key],
    }));
  };

  const onSubmit = async (event) => {
    event.preventDefault();
    const builtInTypes = TYPES.filter(
      ({ key }) => draft.leaveTypes[key].enabled,
    ).map(({ key }) => ({
      leaveType: key,
      annualEntitlement: Number(draft.leaveTypes[key].annualEntitlement),
      carryForwardCap:
        draft.leaveTypes[key].carryForwardCap === ""
          ? null
          : Number(draft.leaveTypes[key].carryForwardCap),
    }));
    const usedLabels = new Set(
      TYPES.filter(({ key }) => draft.leaveTypes[key].enabled).map(
        ({ label }) => label.normalize("NFKC").toLowerCase(),
      ),
    );
    const customTypes = [];
    for (const item of draft.customTypes) {
      const displayName = item.name.trim().normalize("NFKC");
      const labelKey = displayName.toLowerCase();
      if (!displayName || displayName.length > 50) {
        notify.error("Enter a custom leave type name (up to 50 characters)");
        return;
      }
      if (usedLabels.has(labelKey)) {
        notify.error("Leave type names must be unique");
        return;
      }
      usedLabels.add(labelKey);
      customTypes.push({
        leaveType: customLeaveTypeCode(displayName),
        displayName,
        annualEntitlement: Number(draft.leaveTypes[item.id].annualEntitlement),
        carryForwardCap:
          draft.leaveTypes[item.id].carryForwardCap === ""
            ? null
            : Number(draft.leaveTypes[item.id].carryForwardCap),
      });
    }
    const leaveTypes = [...builtInTypes, ...customTypes];
    if (!leaveTypes.length) {
      notify.error("Add at least one leave type");
      return;
    }
    if (draft.scopeType !== "ALL" && !draft.targetIds.length) {
      notify.error(
        draft.scopeType === "TEAM"
          ? "Select at least one team"
          : "Select at least one employee",
      );
      return;
    }
    if (draft.approverMode === "USER" && !draft.approverId) {
      notify.error("Select an approver");
      return;
    }

    const payload = {
      name: draft.name.trim(),
      scopeType: draft.scopeType,
      targetIds: draft.scopeType === "ALL" ? [] : draft.targetIds.map(Number),
      approverMode: draft.approverMode,
      approverId:
        draft.approverMode === "USER" ? Number(draft.approverId) : null,
      leaveTypes,
    };
    setSaving(true);
    try {
      await fetchApi(
        editingId
          ? `/api/leave/policy-groups/${editingId}`
          : "/api/leave/policy-groups",
        {
          method: editingId ? "PUT" : "POST",
          body: JSON.stringify(payload),
        },
      );
      notify.success("Leave policy saved and activated");
      setDialogOpen(false);
      await load();
      onSaved?.();
    } catch (err) {
      notify.error(err?.body?.error || "Could not save leave policy");
    } finally {
      setSaving(false);
    }
  };

  if (!canManage) return null;

  const policyEntries = [
    ...groups.flatMap((group) =>
      (group.policies || []).map((policy) => ({
        ...policy,
        groupName: group.name,
      })),
    ),
    ...legacyPolicies,
  ];
  const policyCount = groups.length + legacyPolicies.length;

  return (
    <div
      className={`leave-policy-manager${compact ? " leave-policy-manager--compact" : ""}`}
    >
      <div className="leave-policy-manager__header">
        <div className="leave-policy-manager__header-copy">
          <span className="leave-panel__icon">
            <Layers size={21} aria-hidden="true" />
          </span>
          <div>
            <h2>Leave Policies</h2>
            <p>
              {compact
                ? "Create and manage leave policies for your organization."
                : "Set your organization’s allowed leave days and assignment rules."}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => openCreate()}
          className="leave-button"
        >
          <Plus size={16} aria-hidden="true" /> Create Policy
        </button>
      </div>

      {loading ? (
        <div className="leave-loading" role="status">
          Loading leave policies…
        </div>
      ) : optionsError ? (
        <div role="alert" className="leave-empty-state">
          {optionsError}
        </div>
      ) : policyEntries.length === 0 ? (
        <div className="leave-empty-state">
          <strong>No leave policy is active.</strong>
          Add your organization&apos;s approved leave days and assign the policy
          to staff.
          <div style={{ marginTop: 13 }}>
            <button
              type="button"
              onClick={() => openCreate(true)}
              className="leave-button"
            >
              <Plus size={16} aria-hidden="true" /> Create a basic leave policy
            </button>
          </div>
        </div>
      ) : compact ? (
        <div className="leave-policy-summary">
          <div className="leave-policy-summary__top">
            <div>
              <h3>Existing leave policies</h3>
              <p>Policies available for leave requests and approvals.</p>
            </div>
            <span className="leave-policy-summary__count">
              <Layers size={14} aria-hidden="true" /> {policyCount}{" "}
              {policyCount === 1 ? "Policy" : "Policies"}
            </span>
          </div>
          <ul className="leave-policy-summary__list">
            {policyEntries.slice(0, 4).map((policy) => (
              <li key={policy.id}>
                <strong>{policy.groupName || policy.name}</strong> ·{" "}
                {leaveTypeLabel(policy)}: {policy.annualEntitlement} days/year
              </li>
            ))}
          </ul>
          {onManage && (
            <button
              type="button"
              className="leave-policy-summary__link"
              onClick={onManage}
            >
              View and manage policies{" "}
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        <div>
          {groups.length > 0 && (
            <div className="leave-policy-grid">
              {groups.map((group) => {
                const approverName =
                  group.approverMode === "MANAGER"
                    ? "Employee’s manager"
                    : group.approver?.name ||
                      employees.find((person) => person.id === group.approverId)
                        ?.name ||
                      "Selected approver";
                return (
                  <article key={group.id} className="leave-policy-card">
                    <div className="leave-policy-card__head">
                      <div style={{ minWidth: 0 }}>
                        <h4>{group.name}</h4>
                        <span className="leave-policy-card__meta">
                          Active · {formatScope(group, employees, teams)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => openEdit(group)}
                        aria-label={`Edit ${group.name}`}
                        className="leave-button leave-button--secondary"
                      >
                        <Pencil size={14} aria-hidden="true" /> Edit
                      </button>
                    </div>
                    <ul className="leave-policy-card__types">
                      {(group.policies || []).map((policy) => (
                        <li key={policy.id}>
                          {leaveTypeLabel(policy)}: {policy.annualEntitlement}{" "}
                          days/year
                          {policy.carryForwardCap != null
                            ? ` · carry-forward cap ${policy.carryForwardCap} days`
                            : ""}
                        </li>
                      ))}
                    </ul>
                    <div className="leave-policy-card__approver">
                      Approver: {approverName}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          {legacyPolicies.length > 0 && (
            <section
              aria-label="Existing standalone leave policies"
              className="leave-policy-legacy"
            >
              <h4>Existing leave policies</h4>
              <p>
                These policies remain available to all staff. Create a grouped
                policy to set team assignments and approvers.
              </p>
              <ul>
                {legacyPolicies.map((policy) => (
                  <li key={policy.id}>
                    {policy.name} · {leaveTypeLabel(policy)}:{" "}
                    {policy.annualEntitlement} days/year
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {dialogOpen && (
        <div className="leave-modal-backdrop">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="leave-policy-title"
            className="leave-modal"
          >
            <h2 id="leave-policy-title">
              {editingId ? "Edit Leave Policy" : "Create Leave Policy"}
            </h2>
            <p className="leave-modal__intro">
              Configure your organization’s allowances according to the
              applicable state and establishment rules.
            </p>
            <form onSubmit={onSubmit}>
              <div className="leave-modal__fields">
                <label className="leave-field">
                  Policy name
                  <input
                    required
                    maxLength={100}
                    value={draft.name}
                    onChange={(event) =>
                      setDraft({ ...draft, name: event.target.value })
                    }
                    aria-label="Policy name"
                    className="leave-input"
                  />
                </label>

                <fieldset className="leave-modal__fieldset">
                  <legend>Leave types and allowed days</legend>
                  <div className="leave-modal__type-list">
                    {TYPES.map(({ key, label }) => {
                      const type = draft.leaveTypes[key];
                      return (
                        <div key={key} className="leave-modal__type-row">
                          <label className="leave-modal__checkbox">
                            <input
                              type="checkbox"
                              checked={type.enabled}
                              onChange={(event) =>
                                updateType(key, {
                                  enabled: event.target.checked,
                                })
                              }
                              aria-label={`Include ${label}`}
                            />
                            {label}
                          </label>
                          {type.enabled && (
                            <>
                              <label className="leave-field">
                                Allowed days per year
                                <input
                                  required
                                  type="number"
                                  min="0"
                                  max="365"
                                  step="1"
                                  value={type.annualEntitlement}
                                  onChange={(event) =>
                                    updateType(key, {
                                      annualEntitlement: event.target.value,
                                    })
                                  }
                                  aria-label={`${label} allowed days`}
                                  className="leave-input"
                                />
                              </label>
                              <label className="leave-field">
                                Carry-forward cap (optional)
                                <input
                                  type="number"
                                  min="0"
                                  max="365"
                                  step="1"
                                  value={type.carryForwardCap}
                                  onChange={(event) =>
                                    updateType(key, {
                                      carryForwardCap: event.target.value,
                                    })
                                  }
                                  aria-label={`${label} carry-forward cap`}
                                  className="leave-input"
                                />
                              </label>
                            </>
                          )}
                        </div>
                      );
                    })}
                    {draft.customTypes.map(({ id, name }) => {
                      const type = draft.leaveTypes[id];
                      return (
                        <div
                          key={id}
                          className="leave-modal__type-row leave-modal__type-row--custom"
                        >
                          <label className="leave-field">
                            Custom leave type
                            <input
                              required
                              maxLength={50}
                              value={name}
                              onChange={(event) => {
                                const nextName = event.target.value;
                                setDraft((current) => ({
                                  ...current,
                                  customTypes: current.customTypes.map(
                                    (item) =>
                                      item.id === id
                                        ? { ...item, name: nextName }
                                        : item,
                                  ),
                                }));
                              }}
                              aria-label="Custom leave type name"
                              className="leave-input"
                            />
                          </label>
                          <label className="leave-field">
                            Allowed days per year
                            <input
                              required
                              type="number"
                              min="0"
                              max="365"
                              step="1"
                              value={type.annualEntitlement}
                              onChange={(event) =>
                                updateType(id, {
                                  annualEntitlement: event.target.value,
                                })
                              }
                              aria-label={`${name || "Custom leave type"} allowed days`}
                              className="leave-input"
                            />
                          </label>
                          <label className="leave-field">
                            Carry-forward cap (optional)
                            <input
                              type="number"
                              min="0"
                              max="365"
                              step="1"
                              value={type.carryForwardCap}
                              onChange={(event) =>
                                updateType(id, {
                                  carryForwardCap: event.target.value,
                                })
                              }
                              aria-label={`${name || "Custom leave type"} carry-forward cap`}
                              className="leave-input"
                            />
                          </label>
                          <button
                            type="button"
                            className="leave-button leave-button--secondary leave-modal__remove-type"
                            aria-label={`Remove ${name || "custom leave type"}`}
                            onClick={() => removeCustomType(id)}
                          >
                            <X size={15} aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    className="leave-button leave-button--secondary leave-modal__add-type"
                    onClick={addCustomType}
                  >
                    <Plus size={15} aria-hidden="true" /> Add leave type
                  </button>
                </fieldset>

                <div className="leave-modal__split">
                  <label className="leave-field">
                    Applies to
                    <select
                      value={draft.scopeType}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          scopeType: event.target.value,
                          targetIds: [],
                        })
                      }
                      aria-label="Applies to"
                      className="leave-select"
                    >
                      <option value="ALL">All staff</option>
                      <option value="TEAM">Selected team(s)</option>
                      <option value="EMPLOYEE">Selected employees</option>
                    </select>
                  </label>
                  <div className="leave-field">
                    Approver
                    <SearchableApproverSelect
                      employees={employees}
                      mode={draft.approverMode}
                      approverId={draft.approverId}
                      onChange={({ mode, id }) =>
                        setDraft({
                          ...draft,
                          approverMode: mode,
                          approverId: id,
                        })
                      }
                    />
                  </div>
                </div>

                {draft.scopeType !== "ALL" && (
                  <fieldset className="leave-modal__fieldset">
                    <legend>
                      {draft.scopeType === "TEAM"
                        ? "Choose teams"
                        : "Choose employees"}
                    </legend>
                    <div className="leave-modal__targets">
                      {(draft.scopeType === "TEAM" ? teams : employees).map(
                        (item) => (
                          <label key={item.id} className="leave-modal__target">
                            <input
                              type="checkbox"
                              checked={draft.targetIds.includes(
                                String(item.id),
                              )}
                              onChange={() => toggleTarget(item.id)}
                            />
                            <span>{item.name}</span>
                          </label>
                        ),
                      )}
                    </div>
                    {(draft.scopeType === "TEAM" ? teams : employees).length ===
                      0 && (
                      <p className="leave-modal__intro">
                        No active{" "}
                        {draft.scopeType === "TEAM" ? "teams" : "employees"} are
                        available.
                      </p>
                    )}
                  </fieldset>
                )}
              </div>

              <div className="leave-modal__footer">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setDialogOpen(false)}
                  className="leave-button leave-button--secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || !!optionsError}
                  className="leave-button"
                >
                  {saving ? "Saving…" : "Save & Activate"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
