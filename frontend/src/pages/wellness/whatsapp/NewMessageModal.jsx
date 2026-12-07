
import {
  MessageCircle,
  X,
  Send,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useWhatsAppThreads } from './WhatsAppThreadsContext';

import './newMessageModal.css';

export default function NewMessageModal({ wellness = false }) {
  const Result = wellness ? 'button' : 'div';
  const {
    showNewModal,
    setShowNewModal,
    newPhone,
    setNewPhone,
    newRecipients = [],
    setNewRecipients = () => {},
    newBody,
    setNewBody,
    newSending,
    newError,
    sendNewMessage,
    useTemplate,
    setUseTemplate,
    selectedTemplateName,
    setSelectedTemplateName,
    templateParams,
    setTemplateParams,
    templates,
    templatesRequireMetaSync = false,
    templatesMissingFromCurrentAccountSync = false,
    contactOptions,
    pickerOpen,
    setPickerOpen,
    // Optional override so non-wellness hosts (the travel Wati chat) can
    // route the "manage templates" links to their own templates surface.
    // Wellness's WhatsAppThreads.jsx doesn't set it → default preserved.
    templatesPath,
    isGeneric = false,
  } = useWhatsAppThreads();

  const tplPath = templatesPath || '/wellness/whatsapp/templates';
  const recipientKey = (recipient) => recipient.phone.replace(/\D/g, '');

  if (!showNewModal) return null;

  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) setShowNewModal(false); }}
      style={{
        position: 'fixed', inset: 0,
        background: 'rgba(0,0,0,0.55)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 9999, padding: '1rem',
      }}
    >
      <div
        className={wellness ? 'glass-card wellness-chat-compose' : 'glass-card'}
        role={wellness ? 'dialog' : undefined}
        aria-modal={wellness || undefined}
        aria-labelledby={wellness ? 'wellness-chat-title' : undefined}
        style={{
          width: '100%', maxWidth: 480,
          padding: '1.5rem', borderRadius: 12,
          background: isGeneric ? 'var(--modal-bg, #fff)' : 'var(--surface-color)',
          backdropFilter: isGeneric ? 'none' : 'blur(20px)',
          WebkitBackdropFilter: isGeneric ? 'none' : 'blur(20px)',
          color: 'var(--text-primary)',
          border: '1px solid var(--border-color)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
          <h3 id={wellness ? 'wellness-chat-title' : undefined} style={{ margin: 0, fontSize: '1.1rem', display: 'flex', alignItems: 'center', gap: 8 }}>
            <MessageCircle size={18} color="var(--primary-color, #25D366)" />
            New WhatsApp Message
          </h3>
          <button
            onClick={() => setShowNewModal(false)}
            style={{
              background: 'transparent', border: 'none', cursor: 'pointer',
              color: 'var(--text-secondary)', padding: 4, display: 'flex',
            }}
            title="Close"
          >
            <X size={18} />
          </button>
        </div>

        <div className="wa-new-message-body">
        <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '1rem', lineHeight: 1.5 }}>
          Send a message to a new number. Free-form text only works if the recipient
          has messaged you in the last 24 hours — otherwise use an approved template.
        </p>

        <div onBlur={wellness ? event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setPickerOpen(false);
        } : undefined} style={{ display: 'block', marginBottom: '0.75rem', position: 'relative' }}>
          <label htmlFor="new-whatsapp-recipient" style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'block', marginBottom: 4 }}>
            {isGeneric ? 'Phone or pick contacts' : 'Phone or pick a contact'}{isGeneric && <span aria-hidden="true" style={{ color: 'var(--danger-color, #dc2626)' }}> *</span>}
          </label>
          {isGeneric && newRecipients.length > 0 && (
            <div
              aria-label="Selected recipients"
              style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}
            >
              {newRecipients.map((recipient) => (
                <span
                  key={recipient.id}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 5,
                    maxWidth: '100%', padding: '4px 7px', borderRadius: 6,
                    background: 'rgba(79,70,229,0.1)', color: 'var(--text-primary)',
                    fontSize: '0.76rem',
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {recipient.name} ({recipient.phone})
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${recipient.name}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setNewRecipients((current) => current.filter((item) => recipientKey(item) !== recipientKey(recipient)))}
                    disabled={newSending}
                    style={{
                      display: 'flex', padding: 0, border: 0, background: 'transparent',
                      color: 'var(--text-secondary)', cursor: 'pointer', flexShrink: 0,
                    }}
                  >
                    <X size={13} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <input
            id="new-whatsapp-recipient"
            type="text"
            value={newPhone}
            onChange={(e) => { setNewPhone(e.target.value); setPickerOpen(true); }}
            onFocus={() => setPickerOpen(true)}
            onBlur={wellness ? undefined : () => setTimeout(() => setPickerOpen(false), 150)}
            placeholder={isGeneric && newRecipients.length > 0 ? 'Add another contact…' : 'Type a name or phone…'}
            className="input-field"
            style={{ width: '100%', fontSize: '0.9rem' }}
            disabled={newSending}
            autoComplete="off"
          />
          {pickerOpen && contactOptions.length > 0 && (() => {
            const query = newPhone.trim().toLowerCase();
            // Filter: empty query → show first 20; otherwise match
            // name OR phone, case-insensitive.
            const filtered = query
              ? contactOptions.filter((o) =>
                  o.name.toLowerCase().includes(query) || o.phone.toLowerCase().includes(query)
                ).slice(0, 30)
              : contactOptions.slice(0, 20);
            if (filtered.length === 0) return null;
            return (
              <div className="wa-contact-results" style={{
                position: 'absolute', top: '100%', left: 0, right: 0,
                background: 'var(--bg-color)', border: '1px solid var(--border-color)',
                borderRadius: 8, marginTop: 4, maxHeight: 220, overflowY: 'auto',
                zIndex: 10000, boxShadow: '0 8px 24px rgba(0,0,0,0.2)',
              }}>
                {filtered.map((o) => (
                  <Result
                    type={wellness ? 'button' : undefined}
                    key={o.id}
                    role={isGeneric ? 'option' : undefined}
                    aria-selected={isGeneric ? newRecipients.some((recipient) => recipientKey(recipient) === recipientKey(o)) : undefined}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      if (isGeneric) {
                        setNewRecipients((current) => {
                          const selected = current.some((recipient) => recipientKey(recipient) === recipientKey(o));
                          return selected
                            ? current.filter((recipient) => recipientKey(recipient) !== recipientKey(o))
                            : [...current, o];
                        });
                        setNewPhone('');
                        setPickerOpen(true);
                      } else {
                        setNewPhone(o.phone);
                        setPickerOpen(false);
                      }
                    }}
                    style={{
                      padding: '0.55rem 0.8rem',
                      cursor: 'pointer',
                      borderBottom: '1px solid var(--border-color)',
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      gap: 8,
                    }}
                    onMouseEnter={(e) => e.currentTarget.style.background = 'var(--hover-bg, rgba(127,127,127,0.08))'}
                    onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                      <span style={{ fontSize: '0.88rem', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {o.name}
                      </span>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                        {o.phone}
                      </span>
                    </div>
                    <span className="wa-source-tag" style={{
                      fontSize: '0.65rem', fontWeight: 600,
                      padding: '2px 6px', borderRadius: 4,
                      background: o.source === 'patient' ? 'rgba(16,185,129,0.15)' : 'rgba(59,130,246,0.15)',
                      color: o.source === 'patient' ? '#10b981' : '#3b82f6',
                      textTransform: 'uppercase', letterSpacing: '0.04em',
                    }}>
                      {isGeneric && newRecipients.some((recipient) => recipientKey(recipient) === recipientKey(o)) ? 'Selected' : o.source}
                    </span>
                  </Result>
                ))}
              </div>
            );
          })()}
        </div>

        {/* Use Template toggle */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: '0.75rem' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.85rem', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={useTemplate}
              onChange={(e) => setUseTemplate(e.target.checked)}
              disabled={newSending}
            />
            Use Template (required to message cold numbers)
          </label>
          {templates.length === 0 && useTemplate && (
            <Link to={tplPath} style={{ fontSize: '0.75rem', color: 'var(--primary-color, #25D366)' }}>
              Create one →
            </Link>
          )}
        </div>

        {useTemplate ? (
          <>
            <label style={{ display: 'block', marginBottom: '0.75rem' }}>
              <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'block', marginBottom: 4 }}>
                Approved Template{isGeneric && <span aria-hidden="true" style={{ color: 'var(--danger-color, #dc2626)' }}> *</span>}
              </span>
              <select
                value={selectedTemplateName}
                onChange={(e) => setSelectedTemplateName(e.target.value)}
                className="input-field"
                style={{ width: '100%', fontSize: '0.9rem' }}
                disabled={newSending}
              >
                <option value="">— Select a template —</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.name}>
                    {t.name} ({t.category} · {t.language})
                  </option>
                ))}
              </select>
              {templates.length === 0 && (
                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  {templatesMissingFromCurrentAccountSync
                    ? <>Meta did not return these template names in the latest sync. Confirm the exact name and language are approved in the active WABA. <Link to={tplPath} style={{ color: 'var(--primary-color, #25D366)' }}>Review templates</Link>.</>
                    : templatesRequireMetaSync
                      ? <>Saved approvals need to be synced with the active Meta account. <Link to={tplPath} style={{ color: 'var(--primary-color, #25D366)' }}>Sync from Meta</Link>.</>
                    : <>No approved templates yet. <Link to={tplPath} style={{ color: 'var(--primary-color, #25D366)' }}>Create one</Link> first.</>}
                </span>
              )}
            </label>

            {selectedTemplateName && (() => {
              const tpl = templates.find((t) => t.name === selectedTemplateName);
              return (
                <>
                  <div style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid var(--border-color)', borderRadius: 6, padding: '0.6rem 0.8rem', marginBottom: '0.75rem', fontSize: '0.82rem', whiteSpace: 'pre-wrap' }}>
                    {tpl.body}
                  </div>
                  {!isGeneric && templateParams.map((val, idx) => (
                    <label key={idx} style={{ display: 'block', marginBottom: '0.5rem' }}>
                      <span style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>
                        Variable {`{{${idx + 1}}}`}{isGeneric && <span aria-hidden="true" style={{ color: 'var(--danger-color, #dc2626)' }}> *</span>}
                      </span>
                      <input
                        value={val}
                        onChange={(e) => {
                          const next = [...templateParams];
                          next[idx] = e.target.value;
                          setTemplateParams(next);
                        }}
                        className="input-field"
                        style={{ width: '100%', fontSize: '0.88rem' }}
                        disabled={newSending}
                      />
                    </label>
                  ))}
                </>
              );
            })()}
          </>
        ) : (
          <label style={{ display: 'block', marginBottom: '0.75rem' }}>
            <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'block', marginBottom: 4 }}>
              Message{isGeneric && <span aria-hidden="true" style={{ color: 'var(--danger-color, #dc2626)' }}> *</span>}
            </span>
            <textarea
              value={newBody}
              onChange={(e) => setNewBody(e.target.value)}
              rows={4}
              placeholder="Hi! Just checking in…"
              className="input-field"
              style={{ width: '100%', fontSize: '0.9rem', fontFamily: 'inherit', resize: 'vertical' }}
              disabled={newSending}
            />
          </label>
        )}

        {newError && (
          <div style={{
            background: 'rgba(220,38,38,0.1)', color: '#dc2626',
            border: '1px solid rgba(220,38,38,0.3)',
            padding: '0.6rem 0.8rem', borderRadius: 6,
            fontSize: '0.8rem', marginBottom: '0.75rem', lineHeight: 1.5,
          }}>
            {newError}
          </div>
        )}

        </div>
        <div className="wa-new-message-actions" style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
          <button
            onClick={() => setShowNewModal(false)}
            disabled={newSending}
            className="btn-secondary"
            style={{ padding: '0.5rem 1rem', fontSize: '0.85rem' }}
          >
            Cancel
          </button>
          <button
            onClick={sendNewMessage}
            disabled={
              newSending ||
              (isGeneric ? newRecipients.length === 0 && !newPhone.trim() : !newPhone.trim()) ||
              // Template mode validates the picked template + every
              // {{n}} variable; free-form mode validates the body. Mirrors
              // the same checks in sendNewMessage. The old condition always
              // required newBody, so template sends (body empty by design)
              // left the button permanently disabled.
              (useTemplate
                ? (!selectedTemplateName || (!isGeneric && templateParams.some((p) => !p.trim())))
                : !newBody.trim())
            }
            style={{
              padding: '0.5rem 1rem', fontSize: '0.85rem',
              background: 'var(--primary-color, #25D366)', color: '#fff',
              border: 'none', borderRadius: 6, fontWeight: 600,
              cursor: newSending ? 'not-allowed' : 'pointer',
              opacity: newSending ? 0.6 : 1,
              display: 'flex', alignItems: 'center', gap: 6,
            }}
          >
            <Send size={14} />
            {newSending ? 'Sending…' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  );
}
