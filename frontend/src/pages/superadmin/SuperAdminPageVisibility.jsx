import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Eye, RefreshCw, Search, ShieldCheck, X } from "lucide-react";
import { superAdminFetch } from "../../utils/superAdminApi";
import "./super-admin.css";

const REQUIRED_PAGE_PATHS = new Set(["/home", "/dashboard", "/wellness", "/travel"]);
const UI_HIDDEN_PAGE_PATHS = new Set(["/home", "/notification-settings", "/notifications"]);
const GENERIC_UI_HIDDEN_PAGE_PATHS = new Set([
  "/contacts", "/workflows", "/sequences", "/web-visitors", "/ab-tests", "/chatbots",
  "/social", "/playbooks", "/sla", "/contracts", "/admin/csp-violations", "/admin/status",
  "/commission-profiles", "/commission-data", "/channels", "/industry-templates",
  "/signatures", "/document-templates", "/projects",
]);

function visibleCatalog(result) {
  const pages = Array.isArray(result?.pages) ? result.pages : [];
  return pages.filter((page) => (
    !UI_HIDDEN_PAGE_PATHS.has(page.path)
    && (result?.vertical !== "generic" || !GENERIC_UI_HIDDEN_PAGE_PATHS.has(page.path))
  ));
}

function verticalLabel(vertical) {
  if (vertical === "wellness") return "Wellness";
  if (vertical === "travel") return "Travel";
  return "Generic CRM";
}

export default function SuperAdminPageVisibility() {
  const [tenants, setTenants] = useState([]);
  const [visibilityByTenant, setVisibilityByTenant] = useState({});
  const [hiddenPathsByTenant, setHiddenPathsByTenant] = useState({});
  const [dirtyTenantIds, setDirtyTenantIds] = useState(new Set());
  const [verticalFilter, setVerticalFilter] = useState("generic");
  const [moduleVisibilityFilter, setModuleVisibilityFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const requestSequence = useRef(0);

  const loadMatrix = useCallback(async () => {
    const requestId = ++requestSequence.current;
    setLoading(true);
    setMessage("");
    try {
      const result = await superAdminFetch("/tenant-management/tenants");
      const rows = Array.isArray(result?.tenants) ? result.tenants : [];
      const responses = await Promise.allSettled(rows.map((tenant) => (
        superAdminFetch(`/tenant-management/tenants/${tenant.tenantId}/page-visibility`)
      )));
      if (requestId !== requestSequence.current) return;

      const nextVisibility = {};
      const nextHiddenPaths = {};
      let failedCount = 0;
      responses.forEach((response, index) => {
        const id = String(rows[index].tenantId);
        if (response.status === "fulfilled") {
          nextVisibility[id] = response.value;
          nextHiddenPaths[id] = new Set(Array.isArray(response.value?.hiddenPaths) ? response.value.hiddenPaths : []);
        } else {
          failedCount += 1;
        }
      });
      setTenants(rows);
      setVisibilityByTenant(nextVisibility);
      setHiddenPathsByTenant(nextHiddenPaths);
      setDirtyTenantIds(new Set());
      if (failedCount) setMessage(`Could not load page visibility for ${failedCount} organization${failedCount === 1 ? "" : "s"}.`);
    } catch (error) {
      if (requestId === requestSequence.current) setMessage(error.message || "Failed to load organizations.");
    } finally {
      if (requestId === requestSequence.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMatrix();
    return () => { requestSequence.current += 1; };
  }, [loadMatrix]);

  const filteredTenants = useMemo(
    () => tenants.filter((tenant) => tenant.vertical === verticalFilter),
    [tenants, verticalFilter],
  );

  const moduleColumns = useMemo(() => {
    const term = search.trim().toLowerCase();
    const byPath = new Map();
    filteredTenants.forEach((tenant) => {
      visibleCatalog(visibilityByTenant[String(tenant.tenantId)]).forEach((page) => {
        if (!byPath.has(page.path)) byPath.set(page.path, page);
      });
    });
    return Array.from(byPath.values()).filter((page) => {
      const matchesSearch = !term || [page.label, page.path, page.category, page.description]
        .filter(Boolean).join(" ").toLowerCase().includes(term);
      if (!matchesSearch || moduleVisibilityFilter === "all") return matchesSearch;

      let hasChecked = false;
      let hasUnchecked = false;
      filteredTenants.forEach((tenant) => {
        const id = String(tenant.tenantId);
        const available = visibleCatalog(visibilityByTenant[id]).some((item) => item.path === page.path);
        if (!available) return;
        if ((hiddenPathsByTenant[id] || new Set()).has(page.path)) hasUnchecked = true;
        else hasChecked = true;
      });
      return moduleVisibilityFilter === "checked" ? hasChecked : hasUnchecked;
    });
  }, [filteredTenants, hiddenPathsByTenant, moduleVisibilityFilter, search, visibilityByTenant]);

  const availablePathsByTenant = useMemo(() => {
    const result = {};
    filteredTenants.forEach((tenant) => {
      result[String(tenant.tenantId)] = new Set(
        visibleCatalog(visibilityByTenant[String(tenant.tenantId)]).map((page) => page.path),
      );
    });
    return result;
  }, [filteredTenants, visibilityByTenant]);

  const toggleModuleForAll = (path) => {
    if (REQUIRED_PAGE_PATHS.has(path)) return;
    const eligibleIds = filteredTenants
      .map((tenant) => String(tenant.tenantId))
      .filter((id) => availablePathsByTenant[id]?.has(path));
    const allChecked = eligibleIds.length > 0
      && eligibleIds.every((id) => !(hiddenPathsByTenant[id] || new Set()).has(path));
    const changedIds = eligibleIds.filter((id) => (
      (hiddenPathsByTenant[id] || new Set()).has(path) !== allChecked
    ));

    setHiddenPathsByTenant((current) => {
      const next = { ...current };
      eligibleIds.forEach((id) => {
        const paths = new Set(current[id] || []);
        if (allChecked) paths.add(path);
        else paths.delete(path);
        next[id] = paths;
      });
      return next;
    });
    if (changedIds.length) {
      setDirtyTenantIds((current) => {
        const next = new Set(current);
        changedIds.forEach((id) => next.add(id));
        return next;
      });
    }
  };

  const togglePage = (tenantId, path) => {
    const id = String(tenantId);
    setHiddenPathsByTenant((current) => {
      const nextPaths = new Set(current[id] || []);
      if (nextPaths.has(path)) nextPaths.delete(path);
      else nextPaths.add(path);
      return { ...current, [id]: nextPaths };
    });
    setDirtyTenantIds((current) => new Set(current).add(id));
  };

  const save = async () => {
    if (saving || dirtyTenantIds.size === 0) return;
    const ids = Array.from(dirtyTenantIds);
    setSaving(true);
    setMessage("");
    try {
      await Promise.all(ids.map((id) => superAdminFetch(
        `/tenant-management/tenants/${id}/page-visibility`,
        { method: "PUT", body: JSON.stringify({ hiddenPaths: Array.from(hiddenPathsByTenant[id] || []) }) },
      )));
      setDirtyTenantIds(new Set());
      setMessage(`Page visibility updated for ${ids.length} organization${ids.length === 1 ? "" : "s"}.`);
      ids.forEach((tenantId) => {
        window.dispatchEvent(new CustomEvent("sidebar:pages-changed", { detail: { tenantId } }));
        window.dispatchEvent(new CustomEvent("tenant:page-visibility-changed", { detail: { tenantId } }));
      });
      try {
        localStorage.setItem("globuscrm:tenant-page-visibility-updated", JSON.stringify({ tenantIds: ids, at: Date.now() }));
      } catch {
        // Cross-tab storage notification is optional; in-window events still fire.
      }
    } catch (error) {
      setMessage(error.message || "Failed to save page visibility.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="super-admin-page-visibility page-visibility-matrix-page">
      <header className="super-admin-page-visibility__title-row">
        <div>
          <h1 className="super-admin-page-visibility__title"><Eye size={22} aria-hidden="true" /> Organization Page Visibility</h1>
          <p className="super-admin-page-visibility__description">
            Choose which CRM pages each organization can use. Hidden pages are removed from navigation, global page search, and tenant role-permission mapping for every user in that organization.
          </p>
        </div>
        <button type="button" className="super-admin-page-visibility__refresh" onClick={loadMatrix} disabled={loading || saving} aria-label="Refresh page visibility" title="Refresh">
          <RefreshCw size={16} />
        </button>
      </header>

      {message && <div className={`super-admin-page-visibility__message ${/failed|could not|error/i.test(message) ? "is-error" : "is-success"}`} role="status">{message}</div>}

      <section className="page-visibility-matrix-shell" aria-label="Organization page visibility matrix">
        <div className="page-visibility-matrix-toolbar">
          <label>
            <span>Filter by vertical</span>
            <select aria-label="Filter organizations by vertical" value={verticalFilter} onChange={(event) => setVerticalFilter(event.target.value)}>
              <option value="generic">Generic CRM</option>
              <option value="wellness">Wellness</option>
              <option value="travel">Travel</option>
            </select>
          </label>
          <label>
            <span>Module visibility</span>
            <select aria-label="Filter modules by visibility" value={moduleVisibilityFilter} onChange={(event) => setModuleVisibilityFilter(event.target.value)}>
              <option value="all">All modules</option>
              <option value="checked">Checked modules</option>
              <option value="unchecked">Unchecked modules</option>
            </select>
          </label>
          <div className="page-visibility-matrix-toolbar__summary"><strong>{filteredTenants.length}</strong> organizations · <strong>{moduleColumns.length}</strong> modules</div>
          <div className="super-admin-page-visibility__search-control">
            <Search size={15} aria-hidden="true" />
            <input aria-label="Search modules" placeholder="Search modules..." value={search} onChange={(event) => setSearch(event.target.value)} />
            {search && <button type="button" className="super-admin-page-visibility__clear-search" onClick={() => setSearch("")} aria-label="Clear module search"><X size={15} /></button>}
          </div>
        </div>

        <div className="page-visibility-matrix-scroll">
          {loading ? <div className="super-admin-page-visibility__empty">Loading page visibility...</div> : filteredTenants.length === 0 ? <div className="super-admin-page-visibility__empty">No organizations match this vertical.</div> : (
            <table className="page-visibility-matrix">
              <thead>
                <tr>
                  <th scope="col" className="page-visibility-matrix__organization-heading">Organization</th>
                  {moduleColumns.map((page) => {
                    const availableIds = filteredTenants
                      .map((tenant) => String(tenant.tenantId))
                      .filter((id) => availablePathsByTenant[id]?.has(page.path));
                    const allChecked = availableIds.length > 0
                      && availableIds.every((id) => !(hiddenPathsByTenant[id] || new Set()).has(page.path));
                    return (
                      <th scope="col" key={page.path} title={`${page.label} · ${page.path}`}>
                        <label className="page-visibility-matrix__module-heading">
                          <input
                            type="checkbox"
                            checked={allChecked}
                            disabled={saving || REQUIRED_PAGE_PATHS.has(page.path) || availableIds.length === 0}
                            onChange={() => toggleModuleForAll(page.path)}
                            aria-label={`Toggle ${page.label} for all organizations`}
                          />
                          <span><strong>{page.label}</strong><small>{page.path}</small></span>
                        </label>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {filteredTenants.map((tenant) => {
                  const id = String(tenant.tenantId);
                  const availablePaths = availablePathsByTenant[id] || new Set();
                  const hiddenPaths = hiddenPathsByTenant[id] || new Set();
                  return (
                    <tr key={id}>
                      <th scope="row" className="page-visibility-matrix__organization-cell"><strong>{tenant.organization}</strong><small>{verticalLabel(tenant.vertical)}</small></th>
                      {moduleColumns.map((page) => {
                        const available = availablePaths.has(page.path);
                        const required = available && REQUIRED_PAGE_PATHS.has(page.path);
                        const checked = available && !hiddenPaths.has(page.path);
                        return (
                          <td key={page.path} className={!available ? "is-unavailable" : checked ? "is-enabled" : "is-hidden"}>
                            {available ? (
                              <label title={required ? "Required landing page" : `${checked ? "Hide" : "Show"} ${page.label} for ${tenant.organization}`}>
                                <input type="checkbox" checked={checked} disabled={required || saving} onChange={() => togglePage(id, page.path)} aria-label={`${tenant.organization} ${page.label} visibility`} />
                                {required && <ShieldCheck size={14} aria-label="Required fallback page" />}
                              </label>
                            ) : <span aria-label={`${page.label} unavailable`}>—</span>}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <footer className="page-visibility-matrix-footer">
          <span>{dirtyTenantIds.size ? `${dirtyTenantIds.size} organization${dirtyTenantIds.size === 1 ? "" : "s"} changed` : "No unsaved changes"}</span>
          <button type="button" onClick={save} disabled={loading || saving || dirtyTenantIds.size === 0}>{saving ? "Saving..." : "Save Visibility"}</button>
        </footer>
      </section>
    </div>
  );
}
