import { useEffect, useState } from 'react';
import { AlertTriangle, Bot, CheckCircle2, Info, Plus, Send, Settings2, Trash2 } from 'lucide-react';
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
  const [deleteTargetBotId, setDeleteTargetBotId] = useState(null);
  const [deletingBotId, setDeletingBotId] = useState(null);

  useEffect(() => {
    superAdminFetch('/telegram').then(result => {
      const saved = result.bots || (result.configured ? [result] : []);
      setBots(saved);
      if (!saved.length) setConfig({ configured: false, webhookUrl: '' });
    }).catch(e => setError(e.message)).finally(() => setLoading(false));
  }, []);

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const saved = await superAdminFetch('/telegram', {
        method: 'PUT',
        body: JSON.stringify({
          botToken,
          botId: config.botId || undefined,
          webhookUrl: config.webhookUrl,
        }),
      });
      setBots(current => [...current.filter(bot => bot.botId !== saved.botId), saved]);
      setConfig(null);
      setBotToken('');
      setMessage('Bot verified and webhook registered. Generic CRM admins can now connect their channels.');
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  function startAddingBot() {
    setConfig({
      configured: false,
      webhookUrl: (bots[0]?.webhookUrl || '').replace(/\/\d+\/?$/, ''),
    });
    setBotToken('');
    setError('');
    setMessage('');
    setDeleteTargetBotId(null);
  }

  function cancelEditing() {
    setConfig(null);
    setBotToken('');
    setError('');
  }

  async function deleteBot(bot) {
    setDeletingBotId(bot.botId);
    setError('');
    setMessage('');
    try {
      const result = await superAdminFetch(`/telegram/${bot.botId}`, { method: 'DELETE' });
      setBots(current => current.filter(item => item.botId !== bot.botId));
      setConfig(current => current?.botId === bot.botId ? null : current);
      setBotToken('');
      setDeleteTargetBotId(null);
      const disconnected = result.disconnectedChannels || 0;
      setMessage(`Bot removed. ${disconnected} linked CRM ${disconnected === 1 ? 'channel was' : 'channels were'} disconnected.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setDeletingBotId(null);
    }
  }

  return (
    <div className="telegram-bot-settings">
      <header className="telegram-bot-settings__header">
        <div className="telegram-bot-settings__title-row">
          <span className="telegram-bot-settings__title-icon" aria-hidden="true"><Send size={21} /></span>
          <div>
            <p className="telegram-bot-settings__eyebrow">INTEGRATIONS</p>
            <h1>Telegram Configuration</h1>
          </div>
        </div>
        <p className="telegram-bot-settings__description">
          Connect Telegram bots for CRM organizations and manage the webhook used to deliver alerts.
        </p>
      </header>

      {error && <p className="ta-error" role="alert">{error}</p>}
      {message && <p className="ta-message" role="status">{message}</p>}

      {loading ? (
        <div className="telegram-bot-settings__loading" role="status">
          <span className="telegram-bot-settings__spinner" aria-hidden="true" />
          Loading Telegram configuration...
        </div>
      ) : (
        <div className={`telegram-bot-settings__panels${config ? ' has-form' : ''}`}>
          <section className="card telegram-bot-settings__panel telegram-bot-settings__directory">
            <div className="telegram-bot-settings__panel-header">
              <div>
                <p className="telegram-bot-settings__eyebrow">BOT DIRECTORY</p>
                <h2>Connected bots</h2>
              </div>
              <div className="telegram-bot-settings__header-actions">
                <span className="telegram-bot-settings__count">
                  {bots.length} {bots.length === 1 ? 'bot' : 'bots'}
                </span>
                {!config && (
                  <button className="btn-primary telegram-bot-settings__add-button" type="button" disabled={saving || deletingBotId !== null} onClick={startAddingBot}>
                    <Plus size={17} aria-hidden="true" /> Add bot
                  </button>
                )}
              </div>
            </div>

            {bots.length === 0 ? (
              <div className="telegram-bot-settings__empty-state">
                <span className="telegram-bot-settings__empty-icon" aria-hidden="true"><Bot size={25} /></span>
                <h3>No bots connected yet</h3>
                <p>Add a bot to let CRM organizations receive their Telegram alerts.</p>
              </div>
            ) : (
              <div className="telegram-bot-settings__bot-list">
                {bots.map(bot => (
                  <article className="telegram-bot-settings__bot" key={bot.botId}>
                    <div className="telegram-bot-settings__bot-heading">
                      <a href={`https://t.me/${bot.username}`} target="_blank" rel="noreferrer">@{bot.username}</a>
                      <span className="telegram-bot-settings__configured"><CheckCircle2 size={15} aria-hidden="true" /> Configured</span>
                    </div>
                    <div className="telegram-bot-settings__webhook">
                      <span>Webhook endpoint</span>
                      <p>{bot.webhookUrl}</p>
                    </div>
                    <div className="telegram-bot-settings__bot-actions">
                      <button
                        className="btn-secondary telegram-bot-settings__edit-button"
                        type="button"
                        disabled={saving || deletingBotId !== null}
                        onClick={() => { setConfig(bot); setBotToken(''); setError(''); setMessage(''); setDeleteTargetBotId(null); }}
                      >
                        Edit @{bot.username}
                      </button>
                      <button
                        className="telegram-bot-settings__delete-button"
                        type="button"
                        aria-label={`Delete @${bot.username}`}
                        disabled={saving || deletingBotId !== null}
                        onClick={() => { setDeleteTargetBotId(bot.botId); setError(''); }}
                      >
                        <Trash2 size={15} aria-hidden="true" /> Delete
                      </button>
                    </div>
                    {deleteTargetBotId === bot.botId && (
                      <div className="telegram-bot-settings__delete-confirmation" role="group" aria-label={`Confirm deletion of @${bot.username}`}>
                        <AlertTriangle size={18} aria-hidden="true" />
                        <div className="telegram-bot-settings__delete-copy">
                          <strong>Delete @{bot.username}?</strong>
                          <p>This removes the bot webhook and deletes CRM channel configurations linked through this bot.</p>
                        </div>
                        <div className="telegram-bot-settings__delete-actions">
                          <button className="telegram-bot-settings__confirm-delete" type="button" disabled={deletingBotId !== null} onClick={() => deleteBot(bot)}>
                            {deletingBotId === bot.botId ? 'Deleting...' : 'Delete bot'}
                          </button>
                          <button className="btn-secondary" type="button" disabled={deletingBotId !== null} onClick={() => setDeleteTargetBotId(null)}>Cancel</button>
                        </div>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}

            <div className="telegram-bot-settings__connection-hint">
              <Info size={17} aria-hidden="true" />
              <div>
                <span>Where CRM admins connect</span>
                <p>Marketing &amp; Automation <span aria-hidden="true">→</span> Telegram Alerts</p>
              </div>
            </div>
          </section>

          {config && (
            <form className="card telegram-bot-settings__panel telegram-bot-settings__form" onSubmit={save}>
              <div className="telegram-bot-settings__form-heading">
                <span className="telegram-bot-settings__form-icon" aria-hidden="true"><Settings2 size={19} /></span>
                <div>
                  <p className="telegram-bot-settings__eyebrow">TELEGRAM BOT</p>
                  <h2>{config.configured ? `Edit @${config.username}` : 'Add Telegram bot'}</h2>
                  <p>Register a bot and connect it to your CRM webhook.</p>
                </div>
              </div>

              <label className="telegram-bot-settings__field">
                <span>Bot token</span>
                <input
                  className="input-field"
                  type="password"
                  aria-label="Bot token"
                  autoComplete="new-password"
                  value={botToken}
                  required={!config.configured}
                  placeholder={config.configured ? 'Leave blank to keep saved token' : 'Paste the token from @BotFather'}
                  onChange={e => setBotToken(e.target.value)}
                />
                <small>Keep this token private. It is used to verify and register your bot.</small>
              </label>

              <label className="telegram-bot-settings__field">
                <span>Public HTTPS webhook URL</span>
                <input
                  className="input-field"
                  type="url"
                  aria-label="Public HTTPS webhook URL"
                  required
                  value={config.webhookUrl}
                  placeholder="https://crm.example.com/api/telegram-alerts/webhook"
                  onChange={e => setConfig(current => ({ ...current, webhookUrl: e.target.value }))}
                />
              </label>

              <div className="telegram-bot-settings__webhook-note">
                <Info size={17} aria-hidden="true" />
                <p>
                  Enter the public backend URL ending in <code>/api/telegram-alerts/webhook</code>.
                  A unique bot-specific path is added automatically.
                </p>
              </div>

              <div className="telegram-bot-settings__form-actions">
                <button className="btn-primary" disabled={saving || deletingBotId !== null} type="submit">
                  <CheckCircle2 size={16} aria-hidden="true" />
                  {saving ? 'Saving...' : 'Save and connect bot'}
                </button>
                <button className="btn-secondary" type="button" disabled={saving || deletingBotId !== null} onClick={cancelEditing}>Cancel</button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
