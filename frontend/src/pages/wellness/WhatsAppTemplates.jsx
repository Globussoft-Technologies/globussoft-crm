import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  Clock3,
  FileText,
  Info,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { fetchApi } from '../../utils/api';
import { useNotify } from '../../utils/notify';
import './whatsapp/templates.css';

const AUTOMATION_CATEGORIES = [
  { key: 'serviceReminder', label: 'Service reminder' },
  { key: 'productReminder', label: 'Product reminder' },
  { key: 'bookingConfirmation', label: 'Booking confirmation' },
  { key: 'cancellation', label: 'Booking cancellation' },
  { key: 'bookingCompleted', label: 'Booking completed' },
  { key: 'packageExpiry', label: 'Package expiry' },
  { key: 'membershipExpiry', label: 'Membership expiry' },
];

const META_CATEGORIES = [
  { value: 'UTILITY', label: 'Utility', description: 'Appointments, reminders, and service updates' },
  { value: 'MARKETING', label: 'Marketing', description: 'Offers, announcements, and campaign messages' },
  { value: 'AUTHENTICATION', label: 'Authentication', description: 'One-time passwords and verification' },
];

const LANGUAGES = [
  { code: 'en_US', label: 'English (US)' },
  { code: 'en_GB', label: 'English (UK)' },
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'bn', label: 'Bengali' },
  { code: 'mr', label: 'Marathi' },
  { code: 'gu', label: 'Gujarati' },
];

const STATUS = {
  APPROVED: { label: 'Approved', Icon: CheckCircle2, className: 'approved' },
  PENDING: { label: 'In review', Icon: Clock3, className: 'pending' },
  IN_APPEAL: { label: 'In appeal', Icon: Clock3, className: 'pending' },
  REJECTED: { label: 'Rejected', Icon: X, className: 'rejected' },
  DISABLED: { label: 'Disabled', Icon: X, className: 'disabled' },
};

const EMPTY_FORM = {
  purpose: 'AUTOMATION',
  purposeCategoryKey: '',
  name: '',
  language: 'en_US',
  category: 'UTILITY',
  header: '',
  body: '',
  footer: '',
  buttons: [],
};

function getCampaignId(categoryKey) {
  const match = String(categoryKey || '').match(/^campaign:(\d+)$/);
  return match ? Number(match[1]) : null;
}

function formatCreatedAt(value) {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function TemplateStatus({ status, requiresMetaSync, missingFromCurrentAccountSync }) {
  const config = STATUS[String(status || '').toUpperCase()] || STATUS.PENDING;
  const Icon = config.Icon;
  return (
    <div className="wa-tpl-status-stack">
      <span className={`wa-tpl-status ${config.className}`}><Icon size={13} />{config.label}</span>
      {requiresMetaSync && <span className="wa-tpl-status sync-required" title="This approval has not been confirmed for the active WhatsApp Business account."><RefreshCw size={12} />Sync required</span>}
      {missingFromCurrentAccountSync && <span className="wa-tpl-status sync-required" title="Meta did not return this template in the latest sync for the active WhatsApp Business account."><X size={12} />Not in latest sync</span>}
    </div>
  );
}

function OrganizationLabel({ template, campaigns }) {
  const purpose = String(template.purpose || 'UNCLASSIFIED').toUpperCase();
  const campaignId = getCampaignId(template.purposeCategoryKey);
  const campaign = campaignId ? campaigns.find((item) => Number(item.id) === campaignId) : null;
  const category = purpose === 'AUTOMATION'
    ? AUTOMATION_CATEGORIES.find((item) => item.key === template.purposeCategoryKey)?.label || template.purposeCategoryName
    : purpose === 'CAMPAIGN'
      ? campaign?.name || template.purposeCategoryName || 'Campaign removed'
      : 'Unassigned';
  const label = purpose === 'AUTOMATION' ? 'Automation' : purpose === 'CAMPAIGN' ? 'Campaign' : 'Unassigned';
  return <><span className={`wa-tpl-purpose ${purpose.toLowerCase()}`}>{label}</span><span className="wa-tpl-organization-category">{category || 'Choose a category'}</span></>;
}

function TemplatePreview({ form }) {
  return (
    <aside className="wa-tpl-preview" aria-label="Template preview">
      <div className="wa-tpl-preview-heading"><span><MessageSquare size={15} /></span><div><strong>Message preview</strong><small>Example as it may appear to a patient</small></div></div>
      <div className="wa-tpl-chat-preview">
        {form.header.trim() && <strong className="wa-tpl-chat-header">{form.header}</strong>}
        <p>{form.body.trim() || 'Your message preview will appear here as you write.'}</p>
        {form.footer.trim() && <small>{form.footer}</small>}
        {form.buttons.filter((button) => button.text.trim()).map((button, index) => <span className="wa-tpl-chat-button" key={`preview-${index}`}>{button.text}</span>)}
        <time>Now</time>
      </div>
      <div className="wa-tpl-preview-note"><Info size={14} />Meta reviews the submitted content before it can be used.</div>
    </aside>
  );
}

function WellnessWhatsAppTemplates() {
  const notify = useNotify();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const inboxPath = pathname.startsWith('/wellness/') ? '/wellness/whatsapp' : '/whatsapp';
  const bodyRef = useRef(null);
  const [templates, setTemplates] = useState([]);
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [purposeFilter, setPurposeFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [sortOrder, setSortOrder] = useState('NEWEST');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setLoading(true);
    try {
      const [templateResult, campaignResult] = await Promise.allSettled([
        fetchApi('/api/whatsapp/templates', { silent: true }),
        fetchApi('/api/marketing/campaigns?channel=WHATSAPP', { silent: true }),
      ]);
      if (templateResult.status === 'fulfilled') {
        const templateData = templateResult.value;
        setTemplates(Array.isArray(templateData) ? templateData : Array.isArray(templateData?.templates) ? templateData.templates : []);
      } else {
        throw templateResult.reason;
      }
      if (campaignResult.status === 'fulfilled') {
        const campaignData = campaignResult.value;
        setCampaigns(Array.isArray(campaignData) ? campaignData : Array.isArray(campaignData?.items) ? campaignData.items : []);
      } else {
        setCampaigns([]);
      }
    } catch (error) {
      notify.error(error.message || 'Could not load WhatsApp templates.');
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [notify]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const refreshCampaigns = () => {
      fetchApi('/api/marketing/campaigns?channel=WHATSAPP', { silent: true })
        .then((data) => setCampaigns(Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : []))
        .catch(() => {});
    };
    window.addEventListener('focus', refreshCampaigns);
    window.addEventListener('crm:whatsapp-campaigns-updated', refreshCampaigns);
    return () => {
      window.removeEventListener('focus', refreshCampaigns);
      window.removeEventListener('crm:whatsapp-campaigns-updated', refreshCampaigns);
    };
  }, []);

  const createTemplate = () => {
    setEditingTemplate(null);
    setForm({ ...EMPTY_FORM });
    setFormError('');
    setEditorOpen(true);
  };

  const editOrganization = (template) => {
    setEditingTemplate(template);
    setForm({
      ...EMPTY_FORM,
      purpose: ['AUTOMATION', 'CAMPAIGN'].includes(String(template.purpose).toUpperCase()) ? String(template.purpose).toUpperCase() : 'AUTOMATION',
      purposeCategoryKey: template.purposeCategoryKey || '',
      name: template.name || '',
      language: template.language || 'en_US',
      category: template.category || 'UTILITY',
      header: template.headerContent || '',
      body: template.body || '',
      footer: template.footer || '',
    });
    setFormError('');
    setEditorOpen(true);
  };

  const closeEditor = () => {
    if (saving) return;
    setEditorOpen(false);
    setEditingTemplate(null);
  };

  const categoryOptions = useMemo(() => {
    if (form.purpose === 'CAMPAIGN') {
      return [...campaigns].sort((a, b) => String(a.name).localeCompare(String(b.name))).map((campaign) => ({
        key: `campaign:${campaign.id}`,
        label: campaign.name,
      }));
    }
    return AUTOMATION_CATEGORIES;
  }, [campaigns, form.purpose]);

  const filteredCategoryOptions = useMemo(() => {
    const list = [];
    if (purposeFilter === 'ALL' || purposeFilter === 'AUTOMATION') {
      list.push(...AUTOMATION_CATEGORIES.map((item) => ({ key: item.key, label: item.label })));
    }
    if (purposeFilter === 'ALL' || purposeFilter === 'CAMPAIGN') {
      list.push(...campaigns.map((campaign) => ({ key: `campaign:${campaign.id}`, label: campaign.name })));
    }
    return list;
  }, [campaigns, purposeFilter]);

  const visibleTemplates = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = templates.filter((template) => {
      const purpose = String(template.purpose || 'UNCLASSIFIED').toUpperCase();
      const campaign = campaigns.find((item) => Number(item.id) === getCampaignId(template.purposeCategoryKey));
      const categoryName = purpose === 'AUTOMATION'
        ? AUTOMATION_CATEGORIES.find((item) => item.key === template.purposeCategoryKey)?.label || template.purposeCategoryName || ''
        : campaign?.name || template.purposeCategoryName || '';
      const matchesQuery = !query || [template.name, template.body, template.language, categoryName].some((value) => String(value || '').toLowerCase().includes(query));
      const matchesPurpose = purposeFilter === 'ALL' || purpose === purposeFilter || (purposeFilter === 'UNCLASSIFIED' && purpose === 'UNCLASSIFIED');
      const matchesCategory = categoryFilter === 'ALL' || template.purposeCategoryKey === categoryFilter;
      const matchesStatus = statusFilter === 'ALL' || String(template.status).toUpperCase() === statusFilter;
      return matchesQuery && matchesPurpose && matchesCategory && matchesStatus;
    });
    return filtered.sort((a, b) => {
      if (sortOrder === 'NAME') return String(a.name).localeCompare(String(b.name));
      const delta = new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
      return sortOrder === 'OLDEST' ? delta : -delta;
    });
  }, [campaigns, categoryFilter, purposeFilter, search, sortOrder, statusFilter, templates]);

  const counts = useMemo(() => ({
    total: templates.length,
    approved: templates.filter((item) => String(item.status).toUpperCase() === 'APPROVED' && item.isAvailableForCurrentAccount === true).length,
    needsSync: templates.filter((item) => item.requiresMetaSync === true).length,
    missingFromAccount: templates.filter((item) => item.missingFromCurrentAccountSync === true).length,
    review: templates.filter((item) => ['PENDING', 'IN_APPEAL'].includes(String(item.status).toUpperCase())).length,
  }), [templates]);

  const onPurposeChange = (purpose) => {
    setForm((current) => ({
      ...current,
      purpose,
      purposeCategoryKey: '',
      category: purpose === 'AUTOMATION' ? 'UTILITY' : 'MARKETING',
    }));
  };

  const addVariable = () => {
    const textarea = bodyRef.current;
    const current = form.body;
    const start = textarea?.selectionStart ?? current.length;
    const end = textarea?.selectionEnd ?? start;
    const indexes = [...current.matchAll(/\{\{(\d+)\}\}/g)].map((match) => Number(match[1]));
    const nextVariable = `{{${Math.max(0, ...indexes) + 1}}}`;
    const nextBody = `${current.slice(0, start)}${nextVariable}${current.slice(end)}`;
    setForm((value) => ({ ...value, body: nextBody }));
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(start + nextVariable.length, start + nextVariable.length);
    });
  };

  const addQuickReply = () => {
    setForm((current) => current.buttons.length >= 10
      ? current
      : { ...current, buttons: [...current.buttons, { type: 'QUICK_REPLY', text: '' }] });
  };

  const updateQuickReply = (index, text) => {
    setForm((current) => ({
      ...current,
      buttons: current.buttons.map((button, buttonIndex) => buttonIndex === index ? { ...button, text } : button),
    }));
  };

  const removeQuickReply = (index) => {
    setForm((current) => ({ ...current, buttons: current.buttons.filter((_button, buttonIndex) => buttonIndex !== index) }));
  };

  const submit = async (event) => {
    event.preventDefault();
    setFormError('');
    if (!form.name.trim() || (!editingTemplate && !form.body.trim())) {
      setFormError('Add a template name and message body.');
      return;
    }
    if (!form.purposeCategoryKey) {
      setFormError(form.purpose === 'CAMPAIGN' && campaigns.length === 0
        ? 'Create a WhatsApp campaign first, then choose it here.'
        : 'Choose an automation or campaign category.');
      return;
    }
    setSaving(true);
    try {
      if (editingTemplate) {
        await fetchApi(`/api/whatsapp/templates/${editingTemplate.id}`, {
          method: 'PUT',
          body: JSON.stringify({ purpose: form.purpose, purposeCategoryKey: form.purposeCategoryKey }),
        });
        notify.success('Template category updated.');
      } else {
        await fetchApi('/api/whatsapp/templates', {
          method: 'POST',
          body: JSON.stringify({
            name: form.name.trim(),
            language: form.language,
            category: form.category,
            body: form.body.trim(),
            headerType: form.header.trim() ? 'TEXT' : null,
            headerContent: form.header.trim() || null,
            footer: form.footer.trim() || null,
            buttons: form.buttons.filter((button) => button.text.trim()).map((button) => ({ type: 'QUICK_REPLY', text: button.text.trim() })),
            purpose: form.purpose,
            purposeCategoryKey: form.purposeCategoryKey,
          }),
        });
        notify.success('Template submitted to Meta for approval.');
      }
      setEditorOpen(false);
      setEditingTemplate(null);
      await load({ quiet: true });
    } catch (error) {
      const message = error.message || 'Could not save this template.';
      if (message.includes('NOT_CONNECTED')) setFormError('WhatsApp Business is not connected. Configure your Meta credentials in Settings before submitting templates.');
      else setFormError(message);
    } finally {
      setSaving(false);
    }
  };

  const syncFromMeta = async () => {
    setSyncing(true);
    try {
      await fetchApi('/api/whatsapp/templates/sync', { method: 'POST', body: JSON.stringify({}) });
      notify.success('Templates synced from Meta.');
      await load({ quiet: true });
    } catch (error) {
      notify.error(error.message || 'Template sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  const deleteTemplate = async (template) => {
    const confirmed = await notify.confirm({
      title: 'Delete WhatsApp template',
      message: `Remove “${template.name}” from this CRM account? Meta may still retain its submitted copy.`,
      confirmText: 'Delete template',
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await fetchApi(`/api/whatsapp/templates/${template.id}`, { method: 'DELETE' });
      notify.success('Template removed.');
      await load({ quiet: true });
    } catch (error) {
      notify.error(error.message || 'Could not delete this template.');
    }
  };

  const formCategoryMissing = form.purpose === 'CAMPAIGN' && campaigns.length === 0;

  return (
    <main className="wellness-wa-templates">
      <header className="wa-tpl-header">
        <div className="wa-tpl-heading">
          <button type="button" className="wa-tpl-back" onClick={() => navigate(inboxPath)}><ArrowLeft size={15} />Back to chats</button>
          <div className="wa-tpl-title-line"><span className="wa-tpl-title-icon"><MessageSquare size={20} /></span><h1>WhatsApp templates</h1></div>
          <p>Create reusable messages for Wellness automations and WhatsApp campaigns.</p>
        </div>
        <div className="wa-tpl-header-actions">
          <button type="button" className="wa-tpl-secondary-button" onClick={syncFromMeta} disabled={syncing}><RefreshCw size={15} className={syncing ? 'wa-tpl-spin' : ''} />{syncing ? 'Syncing…' : 'Sync from Meta'}</button>
          <button type="button" className="wa-tpl-primary-button" onClick={createTemplate}><Plus size={16} />Create template</button>
        </div>
      </header>

      <div className="wa-tpl-guidance"><span><Info size={16} /></span><p>Templates are reviewed by Meta before use outside the 24-hour customer service window. Use <code>{'{{1}}'}</code>, <code>{'{{2}}'}</code>, and later placeholders for message details.</p></div>

      {(counts.needsSync > 0 || counts.missingFromAccount > 0) && <div className="wa-tpl-account-sync" role="status"><div>
        {counts.needsSync > 0 && <><strong>{counts.needsSync} saved {counts.needsSync === 1 ? 'approval needs' : 'approvals need'} verification</strong><p>These templates were saved before the active Meta account was configured. Sync from Meta to confirm their names, languages, and approval status before sending.</p></>}
        {counts.missingFromAccount > 0 && <><strong>{counts.missingFromAccount} approved {counts.missingFromAccount === 1 ? 'template was' : 'templates were'} not returned by the active Meta account</strong><p>Confirm that the exact template name and language are approved in this WABA. Only templates returned by the latest sync can be sent.</p></>}
      </div>{counts.needsSync > 0 && <button type="button" className="wa-tpl-secondary-button" onClick={syncFromMeta} disabled={syncing}><RefreshCw size={15} className={syncing ? 'wa-tpl-spin' : ''} />{syncing ? 'Syncing…' : 'Sync from Meta'}</button>}</div>}

      <section className="wa-tpl-metrics" aria-label="Template summary">
        <div><span className="wa-tpl-metric-icon"><FileText size={16} /></span><span><strong>{counts.total}</strong><small>Total templates</small></span></div>
        <div><span className="wa-tpl-metric-icon approved"><CheckCircle2 size={16} /></span><span><strong>{counts.approved}</strong><small>Approved</small></span></div>
        <div><span className="wa-tpl-metric-icon pending"><Clock3 size={16} /></span><span><strong>{counts.review}</strong><small>In review</small></span></div>
        <div className="wa-tpl-category-summary"><Sparkles size={15} /><span>Categories follow your 7 automations and WhatsApp campaigns.</span></div>
      </section>

      <section className="wa-tpl-library" aria-label="WhatsApp template library">
        <div className="wa-tpl-library-heading"><div><h2>Template library</h2><p>Organize templates by the automation or campaign that uses them.</p></div><button type="button" className="wa-tpl-icon-button" onClick={() => load()} disabled={loading} aria-label="Refresh templates"><RefreshCw size={16} /></button></div>
        <div className="wa-tpl-filters">
          <label className="wa-tpl-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search templates" aria-label="Search templates" /></label>
          <label className="wa-tpl-filter"><span>Purpose</span><select value={purposeFilter} onChange={(event) => { setPurposeFilter(event.target.value); setCategoryFilter('ALL'); }} aria-label="Filter by purpose"><option value="ALL">All purposes</option><option value="AUTOMATION">Automation</option><option value="CAMPAIGN">Campaign</option><option value="UNCLASSIFIED">Unassigned</option></select></label>
          <label className="wa-tpl-filter"><span>Category</span><select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)} aria-label="Filter by category"><option value="ALL">All categories</option>{filteredCategoryOptions.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
          <label className="wa-tpl-filter"><span>Status</span><select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filter by status"><option value="ALL">All statuses</option><option value="APPROVED">Approved</option><option value="PENDING">In review</option><option value="IN_APPEAL">In appeal</option><option value="REJECTED">Rejected</option><option value="DISABLED">Disabled</option></select></label>
          <label className="wa-tpl-filter sort"><span>Sort</span><select value={sortOrder} onChange={(event) => setSortOrder(event.target.value)} aria-label="Sort templates"><option value="NEWEST">Newest</option><option value="OLDEST">Oldest</option><option value="NAME">Name</option></select></label>
        </div>

        <div className="wa-tpl-table-head"><span>Template</span><span>Purpose</span><span>Category</span><span>Language & message</span><span>Meta status</span><span>Actions</span></div>
        {loading ? (
          <div className="wa-tpl-empty" role="status"><RefreshCw size={20} className="wa-tpl-spin" /><p>Loading your template library…</p></div>
        ) : visibleTemplates.length === 0 ? (
          <div className="wa-tpl-empty">
            <span><MessageSquare size={23} /></span>
            <strong>{templates.length ? 'No templates match these filters' : 'Your template library is ready'}</strong>
            <p>{templates.length ? 'Adjust the search or filters to see more templates.' : 'Create a template and assign it to one of the seven automations or a WhatsApp campaign.'}</p>
            {templates.length === 0 && <button type="button" className="wa-tpl-primary-button" onClick={createTemplate}><Plus size={15} />Create your first template</button>}
          </div>
        ) : (
          <div className="wa-tpl-table-body">
            {visibleTemplates.map((template) => (
              <article className="wa-tpl-row" key={template.id}>
                <div className="wa-tpl-name-cell"><strong title={template.name}>{template.name}</strong><small>Created {formatCreatedAt(template.createdAt)}</small></div>
                <div className="wa-tpl-purpose-cell"><span className={`wa-tpl-purpose ${String(template.purpose || 'UNCLASSIFIED').toLowerCase()}`}>{String(template.purpose || 'UNCLASSIFIED') === 'UNCLASSIFIED' ? 'Unassigned' : String(template.purpose).toLowerCase() === 'automation' ? 'Automation' : 'Campaign'}</span></div>
                <div className="wa-tpl-category-cell"><OrganizationLabel template={template} campaigns={campaigns} /></div>
                <div className="wa-tpl-message-cell"><span>{LANGUAGES.find((language) => language.code === template.language)?.label || template.language || 'English'}</span><small>{String(template.body || '').replace(/\s+/g, ' ').slice(0, 76)}{String(template.body || '').length > 76 ? '…' : ''}</small></div>
                <div className="wa-tpl-status-cell"><TemplateStatus status={template.status} requiresMetaSync={template.requiresMetaSync} missingFromCurrentAccountSync={template.missingFromCurrentAccountSync} /></div>
                <div className="wa-tpl-actions-cell">
                  <button type="button" onClick={() => editOrganization(template)} aria-label={`Edit category for ${template.name}`} title="Change purpose or category"><Pencil size={15} /></button>
                  <button type="button" className="delete" onClick={() => deleteTemplate(template)} aria-label={`Delete ${template.name}`} title="Delete template"><Trash2 size={15} /></button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <footer className="wa-tpl-footer"><ShieldIcon />Only Meta-approved templates can be used by automations and campaigns. WhatsApp opt-outs continue to be respected.</footer>

      {editorOpen && (
        <div className="wa-tpl-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeEditor(); }}>
          <section className="wa-tpl-dialog" role="dialog" aria-modal="true" aria-labelledby="wa-tpl-dialog-title">
            <header className="wa-tpl-dialog-header"><div><span className="wa-tpl-dialog-icon">{editingTemplate ? <Pencil size={18} /> : <Plus size={19} />}</span><div><small>{editingTemplate ? 'TEMPLATE ORGANIZATION' : 'NEW WHATSAPP TEMPLATE'}</small><h2 id="wa-tpl-dialog-title">{editingTemplate ? 'Organize template' : 'Create a template'}</h2></div></div><button type="button" className="wa-tpl-dialog-close" onClick={closeEditor} aria-label="Close template form" disabled={saving}><X size={18} /></button></header>
            <p className="wa-tpl-dialog-subtitle">{editingTemplate ? 'Change where this template appears in your Wellness library. Its submitted Meta message stays unchanged.' : 'Write a reusable message, choose its Meta category, and connect it to the automation or campaign that needs it.'}</p>
            <form onSubmit={submit}>
              <div className="wa-tpl-form-top-grid">
                <label className="wa-tpl-field"><span>Purpose</span><select value={form.purpose} onChange={(event) => onPurposeChange(event.target.value)} disabled={saving}><option value="AUTOMATION">Automation</option><option value="CAMPAIGN">Campaign</option></select></label>
                <label className="wa-tpl-field"><span>{form.purpose === 'AUTOMATION' ? 'Automation category' : 'WhatsApp campaign'}</span><select aria-label={form.purpose === 'AUTOMATION' ? 'Automation category' : 'WhatsApp campaign'} required value={form.purposeCategoryKey} onChange={(event) => setForm((current) => ({ ...current, purposeCategoryKey: event.target.value }))} disabled={saving || formCategoryMissing}><option value="">{formCategoryMissing ? 'No WhatsApp campaigns yet' : 'Choose a category'}</option>{categoryOptions.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}</select>{formCategoryMissing && <small>Create a WhatsApp campaign first; it will appear here automatically.</small>}</label>
                <label className="wa-tpl-field"><span>Meta template category</span><select value={form.category} onChange={(event) => setForm((current) => ({ ...current, category: event.target.value }))} disabled={saving || Boolean(editingTemplate)}>{META_CATEGORIES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
                <label className="wa-tpl-field"><span>Language</span><select value={form.language} onChange={(event) => setForm((current) => ({ ...current, language: event.target.value }))} disabled={saving || Boolean(editingTemplate)}>{LANGUAGES.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}</select></label>
                <label className="wa-tpl-field wa-tpl-name-field"><span>Template name</span><input aria-label="Template name" required value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 512) }))} placeholder="appointment_confirmation" maxLength={512} disabled={saving || Boolean(editingTemplate)} /><small>Lowercase letters, numbers, and underscores only.</small></label>
              </div>

              {!editingTemplate ? (
                <div className="wa-tpl-composer-grid">
                  <div className="wa-tpl-composer-fields">
                    <label className="wa-tpl-field"><span>Header <small>Optional</small></span><input value={form.header} onChange={(event) => setForm((current) => ({ ...current, header: event.target.value }))} maxLength={60} placeholder="A short heading" disabled={saving} /></label>
                    <label className="wa-tpl-field"><span>Message body</span><textarea aria-label="Message body" ref={bodyRef} required rows={6} maxLength={1024} value={form.body} onChange={(event) => setForm((current) => ({ ...current, body: event.target.value }))} placeholder={'Hello {{1}}, your appointment is confirmed for {{2}}.'} disabled={saving} /><div className="wa-tpl-body-tools"><button type="button" onClick={addVariable} disabled={saving}>+ Add variable</button><small>{form.body.length}/1024</small></div><small>Use numbered placeholders such as {'{{1}}'} and {'{{2}}'} for patient or appointment details.</small></label>
                    <label className="wa-tpl-field"><span>Footer <small>Optional</small></span><input value={form.footer} onChange={(event) => setForm((current) => ({ ...current, footer: event.target.value }))} maxLength={60} placeholder="Reply STOP to unsubscribe" disabled={saving} /></label>
                  </div>
                  <TemplatePreview form={form} />
                </div>
              ) : (
                <div className="wa-tpl-edit-note"><Info size={16} /><span>Meta template wording, language, and review status are read-only here. To change the submitted message, create a new template for Meta review.</span></div>
              )}

              {!editingTemplate && <section className="wa-tpl-buttons-section" aria-label="Template buttons"><div className="wa-tpl-buttons-heading"><div><strong>Quick reply buttons</strong><small>Optional · add up to 10 buttons for patient responses</small></div><button type="button" className="wa-tpl-secondary-button" onClick={addQuickReply} disabled={saving || form.buttons.length >= 10}><Plus size={14} />Add button</button></div>{form.buttons.map((button, index) => <div className="wa-tpl-button-row" key={`button-${index}`}><span className="wa-tpl-button-number">{index + 1}</span><label className="wa-tpl-field"><span>Button text</span><input value={button.text} onChange={(event) => updateQuickReply(index, event.target.value)} placeholder="e.g. Confirm appointment" maxLength={25} disabled={saving} /></label><button type="button" className="wa-tpl-remove-button" onClick={() => removeQuickReply(index)} aria-label={`Remove button ${index + 1}`} disabled={saving}><Trash2 size={15} /></button></div>)}</section>}

              <div className="wa-tpl-meta-note"><Sparkles size={15} /><span>Meta category: <strong>{META_CATEGORIES.find((item) => item.value === form.category)?.label}</strong> · Library category: <strong>{categoryOptions.find((item) => item.key === form.purposeCategoryKey)?.label || 'Not selected'}</strong></span></div>
              {formError && <div className="wa-tpl-form-error" role="alert">{formError}</div>}
              <div className="wa-tpl-form-actions"><button type="button" className="wa-tpl-cancel-button" onClick={closeEditor} disabled={saving}>Cancel</button><button type="submit" className="wa-tpl-primary-button" disabled={saving}>{saving ? 'Saving…' : editingTemplate ? 'Save category' : <><Send size={15} />Submit for approval</>}</button></div>
            </form>
          </section>
        </div>
      )}
    </main>
  );
}

function ShieldIcon() {
  return <span className="wa-tpl-footer-shield"><CheckCircle2 size={15} /></span>;
}

const GENERIC_LEAD_STATUSES = [
  { value: 'newLead', label: 'New lead' },
  { value: 'existingLead', label: 'Existing lead' },
  { value: 'prospect', label: 'Prospect' },
  { value: 'converted', label: 'Converted lead' },
];

function GenericWhatsAppTemplateSettings() {
  const notify = useNotify();
  const [templates, setTemplates] = useState([]);
  const [statusTemplateIds, setStatusTemplateIds] = useState({});
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await fetchApi('/api/whatsapp/templates', { silent: true });
      const list = Array.isArray(result) ? result : [];
      setTemplates(list);
      const mappings = {};
      list.forEach((template) => (template.genericWebFormStatuses || []).forEach((status) => {
        mappings[status] = String(template.id);
      }));
      setStatusTemplateIds(mappings);
    } catch (error) {
      notify.error(error.message || 'Failed to load templates.');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => { load(); }, [load]);

  const changeStatusTemplate = async (status, value) => {
    try {
      await fetchApi('/api/whatsapp/templates/generic-web-form-status', {
        method: 'POST',
        body: JSON.stringify({ status, templateId: value ? Number(value) : null }),
      });
      setStatusTemplateIds((current) => {
        const next = { ...current };
        if (value) next[status] = value;
        else delete next[status];
        return next;
      });
      setDirty(true);
      notify.info(value ? 'Generic CRM status template updated.' : 'Generic CRM status template cleared.');
    } catch (error) {
      notify.error(error.message || 'Failed to update status template.');
    }
  };

  const sendToExistingLeads = async () => {
    const confirmed = await notify.confirm({
      title: 'Send WhatsApp to existing leads?',
      message: 'Queue the selected status templates for existing Generic CRM leads.',
      confirmText: 'Send messages',
    });
    if (!confirmed) return;
    setSending(true);
    try {
      let afterId = 0;
      let campaignKey;
      const totals = { queued: 0, skipped: 0, failed: 0 };
      do {
        const result = await fetchApi('/api/whatsapp/templates/generic-web-form-send-all', {
          method: 'POST', body: JSON.stringify({ afterId, campaignKey }),
        });
        Object.keys(totals).forEach((key) => { totals[key] += result?.[key] || 0; });
        campaignKey = result.campaignKey;
        afterId = result.nextCursor;
      } while (afterId);
      notify.info(`Queued ${totals.queued} message(s). Skipped ${totals.skipped}. Failed ${totals.failed}.`);
      setDirty(false);
    } catch (error) {
      notify.error(error.message || 'Failed to queue messages for existing leads.');
    } finally {
      setSending(false);
    }
  };

  return (
    <main className="wellness-wa-templates">
      <header className="wa-tpl-header"><div className="wa-tpl-heading"><h1>WhatsApp templates</h1><p>Manage message templates for your CRM.</p></div><button type="button" className="wa-tpl-secondary-button" onClick={load} disabled={loading}><RefreshCw size={15} />Refresh</button></header>
      <section className="wa-tpl-library"><div className="wa-tpl-library-heading"><div><h2>Generic CRM web-form messages by lead status</h2><p>Select a template for each lead status.</p></div></div>
        {loading ? <div className="wa-tpl-empty" role="status">Loading templates…</div> : (
          <div className="wa-tpl-generic-settings">
            {GENERIC_LEAD_STATUSES.map((status) => (
              <label key={status.value} className="wa-tpl-filter"><span>{status.label}</span><select value={statusTemplateIds[status.value] || ''} onChange={(event) => changeStatusTemplate(status.value, event.target.value)} aria-label={`${status.label} template`}><option value="">No template selected</option>{templates.filter((template) => template.status === 'APPROVED').map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}</select></label>
            ))}
            <button type="button" className="wa-tpl-primary-button" onClick={sendToExistingLeads} disabled={sending || !dirty}>{sending ? 'Queuing messages…' : dirty ? 'Send changed templates to existing leads' : 'Templates saved — no existing-lead send pending'}</button>
          </div>
        )}
      </section>
    </main>
  );
}

export default function WhatsAppTemplates() {
  const { pathname } = useLocation();
  return pathname.startsWith('/wellness/') ? <WellnessWhatsAppTemplates /> : <GenericWhatsAppTemplateSettings />;
}
