import { useEffect, useState } from 'react';
import Modal from './ui/Modal';
import Pagination from './ui/Pagination';
import { fetchApi, getActiveTenantId, getAuthToken } from '../utils/api';
import { formatDateTime } from '../utils/date';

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

export default function WebFormLeadsModal({ form, onClose, onOpenLead }) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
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

  const fields = data?.fields || form.fields || [];
  const openLead = (lead) => {
    if (!lead.contactId || !onOpenLead) return;
    onOpenLead(lead.contactId);
  };
  const exportLeads = async (format) => {
    if (exporting) return;
    setExportMenuOpen(false);
    setExporting(true);
    setExportError('');
    try {
      const token = getAuthToken();
      const activeTenantId = getActiveTenantId();
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      if (activeTenantId != null) headers['X-Active-Tenant'] = String(activeTenantId);
      const response = await fetch(`/api/forms/${form.id}/leads/export.${format}`, {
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
          <button type="button" className="btn-secondary" aria-haspopup="menu" aria-expanded={exportMenuOpen} onClick={() => setExportMenuOpen((open) => !open)} disabled={exporting} style={{ whiteSpace: 'nowrap' }}>
            {exporting ? 'Exporting…' : <>Export Leads <span aria-hidden="true">▾</span></>}
          </button>
          {exportMenuOpen && (
            <div role="menu" aria-label="Export leads format" style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 20, minWidth: 170, padding: 6, border: '1px solid var(--border-color)', borderRadius: 8, background: 'var(--modal-bg)', boxShadow: '0 8px 24px rgba(0,0,0,0.16)' }}>
              <button type="button" role="menuitem" onClick={() => exportLeads('csv')} style={{ display: 'block', width: '100%', padding: '8px 10px', border: 0, borderRadius: 6, background: 'transparent', color: 'inherit', textAlign: 'left', cursor: 'pointer' }}>Export as CSV</button>
              <button type="button" role="menuitem" onClick={() => exportLeads('xlsx')} style={{ display: 'block', width: '100%', padding: '8px 10px', border: 0, borderRadius: 6, background: 'transparent', color: 'inherit', textAlign: 'left', cursor: 'pointer' }}>Export as Excel</button>
            </div>
          )}
        </div>
        <a className="btn-secondary" href={`/leads?${new URLSearchParams({ webForm: form.name })}`} style={{ flexShrink: 0, whiteSpace: 'nowrap', textDecoration: 'none' }}>View in Leads</a>
      </div>
      {exportError && <p role="alert" style={{ margin: '0 0 10px', color: 'var(--danger-color, #b91c1c)' }}>{exportError}</p>}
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
                  <td style={rowCellStyle}>{formatDateTime(lead.createdAt)}</td><td style={rowCellStyle}>{formatDateTime(lead.updatedAt)}</td>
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
