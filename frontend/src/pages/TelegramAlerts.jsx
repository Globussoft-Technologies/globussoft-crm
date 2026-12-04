import { useContext, useEffect, useRef, useState } from 'react';
import { Send, Plus, Pencil, Trash2 } from 'lucide-react';
import { AuthContext } from '../App';
import { fetchApi } from '../utils/api';
import './TelegramAlerts.css';

const OPERATORS = { eq: 'Equals', neq: 'Does not equal', contains: 'Contains', in: 'Is one of (comma separated)', exists: 'Has a value', missing: 'Is empty', gt: 'Greater than', lt: 'Less than' };
const fieldLabel = field => field.label === field.key
  ? field.label.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, char => char.toUpperCase())
  : field.label;

export default function TelegramAlerts() {
  const { user, tenant } = useContext(AuthContext);
  const allowed = user?.role === 'ADMIN' && tenant?.vertical === 'generic';
  const [data, setData] = useState({ channels: [], fields: [], defaultTemplate: '' });
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [deleting, setDeleting] = useState(null);
  const [connection, setConnection] = useState({ configured: false, username: '', code: null });
  const [bots, setBots] = useState([]);
  const automaticCodeBot = useRef(null);
  const automaticCodeRequest = useRef(null);
  const [codeLoading, setCodeLoading] = useState(false);
  const dialog = useRef(null);
  const isEditing = Boolean(form);
  useEffect(() => {
    if (!isEditing) return;
    const previousFocus = document.activeElement;
    dialog.current?.querySelector('input')?.focus();
    const onKey = event => {
      if (event.key !== 'Tab') return;
      const items = Array.from(dialog.current?.querySelectorAll('input, select, textarea, button') || []).filter(el => !el.disabled);
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); previousFocus?.focus(); };
  }, [isEditing]);
  async function load() {
    const result = await fetchApi(`/api/telegram-alerts${connection.botId ? `?botId=${connection.botId}` : ''}`);
    setData(result);
    setConnection(result.connection || { configured: false });
    if (result.connection?.bots) setBots(result.connection.bots);
  }
  useEffect(() => {
    if (!allowed) return;
    let active = true;
    fetchApi('/api/telegram-alerts').then(result => { if (active) { setData(result); setConnection(result.connection || { configured: false }); setBots(result.connection?.bots || []); } })
      .catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [allowed]);
  useEffect(() => {
    if (!allowed || !connection.configured || !connection.botId) return;
    if (connection.code || (automaticCodeBot.current === connection.botId && !automaticCodeRequest.current)) return;
    const request = automaticCodeBot.current === connection.botId ? automaticCodeRequest.current
      : fetchApi('/api/telegram-alerts/link', { method: 'POST', body: JSON.stringify({ botId: connection.botId, reuse: true }) });
    automaticCodeBot.current = connection.botId;
    automaticCodeRequest.current = request;
    let active = true;
    setCodeLoading(true);
    request
      .then(result => { if (active) { setConnection(result); setCodeLoading(false); } })
      .catch(e => { if (active) { setError(e.message); setCodeLoading(false); } })
      .finally(() => { if (automaticCodeRequest.current === request) automaticCodeRequest.current = null; });
    return () => { active = false; };
  }, [allowed, connection.configured, connection.botId, connection.code]);
  useEffect(() => {
    if (!allowed || !connection.code) return;
    let active = true;
    const timer = setInterval(() => {
      fetchApi(`/api/telegram-alerts?botId=${connection.botId}`).then(result => { if (active) { setData(result); setConnection(result.connection || { configured: false }); if (result.connection?.bots) setBots(result.connection.bots); } }).catch(() => {});
    }, 5000);
    return () => { active = false; clearInterval(timer); };
  }, [allowed, connection.code, connection.botId]);
  const change = (key, value) => setForm(f => ({ ...f, [key]: value }));
  async function action(fn, success) {
    setBusy(true); setError(''); setMessage('');
    try { await fn(); setMessage(success); }
    catch (e) { setError(e.message || 'Unable to complete this action'); }
    finally { setBusy(false); }
  }
  async function save(event) {
    event.preventDefault();
    await action(async () => {
      const { name, enabled, events, filters, matchMode, template } = form;
      await fetchApi(`/api/telegram-alerts/${form.channelId}`, { method: 'PUT', body: JSON.stringify({ name, enabled, events, filters, matchMode, template }) });
      setForm(null); await load();
    }, 'Channel saved');
  }
  function updateFilter(index, key, value) {
    change('filters', form.filters.map((f, i) => i === index ? { ...f, [key]: value } : f));
  }
  if (!allowed) return <div className="telegram-alerts-page"><h1>Telegram Alerts</h1><p>Available to generic CRM administrators.</p></div>;
  return <div className="telegram-alerts-page">
    <header className="ta-header"><div><h1><Send size={24} /> Telegram Alerts</h1><p>Send lead alerts to the right channels with their own filters and message templates.</p></div>
      <button className="btn btn-primary" disabled={busy || loading || codeLoading || !connection.configured} onClick={() => action(async () => setConnection(await fetchApi('/api/telegram-alerts/link', { method: 'POST', body: JSON.stringify({ botId: connection.botId }) })), 'New connection code generated')}><Plus size={16} /> Generate new code</button></header>
    {error && <div role="alert" className="ta-error">{error}</div>}
    {message && <div role="status" className="ta-message">{message}</div>}
    <div className="ta-card ta-help">
      {!connection.configured ? <p>Ask Super Admin to configure the Telegram bot. Channel linking will then be available here.</p> : <>
        <div className="ta-header"><div><h2>Configured bot</h2><a className="ta-bot-name" href={`https://t.me/${connection.username}`} target="_blank" rel="noreferrer">@{connection.username}</a></div>{bots.length > 1 && <label>Choose bot<select value={connection.botId || ''} onChange={e => { const selected = bots.find(bot => String(bot.botId) === e.target.value); if (selected) { automaticCodeBot.current = null; setConnection({ configured: true, ...selected, code: null }); setError(''); } }}>{bots.map(bot => <option key={bot.botId} value={bot.botId}>@{bot.username}</option>)}</select></label>}</div>
        <p>{data.channels.length} Telegram {data.channels.length === 1 ? 'channel connected' : 'channels connected'}.</p>
        <ol><li>Create or open your Telegram channel.</li><li>Add the configured bot above as an administrator with permission to post messages.</li><li>Copy the connection code below and post it in your channel.</li></ol>
        <div className="ta-code-panel"><h3>Channel connection code</h3>{connection.code ? <><div className="ta-actions"><code className="ta-code" aria-label="Channel connection code">{connection.code}</code><button className="btn btn-primary" disabled={busy} onClick={() => action(() => navigator.clipboard.writeText(connection.code), 'Code copied')}>Copy code</button></div><p>Single use. Expires {new Date(connection.expiresAt).toLocaleTimeString()}. Generate a new code for each additional channel.</p><button className="btn btn-secondary" disabled={busy} onClick={() => action(load, 'Channel list refreshed')}>I have posted the code - Refresh</button></> : <p role="status">{codeLoading ? 'Preparing your connection code...' : 'Generate a new code above to connect another channel.'}</p>}</div>
        <p>Connected channels start paused. Edit their conditions and template, then enable alerts. Matching lead updates can send another alert.</p>
      </>}
    </div>
    {loading ? <p role="status">Loading channels...</p> : !data.channels.length && <div className="ta-card">No Telegram channels connected yet.</div>}
    <div className="ta-channel-list">{data.channels.map(channel => <article className="ta-card" key={channel.channelId}>
      <div className="ta-header"><div><h2>{channel.name}</h2><p>{channel.enabled ? 'Enabled' : 'Paused'}{(channel.botUsername || bots.find(bot => bot.botId === channel.botId)?.username) && ` · @${channel.botUsername || bots.find(bot => bot.botId === channel.botId)?.username}`}</p></div><div className="ta-actions">
        <button className="btn btn-secondary" disabled={busy} onClick={() => action(() => fetchApi(`/api/telegram-alerts/${channel.channelId}/test`, { method: 'POST' }), 'Test alert sent')}>Send test</button>
        <button className="btn btn-secondary" disabled={busy} aria-label={`Edit ${channel.name}`} onClick={() => { setForm({ ...channel }); setError(''); setMessage(''); }}><Pencil size={16} /></button>
        <button className="btn btn-secondary" disabled={busy} aria-label={`Delete ${channel.name}`} onClick={() => setDeleting(channel.channelId)}><Trash2 size={16} /></button>
      </div></div>
      <p>{channel.events.map(e => e === 'contact.created' ? 'Lead created' : 'Lead updated').join(' · ')} · {channel.filters.length ? `Match ${channel.matchMode} of ${channel.filters.length} filters` : 'All leads'}</p>
      {channel.filters.map((f, i) => <div key={i} className="ta-filter-summary">{data.fields.find(field => field.key === f.field)?.label || f.field} {OPERATORS[f.op]?.toLowerCase()} {f.value}</div>)}
      <pre className="ta-template">{channel.template}</pre>
      {deleting === channel.channelId && <div className="ta-actions"><span>Delete this channel?</span><button className="btn btn-secondary" disabled={busy} onClick={() => action(async () => { await fetchApi(`/api/telegram-alerts/${channel.channelId}`, { method: 'DELETE' }); setDeleting(null); await load(); }, 'Channel deleted')}>Delete channel</button><button className="btn btn-secondary" onClick={() => setDeleting(null)}>Cancel</button></div>}
    </article>)}</div>
    {form && <div className="ta-overlay"><section ref={dialog} className="ta-dialog ta-card" role="dialog" aria-modal="true" aria-labelledby="ta-title"><form onSubmit={save}>
      <h2 id="ta-title">Edit channel</h2>
      <label>Channel name<input required maxLength={100} value={form.name} onChange={e => change('name', e.target.value)} /></label>
      <div className="ta-actions"><label className="ta-checkbox"><input type="checkbox" checked={form.enabled} onChange={e => change('enabled', e.target.checked)} /> Enable alerts</label></div>
      <fieldset><legend>Send alerts when</legend><div className="ta-actions">{['contact.created', 'contact.updated'].map(event => <label className="ta-checkbox" key={event}><input type="checkbox" checked={form.events.includes(event)} onChange={e => change('events', e.target.checked ? [...form.events, event] : form.events.filter(v => v !== event))} />{event === 'contact.created' ? 'Lead created' : 'Lead updated'}</label>)}</div></fieldset>
      <div className="ta-header"><h3>Lead filters</h3><button type="button" className="btn btn-secondary" onClick={() => change('filters', [...form.filters, { field: data.fields[0]?.key || 'name', op: 'eq', value: '' }])} disabled={form.filters.length >= 50}>Add filter</button></div>
      <p>Fields follow the columns in your saved Leads View. Existing filters remain available if a column is hidden later.</p>
      <label>Match<select value={form.matchMode} onChange={e => change('matchMode', e.target.value)}><option value="all">All filters (AND)</option><option value="any">Any filter (OR)</option></select></label>
      {!form.filters.length && <p>No filters: every lead matches.</p>}
      {form.filters.map((filter, index) => <div className="ta-filter" key={index}>
        <select aria-label={`Filter ${index + 1} field`} value={filter.field} onChange={e => updateFilter(index, 'field', e.target.value)}>{!data.fields.some(field => field.key === filter.field) && <option value={filter.field}>Saved field: {fieldLabel({ key: filter.field, label: filter.field })}</option>}{data.fields.map(field => <option key={field.key} value={field.key}>{field.label}</option>)}</select>
        <select aria-label={`Filter ${index + 1} operator`} value={filter.op} onChange={e => updateFilter(index, 'op', e.target.value)}>{Object.entries(OPERATORS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
        {!['exists', 'missing'].includes(filter.op) && <input aria-label={`Filter ${index + 1} value`} required value={filter.value} onChange={e => updateFilter(index, 'value', e.target.value)} />}
        <button type="button" className="btn btn-secondary" aria-label={`Remove filter ${index + 1}`} onClick={() => change('filters', form.filters.filter((_, i) => i !== index))}><Trash2 size={16} /></button>
      </div>)}
      <label>Message template<textarea required rows={6} maxLength={4096} value={form.template} onChange={e => change('template', e.target.value)} /></label>
      <label>Insert lead field<select value="" onChange={e => {
        const field = data.fields.find(item => item.key === e.target.value);
        if (field) change('template', `${form.template}${form.template && !form.template.endsWith('\n') ? '\n' : ''}${fieldLabel(field)}: {{${field.key}}}`);
      }}><option value="">Choose a field...</option>{data.fields.map(field => <option key={field.key} value={field.key}>{fieldLabel(field)}</option>)}</select></label>
      <p>Use {'{{name}}'}, {'{{phone}}'} or a field from the list. Custom fields use {'{{customFields.field_key}}'}. Values are filled from the lead. Messages use plain text.</p>
      {error && <div role="alert" className="ta-error">{error}</div>}
      <div className="ta-actions"><button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving...' : 'Save channel'}</button><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setForm(null)}>Cancel</button></div>
    </form></section></div>}
  </div>;
}
