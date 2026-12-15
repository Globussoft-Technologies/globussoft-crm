import ReminderTime from './ReminderTime';
import AutomationTemplateFields from './AutomationTemplateFields';
import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import SearchableSelect from '../../../components/ui/SearchableSelect';
import Modal from '../../../components/ui/Modal';
import { fetchApi } from '../../../utils/api';

const catalogues = {
  serviceReminder: 'services',
  productReminder: 'products',
  packageExpiry: 'packages',
  membershipExpiry: 'memberships',
};

function categoryOf(item) {
  return item.serviceCategory?.name || item.category?.name || (typeof item.category === 'string' && item.category) || item.productType || '';
}

function CataloguePicker({ label, endpoint, initial, apply, cancel }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [selection, setSelection] = useState(initial);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [category, setCategory] = useState('');
  const categories = [...new Set((items || []).map(categoryOf).filter(Boolean))].sort();
  useEffect(() => {
    let active = true;
    setError('');
    fetchApi('/api/wellness/whatsapp-automations/catalogue/' + endpoint).then(result => {
      const rows = result;
      if (!Array.isArray(rows)) throw new Error('Could not read catalogue.');
      if (active) setItems(rows);
    }).catch(err => { if (active) setError(err.message || 'Could not load catalogue.'); });
    return () => { active = false; };
  }, [endpoint, attempt]);
  const selected = id => selection === null || selection.includes(id);
  const visible = (items || []).filter(item => item.name.toLowerCase().includes(search.trim().toLowerCase())
    && (filter === 'all' || selected(item.id))
    && (!category || categoryOf(item) === category));
  const toggle = id => {
    const ids = selection ?? items.map(item => item.id);
    setSelection(ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id]);
  };
  return <div className="wa-rule-form">
    <input className="input-field" aria-label={'Search ' + label} placeholder={'Search ' + label} value={search} onChange={e => setSearch(e.target.value)} />
    <div className="wa-rule-filters" role="group" aria-label="Catalogue filters">
      {[
        ['all', 'All'], ['selected', 'Selected ' + label],
      ].map(([key, text]) => <button type="button" key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{text}</button>)}
      {categories.length > 0 && <select className="input-field wa-rule-category" aria-label="Category" value={category} onChange={e => setCategory(e.target.value)}>
        <option value="">All categories</option>
        {categories.map(name => <option key={name} value={name}>{name}</option>)}
      </select>}
    </div>
    {error ? <div role="alert">{error} <button onClick={() => setAttempt(n => n + 1)}>Retry</button></div> : items === null ? <p role="status">Loading catalogue…</p> : <>
      <label className="wa-rule-item"><input type="checkbox" checked={selection === null} onChange={e => setSelection(e.target.checked ? null : [])} />Select all {label}, including future additions</label>
      <div className="wa-rule-items">{visible.map(item => <label className="wa-rule-item" key={item.id}>
        <input type="checkbox" checked={selected(item.id)} onChange={() => toggle(item.id)} />
        <span>{item.name}{item.currentStock != null && <small>Stock: {item.currentStock}</small>}</span>
        <small>{new Intl.NumberFormat('en-IN', { style: 'currency', currency: item.currency || 'INR' }).format(item.price ?? item.basePrice ?? 0)}</small>
      </label>)}{!visible.length && <p>No matching {label}.</p>}</div>
    </>}
    <div className="wa-rule-actions"><button className="wa-auto-cancel" onClick={cancel}>Cancel</button>
      <button className="wa-auto-save" disabled={!items || selection?.length === 0} onClick={() => apply(selection)}>Apply</button></div>
  </div>;
}

function ReminderSwitch({ label, enabled, disabled, onChange, showLabel }) {
  return <label className={'wa-auto-switch-row wa-rule-switch' + (showLabel ? ' wa-rule-switch-heading' : '')}>
    {showLabel && <strong>{label}</strong>}
    <span aria-hidden="true">{enabled ? 'On' : 'Off'}</span>
    <input type="checkbox" role="switch" aria-label={label} checked={enabled} disabled={disabled} onChange={e => onChange(e.target.checked)} />
    <span className="wa-auto-toggle-track" aria-hidden="true"><span /></span>
  </label>;
}

export default function RetentionReminders({ timezone, automation, value, templates, startAdding, saving, save, close }) {
  const label = catalogues[automation.id];
  const rules = value.rules ?? (value.templateId ? [{ id: 'legacy', name: automation.title, enabled: value.enabled,
    sendTime: value.sendTime, templateId: value.templateId, bindings: value.bindings, days: value[automation.daysField], itemIds: null }] : []);
  const newRule = () => ({ id: crypto.randomUUID(), name: '', days: value[automation.daysField], templateId: '', enabled: false, itemIds: null });
  const [draft, setDraft] = useState(() => startAdding ? newRule() : null);
  const [deleteId, setDeleteId] = useState(null);
  const [picking, setPicking] = useState(false);
  const patch = update => setDraft(current => ({ ...current, ...update }));
  const dismiss = () => {
    if (saving) return;
    if (picking) setPicking(false);
    else close();
  };
  const submit = async event => {
    event.preventDefault();
    const record = { ...draft, name: draft.name.trim(), days: Number(draft.days), templateId: Number(draft.templateId) };
    const next = rules.some(rule => rule.id === record.id) ? rules.map(rule => rule.id === record.id ? record : rule) : [...rules, record];
    if (await save(next)) setDraft(null);
  };
  return <Modal open title={picking ? 'Select ' + label : automation.title} onClose={dismiss} style={{ minWidth: 0 }}>
    {picking ? <CataloguePicker label={label} endpoint={automation.id} initial={draft.itemIds} cancel={() => setPicking(false)}
      apply={itemIds => { patch({ itemIds }); setPicking(false); }} /> : draft ? <form className="wa-rule-form" onSubmit={submit}>
      <ReminderSwitch label="Enable reminder" showLabel enabled={draft.enabled} disabled={saving} onChange={enabled => patch({ enabled })} />
      <label className="wa-auto-field">Reminder name<input autoFocus required maxLength={120} value={draft.name} onChange={e => patch({ name: e.target.value })} /></label>
      <label className="wa-auto-field">{automation.daysLabel}<input required type="number" min="1" max="3650" value={draft.days} onChange={e => patch({ days: e.target.value })} /></label>
      <ReminderTime value={draft.sendTime} timezone={timezone} onChange={sendTime => patch({ sendTime })} />
      <div className="wa-auto-field">
        <label htmlFor="wa-reminder-template">WhatsApp template</label>
        <SearchableSelect id="wa-reminder-template" ariaLabel="WhatsApp template" required
          placeholder="Choose an approved template" emptyLabel="No matching approved templates"
          options={templates.map(t => ({ value: t.id, label: t.name, hint: t.language, keywords: t.language }))}
          value={draft.templateId} onChange={templateId => patch({ templateId, bindings: undefined })}
          boundarySelector='[role="dialog"]' popoverZIndex={10000} />
      </div>
      <AutomationTemplateFields template={templates.find(t => Number(t.id) === Number(draft.templateId))} enabled={draft.enabled} bindings={draft.bindings} onChange={bindings => patch({ bindings })} />
      <div className="wa-rule-actions"><span>{draft.itemIds === null ? 'All ' + label : draft.itemIds.length + ' ' + label + ' selected'}</span>
        <button type="button" className="wa-auto-secondary" onClick={() => setPicking(true)}>Select {label}</button></div>
      <div className="wa-rule-actions"><button type="button" disabled={saving} className="wa-auto-cancel" onClick={() => setDraft(null)}>Cancel</button>
        <button className="wa-auto-save" disabled={saving || !draft.name.trim() || !draft.templateId}>Save reminder</button></div>
    </form> : <div className="wa-rule-form">
      {rules.map(rule => <div className="wa-rule-row" key={rule.id}><div><strong>{rule.name}</strong>
        <small>{rule.days} days {automation.trigger.toLowerCase()} at {rule.sendTime || '09:00'} ({timezone || 'server time'}) · {rule.itemIds === null ? 'All ' + label : rule.itemIds.length + ' ' + label}</small></div>
        {deleteId === rule.id ? <>
          <span>Delete this reminder?</span>
          <button type="button" className="wa-auto-secondary" disabled={saving} onClick={() => setDeleteId(null)}>Cancel</button>
          <button type="button" className="wa-auto-secondary wa-rule-delete" disabled={saving} onClick={async () => {
            if (await save(rules.filter(item => item.id !== rule.id))) setDeleteId(null);
          }}>Confirm delete</button>
        </> : <>
          <ReminderSwitch label={'Enable ' + rule.name} enabled={rule.enabled} disabled={saving}
            onChange={enabled => save(rules.map(item => item.id === rule.id ? { ...item, enabled } : item))} />
          <button type="button" className="wa-auto-secondary" disabled={saving} onClick={() => setDraft({ ...rule })}>Edit</button>
          <button type="button" className="wa-auto-secondary wa-rule-delete" aria-label={'Delete ' + rule.name} disabled={saving} onClick={() => setDeleteId(rule.id)}>Delete</button>
        </>}
      </div>)}
      {!rules.length && <p>No reminders configured.</p>}
      <button type="button" className="wa-auto-secondary" disabled={saving} onClick={() => setDraft(newRule())}><Plus size={16} /> Add reminder</button>
    </div>}
  </Modal>;
}
