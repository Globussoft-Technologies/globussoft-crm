import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw, Search, SlidersHorizontal, Trash2 } from 'lucide-react';
import { fetchApi } from '../utils/api';
import { useNotify } from '../utils/notify';
import { usePermissions } from '../hooks/usePermissions';
import './LeadTrash.css';

const DEFAULT_COLUMNS = ['name', 'phone', 'email', 'company', 'status', 'deletedAt'];
const FALLBACK_COLUMNS = DEFAULT_COLUMNS.map((key) => ({ key, label: key === 'deletedAt' ? 'Deleted on' : key[0].toUpperCase() + key.slice(1) }));
const MERGE_FIELD_LABELS = {
  name: 'Name', email: 'Email', phone: 'Phone', whatsappPhone: 'WhatsApp Number',
  company: 'Company', title: 'Job Title', status: 'Status', lifecycleStageKey: 'Lifecycle Stage',
  source: 'Source', medium: 'Medium', note: 'Note', tagsJson: 'Tags', aiScore: 'Lead Score',
  callifiedCampaignId: 'Callified Campaign', callifiedLeadStatus: 'Callified Status',
  callifiedLeadStatusReason: 'Callified Status Reason', interestedPlotArea: 'Interested Plot Area',
  industry: 'Industry', companySize: 'Company Size', linkedin: 'LinkedIn', website: 'Website',
  facebookUrl: 'Facebook', githubUrl: 'GitHub', twitterUrl: 'Twitter',
  firstTouchSource: 'First Touch Source', lastTouchSource: 'Last Touch Source',
  birthDate: 'Birth Date', anniversary: 'Anniversary', gst: 'GSTIN', stateCode: 'State',
  billingStateCode: 'Billing State', subBrand: 'Sub Brand',
};
const TRACKING_LABELS = {
  webForm: 'Web Form', utm_medium: 'UTM Medium', utm_source: 'UTM Source',
  utm_campaign: 'UTM Campaign', utm_id: 'UTM ID', utm_term: 'UTM Term',
  utm_content: 'UTM Content', fbp: 'FBP', fbc: 'FBC', gclid: 'Google Click ID',
  gbraid: 'Google Braid ID', wbraid: 'Google Wbraid ID', fbclid: 'Meta Click ID',
  pageUrl: 'Page URL', pageTitle: 'Page Title', pageSource: 'Page Source',
  referrerUrl: 'Referrer URL', landingPageUrl: 'Landing Page URL',
  currentDomain: 'Current Domain', formName: 'Form Name / ID', location: 'Location',
  submittedAt: 'Submission Timestamp', browser: 'Browser',
  operatingSystem: 'Operating System', deviceType: 'Device Type',
};
function mergeFields(active, trash) {
  const fields = [
    { key: 'leadId', label: 'Lead ID', active: active.id, trash: trash.id, readOnly: true },
    ...Object.keys(MERGE_FIELD_LABELS).map((key) => ({ key, label: MERGE_FIELD_LABELS[key], active: active[key], trash: trash[key] })),
    { key: 'firstName', label: 'First Name', active: active.name?.split(/\s+/)[0], trash: trash.name?.split(/\s+/)[0], readOnly: true },
    { key: 'lastName', label: 'Last Name', active: active.name?.split(/\s+/).slice(1).join(' '), trash: trash.name?.split(/\s+/).slice(1).join(' '), readOnly: true },
    { key: 'createdAt', label: 'Created', active: active.createdAt, trash: trash.createdAt, readOnly: true },
    { key: 'updatedAt', label: 'Last Updated', active: active.updatedAt, trash: trash.updatedAt, readOnly: true },
  ];
  const activeImport = (() => { try { return JSON.parse(active.genericImportDataJson || '{}') || {}; } catch { return {}; } })();
  const trashImport = (() => { try { return JSON.parse(trash.genericImportDataJson || '{}') || {}; } catch { return {}; } })();
  const activeTracking = active.tracking || {};
  const trashTracking = trash.tracking || {};
  for (const key of new Set([...Object.keys(activeTracking), ...Object.keys(trashTracking)])) {
    if (key === '__restoreTracking') continue;
    fields.push({ key: `tracking:${key}`, label: TRACKING_LABELS[key] || key.replace(/([A-Z])/g, ' $1'),
      active: activeTracking[key], trash: trashTracking[key] });
  }
  for (const key of new Set([...Object.keys(activeImport), ...Object.keys(trashImport)])) {
    if (key === '__restoreTracking' || Object.hasOwn(activeTracking, key) || Object.hasOwn(trashTracking, key)) continue;
    fields.push({ key: `import:${key}`, label: `Imported: ${key}`, active: activeImport[key], trash: trashImport[key] });
  }
  for (const key of new Set([...Object.keys(active.customFields || {}), ...Object.keys(trash.customFields || {})])) {
    fields.push({ key: `custom:${key}`, label: `Custom: ${key}`, active: active.customFields?.[key], trash: trash.customFields?.[key] });
  }
  return fields.filter(({ active: activeValue, trash: trashValue }) => hasMergeValue(activeValue) || hasMergeValue(trashValue));
}
function hasMergeValue(value) {
  if (value == null || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}
function mergeValue(value, key) {
  if (value == null || value === '') return '—';
  if (Array.isArray(value)) return value.join(', ') || '—';
  if (typeof value === 'object') return JSON.stringify(value);
  if (key === 'status' && value === 'Lead') return 'New';
  if (['createdAt', 'updatedAt', 'submittedAt', 'birthDate', 'anniversary'].includes(key) && !Number.isNaN(new Date(value).getTime())) return new Date(value).toLocaleString();
  if (typeof value === 'string' && /<[^>]+>/.test(value)) {
    const plain = new DOMParser().parseFromString(value, 'text/html').body.textContent?.trim();
    return plain || '—';
  }
  return String(value);
}
function latestLeadNote(lead) {
  const latest = (lead?.activities || [])
    .filter((activity) => activity.type === 'Note' && activity.description)
    .reduce((current, activity) => !current || new Date(activity.createdAt) > new Date(current.createdAt) ? activity : current, null);
  return latest?.description || lead?.note || lead?.description || null;
}
const TRACKING_COLUMNS = new Set([
  'pageUrl', 'pageTitle', 'pageSource', 'referrerUrl', 'landingPageUrl',
  'currentDomain', 'formName', 'location', 'utm_source', 'utm_medium',
  'utm_campaign', 'utm_id', 'utm_term', 'utm_content', 'gclid', 'gbraid',
  'wbraid', 'fbclid', 'fbc', 'fbp', 'campaign_id', 'adset_id', 'ad_id',
  'campaign_name', 'adset_name', 'ad_name', 'placement', 'site_source_name',
  'submittedAt', 'browser', 'operatingSystem', 'deviceType',
]);
function trashTrackingMetadata(lead) {
  const submission = lead.webFormSubmissions?.[0];
  let tracking = {};
  try {
    const payload = typeof submission?.payloadJson === 'string'
      ? JSON.parse(submission.payloadJson) : submission?.payloadJson;
    tracking = payload?._meta?.tracking || {};
  } catch { /* Keep the contact and touchpoint values if old payload JSON is invalid. */ }
  const imported = lead.genericImportData || {};
  const restored = imported.__restoreTracking || {};
  const metadata = { ...imported, ...tracking, ...restored };
  const touchpoint = lead.touchpoints?.[0];
  return {
    ...metadata,
    utm_source: metadata.utm_source || touchpoint?.source || '',
    utm_medium: metadata.utm_medium || touchpoint?.medium || '',
    utm_campaign: metadata.utm_campaign || touchpoint?.utmCampaign || '',
    utm_term: metadata.utm_term || touchpoint?.utmTerm || '',
    utm_content: metadata.utm_content || touchpoint?.utmContent || '',
    ...restored,
  };
}
function columnValue(lead, key) {
  const tracking = TRACKING_COLUMNS.has(key) ? trashTrackingMetadata(lead) : null;
  const value = key.startsWith('cf_') ? lead.customFields?.[key.slice(3)]
    : key === 'firstName' ? lead.name?.split(/\s+/)[0]
      : key === 'lastName' ? lead.name?.split(/\s+/).slice(1).join(' ')
        : key === 'lastUpdated' ? lead.updatedAt
          : key === 'assignedTo' ? lead.assignedTo?.name || lead.assignedToId
            : key === 'createdBy' ? lead.createdBy?.name || lead.createdBy?.email
              : key === 'updatedBy' ? lead.updatedBy?.name || lead.updatedBy?.email
                : key === 'id' ? lead.id
                  : key === 'webForm' ? lead.genericImportData?.__restoreTracking?.webForm || lead.webFormSubmissions?.[0]?.webForm?.name || lead.genericImportData?.webForm || lead.genericImportData?.formName || (['website-form', 'Landing Page'].includes(lead.source) ? 'Landing Page' : '')
                    : tracking ? (tracking[key] || (key === 'landingPageUrl' ? tracking.landing_page : key === 'referrerUrl' ? tracking.referrer : '') || (key === 'submittedAt' ? lead.webFormSubmissions?.[0]?.submittedAt : ''))
            : key === 'tags' ? lead.tags
              : lead[key] ?? lead.genericImportData?.[key];
  if (value == null || value === '') return '—';
  if (['createdAt', 'updatedAt', 'lastUpdated', 'deletedAt', 'submittedAt', 'birthDate', 'anniversary'].includes(key)) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
  }
  if (Array.isArray(value)) return value.join(', ') || '—';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function trashListParams({ page, limit, search, dateFilter, dateFrom, dateTo, groupEmail = false }) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit), search });
  if (groupEmail) params.set('groupEmail', '1');
  if (dateFilter === 'today' || dateFilter === 'last7') {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    if (dateFilter === 'last7') from.setDate(from.getDate() - 6);
    params.set('deletedFrom', from.toISOString());
  } else if (dateFilter === 'custom') {
    if (dateFrom) params.set('deletedFrom', new Date(`${dateFrom}T00:00:00`).toISOString());
    if (dateTo) {
      const end = new Date(`${dateTo}T00:00:00`);
      end.setDate(end.getDate() + 1);
      params.set('deletedBefore', end.toISOString());
    }
  }
  return params;
}

export default function LeadTrash() {
  const notify = useNotify();
  const { hasPermission } = usePermissions();
  const canRestore = hasPermission('lead_trash', 'update');
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [leadTotal, setLeadTotal] = useState(0);
  const [expandedGroups, setExpandedGroups] = useState(() => new Set());
  const [groupChoice, setGroupChoice] = useState(null);
  const [manualGroups, setManualGroups] = useState(() => new Set());
  const [page, setPage] = useState(1);
  const [busyId, setBusyId] = useState(null);
  const [restoreProgress, setRestoreProgress] = useState(null);
  const [selectedIds, setSelectedIds] = useState([]);
  const [loadingAll, setLoadingAll] = useState(false);
  const [restoreConflict, setRestoreConflict] = useState(null);
  const [fieldSources, setFieldSources] = useState({});
  const [columns, setColumns] = useState(FALLBACK_COLUMNS);
  const [viewOpen, setViewOpen] = useState(false);
  const [density, setDensity] = useState('comfortable');
  const [visibleColumns, setVisibleColumns] = useState(DEFAULT_COLUMNS);
  const [draftColumns, setDraftColumns] = useState(DEFAULT_COLUMNS);
  const [fieldSearch, setFieldSearch] = useState('');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(10);
  const [dateFilter, setDateFilter] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const tableViewportRef = useRef(null);
  const horizontalScrollRef = useRef(null);
  const shownColumns = visibleColumns.map((key) => columns.find((column) => column.key === key)).filter(Boolean);
  const middleColumns = shownColumns.filter(({ key }) => key !== 'name');
  const pageLeads = items.flatMap((lead) => [lead, ...(lead.emailGroupChildren || [])]);
  const tableRows = items.flatMap((lead) => [
    { lead, child: false },
    ...(expandedGroups.has(lead.id) ? (lead.emailGroupChildren || []).map((member) => ({ lead: member, child: true })) : []),
  ]);
  const allPageSelected = pageLeads.length > 0 && pageLeads.every((lead) => selectedIds.includes(lead.id));
  const selectedCount = selectedIds.length;
  const middleWidth = middleColumns.reduce((width, { key }) => width + (key === 'email' ? 300 : 180), 0);
  const syncTableScroll = (event) => {
    if (!horizontalScrollRef.current) return;
    const table = event.currentTarget;
    const track = horizontalScrollRef.current;
    const tableMax = table.scrollWidth - table.clientWidth;
    const trackMax = track.scrollWidth - track.clientWidth;
    track.scrollLeft = tableMax > 0 ? table.scrollLeft * trackMax / tableMax : 0;
  };
  const syncHorizontalScroll = (event) => {
    if (!tableViewportRef.current) return;
    const track = event.currentTarget;
    const table = tableViewportRef.current;
    const trackMax = track.scrollWidth - track.clientWidth;
    const tableMax = table.scrollWidth - table.clientWidth;
    table.scrollLeft = trackMax > 0 ? track.scrollLeft * tableMax / trackMax : 0;
  };
  const moveColumns = (direction) => {
    if (horizontalScrollRef.current) horizontalScrollRef.current.scrollLeft += direction * 240;
  };

  useEffect(() => {
    let active = true;
    fetchApi('/api/table-column-prefs/leadTrash', { silent: true }).then((result) => {
      if (!active || !Array.isArray(result?.availableColumns)) return;
      setColumns(result.availableColumns);
      if (Array.isArray(result.visible)) {
        setVisibleColumns(result.visible);
        setDraftColumns(result.visible);
      }
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  const load = useCallback(async () => {
    try {
      const params = trashListParams({ page, limit, search, dateFilter, dateFrom, dateTo, groupEmail: true });
      const result = await fetchApi(`/api/contacts/trash/list?${params}`);
      setItems(result.items || []);
      setTotal(result.total || 0);
      setLeadTotal(result.leadTotal ?? result.total ?? 0);
    } catch (error) {
      notify.error(error.message || 'Failed to load deleted leads');
    }
  }, [page, limit, search, dateFilter, dateFrom, dateTo, notify]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    setSelectedIds([]);
  }, [search, dateFilter, dateFrom, dateTo]);

  const restoreAll = async () => {
    if (loadingAll || restoreProgress) return;
    setLoadingAll(true);
    try {
      const leads = [];
      let nextPage = 1;
      let totalPages = 1;
      do {
        const params = trashListParams({ page: nextPage, limit: 100, search, dateFilter, dateFrom, dateTo });
        const result = await fetchApi(`/api/contacts/trash/list?${params}`, { silent: true });
        leads.push(...(result.items || []));
        totalPages = Math.ceil((result.total || 0) / 100);
        nextPage += 1;
      } while (nextPage <= totalPages);
      setLoadingAll(false);
      await restoreMany(leads);
      setSelectedIds([]);
    } catch (error) {
      notify.error(error?.message || 'Failed to restore all deleted leads');
    } finally {
      setLoadingAll(false);
    }
  };

  const restore = async (lead) => {
    setBusyId(lead.id);
    try {
      const result = await fetchApi(`/api/contacts/trash/${lead.id}/restore`, { method: 'POST', silent: true });
      setSelectedIds((current) => current.filter((id) => id !== lead.id));
      return result;
    } catch (error) {
      if (error?.data?.code === 'RESTORE_DUPLICATE_LEAD') {
        const existing = error.data.existingContact;
        let activeDetail = null;
        try { activeDetail = await fetchApi(`/api/contacts/${existing.id}`, { silent: true }); }
        catch { /* The conflict response still has the fields needed for comparison. */ }
        setRestoreConflict({ lead,
          existing: { ...existing, ...(activeDetail || {}), note: latestLeadNote(activeDetail) || existing.note },
          deleted: error.data.deletedContact || lead, matchedBy: error.data.matchedBy });
        setFieldSources({});
        return false;
      }
      notify.error(error.message || 'Failed to restore lead');
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const restoreMany = async (leads) => {
    if (restoreProgress || !leads.length) return;
    setRestoreProgress({ total: leads.length, completed: 0 });
    let restored = 0;
    try {
      for (const lead of leads) {
        const result = await restore(lead);
        if (!result) break;
        restored += 1;
        setRestoreProgress({ total: leads.length, completed: restored });
      }
      await load();
      if (restored) notify.success(`${restored} lead${restored === 1 ? '' : 's'} restored`);
    } finally {
      setRestoreProgress(null);
    }
  };

  const mergeRestoredLead = async () => {
    if (!restoreConflict) return;
    const { lead, existing } = restoreConflict;
    setBusyId(lead.id);
    try {
      await fetchApi(`/api/contacts/trash/${lead.id}/restore`, {
        method: 'POST',
        body: JSON.stringify({ updateExisting: true, existingContactId: existing.id, fieldSources }),
      });
      notify.success('Existing lead updated from trash');
      setSelectedIds((current) => current.filter((id) => id !== lead.id));
      setRestoreConflict(null);
      await load();
    } catch (error) {
      notify.error(error.message || 'Failed to update existing lead');
    } finally {
      setBusyId(null);
    }
  };

  const restoreSelected = async () => {
    await restoreMany(selectedIds.map((id) => pageLeads.find((lead) => lead.id === id) || { id }));
    setSelectedIds([]);
  };

  const applyColumns = async () => {
    try {
      const result = await fetchApi('/api/table-column-prefs/leadTrash', {
        method: 'PUT', body: JSON.stringify({ visible: draftColumns }),
      });
      setVisibleColumns(Array.isArray(result?.visible) ? result.visible : draftColumns);
      setViewOpen(false);
    } catch (error) {
      notify.error(error.message || 'Failed to save table view');
    }
  };

  return (
    <div className="lead-trash-page">
      <div className="lead-trash-heading">
        <div>
          <h1><Trash2 size={25} /> Lead Trash</h1>
          <p>Restore available deleted leads from any date. Leads permanently deleted before trash was added cannot be recovered.</p>
        </div>
        <span className="lead-trash-count">{leadTotal} deleted {leadTotal === 1 ? 'lead' : 'leads'}</span>
      </div>
      <section className="lead-trash-card" aria-label="Deleted leads">
        <div className="lead-trash-card-header"><label className="lead-trash-search"><Search size={17} /><input aria-label="Search deleted leads" placeholder="Search deleted leads..." value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} /></label><div className="lead-trash-tools">{canRestore && selectedCount > 0 && <button type="button" className="lead-trash-restore" disabled={busyId !== null || restoreProgress !== null || loadingAll} onClick={restoreSelected}><RotateCcw size={14} /> Restore selected ({selectedCount})</button>}{canRestore && leadTotal > 0 && <button type="button" className="lead-trash-restore" disabled={loadingAll || restoreProgress !== null} onClick={restoreAll}><RotateCcw size={14} /> Restore all ({leadTotal})</button>}<select className="lead-trash-date-filter" aria-label="Filter by deletion date" value={dateFilter} onChange={(event) => { setDateFilter(event.target.value); setPage(1); }}><option value="all">All dates</option><option value="today">Today</option><option value="last7">Last 7 days</option><option value="custom">Custom range</option></select>{dateFilter === 'custom' && <div className="lead-trash-date-range"><label>From <input type="date" aria-label="Deleted from" value={dateFrom} max={dateTo || undefined} onChange={(event) => { setDateFrom(event.target.value); setPage(1); }} /></label><label>To <input type="date" aria-label="Deleted to" value={dateTo} min={dateFrom || undefined} onChange={(event) => { setDateTo(event.target.value); setPage(1); }} /></label></div>}<div className="lead-trash-view-wrap">
          <button type="button" className="lead-trash-view" aria-expanded={viewOpen} onClick={() => { setDraftColumns(visibleColumns); setViewOpen(!viewOpen); }}><SlidersHorizontal size={15} /> View</button>
          {viewOpen && <div className="lead-trash-view-panel">
            <div className="lead-trash-view-label">ROW DENSITY</div>
            <div className="lead-trash-density">{['comfortable', 'compact'].map((value) => <button key={value} type="button" aria-pressed={density === value} onClick={() => setDensity(value)}>{value === 'comfortable' ? 'Comfortable' : 'Compact'}</button>)}</div>
            <input aria-label="Search fields" placeholder="Search fields" value={fieldSearch} onChange={(event) => setFieldSearch(event.target.value)} />
            <div className="lead-trash-view-label">Fields visible in table <span>{draftColumns.length}/{columns.length}</span></div>
            <div className="lead-trash-view-fields">{columns.filter(({ label }) => label.toLowerCase().includes(fieldSearch.toLowerCase())).map(({ key, label }) => <label key={key}><input type="checkbox" checked={draftColumns.includes(key)} disabled={key === 'name'} onChange={() => setDraftColumns((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key])} />{label}</label>)}</div>
            <div className="lead-trash-view-footer"><button type="button" onClick={() => setDraftColumns(DEFAULT_COLUMNS)}>Reset</button><button type="button" onClick={applyColumns}>Apply</button></div>
          </div>}
        </div></div></div>
        <div className={`lead-trash-table-grid lead-trash-table-grid--${density}`}>
          <div className="lead-trash-table-viewport" ref={tableViewportRef} onScroll={syncTableScroll}>
            <table className="lead-trash-table" style={{ width: `calc(var(--lead-trash-name-width) + ${middleWidth}px + var(--lead-trash-action-width))` }}>
              <colgroup><col style={{ width: 'var(--lead-trash-name-width)' }} />{middleColumns.map(({ key }) => <col key={key} style={{ width: key === 'email' ? 300 : 180 }} />)}<col style={{ width: 'var(--lead-trash-action-width)' }} /></colgroup>
              <thead><tr><th scope="col">{canRestore && <input type="checkbox" aria-label="Select all deleted leads on this page" disabled={loadingAll || restoreProgress !== null} checked={allPageSelected} onChange={() => setSelectedIds((current) => allPageSelected ? current.filter((id) => !pageLeads.some((lead) => lead.id === id)) : [...new Set([...current, ...pageLeads.map((lead) => lead.id)])])} />}Name</th>{middleColumns.map(({ key, label }) => <th key={key} scope="col">{label}</th>)}<th scope="col">Action</th></tr></thead>
              <tbody>{tableRows.map(({ lead, child }) => <tr key={lead.id} className={child ? 'lead-trash-group-child' : undefined}>
                <td className="lead-trash-name">
                  {child && <span className="lead-trash-group-indent" aria-hidden="true" />}
                  {canRestore && <input type="checkbox" aria-label={`Select ${lead.name || `lead ${lead.id}`}`} checked={selectedIds.includes(lead.id)} onChange={() => {
                    if (!child && lead.emailGroupChildren?.length && !manualGroups.has(lead.id) && !selectedIds.includes(lead.id)) setGroupChoice({ lead, action: 'select' });
                    else setSelectedIds((current) => current.includes(lead.id) ? current.filter((id) => id !== lead.id) : [...current, lead.id]);
                  }} />}
                  <span>{columnValue(lead, 'name')}</span>
                  {!child && lead.emailGroupChildren?.length > 0 && <button type="button" className="lead-trash-group-toggle" aria-label={`${expandedGroups.has(lead.id) ? 'Collapse' : 'Expand'} deleted leads for ${lead.email}`} aria-expanded={expandedGroups.has(lead.id)} onClick={() => setExpandedGroups((current) => {
                    const next = new Set(current);
                    if (next.has(lead.id)) next.delete(lead.id); else next.add(lead.id);
                    return next;
                  })}>{lead.emailGroupChildren.length + 1}<ChevronRight size={12} /></button>}
                </td>
                {middleColumns.map(({ key }) => <td key={key}>{columnValue(lead, key)}</td>)}
                <td>{canRestore ? <button type="button" className="lead-trash-restore" disabled={loadingAll || restoreProgress !== null} onClick={() => {
                  if (!child && lead.emailGroupChildren?.length) setGroupChoice({ lead, action: 'restore' });
                  else restoreMany([lead]);
                }}><RotateCcw size={14} /> {busyId === lead.id ? 'Restoring…' : 'Restore'}</button> : '—'}</td>
              </tr>)}</tbody>
            </table>
            {!items.length && <div className="lead-trash-empty" role="status"><span>{dateFilter === 'all' ? 'No deleted leads' : 'No deleted leads in this date range'}</span>{dateFilter !== 'all' && <button type="button" onClick={() => { setDateFilter('all'); setDateFrom(''); setDateTo(''); setPage(1); }}>Clear date filter</button>}</div>}
          </div>
          <div className="lead-trash-scrollbar-row"><span /><div className="lead-trash-scrollbar-control"><button type="button" aria-label="Scroll columns left" onClick={() => moveColumns(-1)}><ChevronLeft size={16} /></button><div className="lead-trash-horizontal-scroll" ref={horizontalScrollRef} onScroll={syncHorizontalScroll}><div style={{ width: middleWidth }} /></div><button type="button" aria-label="Scroll columns right" onClick={() => moveColumns(1)}><ChevronRight size={16} /></button></div><span /></div>
        </div>
        <div className="lead-trash-pagination">
          <span>Showing {total ? (page - 1) * limit + 1 : 0}-{Math.min(page * limit, total)} of {total}</span>
          <div><label>Rows <select aria-label="Rows per page" value={limit} onChange={(event) => { setLimit(Number(event.target.value)); setPage(1); }}><option value="10">10</option><option value="25">25</option><option value="50">50</option><option value="100">100</option></select></label>
          <button type="button" aria-label="Previous page" disabled={page === 1} onClick={() => setPage(page - 1)}>‹</button>
          <label>Page <input aria-label="Page number" type="number" min="1" max={Math.max(1, Math.ceil(total / limit))} value={page} onChange={(event) => { const next = Number(event.target.value); if (next >= 1 && next <= Math.max(1, Math.ceil(total / limit))) setPage(next); }} /></label>
          <span>of {Math.max(1, Math.ceil(total / limit))}</span>
          <button type="button" aria-label="Next page" disabled={page * limit >= total} onClick={() => setPage(page + 1)}>›</button></div>
        </div>
      </section>
      {(restoreProgress || loadingAll) && <div className="lead-trash-restore-backdrop" role="status" aria-live="polite" aria-label="Restoring leads">
        <div className="lead-trash-restore-progress">
          <RotateCcw size={24} className="lead-trash-restore-spinner" aria-hidden="true" />
          <strong>{loadingAll ? 'Preparing all deleted leads…' : 'Restoring leads…'}</strong>
          {restoreProgress && <span>{restoreProgress.completed} of {restoreProgress.total} restored</span>}
        </div>
      </div>}
      {groupChoice && <div className="lead-trash-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setGroupChoice(null); }}>
        <div className="lead-trash-group-dialog" role="dialog" aria-modal="true" aria-labelledby="lead-trash-group-title">
          <h2 id="lead-trash-group-title">{groupChoice.action === 'restore' ? 'Restore leads with this email' : 'Select leads with this email'}</h2>
          <p>{groupChoice.lead.email} has {groupChoice.lead.emailGroupChildren.length + 1} deleted leads. {groupChoice.action === 'restore' ? 'Restore all of them, or choose the leads yourself.' : 'Select all of them, or choose the leads yourself.'}</p>
          <div className="lead-trash-group-dialog-actions">
            <button type="button" onClick={() => setGroupChoice(null)}>Cancel</button>
            <button type="button" onClick={() => {
              setExpandedGroups((current) => new Set([...current, groupChoice.lead.id]));
              setManualGroups((current) => new Set([...current, groupChoice.lead.id]));
              setGroupChoice(null);
            }}>Choose myself</button>
            <button type="button" onClick={async () => {
              const members = [groupChoice.lead, ...groupChoice.lead.emailGroupChildren];
              if (groupChoice.action === 'select') setSelectedIds((current) => [...new Set([...current, ...members.map((lead) => lead.id)])]);
              else await restoreMany(members);
              setGroupChoice(null);
            }}>{groupChoice.action === 'restore' ? 'Restore' : 'Select'} all {groupChoice.lead.emailGroupChildren.length + 1} leads</button>
          </div>
        </div>
      </div>}
      {restoreConflict && <div className="lead-trash-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setRestoreConflict(null); }}>
        <div className="lead-trash-dialog" role="dialog" aria-modal="true" aria-labelledby="lead-trash-conflict-title">
          <h2 id="lead-trash-conflict-title">Matching active lead</h2>
          <p>These leads share the same {restoreConflict.matchedBy}. Choose the value to keep for each field. Active values are kept unless you select Trash.</p>
          <div className="lead-trash-compare" role="group" aria-label="Compare lead fields">
            <div className="lead-trash-compare-head"><span>Field</span><span>Active lead</span><span>Trash lead</span></div>
            {mergeFields(restoreConflict.existing, restoreConflict.deleted).map(({ key, label, active, trash, readOnly }) => <div className="lead-trash-compare-row" key={key}>
              <strong>{label}</strong>
              <label>{!readOnly && <input type="radio" name={`merge-${key}`} checked={fieldSources[key] !== 'trash'} onChange={() => setFieldSources((current) => ({ ...current, [key]: 'active' }))} aria-label={`${label}: active lead`} />}<span>{mergeValue(active, key)}</span></label>
              <label>{!readOnly && <input type="radio" name={`merge-${key}`} checked={fieldSources[key] === 'trash'} onChange={() => setFieldSources((current) => ({ ...current, [key]: 'trash' }))} aria-label={`${label}: trash lead`} />}<span>{mergeValue(trash, key)}</span></label>
            </div>)}
          </div>
          <div className="lead-trash-dialog-actions"><button type="button" onClick={() => setRestoreConflict(null)}>Keep in Trash</button><button type="button" disabled={busyId === restoreConflict.lead.id || !Object.values(fieldSources).includes('trash')} onClick={mergeRestoredLead}>{busyId === restoreConflict.lead.id ? 'Updating…' : 'Update active lead'}</button></div>
        </div>
      </div>}
    </div>
  );
}
