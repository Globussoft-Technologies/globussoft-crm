import { useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { superAdminFetch } from '../../utils/superAdminApi';
import '../TelegramAlerts.css';

export default function SuperAdminTelegram() {
  const [bots, setBots] = useState([]);
  const [config, setConfig] = useState(null);
  const [botToken, setBotToken] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    superAdminFetch('/telegram').then(result => {
      const saved = result.bots || (result.configured ? [result] : []);
      setBots(saved);
      if (!saved.length) setConfig({ configured: false, webhookUrl: '' });
    }).catch(e => setError(e.message)).finally(() => setLoading(false));
  }, []);
  async function save(event) {
    event.preventDefault(); setSaving(true); setError(''); setMessage('');
    try {
      const saved = await superAdminFetch('/telegram', { method: 'PUT', body: JSON.stringify({ botToken, botId: config.botId || undefined, webhookUrl: config.webhookUrl }) });
      setBots(current => [...current.filter(bot => bot.botId !== saved.botId), saved]);
      setConfig(null); setBotToken(''); setMessage('Bot verified and webhook registered. Generic CRM admins can now connect their channels.');
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }
  return <div className="telegram-bot-settings" style={{ display: 'grid', gap: '1rem', maxWidth: 850 }}>
    <header><h1 style={{ display: 'flex', alignItems: 'center', gap: 10 }}><Send size={24} /> Telegram Configuration</h1><p>Manage Telegram bots for generic CRM organizations. Admins choose a bot and use a connection code in Telegram Alerts.</p></header>
    {error && <p className="ta-error" role="alert">{error}</p>}{message && <p className="ta-message" role="status">{message}</p>}
    {loading ? <p>Loading Telegram configuration...</p> : <>
      <section className="card" style={{ padding: 24, display: 'grid', gap: 16 }}><div style={{ display: 'flex', gap: 16, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}><h2>Connected bots ({bots.length})</h2><button className="btn-primary" disabled={saving} onClick={() => { setConfig({ configured: false, webhookUrl: (bots[0]?.webhookUrl || '').replace(/\/\d+\/?$/, '') }); setBotToken(''); setError(''); }}>Add bot</button></div>
        {!bots.length && <p>No Telegram bot configured.</p>}
        {bots.map(bot => <article key={bot.botId} style={{ border: '1px solid var(--border-color)', borderRadius: 10, padding: 16, display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}><a href={`https://t.me/${bot.username}`} target="_blank" rel="noreferrer" style={{ fontSize: '1.1rem', fontWeight: 600 }}>@{bot.username}</a><span>Configured</span><button className="btn-secondary" disabled={saving} onClick={() => { setConfig(bot); setBotToken(''); setError(''); }}>Edit @{bot.username}</button></div>
          <p style={{ margin: 0, overflowWrap: 'anywhere' }}>Webhook: {bot.webhookUrl}</p>
        </article>)}
        <p style={{ margin: 0 }}>To get the channel connection code, open Marketing &amp; Automation → Telegram Alerts in a CRM admin account.</p>
      </section>
      {config && <form className="card" style={{ padding: 24, display: 'grid', gap: 16 }} onSubmit={save}>
      <h2>{config.configured ? `Edit @${config.username}` : 'Add Telegram bot'}</h2>
      <label>Bot token<input className="input-field" style={{ display: 'block', width: '100%', marginTop: 8 }} type="password" autoComplete="new-password" value={botToken} required={!config.configured} placeholder={config.configured ? 'Leave blank to keep saved token' : 'Token from @BotFather'} onChange={e => setBotToken(e.target.value)} /></label>
      <label>Public HTTPS webhook URL<input className="input-field" style={{ display: 'block', width: '100%', marginTop: 8 }} type="url" required value={config.webhookUrl} placeholder="https://crm.example.com/api/telegram-alerts/webhook" onChange={e => setConfig(c => ({ ...c, webhookUrl: e.target.value }))} /></label>
      <p>Create a CRM bot with @BotFather. Enter the public HTTPS address for your running backend ending in /api/telegram-alerts/webhook. The bot-specific webhook path is added automatically so each bot receives its own updates.</p>
      <div style={{ display: 'flex', gap: 12 }}><button className="btn-primary" disabled={saving} type="submit">{saving ? 'Saving...' : 'Save and connect bot'}</button>{bots.length > 0 && <button className="btn-secondary" type="button" disabled={saving} onClick={() => { setConfig(null); setBotToken(''); }}>Cancel</button>}</div>
    </form>}
    </>}
  </div>;
}
