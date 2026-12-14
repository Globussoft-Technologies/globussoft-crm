import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Modal from './ui/Modal';
import Pagination from './ui/Pagination';
import { fetchApi, getActiveTenantId, getAuthToken } from '../utils/api';
import { formatDateTime, formatGenericCrmDateTime } from '../utils/date';

const displayValue = (value) => value == null ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value);
const cellStyle = {
  padding: 12,
  borderBottom: '1px solid var(--border-color)',
  whiteSpace: 'pre-wrap',
  overflow: 'visible',
  textOverflow: 'clip',
  overflowWrap: 'break-word',
  wordBreak: 'normal',
  verticalAlign: 'top',
};

export default function WebFormLeadsModal({ form, onClose, onOpenLead, isGenericCrm = true }) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [pendingExportFormat, setPendingExportFormat] = useState('csv');
  const [selectedExportColumns, setSelectedExportColumns] = useState([]);
  const [exportColumnSearch, setExportColumnSearch] = useState('');
  const [leadFieldConfigColumns, setLeadFieldConfigColumns] = useState([]);
  const [exportColumnsLoading, setExportColumnsLoading] = useState(true);
  const [exportError, setExportError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const timer = setTimeout(async () => {
      try {
        const result = await fetchApi(`/api/forms/${form.id}/leads?${new URLSearchParams({ page, limit: 10, search })}`);
        if (active) setData(result);
      } catch (err) {
        if (active) setError(err.message || 'Failed to load form leads');
      } finally {
        if (active) setLoading(false);
      }
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [form.id, page, search]);

  useEffect(() => {
    let active = true;
    setExportColumnsLoading(true);
    fetchApi('/api/table-column-prefs/leads', { silent: true })
      .then((response) => {
        if (!active) return;
        setLeadFieldConfigColumns(Array.isArray(response?.availableColumns) ? response.availableColumns : []);
      })
      .catch(() => {
        if (active) setLeadFieldConfigColumns([]);
      })
      .finally(() => {
        if (active) setExportColumnsLoading(false);
      });
    return () => { active = false; };
  }, []);

  const fields = data?.fields || form.fields || [];
  const webFormColumnKeys = new Set(['webForm', 'createdAt', 'lastUpdated']);
  const availableLeadColumnKeys = new Set(leadFieldConfigColumns.map((column) => column?.key).filter(Boolean));
  const webFormLeadColumnKeys = new Set(fields.map((field) => {
    if (!field?.sourceKey) return null;
    if (field.sourceKind === 'lead_custom') return `cf_${field.sourceKey}`;
    if (availableLeadColumnKeys.has(field.sourceKey)) return field.sourceKey;
    const customColumnKey = `cf_${field.sourceKey}`;
    return availableLeadColumnKeys.has(customColumnKey) ? customColumnKey : null;
  }).filter(Boolean));
  const exportColumnOptions = [
    { key: 'webForm', label: 'Web Form', group: 'Web form fields' },
    { key: 'createdAt', label: 'Created', group: 'Web form fields' },
    { key: 'lastUpdated', label: 'Last Updated', group: 'Web form fields' },
    ...fields.map((field) => ({
      key: `field:${field.id}`,
      label: field.label || field.sourceKey || 'Web Form Field',
      group: 'Web form fields',
    })),
    ...leadFieldConfigColumns
      .filter((column) => column?.key && column.key !== 'actions' && !webFormColumnKeys.has(column.key) && !webFormLeadColumnKeys.has(column.key))
      .map((column) => ({ key: column.key, label: column.label || column.key, group: 'Extra fields' })),
  ];
  const normalizedExportSearch = exportColumnSearch.trim().toLowerCase();
  const visibleExportColumns = normalizedExportSearch
    ? exportColumnOptions.filter((column) => column.label.toLowerCase().includes(normalizedExportSearch))
    : exportColumnOptions;
  const selectedExportColumnSet = new Set(selectedExportColumns);
  const openExportDialog = (format) => {
    setExportMenuOpen(false);
    setPendingExportFormat(format);
    setSelectedExportColumns(exportColumnOptions.map((column) => column.key));
    setExportColumnSearch('');
    setExportDialogOpen(true);
  };
  const toggleExportColumn = (key) => {
    setSelectedExportColumns((current) => current.includes(key)
      ? current.filter((currentKey) => currentKey !== key)
      : [...current, key]);
  };
  const toggleExportColumnGroup = (group) => {
    const groupKeys = exportColumnOptions
      .filter((column) => column.group === group)
      .map((column) => column.key);
    setSelectedExportColumns((current) => {
      const currentSet = new Set(current);
      const allGroupColumnsSelected = groupKeys.every((key) => currentSet.has(key));
      if (allGroupColumnsSelected) {
        const groupKeySet = new Set(groupKeys);
        return current.filter((key) => !groupKeySet.has(key));
      }
      return [...new Set([...current, ...groupKeys])];
    });
  };
  const openLead = (lead) => {
    if (!lead.contactId || !onOpenLead) return;
    onOpenLead(lead.contactId);
  };
  const exportLeads = async (format, columnKeys) => {
    if (exporting) return;
    setExportMenuOpen(false);
    setExportDialogOpen(false);
    setExporting(true);
    setExportError('');
    try {
      const token = getAuthToken();
      const activeTenantId = getActiveTenantId();
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      if (activeTenantId != null) headers['X-Active-Tenant'] = String(activeTenantId);
      const selectedKeySet = new Set(columnKeys);
      const orderedColumnKeys = exportColumnOptions
        .filter((column) => selectedKeySet.has(column.key))
        .map((column) => column.key);
      const query = new URLSearchParams({ columns: orderedColumnKeys.join(',') });
      const response = await fetch(`/api/forms/${form.id}/leads/export.${format}?${query}`, {
        credentials: 'include',
        headers,
      });
      if (!response.ok) throw new Error('Failed to export form leads');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const slug = String(form.name || `web-form-${form.id}`)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || `web-form-${form.id}`;
      link.href = url;
      link.download = `${slug}-leads.${format}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(err.message || 'Failed to export form leads');
    } finally {
      setExporting(false);
    }
  };
  return (
    <Modal open title={`Leads — ${form.name}`} onClose={onClose} size="large" style={{ minWidth: 0, height: '80vh', maxHeight: '80vh', boxSizing: 'border-box', background: 'var(--modal-bg)' }} contentStyle={{ overflow: 'hidden', padding: '0.75rem 1rem', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 }}>
        <input className="input-field" type="search" aria-label="Search form leads" placeholder="Search form leads…" value={search}
          onChange={(event) => { setSearch(event.target.value); setPage(1); }} style={{ flex: 1, minWidth: 0 }} />
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <button type="button" className="btn-secondary" aria-haspopup="menu" aria-expanded={exportMenuOpen} onClick={() => setExportMenuOpen((open) => !open)} disabled={exporting || loading || exportColumnsLoading} style={{ whiteSpace: 'nowrap' }}>
            {exporting ? 'Exporting…' : <>Export Leads <span aria-hidden="true">▾</span></>}
          </button>
          {exportMenuOpen && (
            <div role="menu" aria-label="Export leads format" style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 20, minWidth: 170, padding: 6, border: '1px solid var(--border-color)', borderRadius: 8, background: 'var(--modal-bg)', boxShadow: '0 8px 24px rgba(0,0,0,0.16)' }}>
              <button type="button" role="menuitem" onClick={() => openExportDialog('csv')} style={{ display: 'block', width: '100%', padding: '8px 10px', border: 0, borderRadius: 6, background: 'transparent', color: 'inherit', textAlign: 'left', cursor: 'pointer' }}>Export as CSV</button>
              <button type="button" role="menuitem" onClick={() => openExportDialog('xlsx')} style={{ display: 'block', width: '100%', padding: '8px 10px', border: 0, borderRadius: 6, background: 'transparent', color: 'inherit', textAlign: 'left', cursor: 'pointer' }}>Export as Excel</button>
            </div>
          )}
        </div>
        <a className="btn-secondary" href={`/leads?${new URLSearchParams({ webForm: form.name })}`} style={{ flexShrink: 0, whiteSpace: 'nowrap', textDecoration: 'none' }}>View in Leads</a>
      </div>
      {exportError && <p role="alert" style={{ margin: '0 0 10px', color: 'var(--danger-color, #b91c1c)' }}>{exportError}</p>}
      {exportDialogOpen && createPortal(
        <div role="dialog" aria-modal="true" aria-labelledby="web-form-export-columns-title" onClick={() => setExportDialogOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 10000, display: 'grid', placeItems: 'center', padding: 16, background: 'rgba(15, 23, 42, 0.58)', backdropFilter: 'blur(6px)' }}>
          <div onClick={(event) => event.stopPropagation()} style={{ width: 'min(720px, 100%)', maxHeight: 'min(760px, calc(100vh - 32px))', display: 'flex', flexDirection: 'column', overflow: 'hidden', border: '1px solid var(--border-color)', borderRadius: 12, background: 'var(--modal-bg, #fff)', boxShadow: 'var(--shadow-lg, 0 18px 45px rgba(0,0,0,.2))', color: 'var(--text-primary)' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, padding: 20, borderBottom: '1px solid var(--border-color)' }}>
              <div>
                <h2 id="web-form-export-columns-title" style={{ margin: 0, fontSize: '1.02rem' }}>Choose export columns</h2>
                <p style={{ margin: '0.25rem 0 0', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>Pick the Web Form lead columns to include in your {pendingExportFormat === 'xlsx' ? 'Excel' : 'CSV'} file.</p>
              </div>
              <button type="button" className="btn-secondary" aria-label="Close export column chooser" onClick={() => setExportDialogOpen(false)} style={{ padding: '0.3rem 0.55rem' }}>×</button>
            </div>
            <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border-color)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 10px', border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--surface-muted)', cursor: 'pointer' }}>
                <input type="checkbox" aria-label="Select all columns" checked={selectedExportColumns.length === exportColumnOptions.length} onChange={() => setSelectedExportColumns(selectedExportColumns.length === exportColumnOptions.length ? [] : exportColumnOptions.map((column) => column.key))} />
                <span><strong style={{ display: 'block', fontSize: '0.8rem' }}>Select all</strong><span style={{ color: 'var(--text-secondary)', fontSize: '0.7rem' }}>{selectedExportColumns.length} of {exportColumnOptions.length}</span></span>
              </label>
            </div>
            <div style={{ padding: '12px 20px 4px' }}>
              <input type="search" value={exportColumnSearch} onChange={(event) => setExportColumnSearch(event.target.value)} placeholder="Search columns..." aria-label="Search export columns" style={{ width: '100%', minHeight: 38, boxSizing: 'border-box', border: '1px solid var(--border-color)', borderRadius: 8, padding: '0 10px', background: 'transparent', color: 'var(--text-primary)' }} />
            </div>
            <div style={{ overflowY: 'auto', padding: '8px 20px' }}>
              {['Web form fields', 'Extra fields'].map((group) => {
                const groupColumns = visibleExportColumns.filter((column) => column.group === group);
                if (!groupColumns.length) return null;
                const allGroupColumns = exportColumnOptions.filter((column) => column.group === group);
                const allGroupColumnsSelected = allGroupColumns.every((column) => selectedExportColumnSet.has(column.key));
                const selectAllLabel = group === 'Web form fields' ? 'Select all Web Form Fields' : 'Select all Extra Fields';
                return <section key={group} aria-label={group} style={{ paddingBottom: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, margin: '4px 0 8px' }}>
                    <h3 style={{ margin: 0, fontSize: '0.78rem', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>{group}</h3>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.74rem', fontWeight: 600, cursor: 'pointer' }}>
                      <input type="checkbox" aria-label={selectAllLabel} checked={allGroupColumnsSelected} onChange={() => toggleExportColumnGroup(group)} />
                      <span>{selectAllLabel}</span>
                    </label>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: 6 }}>
                    {groupColumns.map((column) => <label key={column.key} style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, padding: '7px 0', cursor: 'pointer' }}>
                      <input type="checkbox" aria-label={column.label} checked={selectedExportColumnSet.has(column.key)} onChange={() => toggleExportColumn(column.key)} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{column.label}</span>
                    </label>)}
                  </div>
                </section>;
              })}
              {!visibleExportColumns.length && <p style={{ color: 'var(--text-secondary)' }}>No columns match your search.</p>}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 20px', borderTop: '1px solid var(--border-color)' }}>
              <div style={{ minWidth: 0 }}><strong style={{ display: 'block', fontSize: '0.78rem' }}>{data?.total || 0} lead{data?.total === 1 ? '' : 's'} will be exported</strong><span style={{ color: 'var(--text-secondary)', fontSize: '0.7rem' }}>{selectedExportColumns.length} of {exportColumnOptions.length} columns selected</span></div>
              <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                <button type="button" className="btn-secondary" onClick={() => setExportDialogOpen(false)}>Cancel</button>
                <button type="button" className="btn-primary" aria-label={`Export ${pendingExportFormat.toUpperCase()}`} disabled={!selectedExportColumns.length || exporting} onClick={() => exportLeads(pendingExportFormat, selectedExportColumns)}>Export {pendingExportFormat.toUpperCase()}</button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
      <div title="Blue rows have exactly matching submitted field and file values. Red rows have a deleted, missing, or inaccessible related record." style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10, fontSize: '0.82rem', flexWrap: 'wrap' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#1d4ed8' }}><span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', backgroundColor: '#2563eb', flexShrink: 0 }} />Blue rows are exact duplicate submissions.</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#b91c1c' }}><span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', backgroundColor: '#b91c1c', flexShrink: 0 }} />Red rows are deleted or unavailable in Leads.</span>
      </div>
      {error ? <p role="alert">{error}</p> : loading ? <p role="status">Loading leads…</p> : (
        <>
          <div style={{ flex: '1 1 auto', minHeight: 0, minWidth: 0, overflow: 'auto', overscrollBehavior: 'contain' }}>
            <table className="web-form-leads-table" style={{ width: '100%', minWidth: Math.max((fields.length + 2) * 180, 720), borderCollapse: 'collapse', textAlign: 'left', tableLayout: 'fixed' }}>
              <colgroup>
                {fields.map((field, index) => <col key={`${field.id}-${index}`} style={{ width: 180 }} />)}
                <col style={{ width: 180 }} />
                <col style={{ width: 180 }} />
              </colgroup>
              <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}><tr style={{ backgroundColor: 'var(--table-header-bg)' }}>{fields.map((field, index) => <th style={cellStyle} key={`${field.id}-${index}`}>{field.label}</th>)}<th style={cellStyle}>Created</th><th style={cellStyle}>Last Updated</th></tr></thead>
              <tbody style={{ display: 'table-row-group' }}>{data?.leads.map((lead) => {
                const isMissingFromLeads = lead.isLead === false || Boolean(lead.deletedAt);
                const isExactDuplicate = !isMissingFromLeads && lead.isDuplicate === true;
                const missingMessage = lead.deletedAt
                  ? 'This lead was deleted from Leads'
                  : lead.contactId
                    ? 'This submission is not available to this user in Leads'
                    : 'This submission no longer has a lead record in Leads';
                const canOpenLead = Boolean(onOpenLead && lead.contactId && !isMissingFromLeads);
                const rowCellStyle = isMissingFromLeads
                  ? { ...cellStyle, color: '#b91c1c', backgroundColor: 'rgba(239, 68, 68, 0.1)' }
                  : isExactDuplicate
                    ? { ...cellStyle, color: '#1d4ed8', backgroundColor: 'rgba(59, 130, 246, 0.1)' }
                    : cellStyle;
                return (
                <tr
                  key={lead.id}
                  className={canOpenLead ? 'table-row-hover' : undefined}
                  role={canOpenLead ? 'link' : undefined}
                  tabIndex={canOpenLead ? 0 : undefined}
                  title={isMissingFromLeads ? `Marked red: unavailable in Leads. ${missingMessage}` : canOpenLead ? 'Open lead detail' : undefined}
                  aria-label={isMissingFromLeads ? 'Submission not present in Leads' : canOpenLead ? `Open submitted lead ${displayValue(lead.values.find((value) => value != null && value !== ''))}` : undefined}
                  onClick={() => { if (canOpenLead) openLead(lead); }}
                  onKeyDown={(event) => {
                    if (!canOpenLead || (event.key !== 'Enter' && event.key !== ' ')) return;
                    event.preventDefault();
                    openLead(lead);
                  }}
                  style={isMissingFromLeads
                    ? { display: 'table-row', color: '#b91c1c', backgroundColor: 'rgba(239, 68, 68, 0.1)' }
                    : isExactDuplicate
                      ? { display: 'table-row', color: '#1d4ed8', backgroundColor: 'rgba(59, 130, 246, 0.1)', cursor: canOpenLead ? 'pointer' : undefined }
                      : { display: 'table-row', cursor: canOpenLead ? 'pointer' : undefined }}
                >
                  {fields.map((field, index) => <td key={`${field.id}-${index}`} style={rowCellStyle}>{displayValue(lead.values[index])}</td>)}
                  <td style={rowCellStyle}>{isGenericCrm ? formatGenericCrmDateTime(lead.createdAt) : formatDateTime(lead.createdAt)}</td><td style={rowCellStyle}>{isGenericCrm ? formatGenericCrmDateTime(lead.updatedAt) : formatDateTime(lead.updatedAt)}</td>
                </tr>
                );
              })}</tbody>
            </table>
          </div>
          {!data?.leads.length && <p>No leads found for this web form.</p>}
          <Pagination page={page} pageSize={10} total={data?.total || 0} onChange={setPage} style={{ flex: '0 0 auto', margin: 0 }} />
        </>
      )}
    </Modal>
  );
}
