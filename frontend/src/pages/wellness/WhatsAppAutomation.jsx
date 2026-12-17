import ReminderTime from './whatsapp/ReminderTime';
import AutomationTemplateFields from './whatsapp/AutomationTemplateFields';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BellRing,
  CalendarCheck2,
  CalendarX2,
  Check,
  ChevronRight,
  Clock3,
  MessageCircleMore,
  PackageCheck,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react';
import { fetchApi } from '../../utils/api';
import { useNotify } from '../../utils/notify';
import { usePermissions } from '../../hooks/usePermissions';
import RetentionReminders from './whatsapp/RetentionReminders';
import './whatsapp/automation.css';

const EMPTY_SETTINGS = {
  bookingReminder: { enabled: false, daysBeforeBooking: 1, templateId: null },
  serviceReminder: { enabled: false, daysAfterService: 30, templateId: null },
  productReminder: { enabled: false, daysAfterPurchase: 30, templateId: null },
  bookingConfirmation: {
    customer: { enabled: false, templateId: null },
    owner: { enabled: false, recipientPhone: '', templateId: null },
  },
  cancellation: {
    customer: { enabled: false, templateId: null },
    owner: { enabled: false, recipientPhone: '', templateId: null },
  },
  bookingCompleted: {
    customer: { enabled: false, templateId: null },
    owner: { enabled: false, recipientPhone: '', templateId: null },
  },
  packageExpiry: { enabled: false, daysBeforeExpiry: 7, templateId: null },
  membershipExpiry: { enabled: false, daysBeforeExpiry: 7, templateId: null },
  birthday: { enabled: false, templateId: null, timing: 'on', days: 0 },
  anniversary: { enabled: false, templateId: null, timing: 'on', days: 0 },
};

const AUTOMATIONS = [
  ...['Birthday', 'Anniversary'].map(title => ({
    id: title.toLowerCase(), title, group: 'Celebrate special occasions', Icon: Sparkles, kind: 'occasion',
    description: `Send patients a WhatsApp greeting for their ${title.toLowerCase()}.`,
  })),
  {
    id: 'bookingConfirmation', title: 'Booking confirmation', group: 'Appointments',
    description: 'Confirm new appointments with the patient and notify the clinic owner.',
    trigger: 'When a booking arrives or a patient is added', Icon: CalendarCheck2, kind: 'branches',
  },
  {
    id: 'cancellation', title: 'Booking cancellation', group: 'Appointments',
    description: 'Notify the patient when the clinic cancels, or the clinic owner when the patient cancels.',
    trigger: 'When a booked appointment is cancelled', Icon: CalendarX2, kind: 'branches',
  },
  {
    id: 'bookingCompleted', title: 'Booking completed', group: 'Appointments',
    description: 'Send a completion message after the visit is completed and payment is recorded.',
    trigger: 'When the visit is completed and paid', Icon: Check, kind: 'branches',
  },
  {
    id: 'bookingReminder', title: 'Upcoming booking reminder', group: 'Appointments',
    description: 'Remind the patient before their scheduled appointment.',
    trigger: 'Before a booked appointment', Icon: BellRing, kind: 'days', daysField: 'daysBeforeBooking', daysLabel: 'Send reminder this many days before the appointment',
  },
  {
    id: 'serviceReminder', title: 'Service reminder', group: 'Patient retention',
    description: 'Invite patients back after a completed service, on your chosen schedule.',
    trigger: 'After a completed service', Icon: BellRing, kind: 'days', daysField: 'daysAfterService', daysLabel: 'Send reminder this many days after the service',
  },
  {
    id: 'productReminder', title: 'Product reminder', group: 'Patient retention',
    description: 'Follow up about products a patient previously purchased.',
    trigger: 'After a completed product purchase', Icon: PackageCheck, kind: 'days', daysField: 'daysAfterPurchase', daysLabel: 'Send reminder this many days after purchase',
  },
  {
    id: 'packageExpiry', title: 'Package expiry', group: 'Patient retention',
    description: 'Prompt patients to use their remaining package benefits before expiry.',
    trigger: 'Before a treatment package expires', Icon: Clock3, kind: 'days', daysField: 'daysBeforeExpiry', daysLabel: 'Send reminder this many days before expiry',
  },
  {
    id: 'membershipExpiry', title: 'Membership expiry', group: 'Patient retention',
    description: 'Give members time to use their benefits or renew before expiry.',
    trigger: 'Before a membership expires', Icon: UsersRound, kind: 'days', daysField: 'daysBeforeExpiry', daysLabel: 'Send reminder this many days before expiry',
  },
];

function copySettings(settings) {
  return JSON.parse(JSON.stringify(settings));
}

function normalizeSettings(source = {}) {
  const normalized = copySettings(EMPTY_SETTINGS);
  for (const [key, value] of Object.entries(source || {})) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !normalized[key]) continue;
    if (['bookingConfirmation', 'bookingCompleted'].includes(key)) {
      normalized[key] = {
        customer: { ...normalized[key].customer, ...(value.customer || {}) },
        owner: { ...normalized[key].owner, ...(value.owner || {}) },
      };
    } else if (key === 'cancellation') {
      const hasBranches = Object.prototype.hasOwnProperty.call(value, 'customer')
        || Object.prototype.hasOwnProperty.call(value, 'owner');
      if (hasBranches) {
        normalized[key] = {
          customer: { ...normalized[key].customer, ...(value.customer || {}) },
          owner: { ...normalized[key].owner, ...(value.owner || {}) },
        };
      } else {
        normalized[key].customer = {
          ...normalized[key].customer,
          ...(Object.prototype.hasOwnProperty.call(value, 'enabled') ? { enabled: value.enabled } : {}),
          ...(Object.prototype.hasOwnProperty.call(value, 'templateId') ? { templateId: value.templateId } : {}),
        };
      }
    } else {
      normalized[key] = { ...normalized[key], ...value };
    }
  }
  return normalized;
}

function cardIsEnabled(config, automation) {
  const value = config[automation.id];
  if (Array.isArray(value?.rules)) return value.rules.some(rule => rule.enabled);
  return automation.kind === 'branches'
    ? Boolean(value?.customer?.enabled || value?.owner?.enabled)
    : Boolean(value?.enabled);
}

function templateLabel(template) {
  return `${template.name} · ${template.language || 'default language'}`;
}

function TemplateSelect({ templates, value, onChange, label }) {
  return (
    <label className="wa-auto-field">
      <span>{label}</span>
      <select value={value || ''} onChange={(event) => onChange(event.target.value ? Number(event.target.value) : null)}>
        <option value="">Choose an approved template</option>
        {templates.map((template) => (
          <option key={template.id} value={template.id}>{templateLabel(template)}</option>
        ))}
      </select>
    </label>
  );
}

function Toggle({ checked, onChange, label }) {
  return (
    <label className="wa-auto-toggle">
      <span>{label}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span className="wa-auto-toggle-track" aria-hidden="true"><span /></span>
    </label>
  );
}

function OccasionPatients({ automation, close }) {
  const limit = 20;
  const [query, setQuery] = useState('');
  const search = query.trim();
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setResult(null);
    setError('');
    const load = () => fetchApi(`/api/wellness/whatsapp-automations/occasions/${automation.id}/patients?page=${page}&limit=${limit}&q=${encodeURIComponent(search)}`, { silent: true })
      .then(data => { if (current) setResult(data); })
      .catch(err => { if (current) setError(err.message || 'Could not load eligible patients.'); });
    const timer = search ? setTimeout(load, 200) : null;
    if (!search) load();
    return () => { current = false; clearTimeout(timer); };
  }, [automation.id, page, attempt, search]);

  return (
    <div className="wa-auto-overlay" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
      <section className="wa-auto-dialog wa-occasion-list" role="dialog" aria-modal="true" aria-labelledby="occasion-patients-title">
        <div className="wa-auto-dialog-header">
          <h2 id="occasion-patients-title">{automation.title} eligible patients</h2>
          <button type="button" className="wa-auto-close" aria-label="Close patient list" onClick={close}><X size={18} /></button>
        </div>
        <label className="wa-auto-search"><Search size={17} aria-hidden="true" /><input autoFocus type="search" className="naked-input" aria-label="Search eligible patients by name" placeholder="Search patients by name" maxLength={120} value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} /></label>
        {error ? <div role="alert">{error} <button type="button" className="wa-auto-secondary" onClick={() => setAttempt(attempt + 1)}>Retry</button></div>
          : !result ? <p role="status">Loading patients…</p>
            : <>
              <p role="status">{result.total ? `${result.total} ${search ? 'matching' : 'eligible'} ${result.total === 1 ? 'patient' : 'patients'}` : search ? 'No patients match your search.' : 'No eligible patients.'}</p>
              {result.total > 0 && <div className="wa-occasion-columns"><span>Patient name</span><span>{automation.title}</span></div>}
              <ul className="wa-rule-items">
                {result.patients.map(patient => <li key={patient.id} className="wa-rule-row">
                  <span>{patient.name}</span><time dateTime={patient.date}>{new Date(patient.date).toLocaleDateString(undefined, { month: 'long', day: 'numeric', timeZone: 'UTC' })}</time>
                </li>)}
              </ul>
              {(page > 1 || result.total > limit) && <div className="wa-auto-dialog-actions">
                <button type="button" className="wa-auto-cancel" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
                <span>Page {page} of {Math.ceil(result.total / limit)}</span>
                <button type="button" className="wa-auto-cancel" disabled={page * limit >= result.total} onClick={() => setPage(page + 1)}>Next</button>
              </div>}
            </>}
      </section>
    </div>
  );
}

export default function WhatsAppAutomation() {
  const notify = useNotify();
  const { hasPermission, isReady: permissionsReady } = usePermissions();
  const canWriteAutomation = permissionsReady && hasPermission('wellness_whatsapp_automations', 'write');
  const canManageTemplates = permissionsReady && hasPermission('wellness_whatsapp_templates', 'read');
  const [settings, setSettings] = useState(EMPTY_SETTINGS);
  const [organizationTimezone, setOrganizationTimezone] = useState('');
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [retention, setRetention] = useState(null);
  const [patientList, setPatientList] = useState(null);
  const [draft, setDraft] = useState(null);

  const approvedTemplates = useMemo(
    () => templates.filter((template) => template.isAvailableForCurrentAccount !== false && template.purpose === 'AUTOMATION' && String(template.status).toUpperCase() === 'APPROVED'),
    [templates],
  );
  const templatesFor = key => approvedTemplates.filter(template => template.purposeCategoryKey === key);
  const editorTemplates = templatesFor(editingId);
  const activeCount = AUTOMATIONS.filter((automation) => cardIsEnabled(settings, automation)).length;

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const [automationResult, templateResult] = await Promise.all([
        fetchApi('/api/wellness/whatsapp-automations', { silent: true }),
        fetchApi('/api/whatsapp/templates', { silent: true }),
      ]);
      setOrganizationTimezone(automationResult?.organizationTimezone);
      setSettings(normalizeSettings(automationResult?.settings));
      setTemplates(Array.isArray(templateResult) ? templateResult : []);
    } catch (error) {
      notify.error(error.message || 'Could not load WhatsApp automations.');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => { loadSettings(); }, [loadSettings]);

  const saveSettings = async (next, successMessage = 'Automation settings saved.', previous) => {
    if (!canWriteAutomation) return false;
    setSaving(true);
    try {
      const result = await fetchApi('/api/wellness/whatsapp-automations', {
        method: 'PUT',
        body: JSON.stringify({ settings: next, previous }),
      });
      setSettings(normalizeSettings(result?.settings || { ...settings, ...next }));
      notify.success(successMessage);
      return true;
    } catch (error) {
      notify.error(error.message || 'Could not save automation settings.');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const toggleAutomation = async (automation) => {
    if (!canWriteAutomation) return;
    const previous = settings[automation.id];
    const next = copySettings(settings)[automation.id];
    const enable = !cardIsEnabled(settings, automation);
    const approved = node => templatesFor(automation.id).some(template => Number(template.id) === Number(node.templateId));
    if (Array.isArray(next.rules)) {
      next.rules.forEach(rule => { rule.enabled = enable && approved(rule); });
      next.enabled = next.rules.some(rule => rule.enabled);
      if (enable && !next.enabled) {
        setRetention({ automation, adding: !next.rules.length });
        return;
      }
    } else if (automation.kind === 'branches') {
      next.customer.enabled = enable && approved(next.customer);
      next.owner.enabled = enable && approved(next.owner) && Boolean(next.owner.recipientPhone?.trim());
      if (enable && !next.customer.enabled && !next.owner.enabled) {
        openEditor(automation);
        return;
      }
    } else {
      if (enable && !approved(next)) {
        if (automation.group === 'Patient retention') setRetention({ automation, adding: !next.templateId });
        else openEditor(automation, automation.kind === 'occasion' ? { enabled: true } : {});
        return;
      }
      next.enabled = enable;
    }
    await saveSettings({ [automation.id]: next }, enable ? 'Automation enabled.' : 'Automation paused.', { [automation.id]: previous });
  };

  const openEditor = (automation, changes = {}) => {
    if (!canWriteAutomation) return;
    setEditingId(automation.id);
    setDraft({ ...copySettings(settings)[automation.id], ...changes });
  };

  const updateDraft = (update) => setDraft((current) => ({ ...current, ...update }));
  const updateBranch = (branch, update) => setDraft((current) => ({
    ...current,
    [branch]: { ...current[branch], ...update },
  }));

  const saveDraft = async (event) => {
    event.preventDefault();
    if (!canWriteAutomation) return;
    if (await saveSettings({ [editingId]: draft }, undefined, { [editingId]: settings[editingId] })) {
      setEditingId(null);
      setDraft(null);
    }
  };

  const filtered = AUTOMATIONS.filter((automation) => (
    `${automation.title} ${automation.description} ${automation.group}`.toLowerCase().includes(query.trim().toLowerCase())
  ));
  const currentAutomation = AUTOMATIONS.find((automation) => automation.id === editingId);

  return (
    <main className="wellness-wa-automation">
      <header className="wa-auto-header">
        <div>
          <div className="wa-auto-eyebrow"><MessageCircleMore size={15} /> WHATSAPP BUSINESS</div>
          <h1>Patient messaging automations</h1>
          <p>Send timely, approved WhatsApp messages from your clinic’s booking and care activity.</p>
        </div>
        <div className="wa-auto-header-actions">
          {canManageTemplates && <Link to="/wellness/whatsapp/templates" className="wa-auto-secondary"><MessageCircleMore size={16} /> Manage templates</Link>}
          <button className="wa-auto-icon-button" type="button" onClick={loadSettings} disabled={loading || saving} aria-label="Refresh automations"><RefreshCw size={17} /></button>
        </div>
      </header>

      <section className="wa-auto-status" aria-label="Automation overview">
        <div className="wa-auto-status-icon"><ShieldCheck size={21} /></div>
        <div className="wa-auto-status-copy">
          <strong>Uses your WhatsApp Business integration</strong>
          <span>Messages use the Meta credentials configured in Settings. Only approved templates can be activated.</span>
        </div>
        <div className="wa-auto-count"><strong>{activeCount}</strong><span>of {AUTOMATIONS.length} active</span></div>
      </section>

      <div className="wa-auto-toolbar">
        <div className="wa-auto-search"><Search size={17} /><input className="naked-input" aria-label="Search automations" placeholder="Search automations" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
        <span className="wa-auto-template-count"><Sparkles size={15} /> {approvedTemplates.length} approved template{approvedTemplates.length === 1 ? '' : 's'} available</span>
      </div>

      {loading ? (
        <div className="wa-auto-loading" role="status">Loading your automation settings…</div>
      ) : (
        <>
          {['Appointments', 'Patient retention', 'Celebrate special occasions'].map((group) => {
            const items = filtered.filter((automation) => automation.group === group);
            if (!items.length) return null;
            return (
              <section className="wa-auto-group" key={group}>
                <div className="wa-auto-group-heading"><div><span>{group === 'Appointments' ? <CalendarCheck2 size={17} /> : <Sparkles size={17} />}</span><h2>{group}</h2></div><span>{items.length} automations</span></div>
                <div className="wa-auto-grid">
                  {items.map((automation) => {
                    const Icon = automation.Icon;
                    const enabled = cardIsEnabled(settings, automation);
                    const value = settings[automation.id];
                    const linkedTemplateIds = automation.kind === 'branches'
                      ? [value?.customer?.templateId, value?.owner?.templateId].filter(Boolean)
                      : [value?.templateId].filter(Boolean);
                    const linkedTemplates = linkedTemplateIds.map((id) => templates.find((item) => Number(item.id) === Number(id))?.name).filter(Boolean);
                    return (
                      <article className={`wa-auto-card${enabled ? ' is-enabled' : ''}`} key={automation.id}>
                        <div className="wa-auto-card-top">
                          <span className="wa-auto-card-icon"><Icon size={19} /></span>
                          <span className={`wa-auto-state${enabled ? ' active' : ''}`}><i />{enabled ? 'Active' : 'Paused'}</span>
                          {canWriteAutomation && <button type="button" className="wa-auto-edit" onClick={() => group === 'Patient retention' ? setRetention({ automation, adding: false }) : openEditor(automation)} aria-label={`Configure ${automation.title}`}><Pencil size={15} /></button>}
                        </div>
                        <h3>{automation.title}</h3>
                        <p className="wa-auto-description">{automation.description}</p>
                        <div className="wa-auto-trigger"><span>TRIGGER</span><strong>{automation.kind === 'occasion'
                          ? value.timing === 'on' ? `On the patient’s ${automation.id}` : `${value.days} day${value.days === 1 ? '' : 's'} ${value.timing} the patient’s ${automation.id}`
                          : automation.trigger}</strong></div>
                        {automation.kind === 'occasion' && <button type="button" className="wa-auto-secondary wa-rule-add" aria-label={`View eligible patients for ${automation.title}`} onClick={() => setPatientList(automation)}><UsersRound size={16} /> View eligible patients</button>}
                        {canWriteAutomation && group === 'Patient retention' && <button type="button" className="wa-auto-secondary wa-rule-add" aria-label={`Add reminder for ${automation.title}`} onClick={() => setRetention({ automation, adding: true })}><Plus size={16} /> Add reminder</button>}
                        <div className="wa-auto-card-bottom">
                          <div className="wa-auto-template-summary">
                            <MessageCircleMore size={14} />
                            {value.rules ? value.rules.length + ' reminders' : linkedTemplates.length ? linkedTemplates.join(' · ') : 'No template selected'}
                          </div>
                          <label className="wa-auto-switch-row">
                            <span>{enabled ? 'On' : 'Off'}</span>
                            <input type="checkbox" role="switch" aria-label={`${enabled ? 'Pause' : 'Enable'} ${automation.title}`} checked={enabled} disabled={saving || !canWriteAutomation} onChange={() => toggleAutomation(automation)} />
                            <span className="wa-auto-toggle-track" aria-hidden="true"><span /></span>
                          </label>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
          {filtered.length === 0 && <div className="wa-auto-empty">No automations match “{query}”.</div>}
        </>
      )}

      <footer className="wa-auto-footer"><UserRound size={15} /> Patient opt-outs are respected automatically. Template messages are sent through your connected Meta WhatsApp Business account.</footer>

      {patientList && <OccasionPatients automation={patientList} close={() => setPatientList(null)} />}
      {retention && <RetentionReminders timezone={organizationTimezone} automation={retention.automation} startAdding={retention.adding}
        value={settings[retention.automation.id]} templates={templatesFor(retention.automation.id)} saving={saving} close={() => setRetention(null)}
        save={rules => saveSettings({ [retention.automation.id]: { ...settings[retention.automation.id], rules,
          templateId: null, enabled: rules.some(rule => rule.enabled) } }, 'Reminders saved.', { [retention.automation.id]: settings[retention.automation.id] })} />}
      {currentAutomation && draft && (
        <div className="wa-auto-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setEditingId(null); }}>
          <section className="wa-auto-dialog" role="dialog" aria-modal="true" aria-labelledby="wa-auto-dialog-title">
            <div className="wa-auto-dialog-header">
              <div><span className="wa-auto-dialog-icon"><currentAutomation.Icon size={19} /></span><div><span className="wa-auto-eyebrow">AUTOMATION SETTINGS</span><h2 id="wa-auto-dialog-title">{currentAutomation.title}</h2></div></div>
              <button type="button" className="wa-auto-close" aria-label="Close settings" onClick={() => setEditingId(null)} disabled={saving}><X size={18} /></button>
            </div>
            <p className="wa-auto-dialog-intro">{currentAutomation.description}</p>
            <form onSubmit={saveDraft}>
              {['occasion', 'days'].includes(currentAutomation.kind) &&
                <ReminderTime value={draft.sendTime} timezone={organizationTimezone} onChange={sendTime => updateDraft({ sendTime })} />}
              {currentAutomation.kind === 'occasion' && <>
                <Toggle label="Send to patient" checked={draft.enabled} onChange={enabled => updateDraft({ enabled })} />
                <label className="wa-auto-field"><span>Send message</span>
                  <select value={draft.timing} onChange={event => updateDraft({
                    timing: event.target.value, days: event.target.value === 'on' ? 0 : draft.days || 1,
                  })}>
                    <option value="on">On the {currentAutomation.id}</option>
                    <option value="before">Before the {currentAutomation.id}</option>
                    <option value="after">After the {currentAutomation.id}</option>
                  </select>
                </label>
                {draft.timing !== 'on' && <label className="wa-auto-field"><span>Number of days</span>
                  <input type="number" min="1" max="365" required value={draft.days} onChange={event => updateDraft({ days: event.target.value === '' ? '' : Number(event.target.value) })} />
                </label>}
                <TemplateSelect templates={editorTemplates} value={draft.templateId} onChange={templateId => updateDraft({ templateId, bindings: undefined })} label="WhatsApp template" />
                <AutomationTemplateFields template={editorTemplates.find(t => Number(t.id) === Number(draft.templateId))} enabled={draft.enabled} bindings={draft.bindings} onChange={bindings => updateDraft({ bindings })} />
              </>}
              {currentAutomation.kind === 'days' && (
                <>
                  <Toggle checked={draft.enabled} onChange={(enabled) => updateDraft({ enabled })} label="Enable this reminder" />
                  <div className="wa-auto-rule-note"><Clock3 size={17} /><span>{currentAutomation.trigger}. The reminder is queued at the selected organization time.</span></div>
                  <label className="wa-auto-field wa-auto-number-field"><span>{currentAutomation.daysLabel}</span><div><input type="number" min="1" max="3650" required value={draft[currentAutomation.daysField]} onChange={(event) => updateDraft({ [currentAutomation.daysField]: event.target.value === '' ? '' : Number(event.target.value) })} /><small>days</small></div></label>
                  <TemplateSelect templates={editorTemplates} value={draft.templateId} onChange={(templateId) => updateDraft({ templateId, bindings: undefined })} label="WhatsApp template" />
                  <AutomationTemplateFields template={editorTemplates.find(t => Number(t.id) === Number(draft.templateId))} enabled={draft.enabled} bindings={draft.bindings} onChange={bindings => updateDraft({ bindings })} />
                </>
              )}

              {currentAutomation.kind === 'branches' && (
                <>
                  <div className="wa-auto-branch">
                    <div className="wa-auto-branch-heading"><span><UserRound size={16} /></span><div><strong>Patient notification</strong><small>Send to the phone number on the patient record.</small></div></div>
                    <Toggle checked={draft.customer.enabled} onChange={(enabled) => updateBranch('customer', { enabled })} label="Send to patient" />
                    <TemplateSelect templates={editorTemplates} value={draft.customer.templateId} onChange={(templateId) => updateBranch('customer', { templateId, bindings: undefined })} label="Patient message template" />
                    <AutomationTemplateFields template={editorTemplates.find(t => Number(t.id) === Number(draft.customer.templateId))} enabled={draft.customer.enabled} bindings={draft.customer.bindings} onChange={bindings => updateBranch('customer', { bindings })} />
                  </div>
                  <div className="wa-auto-branch">
                    <div className="wa-auto-branch-heading"><span><UsersRound size={16} /></span><div><strong>Clinic owner notification</strong><small>Send a separate notification to the owner’s mobile.</small></div></div>
                    <Toggle checked={draft.owner.enabled} onChange={(enabled) => updateBranch('owner', { enabled })} label="Send to clinic owner" />
                    <label className="wa-auto-field"><span>Owner recipient number</span><input type="tel" aria-label="Owner recipient number" inputMode="tel" autoComplete="tel" placeholder="e.g. +91 98765 43210" value={draft.owner.recipientPhone || ''} onChange={(event) => updateBranch('owner', { recipientPhone: event.target.value })} /><small>This must be different from your WhatsApp Business number.</small></label>
                    <TemplateSelect templates={editorTemplates} value={draft.owner.templateId} onChange={(templateId) => updateBranch('owner', { templateId, bindings: undefined })} label="Owner message template" />
                    <AutomationTemplateFields template={editorTemplates.find(t => Number(t.id) === Number(draft.owner.templateId))} enabled={draft.owner.enabled} bindings={draft.owner.bindings} onChange={bindings => updateBranch('owner', { bindings })} />
                  </div>
                  <div className="wa-auto-rule-note"><CalendarCheck2 size={17} /><span>{currentAutomation.id === 'bookingConfirmation'
                    ? 'Triggered by online bookings and when a new patient is added manually, including walk-ins.'
                    : currentAutomation.id === 'bookingCompleted'
                      ? 'Triggered only when the visit has been marked completed and its payment is recorded.'
                      : 'When the clinic cancels, the patient is notified. When the patient cancels, the clinic owner is notified.'}</span></div>
                </>
              )}

              {editorTemplates.length === 0 && <div className="wa-auto-no-templates"><MessageCircleMore size={17} /><span>No approved templates are available for this automation category. {canManageTemplates ? <Link to="/wellness/whatsapp/templates">Create or sync templates</Link> : 'Ask an administrator to create or sync templates'} before enabling this automation.</span></div>}
              <div className="wa-auto-dialog-actions">
                <button type="button" className="wa-auto-cancel" onClick={() => setEditingId(null)} disabled={saving}>Cancel</button>
                <button type="submit" className="wa-auto-save" disabled={saving || !canWriteAutomation || (currentAutomation.kind === 'occasion' && draft.enabled && !editorTemplates.some(template => Number(template.id) === Number(draft.templateId)))}>{saving ? 'Saving…' : 'Save settings'}<ChevronRight size={16} /></button>
              </div>
            </form>
          </section>
        </div>
      )}
    </main>
  );
}
