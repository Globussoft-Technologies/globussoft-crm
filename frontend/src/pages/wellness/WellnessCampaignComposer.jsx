import AutomationTemplateFields from './whatsapp/AutomationTemplateFields';
import { useEffect, useRef, useState } from 'react';
import { Check, MessageCircle, SlidersHorizontal, X } from 'lucide-react';
import { fetchApi } from '../../utils/api';
import { WELLNESS_CAMPAIGN_CATEGORIES } from '../../utils/wellnessCampaignCategories';
import './WellnessCampaignComposer.css';

const API = '/api/marketing/wellness-whatsapp';
const LIMIT = 1000;
const STEPS = ['Message', 'Audience', 'Review'];
const PLACEHOLDER = /\{\{([1-9]\d*)\}\}/g;
const HAS_PLACEHOLDER = /\{\{|\}\}/;
const mediaTypes = { IMAGE: 'image/jpeg,image/png', VIDEO: 'video/mp4', DOCUMENT: 'application/pdf' };

function supportedTemplate(template) {
  if (template.purpose !== 'CAMPAIGN' || template.status !== 'APPROVED' ||
      !template.isAvailableForCurrentAccount || !template.body?.trim() ||
      !['NONE', 'TEXT', ...Object.keys(mediaTypes)].includes(template.headerType || 'NONE') ||
      HAS_PLACEHOLDER.test(template.footer || '') ||
      HAS_PLACEHOLDER.test((template.headerContent || '').replaceAll('{{1}}', ''))) return null;
  const positions = [...new Set(Array.from(template.body.matchAll(PLACEHOLDER), match => Number(match[1])))].sort((a, b) => a - b);
  if (positions.some((position, index) => position !== index + 1) ||
      HAS_PLACEHOLDER.test(template.body.replace(PLACEHOLDER, ''))) return null;
  let buttons = template.buttons || [];
  try {
    if (typeof buttons === 'string') buttons = JSON.parse(buttons);
  } catch { return null; }
  if (!Array.isArray(buttons) || buttons.some(button => !button ||
    !['URL', 'PHONE_NUMBER', 'QUICK_REPLY'].includes(button.type) || HAS_PLACEHOLDER.test(button.text || '') ||
    (button.type === 'URL' && HAS_PLACEHOLDER.test((button.url || '').replace(/\{\{1\}\}$/, ''))))) return null;
  return { ...template, positions, buttons };
}

function MessagePreview({ template, variables, recipient, file, headerText }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!file || !URL.createObjectURL) { setUrl(''); return; }
    const source = URL.createObjectURL(file);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [file]);
  const body = template?.body.replace(PLACEHOLDER, (placeholder, position) => {
    const mapping = variables[Number(position) - 1];
    if (mapping?.source === 'text') return mapping.value || placeholder;
    return (mapping?.source && recipient[mapping.source]) || placeholder;
  });
  return <aside className="wc-preview" aria-label="Message preview">
    <h3>Message preview</h3>
    <div className="wc-chat-screen">
      <div className="wc-chat-business"><span aria-hidden="true"><MessageCircle size={17} /></span><div><strong>Your business</strong><small>Business account</small></div></div>
      {template ? <div className="wc-chat-message">
    <small>{recipient.sample ? 'Example recipient' : 'Preview for ' + (recipient.name || recipient.phone)}</small>
    <div className="wc-bubble">
      {template.headerType === 'TEXT' && template.headerContent && <strong>{template.headerContent.replaceAll('{{1}}', () => headerText || '{{1}}')}</strong>}
      {file && (url && template.headerType === 'IMAGE' ? <img src={url} alt={file.name} style={{ maxWidth: '100%' }} /> :
        url && template.headerType === 'VIDEO' ? <video controls src={url} style={{ maxWidth: '100%' }} /> : <strong>{file.name}</strong>)}
      <p>{body}</p>
      {template.footer && <small>{template.footer}</small>}
      {template.buttons.map((button, index) => <span className="wc-template-button" key={index}>{button.text}</span>)}
    </div>
      </div> : <p className="wc-chat-empty">Choose an approved template to preview the message.</p>}
    </div>
    <small>Recipient fields are filled in when the campaign is sent.</small>
  </aside>;
}

const GROUPS = [
  ['all', 'All customers'], ['new', 'New customers'], ['wallet', 'Wallet balance'],
  ['cashback', 'Has earned cashback'], ['membership', 'Membership holders'], ['package', 'Package holders'],
  ['bookings', 'Customers with bookings'], ['visited', 'Customers who visited'], ['notVisited', 'Customers who did not visit'],
  ['neverVisited', 'Customers who have never visited'], ['staff', 'Customers by staff member'],
  ['birthday', 'Birthdays'], ['anniversary', 'Anniversaries'],
];
const SORT_FIELDS = [
  ['name', 'Name'], ['email', 'Email'], ['joined', 'Joining date'], ['lastVisit', 'Last visit'],
  ['birthday', 'Birthday'], ['anniversary', 'Anniversary'], ['cashback', 'Cashback earned'],
  ['wallet', 'Wallet balance'], ['averageBill', 'Average bill'], ['lastBill', 'Last bill'],
  ['visits', 'Number of visits'], ['totalSales', 'Total sales'],
];
const DATE_LABELS = {
  new: 'Joining dates', membership: 'Membership expiry dates', package: 'Package expiry dates',
  bookings: 'Booking dates', visited: 'Visit dates', notVisited: 'Period without a visit',
  staff: 'Staff service dates', birthday: 'Birthday dates', anniversary: 'Anniversary dates',
};

const DEFAULT_FILTERS = { q: '', group: 'all', gender: '', tag: '', staff: '',
  from: '', to: '', sort: 'name', direction: 'asc' };

function AudiencePicker({ selected, setSelected }) {
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [options, setOptions] = useState({ tags: [], staff: [] });
  const [page, setPage] = useState(1);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [bulkLoading, setBulkLoading] = useState(false);
  const [bulkError, setBulkError] = useState('');
  const generation = useRef(0);
  const invalidDates = filters.from && filters.to && filters.from > filters.to;
  const needsStaff = filters.group === 'staff' && !filters.staff;
  const params = new URLSearchParams(Object.entries({ ...filters, q: filters.q.trim() }).filter(([, value]) => value));
  params.set('page', String(page));
  const queryString = params.toString();
  const debounce = Boolean(filters.q);
  function updateFilter(key, value) {
    setFilters(current => ({ ...current, ...(key === 'group' ? { staff: '', from: '', to: '' } : {}), [key]: value }));
    setPage(1);
  }
  useEffect(() => {
    const request = ++generation.current;
    setBulkLoading(false);
    setBulkError('');
    setResult(null);
    setError('');
    if (selectedOnly || invalidDates || needsStaff) return;
    const timer = setTimeout(async () => {
      try {
        const data = await fetchApi(API + '/audience?' + queryString, { silent: true });
        if (generation.current === request) {
          setResult(data);
          if (data.filterOptions) setOptions(data.filterOptions);
        }
      } catch (err) {
        if (generation.current === request) setError(err.message || 'Could not load the audience.');
      }
    }, debounce ? 250 : 0);
    return () => { generation.current = request + 1; clearTimeout(timer); };
  }, [queryString, debounce, selectedOnly, invalidDates, needsStaff, attempt]);

  async function selectMatching() {
    const request = generation.current;
    setBulkLoading(true);
    setBulkError('');
    try {
      const bulkParams = new URLSearchParams(queryString);
      bulkParams.delete('page');
      bulkParams.set('all', '1');
      const data = await fetchApi(API + '/audience?' + bulkParams, { silent: true });
      if (request !== generation.current) return;
      if (data.total > LIMIT) throw new Error('Narrow the filters to 1,000 matching recipients or fewer.');
      if (data.items.length !== data.total) throw new Error('Could not load every matching recipient. Try again.');
      const next = new Map(selected);
      for (const person of data.items) next.set(person.phone, person);
      if (next.size > LIMIT) throw new Error('Adding these matches would exceed 1,000 recipients. Narrow your filters or remove selected recipients.');
      setSelected(next);
    } catch (err) {
      if (generation.current === request) setBulkError(err.message || 'Could not select matching recipients.');
    } finally {
      if (generation.current === request) setBulkLoading(false);
    }
  }

  function selectFilter(label, key, choices) {
    return <label>{label}<select value={filters[key]} onChange={event => updateFilter(key, event.target.value)}>
      {choices.map(([value, name]) => <option key={value} value={value}
        disabled={key === 'group' && value === 'staff' && !options.staff.length}>{name}</option>)}
    </select></label>;
  }

  const rows = selectedOnly ? Array.from(selected.values()) : result?.items || [];
  function toggle(person) {
    setSelected(previous => {
      const next = new Map(previous);
      if (next.has(person.phone)) next.delete(person.phone);
      else if (next.size < LIMIT) next.set(person.phone, person);
      return next;
    });
  }
  return <section className="wc-stack" aria-label="Campaign audience">
    <h3>Choose recipients</h3>
    <p className="wc-hint">Select up to {LIMIT.toLocaleString()} phone numbers. Patients and contacts who share a number appear once.</p>
    <div className="wc-tools">
      <strong aria-live="polite">{selected.size} selected</strong>
      <button type="button" aria-pressed={selectedOnly} onClick={() => setSelectedOnly(!selectedOnly)}>
        {selectedOnly ? 'Show all recipients' : 'Show selected'}
      </button>
      <button type="button" disabled={!selected.size || bulkLoading} onClick={() => setSelected(new Map())}>Clear selection</button>
    </div>
    {!selectedOnly && <>
      <div className="wc-search-row"><label>Search patients and contacts<input type="search" value={filters.q}
        placeholder="Name, email or phone number" onChange={event => updateFilter('q', event.target.value)} /></label>
        <button type="button" aria-expanded={filtersOpen} aria-controls="wc-filter-panel" onClick={() => setFiltersOpen(!filtersOpen)}>
          <SlidersHorizontal size={16} aria-hidden="true" />Filters
        </button>
      </div>
      <div id="wc-filter-panel" hidden={!filtersOpen}><div className="wc-stack wc-filter-panel">
      <div className="wc-filter-grid">
        {selectFilter('Customer group', 'group', GROUPS)}
        {selectFilter('Gender', 'gender', [['', 'All genders'], ['female', 'Female'], ['male', 'Male'], ['other', 'Other']])}
        {selectFilter('Customer tag', 'tag', [['', 'All tags'], ...options.tags.map(tag => [tag, tag])])}
        {filters.group === 'staff' && selectFilter('Staff member', 'staff', [['', 'Choose a staff member'], ...options.staff.map(staff => [staff.id, staff.name])])}
        {selectFilter('Sort by', 'sort', SORT_FIELDS)}
        {selectFilter('Sort direction', 'direction', [['asc', 'Ascending'], ['desc', 'Descending']])}
      </div>
      {DATE_LABELS[filters.group] && <fieldset className="wc-filter-grid"><legend>{DATE_LABELS[filters.group]}</legend>
        <label>From date<input type="date" value={filters.from} max={filters.to || undefined} onChange={e => updateFilter('from', e.target.value)} /></label>
        <label>To date<input type="date" value={filters.to} min={filters.from || undefined} onChange={e => updateFilter('to', e.target.value)} /></label>
      </fieldset>}
      {!filters.from && !filters.to && ['birthday', 'anniversary'].includes(filters.group) && <small>Showing the next 30 days, including today.</small>}
      {!filters.from && !filters.to && ['new', 'visited', 'notVisited', 'bookings'].includes(filters.group) && <small>Showing the last 30 days, including today.</small>}
      <button type="button" onClick={() => { setFilters({ ...DEFAULT_FILTERS, q: filters.q }); setPage(1); }}>Reset filters</button>
      </div></div>
      <div className="wc-tools">
        <strong aria-live="polite">{result && `${result.total.toLocaleString()} matching`}</strong>
        <button type="button" disabled={!result?.total || result.total > LIMIT || bulkLoading}
          onClick={selectMatching}>{bulkLoading ? 'Selecting recipients…' : 'Select all matching'}</button>
      </div>
      {result?.total > LIMIT && <small>Narrow the filters to 1,000 matches or fewer to select all.</small>}
      {bulkError && <p role="alert">{bulkError}</p>}
    </>}
    {!selectedOnly && invalidDates ? <p role="alert">Choose a to date on or after the from date.</p>
      : !selectedOnly && needsStaff ? <p role="status">Choose a staff member to see matching recipients.</p>
      : !selectedOnly && error ? <div role="alert">{error} <button type="button" onClick={() => setAttempt(attempt + 1)}>Retry</button></div>
      : !selectedOnly && !result ? <p role="status">Loading recipients…</p>
        : rows.length ? <div className="wc-recipients">
          {rows.map(person => <label key={person.phone} className="wc-recipient">
            <input type="checkbox" checked={selected.has(person.phone)} disabled={bulkLoading || (!selected.has(person.phone) && selected.size >= LIMIT)}
              onChange={() => toggle(person)} />
            <span><strong>{person.name || person.phone}</strong>{person.name && <small>{person.phone}</small>}</span>
            <small className="wc-sources">{person.sources.join(' · ')}</small>
          </label>)}
        </div> : <p role="status">{selectedOnly ? 'No recipients selected.' : 'No matching recipients.'}</p>}
    {!selectedOnly && result && result.total > result.pageSize && <div className="wc-pagination">
      <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous page</button>
      <span>Page {page} of {Math.ceil(result.total / result.pageSize)}</span>
      <button type="button" disabled={page * result.pageSize >= result.total} onClick={() => setPage(page + 1)}>Next page</button>
    </div>}
  </section>;
}

export default function WellnessCampaignComposer({ onClose, onSaved }) {
  const dialog = useRef(null);
  const heading = useRef(null);
  const submission = useRef(null);
  const inFlight = useRef(false);
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [categoryKey, setCategoryKey] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [templates, setTemplates] = useState(null);
  const [templateError, setTemplateError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [variables, setVariables] = useState([]);
  const [file, setFile] = useState(null);
  const [headerText, setHeaderText] = useState('');
  const [cardBindings, setCardBindings] = useState({});
  const [buttonValues, setButtonValues] = useState({});
  const [selected, setSelected] = useState(() => new Map());
  const [later, setLater] = useState(false);
  const [datetime, setDatetime] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => { if (step) heading.current?.focus(); }, [step]);
  useEffect(() => {
    let active = true;
    setTemplateError('');
    fetchApi('/api/whatsapp/templates', { silent: true })
      .then(list => { if (active) setTemplates(list.map(supportedTemplate).filter(Boolean)); })
      .catch(err => { if (active) setTemplateError(err.message || 'Could not load templates.'); });
    return () => { active = false; };
  }, [attempt]);

  const options = templates?.filter(item => item.purposeCategoryKey === categoryKey) || [];
  const template = options.find(item => String(item.id) === templateId);
  const recipient = selected.values().next().value || { sample: true, name: 'Priya Sharma', phone: '+91 98765 43210' };
  const needsHeaderText = template?.headerType === 'TEXT' && template.headerContent?.includes('{{1}}');
  const urlButtons = template?.buttons.map((button, index) => ({ ...button, index })).filter(button => button.type === 'URL' && button.url?.endsWith('{{1}}')) || [];
  const cardInputs = template?.automationFields?.inputs.filter(field => field.key.startsWith('card')) || [];
  const cardsReady = cardInputs.every(({ key, type }) => {
    const binding = cardBindings[key];
    if (!binding?.source) return false;
    if (type === 'url') return /^https:\/\//i.test(binding.value || '');
    return binding.source !== 'text' || binding.value?.trim();
  });
  const messageReady = cardsReady && name.trim() && template && (!mediaTypes[template.headerType] || file) &&
    (!needsHeaderText || headerText.trim()) && urlButtons.every(button => buttonValues[button.index]?.trim()) &&
    variables.every(mapping => mapping.source && (mapping.source !== 'text' || mapping.value.trim()));
  const validTime = !later || new Date(datetime).getTime() > Date.now();
  function chooseTemplate(id) {
    setFile(null);
    setHeaderText('');
    setButtonValues({});
    setCardBindings({});
    setError('');
    setTemplateId(id);
    const choice = options.find(item => String(item.id) === id);
    setVariables(choice ? choice.positions.map(() => ({ source: '' })) : []);
  }
  function setMapping(index, mapping) {
    setVariables(current => current.map((previous, i) => i === index ? mapping : previous));
  }
  async function submit() {
    if (inFlight.current || !messageReady || !selected.size) return;
    if (later && !(new Date(datetime).getTime() > Date.now())) {
      setError('Choose a future delivery time.');
      return;
    }
    const payload = {
      name: name.trim(), categoryKey, templateId: template.id,
      variables: variables.map(mapping => mapping.source === 'text' ? { source: 'text', value: mapping.value.trim() } : mapping),
      phones: Array.from(selected.keys()), scheduledAt: later ? new Date(datetime).toISOString() : null,
      ...(cardInputs.length > 0 && { cardBindings }),
      ...(needsHeaderText && { headerText: headerText.trim() }),
      ...(urlButtons.length > 0 && { buttonValues }),
    };
    const serialized = JSON.stringify(payload);
    if (submission.current?.serialized !== serialized || submission.current?.file !== file) {
      const requestKey = globalThis.crypto?.randomUUID?.() || 'campaign-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
      submission.current = { serialized, file, requestKey };
    }
    inFlight.current = true;
    setSaving(true);
    setError('');
    let response;
    try {
      let body = JSON.stringify({ ...payload, requestKey: submission.current.requestKey });
      if (file) {
        const multipart = new FormData();
        multipart.append('campaign', body);
        multipart.append('file', file);
        body = multipart;
      }
      response = await fetchApi(API + '/campaigns', { method: 'POST', silent: true, body });
    } catch (err) {
      setError(err.message || 'Could not submit the campaign.');
      inFlight.current = false;
      setSaving(false);
      return;
    }
    onSaved(response.id);
  }

  return <dialog ref={dialog} className="wellness-campaign-composer" aria-labelledby="wc-title"
    onCancel={event => { event.preventDefault(); if (!inFlight.current) onClose(); }}>
    <header className="wc-heading">
      <span className="wc-brand-icon" aria-hidden="true"><MessageCircle size={22} /></span>
      <div className="wc-heading-copy"><h2 id="wc-title">New WhatsApp campaign</h2>
        <small>Step {step + 1} of 3 · {['Pick a template for your message', 'Choose your recipients', 'Review your campaign'][step]}</small>
      </div>
      <button type="button" aria-label="Close campaign composer" disabled={saving} onClick={onClose}><X size={18} /></button>
    </header>
    <ol className="wc-steps" aria-label="Campaign setup progress">{STEPS.map((label, index) => <li key={label}
      aria-current={step === index ? 'step' : undefined}>
      <span className="wc-step-number" aria-hidden="true">{index < step ? <Check size={14} /> : index + 1}</span>
      {label}</li>)}</ol>
    <div className="wc-content" ref={heading} tabIndex={-1} aria-label={STEPS[step]}>
      {step === 0 && <div className="wc-grid"><div className="wc-stack wc-message-fields">
        <label>Campaign name<input placeholder="e.g. Early-bird wellness offer" value={name} maxLength={100} onChange={event => setName(event.target.value)} /></label>
        <label>Campaign category<select value={categoryKey} onChange={event => {
          setCategoryKey(event.target.value); chooseTemplate('');
        }}><option value="">Choose a category</option>{WELLNESS_CAMPAIGN_CATEGORIES.map(item =>
            <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
        {categoryKey ? <label>Approved template<select value={templateId} disabled={!options.length} onChange={event => chooseTemplate(event.target.value)}>
          <option value="">Choose a template</option>{options.map(item =>
            <option key={item.id} value={item.id}>{item.name} ({item.language})</option>)}
        </select></label> : <div className="wc-template-prompt"><strong>Approved template</strong><p>Choose a category to see its approved templates.</p></div>}
        {templateError ? <div role="alert">{templateError} <button onClick={() => setAttempt(attempt + 1)}>Retry</button></div>
          : !templates ? <small role="status">Loading templates…</small>
            : categoryKey && !options.length && <small role="status">No eligible templates for this category. Check the category and approval in the <a href="/wellness/whatsapp/templates">template library</a>.</small>}
        {mediaTypes[template?.headerType] && <label>Campaign {template.headerType.toLowerCase()}
          <input key={template.id} type="file" accept={mediaTypes[template.headerType]} onChange={event => {
            const next = event.target.files[0];
            const maxMB = template.headerType === 'IMAGE' ? 5 : 16;
            if (next && (!mediaTypes[template.headerType].split(',').includes(next.type) || !next.size || next.size > maxMB * 1024 * 1024)) {
              setError('Choose a ' + mediaTypes[template.headerType] + ' file up to ' + maxMB + ' MB.');
              event.target.value = ''; setFile(null); return;
            }
            setError(''); setFile(next || null);
          }} />{file && <small>{file.name}</small>}</label>}
        {needsHeaderText && <label>Header variable<input value={headerText} maxLength={60} onChange={event => setHeaderText(event.target.value)} /></label>}
        {urlButtons.map(button => <label key={button.index}>URL suffix for {button.text || 'button'}
          <input value={buttonValues[button.index] || ''} maxLength={1024} onChange={event => setButtonValues({ ...buttonValues, [button.index]: event.target.value })} /></label>)}
        {template?.positions.map((position, index) => <div className="wc-variable" key={position}>
          <label>Variable {position}<select value={variables[index].source} onChange={event =>
            setMapping(index, event.target.value === 'text' ? { source: 'text', value: '' } : { source: event.target.value })}>
            <option value="">Choose a value</option><option value="name">Recipient name</option>
            <option value="phone">Phone number</option><option value="text">Custom text</option>
          </select></label>
          {variables[index].source === 'text' && <label>Text for variable {position}<input maxLength={1024}
            value={variables[index].value} onChange={event => setMapping(index, { source: 'text', value: event.target.value })} /></label>}
        </div>)}
        {cardInputs.length > 0 && <AutomationTemplateFields template={{ ...template, automationFields: {
          inputs: cardInputs, sources: template.automationFields.sources.filter(field => field.key.startsWith('patient.')),
        } }} bindings={cardBindings} onChange={setCardBindings} />}
      </div><MessagePreview template={template} variables={variables} recipient={recipient} file={file} headerText={headerText} /></div>}
      {step === 1 && <AudiencePicker selected={selected} setSelected={setSelected} />}
      {step === 2 && <div className="wc-grid"><div className="wc-stack">
        <h3>{name.trim()}</h3>
        <dl><dt>Category</dt><dd>{WELLNESS_CAMPAIGN_CATEGORIES.find(item => item.key === categoryKey)?.label}</dd>
          <dt>Template</dt><dd>{template.name} ({template.language})</dd>
          <dt>Audience</dt><dd>{selected.size} {selected.size === 1 ? 'recipient' : 'recipients'}</dd></dl>
        <fieldset disabled={saving}><legend>Delivery</legend>
          <label><input type="radio" name="wc-delivery" checked={!later} onChange={() => setLater(false)} />Send immediately</label>
          <label><input type="radio" name="wc-delivery" checked={later} onChange={() => setLater(true)} />Schedule for later</label>
          {later && <label>Delivery date and time ({Intl.DateTimeFormat().resolvedOptions().timeZone})
            <input type="datetime-local" value={datetime}
              onClick={event => {
                try { event.currentTarget.showPicker?.(); }
                catch { /* The native icon and keyboard remain available if the browser restricts showPicker. */ }
              }}
              onChange={event => setDatetime(event.target.value)} /></label>}
          {later && datetime && !validTime && <small>Choose a future delivery time.</small>}
        </fieldset>
      </div><MessagePreview template={template} variables={variables} recipient={recipient} file={file} headerText={headerText} /></div>}
      {error && <p role="alert">{error}</p>}
    </div>
    <footer className="wc-footer">
      <button type="button" disabled={saving} onClick={() => { setError(''); if (step) setStep(step - 1); else onClose(); }}>{step ? 'Back' : 'Cancel'}</button>
      {step === 0 && <small className="wc-approval-note">Only approved templates can be sent on WhatsApp.</small>}
      {step < 2 ? <button type="button" className="wc-primary" disabled={step === 0 ? !messageReady : !selected.size}
        onClick={() => setStep(step + 1)}>{step === 0 ? 'Choose audience' : 'Review campaign'}</button>
        : <button type="button" className="wc-primary" disabled={!validTime || saving} onClick={submit}>
          {saving ? 'Submitting…' : later ? 'Schedule campaign' : 'Send now'}
        </button>}
    </footer>
  </dialog>;
}
