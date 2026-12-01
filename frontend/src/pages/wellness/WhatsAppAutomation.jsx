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
import './whatsapp/automation.css';

const EMPTY_SETTINGS = {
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
};

const AUTOMATIONS = [
  {
    id: 'bookingConfirmation', title: 'Booking confirmation', group: 'Appointments',
    description: 'Confirm new appointments with the patient and notify the clinic owner.',
    trigger: 'When a booking arrives or a patient is added', Icon: CalendarCheck2, kind: 'branches',
  },
  {
    id: 'cancellation', title: 'Booking cancellation', group: 'Appointments',
    description: 'Notify the patient and clinic owner when a booked appointment is cancelled.',
    trigger: 'When a booked appointment is cancelled', Icon: CalendarX2, kind: 'branches',
  },
  {
    id: 'bookingCompleted', title: 'Booking completed', group: 'Appointments',
    description: 'Send a completion message after the visit is completed and payment is recorded.',
    trigger: 'When the visit is completed and paid', Icon: Check, kind: 'branches',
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

export default function WhatsAppAutomation() {
  const notify = useNotify();
  const [settings, setSettings] = useState(EMPTY_SETTINGS);
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState(null);

  const approvedTemplates = useMemo(
    () => templates.filter((template) => String(template.status).toUpperCase() === 'APPROVED'),
    [templates],
  );
  const activeCount = AUTOMATIONS.filter((automation) => cardIsEnabled(settings, automation)).length;

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const [automationResult, templateResult] = await Promise.all([
        fetchApi('/api/wellness/whatsapp-automations', { silent: true }),
        fetchApi('/api/whatsapp/templates', { silent: true }),
      ]);
      setSettings(normalizeSettings(automationResult?.settings));
      setTemplates(Array.isArray(templateResult) ? templateResult : []);
    } catch (error) {
      notify.error(error.message || 'Could not load WhatsApp automations.');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => { loadSettings(); }, [loadSettings]);

  const saveSettings = async (next, successMessage = 'Automation settings saved.') => {
    setSaving(true);
    try {
      const result = await fetchApi('/api/wellness/whatsapp-automations', {
        method: 'PUT',
        body: JSON.stringify({ settings: next }),
      });
      setSettings(normalizeSettings(result?.settings || next));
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
    const next = copySettings(settings);
    const currentlyEnabled = cardIsEnabled(settings, automation);
    if (automation.kind === 'branches') {
      if (!currentlyEnabled) next[automation.id].customer.enabled = true;
      else {
        next[automation.id].customer.enabled = false;
        next[automation.id].owner.enabled = false;
      }
    } else {
      next[automation.id].enabled = !currentlyEnabled;
    }
    await saveSettings(next, currentlyEnabled ? 'Automation paused.' : 'Automation enabled.');
  };

  const openEditor = (automation) => {
    setEditingId(automation.id);
    setDraft(copySettings(settings)[automation.id]);
  };

  const updateDraft = (update) => setDraft((current) => ({ ...current, ...update }));
  const updateBranch = (branch, update) => setDraft((current) => ({
    ...current,
    [branch]: { ...current[branch], ...update },
  }));

  const saveDraft = async (event) => {
    event.preventDefault();
    const next = copySettings(settings);
    next[editingId] = draft;
    if (await saveSettings(next)) {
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
          <Link to="/wellness/whatsapp/templates" className="wa-auto-secondary"><MessageCircleMore size={16} /> Manage templates</Link>
          <button className="wa-auto-icon-button" type="button" onClick={loadSettings} disabled={loading || saving} aria-label="Refresh automations"><RefreshCw size={17} /></button>
        </div>
      </header>

      <section className="wa-auto-status" aria-label="Automation overview">
        <div className="wa-auto-status-icon"><ShieldCheck size={21} /></div>
        <div className="wa-auto-status-copy">
          <strong>Uses your WhatsApp Business integration</strong>
          <span>Messages use the Meta credentials configured in Settings. Only approved templates can be activated.</span>
        </div>
        <div className="wa-auto-count"><strong>{activeCount}</strong><span>of 7 active</span></div>
      </section>

      <div className="wa-auto-toolbar">
        <div className="wa-auto-search"><Search size={17} /><input className="naked-input" aria-label="Search automations" placeholder="Search automations" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
        <span className="wa-auto-template-count"><Sparkles size={15} /> {approvedTemplates.length} approved template{approvedTemplates.length === 1 ? '' : 's'} available</span>
      </div>

      {loading ? (
        <div className="wa-auto-loading" role="status">Loading your automation settings…</div>
      ) : (
        <>
          {['Appointments', 'Patient retention'].map((group) => {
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
                          <button type="button" className="wa-auto-edit" onClick={() => openEditor(automation)} aria-label={`Configure ${automation.title}`}><Pencil size={15} /></button>
                        </div>
                        <h3>{automation.title}</h3>
                        <p className="wa-auto-description">{automation.description}</p>
                        <div className="wa-auto-trigger"><span>TRIGGER</span><strong>{automation.trigger}</strong></div>
                        <div className="wa-auto-card-bottom">
                          <div className="wa-auto-template-summary">
                            <MessageCircleMore size={14} />
                            {linkedTemplates.length ? linkedTemplates.join(' · ') : 'No template selected'}
                          </div>
                          <label className="wa-auto-switch-row">
                            <span>{enabled ? 'On' : 'Off'}</span>
                            <input type="checkbox" role="switch" aria-label={`${enabled ? 'Pause' : 'Enable'} ${automation.title}`} checked={enabled} disabled={saving} onChange={() => toggleAutomation(automation)} />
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

      {currentAutomation && draft && (
        <div className="wa-auto-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setEditingId(null); }}>
          <section className="wa-auto-dialog" role="dialog" aria-modal="true" aria-labelledby="wa-auto-dialog-title">
            <div className="wa-auto-dialog-header">
              <div><span className="wa-auto-dialog-icon"><currentAutomation.Icon size={19} /></span><div><span className="wa-auto-eyebrow">AUTOMATION SETTINGS</span><h2 id="wa-auto-dialog-title">{currentAutomation.title}</h2></div></div>
              <button type="button" className="wa-auto-close" aria-label="Close settings" onClick={() => setEditingId(null)} disabled={saving}><X size={18} /></button>
            </div>
            <p className="wa-auto-dialog-intro">{currentAutomation.description}</p>
            <form onSubmit={saveDraft}>
              {currentAutomation.kind === 'days' && (
                <>
                  <Toggle checked={draft.enabled} onChange={(enabled) => updateDraft({ enabled })} label="Enable this reminder" />
                  <div className="wa-auto-rule-note"><Clock3 size={17} /><span>{currentAutomation.trigger}. The daily reminder job checks this schedule and avoids sending the same reminder twice.</span></div>
                  <label className="wa-auto-field wa-auto-number-field"><span>{currentAutomation.daysLabel}</span><div><input type="number" min="1" max="3650" required value={draft[currentAutomation.daysField]} onChange={(event) => updateDraft({ [currentAutomation.daysField]: event.target.value === '' ? '' : Number(event.target.value) })} /><small>days</small></div></label>
                  <TemplateSelect templates={approvedTemplates} value={draft.templateId} onChange={(templateId) => updateDraft({ templateId })} label="WhatsApp template" />
                </>
              )}

              {currentAutomation.kind === 'branches' && (
                <>
                  <div className="wa-auto-branch">
                    <div className="wa-auto-branch-heading"><span><UserRound size={16} /></span><div><strong>Patient notification</strong><small>Send to the phone number on the patient record.</small></div></div>
                    <Toggle checked={draft.customer.enabled} onChange={(enabled) => updateBranch('customer', { enabled })} label="Send to patient" />
                    <TemplateSelect templates={approvedTemplates} value={draft.customer.templateId} onChange={(templateId) => updateBranch('customer', { templateId })} label="Patient message template" />
                  </div>
                  <div className="wa-auto-branch">
                    <div className="wa-auto-branch-heading"><span><UsersRound size={16} /></span><div><strong>Clinic owner notification</strong><small>Send a separate notification to the owner’s mobile.</small></div></div>
                    <Toggle checked={draft.owner.enabled} onChange={(enabled) => updateBranch('owner', { enabled })} label="Send to clinic owner" />
                    <label className="wa-auto-field"><span>Owner recipient number</span><input type="tel" aria-label="Owner recipient number" inputMode="tel" autoComplete="tel" placeholder="e.g. +91 98765 43210" value={draft.owner.recipientPhone || ''} onChange={(event) => updateBranch('owner', { recipientPhone: event.target.value })} /><small>This must be different from your WhatsApp Business number.</small></label>
                    <TemplateSelect templates={approvedTemplates} value={draft.owner.templateId} onChange={(templateId) => updateBranch('owner', { templateId })} label="Owner message template" />
                  </div>
                  <div className="wa-auto-rule-note"><CalendarCheck2 size={17} /><span>{currentAutomation.id === 'bookingConfirmation'
                    ? 'Triggered by online bookings and when a new patient is added manually, including walk-ins.'
                    : currentAutomation.id === 'bookingCompleted'
                      ? 'Triggered only when the visit has been marked completed and its payment is recorded.'
                      : 'Triggered when a previously booked appointment is cancelled.'}</span></div>
                </>
              )}

              {approvedTemplates.length === 0 && <div className="wa-auto-no-templates"><MessageCircleMore size={17} /><span>No approved templates are available. <Link to="/wellness/whatsapp/templates">Create or sync templates</Link> before enabling this automation.</span></div>}
              <div className="wa-auto-dialog-actions">
                <button type="button" className="wa-auto-cancel" onClick={() => setEditingId(null)} disabled={saving}>Cancel</button>
                <button type="submit" className="wa-auto-save" disabled={saving}>{saving ? 'Saving…' : 'Save settings'}<ChevronRight size={16} /></button>
              </div>
            </form>
          </section>
        </div>
      )}
    </main>
  );
}
