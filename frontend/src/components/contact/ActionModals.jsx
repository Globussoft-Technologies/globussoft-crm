import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bold, Italic, Underline, Strikethrough, List, ListOrdered, AlignLeft, AlignCenter, AlignRight, AlignJustify, Indent, Outdent, Image, Smile, Link2, RemoveFormatting, Paperclip, Send, Trash2, ChevronDown, ChevronUp, Info, ListChecks, PackagePlus, Plus, X, GitBranch } from 'lucide-react';
import { fetchApi } from '../../utils/api';
import './ContactProfile.css';
import { useNotify } from '../../utils/notify';
import { tenantCurrency } from '../../utils/money';
import { formatTimestamp, tenantTimezone, workspaceDayKey } from '../../utils/date';
import { parseWorkspaceDateTime, wallTimeParts } from '../../utils/workspaceClock';
import {
  createDeal, createTask, postActivity, sendEmail, sendSms, sendWhatsapp,
  syncMeetingToCalendar, updateDeal,
} from './contactActions';
import { ACTIVITY_TYPES, DEAL_STAGES } from './contactProfileConfig';
import { FormRow, Modal } from './ProfileWidgets';
import { AuthContext } from '../../appContexts';
import { scopedStorageKey } from '../../utils/scopedStorage';
import PipelineStagesManager from '../PipelineStagesManager';

function inputInstant(value, timezone = tenantTimezone()) {
  return timezone ? parseWorkspaceDateTime(value, timezone) : new Date(value);
}

function taskDueDate(value, timezone = tenantTimezone()) {
  if (!timezone) return value;
  const date = inputInstant(value, timezone);
  if (Number.isNaN(date.getTime())) throw new Error('Choose a valid time in the workspace timezone.');
  return date.toISOString();
}

function todayPlus(days) {
  const now = new Date();
  const timezone = tenantTimezone();
  if (!timezone) {
    now.setDate(now.getDate() + days);
    return now.toISOString().slice(0, 16);
  }
  const { year, month, day, hour, minute } = wallTimeParts(now, timezone);
  return new Date(Date.UTC(year, month - 1, day + days, hour, minute)).toISOString().slice(0, 16);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAIL_MAX_FILES = 5;
const MAIL_MAX_BYTES = 10 * 1024 * 1024;
const MAIL_ALLOWED = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv', 'text/plain', 'application/zip']);
function mailSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function EmailModal({ contact, onClose, onDone }) {
  const notify = useNotify();
  const auth = useContext(AuthContext) || {};
  const tenantVertical = auth.tenant?.vertical || auth.user?.tenant?.vertical || 'generic';
  const [toList, setToList] = useState(() => (contact?.email ? [contact.email] : []));
  const [toText, setToText] = useState('');
  const [ccList, setCcList] = useState([]);
  const [ccText, setCcText] = useState('');
  const [bccList, setBccList] = useState([]);
  const [bccText, setBccText] = useState('');
  const [showCc, setShowCc] = useState(() => tenantVertical === 'generic');
  const [showBcc, setShowBcc] = useState(() => tenantVertical === 'generic');
  const [subject, setSubject] = useState('');
  const [emailTemplates, setEmailTemplates] = useState([]);
  const [senderEmail, setSenderEmail] = useState('');
  const [useEmailTemplate, setUseEmailTemplate] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [templateLoading, setTemplateLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [files, setFiles] = useState([]);
  const [draftNote, setDraftNote] = useState('');
  const [fontName, setFontName] = useState('Arial');
  const [fontPx, setFontPx] = useState('14');
  const [trackEmail, setTrackEmail] = useState(false);
  const [addUnsub, setAddUnsub] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [sendMenuOpen, setSendMenuOpen] = useState(false);
  const editorRef = useRef(null);
  const fileRef = useRef(null);
  const draftKey = scopedStorageKey('contact-email-draft-v2', {
    tenantId: auth.tenant?.id ?? auth.user?.tenantId ?? contact?.tenantId,
    userId: auth.user?.userId,
    resourceId: contact?.id ?? 'new',
  });
  const FONT_PX_TO_CMD = { 10: '1', 12: '2', 14: '3', 16: '4', 18: '5', 20: '6', 24: '6', 28: '7', 32: '7' };

  useEffect(() => {
    if (tenantVertical !== 'generic') return undefined;
    let active = true;
    fetchApi('/api/email-templates?fields=summary', { silent: true })
      .then((rows) => { if (active) setEmailTemplates(Array.isArray(rows) ? rows : (rows?.items || [])); })
      .catch(() => { if (active) setEmailTemplates([]); });
    fetchApi('/api/generic/email-provider', { silent: true })
      .then((status) => {
        if (!active) return;
        const fromEmail = status?.fromEmail || status?.fallback?.fromEmail || '';
        setSenderEmail(fromEmail);
      })
      .catch(() => { if (active) setSenderEmail(''); });
    return () => { active = false; };
  }, [tenantVertical]);

  const applyEmailTemplate = async (templateId) => {
    setSelectedTemplateId(templateId);
    if (!templateId) return;
    setTemplateLoading(true);
    try {
      const template = await fetchApi(`/api/email-templates/${templateId}`, { silent: true });
      const rendered = await fetchApi('/api/email-templates/preview', {
        method: 'POST',
        silent: true,
        body: JSON.stringify({ subject: template.subject || '', body: template.body || '', contactId: contact?.id || null }),
      });
      setSubject(rendered.subject || template.subject || '');
      if (editorRef.current) editorRef.current.innerHTML = rendered.body || template.body || '';
    } catch (error) {
      notify.error(error?.message || 'Failed to load email template.');
    } finally {
      setTemplateLoading(false);
    }
  };
  const commitMails = (raw, list, setList) => {
    const parts = String(raw).split(/[,\n;]/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return;
    const next = [...list];
    for (const p of parts) {
      if (!EMAIL_RE.test(p)) { notify.error(`"${p}" is not a valid email address.`); continue; }
      if (!next.some((r) => r.toLowerCase() === p.toLowerCase())) next.push(p);
    }
    setList(next);
  };
  const exec = useCallback((cmd, value = null) => {
    editorRef.current?.focus();
    try { document.execCommand(cmd, false, value); } catch { /* ignore */ }
  }, []);
  const addLink = useCallback(async () => {
    const sel = window.getSelection();
    const selected = sel && !sel.isCollapsed ? String(sel.toString()) : '';
    const raw = window.prompt('Link URL', 'https://');
    if (raw === null) return;
    const v = String(raw).trim();
    const url = /^https?:\/\//i.test(v) ? v : `https://${v}`;
    try { new URL(url); } catch { notify.error('Please enter a valid http(s) URL.'); return; }
    editorRef.current?.focus();
    try {
      if (selected) document.execCommand('createLink', false, url);
      else document.execCommand('insertHTML', false, `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
    } catch { /* ignore */ }
  }, [notify]);
  const addImage = useCallback(async () => {
    const raw = window.prompt('Image URL', 'https://');
    if (raw === null) return;
    const url = String(raw).trim();
    if (!/^https?:\/\/.+/i.test(url)) { notify.error('Please enter a valid http(s) image URL.'); return; }
    editorRef.current?.focus();
    try { document.execCommand('insertHTML', false, `<img src="${url}" alt="" style="max-width:100%;height:auto;" />`); } catch { /* ignore */ }
  }, [notify]);
  const insertEmoji = (ch) => {
    editorRef.current?.focus();
    try { document.execCommand('insertText', false, ch); } catch { /* ignore */ }
    setEmojiOpen(false);
  };
  const saveDraft = useCallback((silent) => {
    try {
      localStorage.setItem(draftKey, JSON.stringify({ toList, ccList, bccList, subject, bodyHtml: editorRef.current?.innerHTML || '', trackEmail, addUnsub, savedAt: new Date().toISOString() }));
      setDraftNote(`Draft saved ${formatTimestamp(new Date(), { timeStyle: 'medium' })}`);
      if (!silent) notify.success('Draft saved.');
    } catch { if (!silent) notify.error('Could not save draft.'); }
  }, [draftKey, toList, ccList, bccList, subject, trackEmail, addUnsub, notify]);
  const deleteDraft = () => {
    try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
    setSubject('');
    setFiles([]);
    setTrackEmail(false);
    setAddUnsub(false);
    if (editorRef.current) editorRef.current.innerHTML = '';
    setDraftNote('');
    notify.success('Draft discarded.');
  };
  useLayoutEffect(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (raw) {
        const d = JSON.parse(raw);
        if (typeof d.subject === 'string' && d.subject) setSubject(d.subject);
        if (typeof d.bodyHtml === 'string' && d.bodyHtml && editorRef.current && !editorRef.current.innerText.trim()) {
          editorRef.current.innerHTML = d.bodyHtml;
          if (tenantVertical === 'generic') {
            const resetEditorScroll = () => {
              if (!editorRef.current) return;
              editorRef.current.scrollTop = 0;
              editorRef.current.scrollLeft = 0;
            };
            resetEditorScroll();
            requestAnimationFrame(() => {
              resetEditorScroll();
              requestAnimationFrame(resetEditorScroll);
            });
          }
        }
        if (Array.isArray(d.ccList) && d.ccList.length) { setCcList(d.ccList.filter((x) => EMAIL_RE.test(x))); setShowCc(true); }
        if (Array.isArray(d.bccList) && d.bccList.length) { setBccList(d.bccList.filter((x) => EMAIL_RE.test(x))); setShowBcc(true); }
        if (d.savedAt) setDraftNote(`Draft saved ${formatTimestamp(d.savedAt, { timeStyle: 'medium' })}`);
        if (typeof d.trackEmail === 'boolean') setTrackEmail(d.trackEmail);
        if (typeof d.addUnsub === 'boolean') setAddUnsub(d.addUnsub);
      }
    } catch { /* no usable draft */ }
  }, [draftKey]);
  const addFiles = (picked) => {
    const list = Array.from(picked || []);
    if (!list.length) return;
    setFiles((prev) => {
      const left = MAIL_MAX_FILES - prev.length;
      if (left <= 0) { notify.error(`You can attach up to ${MAIL_MAX_FILES} files.`); return prev; }
      const ok = [];
      for (const f of list) {
        if (ok.length >= left) break;
        if (f.size > MAIL_MAX_BYTES) { notify.error(`"${f.name}" exceeds ${mailSize(MAIL_MAX_BYTES)}.`); continue; }
        if (f.type && !MAIL_ALLOWED.has(f.type) && !/\.(pdf|doc|docx|xls|xlsx|csv|txt|zip|jpe?g|png|gif|webp)$/i.test(f.name)) { notify.error(`"${f.name}" type not allowed.`); continue; }
        ok.push(f);
      }
      return [...prev, ...ok].slice(0, MAIL_MAX_FILES);
    });
  };
  useEffect(() => {
    const has = toList.length > 0 || subject.trim() || editorRef.current?.innerText.trim();
    if (!has) return;
    const t = setTimeout(() => saveDraft(true), 2000);
    return () => clearTimeout(t);
  }, [toList, subject, saveDraft]);
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); send(); }
      else if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const send = async () => {
    if (sending) return;
    const validTo = toList.filter((r) => EMAIL_RE.test(r));
    if (!validTo.length) { notify.error('Add at least one valid recipient.'); return; }
    if (!subject.trim()) { notify.error('Subject is required.'); return; }
    let html = editorRef.current?.innerHTML || '';
    if (!editorRef.current?.innerText.trim()) { notify.error('Email body is empty.'); return; }
    if (addUnsub && !/unsubscribe/i.test(editorRef.current?.innerText || '')) {
      html += '<br><br><small style="color:#6b7280">Reply UNSUBSCRIBE to opt out of these emails.</small>';
    }
    setSending(true);
    try {
      if (files.length > 0) {
        const fd = new FormData();
        fd.append('to', validTo.join(', '));
        if (ccList.length) fd.append('cc', ccList.join(', '));
        if (bccList.length) fd.append('bcc', bccList.join(', '));
        fd.append('subject', subject.trim());
        fd.append('body', html);
        if (contact?.id) fd.append('contactId', String(contact.id));
        for (const f of files) fd.append('attachments', f, f.name);
        const result = await fetchApi('/api/communications/send-email', { method: 'POST', body: fd });
        if (result?.delivered !== true) {
          if (result?.reason === 'sendgrid_error_403') {
            throw new Error('Email was not sent because the configured sender address is not verified in SendGrid.');
          }
          throw new Error(result?.error || 'Email was not delivered.');
        }
      } else {
        const result = await sendEmail({ to: validTo.join(', '), cc: ccList.join(', ') || undefined, bcc: bccList.join(', ') || undefined, subject: subject.trim(), body: html, contactId: contact?.id });
        if (result?.delivered !== true) {
          if (result?.reason === 'sendgrid_error_403') {
            throw new Error('Email was not sent because the configured sender address is not verified in SendGrid.');
          }
          throw new Error(result?.error || 'Email was not delivered.');
        }
      }
      if (tenantVertical !== 'generic') {
        await postActivity(contact.id, { type: 'Email', description: `Email sent: ${subject.trim()}${trackEmail ? ' (tracked)' : ''}` }).catch(() => null);
      }
      try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
      notify.success('Email sent successfully.');
      onDone();
      onClose();
    } catch (err) {
      notify.error(err?.message || 'Failed to send email. Please try again.');
    } finally {
      setSending(false);
    }
  };
  const chip = (mail, remove) => (
    <span key={mail} className="cp-task-chip"><span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 18, height: 18, borderRadius: '50%', background: '#f3d1e0', color: '#7a2e4a', fontSize: 11, fontWeight: 700 }}>{String(mail).charAt(0).toUpperCase()}</span>{mail} <button type="button" aria-label={`Remove ${mail}`} onClick={remove}><X size={12} /></button></span>
  );
  const mailRow = (list, setList, text, setText, placeholder) => (
    <div className="cp-input" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', alignItems: 'center', minHeight: '2.4rem', cursor: 'text' }} onClick={(e) => { const el = e.currentTarget.querySelector('input'); if (el && e.target !== el) el.focus(); }}>
      {list.map((m) => chip(m, () => setList(list.filter((x) => x !== m))))}
      <input value={text} onChange={(e) => { const v = e.target.value; if (v.includes(',') || v.includes(';')) { commitMails(v, list, setList); setText(''); } else setText(v); }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); commitMails(text, list, setList); setText(''); } else if (e.key === 'Backspace' && !text && list.length) setList(list.slice(0, -1)); }} onBlur={() => { if (text.trim()) { commitMails(text, list, setList); setText(''); } }} placeholder={list.length ? '' : placeholder} aria-label={placeholder} autoComplete="off" style={{ flex: 1, minWidth: 140, border: 'none', outline: 'none', background: 'transparent', fontSize: '0.85rem' }} />
    </div>
  );
  const tBtn = (title, fn, icon) => (
    <button key={title} type="button" title={title} aria-label={title} onMouseDown={(e) => { e.preventDefault(); fn(); }} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 26, height: 26, border: 'none', background: 'none', borderRadius: 5, cursor: 'pointer', color: 'inherit' }}>{icon}</button>
  );
  return createPortal((
    <div className={`cp-task-overlay cp-email-overlay${tenantVertical === 'generic' ? ' cp-generic-email-overlay' : ''}`} onClick={onClose} role="dialog" aria-modal="true" aria-label="New mail">
      <aside className="cp-meeting-drawer" style={{ width: '72vw', maxWidth: 1100 }} onClick={(e) => e.stopPropagation()}>
        <header className="cp-task-head"><h3>New mail</h3><button type="button" className="cp-icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button></header>
        <div className={`cp-meeting-body${tenantVertical === 'generic' ? ' cp-generic-mail-body' : ''}`} style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', minHeight: 0, flexShrink: 1, padding: '0.75rem 1.25rem', overflowY: tenantVertical === 'generic' ? 'hidden' : 'auto' }}>
          {tenantVertical === 'generic' && (
            <label style={{ display: 'inline-flex', alignItems: 'center', alignSelf: 'flex-end', gap: '0.4rem', fontSize: '0.78rem', color: 'var(--text-secondary)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={useEmailTemplate}
                onChange={(event) => {
                  setUseEmailTemplate(event.target.checked);
                  if (!event.target.checked) setSelectedTemplateId('');
                }}
                disabled={templateLoading || sending}
              />
              Use email template
            </label>
          )}
          {tenantVertical === 'generic' && useEmailTemplate && <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
            <label htmlFor="generic-email-template" style={{ flex: '0 0 auto', margin: 0, padding: 0, fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Template</label>
            <select id="generic-email-template" className="cp-input" value={selectedTemplateId} onChange={(event) => applyEmailTemplate(event.target.value)} disabled={templateLoading || sending} aria-label="Select email template" style={{ flex: 1, minWidth: 0 }}>
              <option value="">{emailTemplates.length > 0 ? 'Select a template' : 'No email templates available'}</option>
              {emailTemplates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
            </select>
          </div>}
          <div className={tenantVertical === 'generic' ? 'cp-generic-mail-recipients' : undefined} style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-start', flex: tenantVertical === 'generic' ? '0 0 auto' : undefined }}>
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}><span style={{ flex: '0 0 auto', fontSize: '0.8rem', color: 'var(--text-secondary)', width: tenantVertical === 'generic' ? 48 : 24 }}>To{tenantVertical === 'generic' && <span aria-hidden="true" style={{ color: 'var(--danger-color, #dc2626)' }}> *</span>}</span><div style={{ flex: 1 }}>{mailRow(toList, setToList, toText, setToText, contact?.name || 'Recipients')}</div></div>
              {tenantVertical === 'generic' && <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}><label htmlFor="generic-email-from" style={{ flex: '0 0 48px', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>From<span aria-hidden="true" style={{ color: 'var(--danger-color, #dc2626)' }}> *</span></label><input id="generic-email-from" className="cp-input" value={senderEmail} readOnly placeholder="Loading sender email…" aria-label="From" aria-required="true" style={{ flex: 1, minWidth: 0 }} /></div>}
              {showCc && <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}><span style={{ flex: '0 0 auto', fontSize: '0.8rem', color: 'var(--text-secondary)', width: tenantVertical === 'generic' ? 48 : 24 }}>Cc</span><div style={{ flex: 1 }}>{mailRow(ccList, setCcList, ccText, setCcText, 'Cc')}</div></div>}
              {showBcc && <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}><span style={{ flex: '0 0 auto', fontSize: '0.8rem', color: 'var(--text-secondary)', width: tenantVertical === 'generic' ? 48 : 24 }}>Bcc</span><div style={{ flex: 1 }}>{mailRow(bccList, setBccList, bccText, setBccText, 'Bcc')}</div></div>}
            </div>
            {tenantVertical !== 'generic' && <div style={{ display: 'flex', gap: '0.5rem', fontSize: '0.78rem', paddingTop: '0.5rem' }}>
              <span style={{ color: 'var(--text-secondary)' }}>From</span>
              {!showCc && <button type="button" onClick={() => setShowCc(true)} style={{ border: 'none', background: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '0.78rem' }}>Cc</button>}
              {!showBcc && <button type="button" onClick={() => setShowBcc(true)} style={{ border: 'none', background: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '0.78rem' }}>Bcc</button>}
            </div>}
          </div>
          {tenantVertical === 'generic' ? (
            <>
              <div className="cp-generic-mail-subject" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flex: '0 0 auto' }}>
                <label htmlFor="generic-email-subject" style={{ flex: '0 0 48px', whiteSpace: 'nowrap', fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Subject<span aria-hidden="true" style={{ color: 'var(--danger-color, #dc2626)' }}> *</span></label>
                <input id="generic-email-subject" className="cp-input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Write a subject line" aria-label="Subject" aria-required="true" style={{ minWidth: 0, flex: 1, border: 'none', borderBottom: '1px solid var(--border-color)', borderRadius: 0, paddingLeft: 0 }} />
              </div>
              <div style={{ display: 'flex', alignItems: 'stretch', gap: '0.5rem', flex: '1 1 0', minHeight: 0 }}>
                <div style={{ flex: '0 0 48px', paddingTop: '0.5rem', fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Body<span aria-hidden="true" style={{ color: 'var(--danger-color, #dc2626)' }}> *</span></div>
                <div className="cp-generic-mail-editor-shell" style={{ flex: '1 1 0', minWidth: 0 }}>
                  <div className="cp-generic-mail-editor" ref={editorRef} contentEditable role="textbox" aria-label="Email body" aria-required="true" data-placeholder="Start typing your email..." onDrop={(e) => { if (e.dataTransfer?.files?.length) { e.preventDefault(); e.stopPropagation(); addFiles(e.dataTransfer.files); } }} style={{ flex: '1 1 auto', minHeight: 0, height: '100%', width: '100%', minWidth: 0, boxSizing: 'border-box', padding: '0.5rem 0', outline: 'none', fontSize: '0.9rem', lineHeight: 1.55, overflowY: 'auto', overflowX: 'hidden', overflowWrap: 'anywhere', wordBreak: 'break-word' }} />
                </div>
              </div>
            </>
          ) : (
            <>
              <input className="cp-input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Write a subject line" aria-label="Subject" style={{ border: 'none', borderBottom: '1px solid var(--border-color)', borderRadius: 0, paddingLeft: 0 }} />
              <div ref={editorRef} contentEditable role="textbox" aria-label="Email body" data-placeholder="Start typing your email..." onDrop={(e) => { if (e.dataTransfer?.files?.length) { e.preventDefault(); e.stopPropagation(); addFiles(e.dataTransfer.files); } }} style={{ flex: 1, minHeight: '12vh', maxHeight: '30vh', outline: 'none', fontSize: '0.9rem', lineHeight: 1.55, overflowY: 'auto' }} />
            </>
          )}
          {files.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>{files.map((f, i) => <span key={`${f.name}-${i}`} className="cp-task-chip">📎 {f.name} · {mailSize(f.size)} <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((p) => p.filter((_, x) => x !== i))}><X size={12} /></button></span>)}</div>}
        </div>
        <footer className={tenantVertical === 'generic' ? 'cp-generic-mail-footer' : undefined} style={{ borderTop: '1px solid var(--border-color)', background: tenantVertical === 'generic' ? 'var(--modal-bg, #fff)' : '#fff', flexShrink: 0 }}>
          <div className={tenantVertical === 'generic' ? 'cp-generic-mail-toolbar' : undefined} role="toolbar" aria-label="Formatting" style={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap', color: 'var(--text-secondary)', padding: '0.25rem 1.25rem', borderBottom: '1px solid var(--border-color)' }}>
            <select aria-label="Font" value={fontName} onChange={(e) => { setFontName(e.target.value); exec('fontName', e.target.value); }} style={{ border: 'none', background: 'none', fontSize: '0.75rem', color: 'inherit', cursor: 'pointer', maxWidth: 90 }}>
              {['Arial', 'Georgia', 'Times New Roman', 'Verdana', 'Courier New'].map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
            <select aria-label="Font size" value={fontPx} onChange={(e) => { setFontPx(e.target.value); exec('fontSize', FONT_PX_TO_CMD[e.target.value] || '3'); }} style={{ border: 'none', background: 'none', fontSize: '0.75rem', color: 'inherit', cursor: 'pointer' }}>
              {['10', '12', '14', '16', '18', '20', '24', '28'].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            {tBtn('Bold', () => exec('bold'), <Bold size={14} />)}
            {tBtn('Italic', () => exec('italic'), <Italic size={14} />)}
            {tBtn('Underline', () => exec('underline'), <Underline size={14} />)}
            {tBtn('Strikethrough', () => exec('strikeThrough'), <Strikethrough size={14} />)}
            <label title="Text color" style={{ display: 'inline-flex', cursor: 'pointer', padding: '0 2px' }}><span style={{ fontWeight: 700, fontSize: 13 }}>A</span><input type="color" aria-label="Text color" onChange={(e) => exec('foreColor', e.target.value)} style={{ width: 0, height: 0, opacity: 0, position: 'absolute', pointerEvents: 'none' }} /></label>
            <label title="Highlight color" style={{ display: 'inline-flex', cursor: 'pointer', padding: '0 2px' }}><span style={{ fontWeight: 700, fontSize: 13, background: '#fef08a', borderRadius: 3, padding: '0 3px' }}>A</span><input type="color" aria-label="Highlight color" defaultValue="#fef08a" onChange={(e) => exec('hiliteColor', e.target.value)} style={{ width: 0, height: 0, opacity: 0, position: 'absolute', pointerEvents: 'none' }} /></label>
            {tBtn('Insert image', addImage, <Image size={14} />)}
            {tBtn('Insert link', addLink, <Link2 size={14} />)}
            {tBtn('Align left', () => exec('justifyLeft'), <AlignLeft size={14} />)}
            {tBtn('Align center', () => exec('justifyCenter'), <AlignCenter size={14} />)}
            {tBtn('Align right', () => exec('justifyRight'), <AlignRight size={14} />)}
            {tBtn('Justify', () => exec('justifyFull'), <AlignJustify size={14} />)}
            {tBtn('Bulleted list', () => exec('insertUnorderedList'), <List size={14} />)}
            {tBtn('Numbered list', () => exec('insertOrderedList'), <ListOrdered size={14} />)}
            {tBtn('Indent', () => exec('indent'), <Indent size={14} />)}
            {tBtn('Outdent', () => exec('outdent'), <Outdent size={14} />)}
            {tBtn('Remove formatting', () => exec('removeFormat'), <RemoveFormatting size={14} />)}
          </div>
          <div className={`cp-meeting-footer${tenantVertical === 'generic' ? ' cp-generic-mail-actions' : ''}`} style={{ alignItems: 'center', borderTop: 'none', padding: '0.5rem 1.25rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <input ref={fileRef} type="file" multiple onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} style={{ display: 'none' }} />
              <button type="button" className="cp-action-btn" onClick={() => fileRef.current?.click()}><Paperclip size={13} /> Attach{files.length > 0 && ` (${files.length})`}</button>
              <div style={{ position: 'relative' }}>
                <button type="button" className="cp-icon-btn" title="Insert emoji" aria-label="Insert emoji" onClick={() => setEmojiOpen((v) => !v)}><Smile size={15} /></button>
                {emojiOpen && <div style={{ position: 'absolute', bottom: 'calc(100% + 6px)', left: 0, zIndex: 40, background: '#fff', border: '1px solid var(--border-color)', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', padding: 6, display: 'flex', gap: 2, flexWrap: 'wrap', width: 210 }}>{['😊', '👍', '🎉', '🙏', '✅', '📎', '📅', '💼', '❤️', '👋'].map((ch) => <button key={ch} type="button" onMouseDown={(e) => { e.preventDefault(); insertEmoji(ch); }} style={{ border: 'none', background: 'none', fontSize: 18, cursor: 'pointer', padding: 4 }}>{ch}</button>)}</div>}
              </div>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.75rem', color: 'var(--text-secondary)', cursor: 'pointer' }}><input type="checkbox" checked={trackEmail} onChange={(e) => setTrackEmail(e.target.checked)} /> Track this email</label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.75rem', color: 'var(--text-secondary)', cursor: 'pointer' }}><input type="checkbox" checked={addUnsub} onChange={(e) => setAddUnsub(e.target.checked)} /> Add unsubscribe link</label>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              {draftNote && <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', fontStyle: 'italic' }}>{draftNote}</span>}
              <button type="button" className="cp-icon-btn" title="Delete draft" aria-label="Delete draft" onClick={deleteDraft}><Trash2 size={15} /></button>
              <div style={{ display: 'flex', position: 'relative' }}>
                <button type="button" className="cp-action-btn cp-action-primary" onClick={send} disabled={sending} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', borderRadius: '6px 0 0 6px' }}><Send size={13} /> {sending ? 'Sending…' : 'Send'}</button>
                <button type="button" className="cp-action-btn cp-action-primary" aria-label="More send options" onClick={() => setSendMenuOpen((v) => !v)} onBlur={(e) => { if (!e.currentTarget.parentElement.contains(e.relatedTarget)) setSendMenuOpen(false); }} style={{ borderRadius: '0 6px 6px 0', borderLeft: '1px solid rgba(255,255,255,0.4)', padding: '0.4rem 0.5rem' }}><ChevronDown size={13} /></button>
                {sendMenuOpen && <div style={{ position: 'absolute', bottom: 'calc(100% + 6px)', right: 0, zIndex: 40, background: '#fff', border: '1px solid var(--border-color)', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', minWidth: 150, overflow: 'hidden' }}>
                  <button type="button" onMouseDown={(e) => { e.preventDefault(); setSendMenuOpen(false); saveDraft(false); }} style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', background: 'none', padding: '0.55rem 0.8rem', fontSize: '0.8rem', cursor: 'pointer' }}>Save draft</button>
                  <button type="button" onMouseDown={(e) => { e.preventDefault(); setSendMenuOpen(false); send(); }} style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', background: 'none', padding: '0.55rem 0.8rem', fontSize: '0.8rem', cursor: 'pointer' }}>Send now</button>
                </div>}
              </div>
            </div>
          </div>
        </footer>
      </aside>
    </div>
  ), document.body);
}

export function SmsModal({ contact, onClose, onDone }) {
  const notify = useNotify();
  const auth = useContext(AuthContext) || {};
  const tenantVertical = auth.tenant?.vertical || auth.user?.tenant?.vertical || 'generic';
  const isGeneric = tenantVertical === 'generic';
  const [body, setBody] = useState('');
  const [templates, setTemplates] = useState([]);
  const [useTemplate, setUseTemplate] = useState(false);
  const [templateId, setTemplateId] = useState('');
  const [renderedTemplateBody, setRenderedTemplateBody] = useState('');
  const [templateLoading, setTemplateLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const templateRequest = useRef(0);

  useEffect(() => {
    if (!isGeneric) return undefined;
    let active = true;
    fetchApi('/api/email-templates?channel=SMS', { silent: true })
      .then((result) => {
        if (active) setTemplates(Array.isArray(result) ? result : (result?.items || []));
      })
      .catch(() => { if (active) setTemplates([]); });
    return () => { active = false; };
  }, [isGeneric]);

  const applySmsTemplate = async (nextTemplateId) => {
    const requestId = ++templateRequest.current;
    setTemplateId(nextTemplateId);
    setRenderedTemplateBody('');
    if (!nextTemplateId) return;
    setTemplateLoading(true);
    try {
      const listedTemplate = templates.find((template) => String(template.id) === String(nextTemplateId));
      const template = listedTemplate?.body !== undefined
        ? listedTemplate
        : await fetchApi(`/api/email-templates/${nextTemplateId}`, { silent: true });
      const rendered = await fetchApi('/api/email-templates/preview', {
        method: 'POST',
        silent: true,
        body: JSON.stringify({ subject: '', body: template?.body || '', contactId: contact?.id || null }),
      });
      if (requestId === templateRequest.current) setRenderedTemplateBody(rendered?.body || template?.body || '');
    } catch (error) {
      if (requestId === templateRequest.current) notify.error(error?.message || 'Failed to load SMS template.');
    } finally {
      if (requestId === templateRequest.current) setTemplateLoading(false);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    if (isGeneric && useTemplate && (!templateId || !renderedTemplateBody.trim())) {
      notify.error(templateLoading ? 'Wait for the SMS template to finish loading.' : 'Select an SMS template.');
      return;
    }
    setSending(true);
    try {
      await sendSms({
        to: contact.phone,
        body: isGeneric && useTemplate ? renderedTemplateBody : body,
        contactId: contact.id,
        ...(isGeneric ? { sendContext: 'generic-contact-profile' } : {}),
      }, isGeneric ? { silent: true } : undefined);
      notify.success('SMS sent.');
      onDone();
      onClose();
    } catch (error) {
      notify.error(isGeneric
        ? (error?.serverMessage || error?.message || 'Failed to send SMS.')
        : 'Failed to send SMS.');
    } finally {
      setSending(false);
    }
  };
  return (
    <Modal title={`SMS ${contact.name || ''}`} onClose={onClose}>
      <form onSubmit={submit} className="cp-form">
        <FormRow label="To"><input className="cp-input" value={contact.phone || ''} disabled /></FormRow>
        {isGeneric && templates.length > 0 && (
          <label className="cp-task-check">
            <input
              type="checkbox"
              checked={useTemplate}
              onChange={(e) => {
                setUseTemplate(e.target.checked);
                if (!e.target.checked) {
                  templateRequest.current += 1;
                  setTemplateId('');
                  setRenderedTemplateBody('');
                  setTemplateLoading(false);
                }
              }}
              disabled={sending}
            />
            Use SMS template
          </label>
        )}
        {isGeneric && useTemplate ? (
          <>
            <FormRow label="SMS template">
              <select
                aria-label="SMS template"
                className="cp-input"
                required
                value={templateId}
                onChange={(e) => applySmsTemplate(e.target.value)}
                disabled={sending || templateLoading}
              >
                <option value="">Select a template</option>
                {templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
              </select>
            </FormRow>
            {templateLoading ? (
              <div style={{ color: 'var(--text-secondary)', fontSize: '0.82rem' }}>Loading personalized message…</div>
            ) : renderedTemplateBody ? (
              <div style={{ whiteSpace: 'pre-wrap', color: 'var(--text-secondary)', fontSize: '0.82rem' }}>{renderedTemplateBody}</div>
            ) : null}
          </>
        ) : (
          <FormRow label="Message"><textarea className="cp-textarea" required rows={4} maxLength={1000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Type your SMS…" /></FormRow>
        )}
        <div className="cp-btn-row">
          <button type="button" className="cp-action-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="cp-action-btn cp-action-primary" disabled={sending || templateLoading || (isGeneric && useTemplate ? !templateId || !renderedTemplateBody.trim() : !body.trim())}>{sending ? 'Sending…' : 'Send SMS'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function WhatsappModal({ contact, onClose, onDone }) {
  const notify = useNotify();
  const { tenant } = useContext(AuthContext) || {};
  const isGeneric = !tenant?.vertical || tenant.vertical === 'generic';
  const [body, setBody] = useState('');
  const [templates, setTemplates] = useState([]);
  const [useTemplate, setUseTemplate] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!isGeneric) return undefined;
    let cancelled = false;
    fetchApi('/api/whatsapp/templates', { silent: true })
      .then((result) => {
        if (cancelled) return;
        const rows = Array.isArray(result) ? result : result?.templates || [];
        setTemplates(rows.filter((template) => template?.status === 'APPROVED'));
      })
      .catch(() => {
        if (!cancelled) setTemplates([]);
      });
    return () => { cancelled = true; };
  }, [isGeneric]);

  const selectedTemplate = templates.find((template) => template.name === templateName);
  const submit = async (e) => {
    e.preventDefault();
    if (useTemplate && !templateName) {
      notify.error('Select an approved WhatsApp template.');
      return;
    }
    setSending(true);
    try {
      const result = await sendWhatsapp({
        to: contact.whatsappPhone || contact.phone,
        ...(useTemplate ? { templateName } : { body }),
        contactId: contact.id,
      });
      notify.success(result?.status === 'QUEUED' ? 'WhatsApp message queued for sending.' : 'WhatsApp message sent.');
      onDone();
      onClose();
    } catch {
      notify.error('Failed to send WhatsApp message.');
    } finally {
      setSending(false);
    }
  };
  return (
    <Modal title={`WhatsApp ${contact.name || ''}`} onClose={onClose}>
      <form onSubmit={submit} className="cp-form">
        <FormRow label="To"><input className="cp-input" value={contact.whatsappPhone || contact.phone || ''} disabled /></FormRow>
        {isGeneric && templates.length > 0 && (
          <label className="cp-task-check">
            <input
              type="checkbox"
              checked={useTemplate}
              onChange={(e) => {
                setUseTemplate(e.target.checked);
                if (!e.target.checked) setTemplateName('');
              }}
              disabled={sending}
            />
            Use approved template
          </label>
        )}
        {useTemplate ? (
          <>
            <FormRow label="Approved template">
              <select
                aria-label="Approved template"
                className="cp-input"
                required
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                disabled={sending}
              >
                <option value="">Select a template</option>
                {templates.map((template) => <option key={template.id} value={template.name}>{template.name}</option>)}
              </select>
            </FormRow>
            {selectedTemplate?.body && (
              <div style={{ whiteSpace: 'pre-wrap', color: 'var(--text-secondary)', fontSize: '0.82rem' }}>
                {selectedTemplate.body}
              </div>
            )}
          </>
        ) : (
          <FormRow label="Message"><textarea className="cp-textarea" required rows={4} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Type your message…" /></FormRow>
        )}
        <div className="cp-btn-row">
          <button type="button" className="cp-action-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="cp-action-btn cp-action-primary" disabled={sending || (useTemplate ? !templateName : !body.trim())}>{sending ? 'Sending…' : 'Send'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function CallModal({ contact, onClose, onDone }) {
  const notify = useNotify();
  const [notes, setNotes] = useState('');
  const [logging, setLogging] = useState(false);
  const logCall = async (e) => {
    e.preventDefault();
    setLogging(true);
    try {
      await postActivity(contact.id, { type: 'Call', description: notes.trim() ? `Call: ${notes.trim()}` : 'Call logged' });
      notify.success('Call logged.');
      onDone();
      onClose();
    } catch {
      notify.error('Failed to log call.');
    } finally {
      setLogging(false);
    }
  };
  return (
    <Modal title={`Call ${contact.name || ''}`} onClose={onClose}>
      <div className="cp-form">
        <div className="cp-call-number">{contact.phone || 'No phone number'}</div>
        {contact.phone && <a className="cp-action-btn cp-action-primary" href={`tel:${String(contact.phone).replace(/\s/g, '')}`}>Call now</a>}
        <form onSubmit={logCall} className="cp-form">
          <FormRow label="Call notes"><textarea className="cp-textarea" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Outcome of the call…" /></FormRow>
          <div className="cp-btn-row">
            <button type="button" className="cp-action-btn" onClick={onClose}>Close</button>
            <button type="submit" className="cp-action-btn cp-action-primary" disabled={logging}>{logging ? 'Saving…' : 'Log call'}</button>
          </div>
        </form>
      </div>
    </Modal>
  );
}

export function TaskModal({ contact, staff = [], onClose, onDone }) {
  const notify = useNotify();
  const { tenant, user } = useContext(AuthContext) || {};
  const isGeneric = !tenant?.vertical || tenant.vertical === 'generic';
  const currentRole = String(user?.role || '').toUpperCase();
  const canAssignGenericTask = !isGeneric || ['ADMIN', 'MANAGER'].includes(currentRole);
  const canCreateGenericTaskForSelf = isGeneric && currentRole === 'USER';
  const genericAssignableStaff = staff.filter((member) =>
    String(member.role || '').toUpperCase() !== 'ADMIN'
    && String(member.role || '').toUpperCase() !== 'CUSTOMER'
    && !member.deactivatedAt
    && !(currentRole === 'ADMIN' && String(member.id) === String(user?.userId || user?.id))
    && !(currentRole === 'USER' && String(member.role || '').toUpperCase() !== 'USER')
    && !(currentRole === 'USER' && String(member.id) === String(user?.userId || user?.id))
    && (!member.userType || member.userType === 'STAFF')
  );
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [completed, setCompleted] = useState(false);
  const [taskType, setTaskType] = useState('');
  const [priority, setPriority] = useState('Medium');
  const [assigneeId, setAssigneeId] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [time, setTime] = useState('');
  const [outcome, setOutcome] = useState('');
  const [saving, setSaving] = useState(false);
  const genericTimezone = tenant?.timezone || tenantTimezone() || 'UTC';
  const genericNowParts = isGeneric ? wallTimeParts(new Date(), genericTimezone) : null;
  const genericToday = genericNowParts
    ? `${genericNowParts.year}-${String(genericNowParts.month).padStart(2, '0')}-${String(genericNowParts.day).padStart(2, '0')}`
    : undefined;
  const genericNowTime = genericNowParts
    ? `${String(genericNowParts.hour).padStart(2, '0')}:${String(genericNowParts.minute).padStart(2, '0')}`
    : undefined;
  const reportGenericDueValidity = (event) => {
    if (isGeneric) event.currentTarget.reportValidity();
  };
  const submit = async (e) => {
    e.preventDefault();
    if (!title.trim() || !dueDate || (isGeneric && !taskType) || (isGeneric && !time) || (isGeneric && (canAssignGenericTask || canCreateGenericTaskForSelf) && !assigneeId) || saving) return;
    if (isGeneric) {
      const dueAt = inputInstant(`${dueDate}T${time}`, genericTimezone);
      if (Number.isNaN(dueAt.getTime())) {
        notify.error('Choose a valid due date and time.');
        return;
      }
      if (dueAt.getTime() < Date.now()) {
        notify.error('Due date and time cannot be in the past.');
        return;
      }
    }
    setSaving(true);
    try {
      const type = isGeneric
        ? (taskType || undefined)
        : (taskType === 'Follow up' ? 'Follow Up' : taskType === 'Call reminder' ? 'Call' : undefined);
      const outcomeValue = {
        Interested: 'interested',
        'Left message': 'pending',
        'No response': 'no_show',
        'Not interested': 'not_interested',
        'Not able to reach': 'no_show',
      }[outcome];
      await createTask({
        title: title.trim(),
        notes: description.trim() || undefined,
        dueDate: taskDueDate(`${dueDate}T${time || '00:00'}`, isGeneric ? genericTimezone : undefined),
        status: !isGeneric && completed ? 'Completed' : 'Pending',
        ...(isGeneric ? { priority } : {}),
        ...(isGeneric && canAssignGenericTask && assigneeId ? { targetUserId: assigneeId } : {}),
        type,
        outcome: isGeneric ? undefined : outcomeValue,
        contactId: contact?.id,
      });
      notify.success('Task created.');
      onDone?.();
      onClose();
    } catch (error) {
      notify.error(error?.message || 'Failed to create task.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="cp-task-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label="Add task">
      <aside className="cp-task-drawer" onClick={(e) => e.stopPropagation()}>
        <header className="cp-task-head"><h3>Add task</h3><button type="button" className="cp-icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button></header>
        <form onSubmit={submit}>
        <div className="cp-task-body">
          {!isGeneric && <label className="cp-task-check"><input type="checkbox" checked={completed} onChange={(e) => setCompleted(e.target.checked)} /> Mark as completed</label>}
          <div className="cp-task-columns">
            <div className="cp-task-main">
              <label className="cp-task-field"><span>Title <b>*</b></span><input className="cp-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Enter title of task" /></label>
              <label className="cp-task-field"><span>Description</span><textarea className="cp-textarea cp-task-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Start typing the details about the task..." /></label>
              <label className="cp-task-field"><span>Task type {isGeneric && <b>*</b>}</span><select className="cp-input" value={taskType} onChange={(e) => setTaskType(e.target.value)}><option value="">Select a type</option>{isGeneric ? <><option value="Task">Task</option><option value="Call">Call</option><option value="Follow Up">Follow Up</option><option value="Meeting">Meeting</option><option value="Site Visit">Site Visit</option></> : <><option>Follow up</option><option>Call reminder</option></>}</select></label>
              {isGeneric && <label className="cp-task-field"><span>Priority <b>*</b></span><select className="cp-input" value={priority} onChange={(e) => setPriority(e.target.value)}><option>Low</option><option>Medium</option><option>High</option><option>Critical</option></select></label>}
              <div className="cp-task-date-row">
                <label className="cp-task-field"><span>Due date <b>*</b></span><input className="cp-input" type="date" min={isGeneric ? genericToday : undefined} value={dueDate} onChange={(e) => setDueDate(e.target.value)} onBlur={reportGenericDueValidity} /></label>
                <label className="cp-task-field"><span>{isGeneric ? <>Due time <b>*</b></> : 'Time'}</span><input className="cp-input" type="time" min={isGeneric && dueDate === genericToday ? genericNowTime : undefined} value={time} onChange={(e) => setTime(e.target.value)} onBlur={reportGenericDueValidity} /></label>
              </div>
              {!isGeneric && <label className="cp-task-field"><span>Outcome</span><select className="cp-input" value={outcome} onChange={(e) => setOutcome(e.target.value)}><option value="">Select an outcome</option><option>Interested</option><option>Left message</option><option>No response</option><option>Not interested</option><option>Not able to reach</option></select></label>}
            </div>
            <div className="cp-task-side">
              {isGeneric && (canAssignGenericTask || canCreateGenericTaskForSelf) ? <label className="cp-task-field"><span>Assignee <b>*</b></span><select className="cp-input" required value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}><option value="">Select assignee</option>{genericAssignableStaff.map((member) => <option key={member.id} value={member.id}>{member.name || member.email}</option>)}</select></label> : !isGeneric ? <>
                <label className="cp-task-field"><span>Owner</span><select className="cp-input" defaultValue=""><option value="">Select owner</option>{contact?.assignedTo?.name && <option value={contact.assignedTo.name}>{contact.assignedTo.name}</option>}</select></label>
                <label className="cp-task-field"><span>Related to (1)</span><select className="cp-input" defaultValue="contact"><option value="contact">Click to select records</option></select><span className="cp-task-chip">{contact?.name} <X size={12} /></span></label>
                <label className="cp-task-field"><span>Collaborators (0)</span><select className="cp-input" defaultValue=""><option value="">Select collaborators</option></select></label>
              </> : null}
            </div>
          </div>
        </div>
        <div className={`cp-task-actions${isGeneric ? ' cp-task-actions--generic' : ''}`}>
          <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={saving || !title.trim() || !dueDate || (isGeneric && !taskType) || (isGeneric && !time) || (isGeneric && (canAssignGenericTask || canCreateGenericTaskForSelf) && !assigneeId)}>{saving ? 'Saving…' : 'Add Task'}</button>
        </div>
        </form>
      </aside>
    </div>
  );
}

export function LegacyTaskModal({ contact, onClose, onDone }) {
  const notify = useNotify();
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState(todayPlus(1));
  const [priority, setPriority] = useState('Medium');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await createTask({ title: title.trim(), dueDate: taskDueDate(dueDate), priority, notes: notes.trim() || undefined, contactId: contact.id });
      notify.success('Task created.');
      onDone();
      onClose();
    } catch {
      notify.error('Failed to create task.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title={`New task for ${contact.name || ''}`} onClose={onClose}>
      <form onSubmit={submit} className="cp-form">
        <FormRow label="Title"><input className="cp-input" required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Task title" /></FormRow>
        <FormRow label="Due date"><input className="cp-input" type="datetime-local" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></FormRow>
        <FormRow label="Priority">
          <select className="cp-input" value={priority} onChange={(e) => setPriority(e.target.value)}>
            {['Low', 'Medium', 'High', 'Urgent'].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </FormRow>
        <FormRow label="Notes"><textarea className="cp-textarea" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Details…" /></FormRow>
        <div className="cp-btn-row">
          <button type="button" className="cp-action-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="cp-action-btn cp-action-primary" disabled={saving}>{saving ? 'Saving…' : 'Create task'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function MeetingModal({ contact, onClose, onDone }) {
  const notify = useNotify();
  const [title, setTitle] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [fromTime, setFromTime] = useState('');
  const [toDate, setToDate] = useState('');
  const [toTime, setToTime] = useState('');
  const [allDay, setAllDay] = useState(false);
  const [timezone, setTimezone] = useState('(GMT +05:30) Chennai');
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [outcome, setOutcome] = useState('');
  const [meetingNotes, setMeetingNotes] = useState('');
  const [showOutcome, setShowOutcome] = useState(false);
  const [showMeetingNotes, setShowMeetingNotes] = useState(false);
  const [saving, setSaving] = useState(false);
  const keyOf = (type, id) => `${type}:${id}`;
  const [relatedList, setRelatedList] = useState(() => (contact?.name ? [{ key: keyOf('contact', contact.id ?? contact.name), label: contact.name, type: 'contact' }] : []));
  const [attendeeList, setAttendeeList] = useState(() => (contact?.name ? [{ key: keyOf('contact', contact.id ?? contact.name), label: contact.name }] : []));
  const [allContacts, setAllContacts] = useState([]);
  const [allDeals, setAllDeals] = useState([]);
  const [relatedQuery, setRelatedQuery] = useState('');
  const [attendeeQuery, setAttendeeQuery] = useState('');
  const normList = (v) => (Array.isArray(v) ? v : Array.isArray(v?.data) ? v.data : []);
  const mergeById = (prev, next) => {
    const seen = new Set(prev.map((r) => String(r.id ?? r.name ?? r.title)));
    const out = [...prev];
    for (const r of next) {
      const k = String(r.id ?? r.name ?? r.title);
      if (!seen.has(k)) { seen.add(k); out.push(r); }
    }
    return out;
  };
  const loadAll = async (signal) => {
    try {
      const [c, d] = await Promise.all([
        fetchApi('/api/contacts?limit=500', { silent: true }).catch(() => []),
        fetchApi('/api/deals?limit=500', { silent: true }).catch(() => []),
      ]);
      if (signal?.aborted) return;
      const freshContacts = normList(c);
      const freshDeals = normList(d);
      if (freshContacts.length) setAllContacts((prev) => mergeById(freshContacts, prev.filter((p) => !freshContacts.some((n) => String(n.id) === String(p.id)))));
      if (freshDeals.length) setAllDeals(freshDeals);
    } catch {
      /* keep preselected current contact */
    }
  };
  useEffect(() => {
    const ctrl = new AbortController();
    loadAll(ctrl.signal);
    return () => ctrl.abort();
  }, []);
  useEffect(() => {
    const q = relatedQuery.trim();
    const q2 = attendeeQuery.trim();
    const term = q || q2;
    if (!term) return;
    const t = setTimeout(async () => {
      try {
        const c = await fetchApi(`/api/contacts?limit=50&q=${encodeURIComponent(term)}`, { silent: true }).catch(() => []);
        setAllContacts((prev) => mergeById(prev, normList(c)));
      } catch { /* ignore */ }
    }, 300);
    return () => clearTimeout(t);
  }, [relatedQuery, attendeeQuery]);
  const [relatedOpen, setRelatedOpen] = useState(false);
  const [attendeeOpen, setAttendeeOpen] = useState(false);
  const qLower = (s) => String(s || '').toLowerCase();
  const filterContactsBy = (list, term) => {
    const q = qLower(term.trim());
    if (!q) return list;
    return list.filter((c) => qLower(c.name).includes(q) || qLower(c.email).includes(q) || qLower(c.company).includes(q));
  };
  const relatedContacts = useMemo(() => filterContactsBy(allContacts, relatedQuery), [allContacts, relatedQuery]);
  const attendeeContacts = useMemo(() => filterContactsBy(allContacts, attendeeQuery), [allContacts, attendeeQuery]);
  const filteredDeals = useMemo(() => {
    const q = qLower(relatedQuery.trim());
    if (!q) return allDeals;
    return allDeals.filter((d) => qLower(d.title).includes(q));
  }, [allDeals, relatedQuery]);
  const accountOptions = useMemo(() => {
    const set = new Set();
    for (const c of allContacts) {
      const name = String(c.company || '').trim();
      if (name) set.add(name);
    }
    const q = relatedQuery.trim().toLowerCase();
    return [...set]
      .filter((n) => !q || n.toLowerCase().includes(q))
      .sort((a, b) => a.localeCompare(b)).slice(0, 100);
  }, [allContacts, relatedQuery]);
  const addRelated = (value) => {
    if (!value) return;
    const [type, ...rest] = String(value).split(':');
    const raw = rest.join(':');
    let label = raw;
    if (type === 'contact') {
      const found = allContacts.find((c) => String(c.id) === raw);
      label = found?.name || (contact?.name && String(contact.id ?? contact.name) === raw ? contact.name : raw);
    } else if (type === 'deal') {
      const found = allDeals.find((d) => String(d.id) === raw);
      label = found?.title || raw;
    }
    const key = `${type}:${raw}`;
    setRelatedList((prev) => (prev.some((r) => r.key === key) ? prev : [...prev, { key, label, type }]));
  };
  const addAttendee = (value) => {
    if (!value) return;
    const found = allContacts.find((c) => String(c.id) === String(value));
    const label = found?.name || (contact?.name && String(contact.id ?? contact.name) === String(value) ? contact.name : String(value));
    const key = `contact:${value}`;
    setAttendeeList((prev) => (prev.some((r) => r.key === key) ? prev : [...prev, { key, label }]));
  };
  const submit = async (e) => {
    e.preventDefault();
    if (!title.trim() || !fromDate || saving) return;
    setSaving(true);
    try {
      const details = [
        `Meeting: ${title.trim()}`,
        `Scheduled: ${fromDate}${fromTime ? ` ${fromTime}` : ''}`,
        attendeeList.length ? `Attendees: ${attendeeList.map((item) => item.label).join(', ')}` : '',
        description.trim(),
        outcome.trim() ? `Outcome: ${outcome.trim()}` : '',
        meetingNotes.trim() ? `Meeting notes: ${meetingNotes.trim()}` : '',
        location.trim() ? `Location: ${location.trim()}` : '',
      ].filter(Boolean).join('\n');
      const start = inputInstant(`${fromDate}T${allDay ? '00:00' : (fromTime || '00:00')}`);
      const end = inputInstant(`${toDate || fromDate}T${allDay ? '00:00' : (toTime || fromTime || '00:00')}`);
      if (tenantTimezone() && (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()))) {
        throw new Error('Choose a valid meeting time in the workspace timezone.');
      }
      const activity = await postActivity(contact.id, { type: 'Meeting', description: details || `Meeting: ${title.trim()}` });
      if (contact.email && !Number.isNaN(start.getTime())) {
        await syncMeetingToCalendar({ title: title.trim(), description: details, startTime: start.toISOString(), endTime: (Number.isNaN(end.getTime()) ? new Date(start.getTime() + 30 * 60000) : end).toISOString(), attendees: [contact.email], contactId: activity?.contactId || contact.id });
      }
      notify.success('Meeting saved.');
      onDone?.();
      onClose();
    } catch (error) {
      notify.error(error?.message || 'Failed to save meeting.');
    } finally {
      setSaving(false);
    }
  };
  return <div className="cp-meeting-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label="Add meeting">
    <aside className="cp-meeting-drawer" onClick={(e) => e.stopPropagation()}>
      <header className="cp-task-head"><h3>Add meeting</h3><button type="button" className="cp-icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button></header>
      <form onSubmit={submit}>
      <div className="cp-meeting-body"><div className="cp-meeting-columns"><div className="cp-task-main">
        <label className="cp-task-field"><span>Title <b>*</b></span><input className="cp-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Enter title of meeting" /></label>
        <div className="cp-task-date-row"><MeetingDateField label="From *" date={fromDate} setDate={setFromDate} time={fromTime} setTime={setFromTime} allDay={allDay} /><MeetingDateField label="To *" date={toDate} setDate={setToDate} time={toTime} setTime={setToTime} allDay={allDay} /></div>
        <label className="cp-task-check"><input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> All day</label>
        <label className="cp-task-field"><span>Time zone</span><select className="cp-input" value={timezone} onChange={(e) => setTimezone(e.target.value)}><option>(GMT +05:30) Chennai</option><option>(GMT +00:00) London</option><option>(GMT -05:00) New York</option></select></label>
        <label className="cp-task-field"><span>Location</span><input className="cp-input" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Enter location of meeting" /></label>
        <label className="cp-task-field"><span>Description</span><textarea className="cp-textarea cp-task-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Start typing the details about the meeting..." /></label>
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
          {!showOutcome && <button type="button" className="cp-link-btn" onClick={() => setShowOutcome(true)}><Plus size={13} /> Add outcome</button>}
          {!showMeetingNotes && <button type="button" className="cp-link-btn" onClick={() => setShowMeetingNotes(true)}><Plus size={13} /> Add meeting notes</button>}
        </div>
        {showOutcome && <label className="cp-task-field"><span>Outcome</span><input className="cp-input" value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="Enter meeting outcome" /></label>}
        {showMeetingNotes && <label className="cp-task-field"><span>Meeting notes</span><textarea className="cp-textarea" rows={4} value={meetingNotes} onChange={(e) => setMeetingNotes(e.target.value)} placeholder="Add meeting notes" /></label>}
      </div><div className="cp-task-side">
        <div className="cp-task-field"><span>Related to ({relatedList.length}) <span title="Records can be contacts, accounts or deals" style={{ display: 'inline-flex', verticalAlign: 'middle', cursor: 'help' }}><Info size={13} /></span></span><div style={{ position: 'relative' }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setRelatedOpen(false); }}><button type="button" className="cp-input" style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--text-secondary)', cursor: 'pointer' }} onClick={() => { setRelatedOpen((v) => !v); loadAll(); }} aria-haspopup="listbox" aria-expanded={relatedOpen}><span>Click to select records</span><span aria-hidden="true">▾</span></button>{relatedOpen && <div role="listbox" style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 30, background: 'var(--surface, #fff)', border: '1px solid var(--border-color)', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', overflow: 'hidden' }}><div style={{ padding: 6, borderBottom: '1px solid var(--border-color)' }}><input autoFocus className="cp-input" value={relatedQuery} onChange={(e) => setRelatedQuery(e.target.value)} placeholder="Search contacts, accounts or deals..." aria-label="Search related records" style={{ width: '100%' }} /></div><div style={{ maxHeight: 220, overflowY: 'auto', padding: 4 }}>{relatedContacts.slice(0, 100).map((c) => <button key={`c-${c.id}`} type="button" role="option" aria-selected="false" onClick={() => addRelated(`contact:${c.id}`)} style={{ display: 'flex', width: '100%', gap: 6, alignItems: 'center', padding: '6px 8px', border: 0, background: 'none', cursor: 'pointer', textAlign: 'left' }}><span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Contact ·</span> {c.name || `Contact #${c.id}`}</button>)}{accountOptions.map((name) => <button key={`a-${name}`} type="button" role="option" aria-selected="false" onClick={() => addRelated(`account:${name}`)} style={{ display: 'flex', width: '100%', gap: 6, alignItems: 'center', padding: '6px 8px', border: 0, background: 'none', cursor: 'pointer', textAlign: 'left' }}><span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Account ·</span> {name}</button>)}{filteredDeals.slice(0, 100).map((d) => <button key={`d-${d.id}`} type="button" role="option" aria-selected="false" onClick={() => addRelated(`deal:${d.id}`)} style={{ display: 'flex', width: '100%', gap: 6, alignItems: 'center', padding: '6px 8px', border: 0, background: 'none', cursor: 'pointer', textAlign: 'left' }}><span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Deal ·</span> {d.title || `Deal #${d.id}`}</button>)}{relatedContacts.length === 0 && accountOptions.length === 0 && filteredDeals.length === 0 && <div style={{ padding: '8px 10px', fontSize: 12, color: 'var(--text-secondary)' }}>No matches</div>}</div></div>}</div>{relatedList.map((r) => <span key={r.key} className="cp-task-chip"><span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 18, height: 18, borderRadius: '50%', background: '#f3d1e0', color: '#7a2e4a', fontSize: 11, fontWeight: 700 }}>{String(r.label || '?').charAt(0).toUpperCase()}</span>{r.label} <button type="button" aria-label="Remove related record" onClick={() => setRelatedList((prev) => prev.filter((x) => x.key !== r.key))}><X size={12} /></button></span>)}</div>
        <div className="cp-task-field"><span>Attendees ({attendeeList.length})</span><div style={{ position: 'relative' }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setAttendeeOpen(false); }}><button type="button" className="cp-input" style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--text-secondary)', cursor: 'pointer' }} onClick={() => { setAttendeeOpen((v) => !v); loadAll(); }} aria-haspopup="listbox" aria-expanded={attendeeOpen}><span>Click to select attendees</span><span aria-hidden="true">▾</span></button>{attendeeOpen && <div role="listbox" style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 30, background: 'var(--surface, #fff)', border: '1px solid var(--border-color)', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', overflow: 'hidden' }}><div style={{ padding: 6, borderBottom: '1px solid var(--border-color)' }}><input autoFocus className="cp-input" value={attendeeQuery} onChange={(e) => setAttendeeQuery(e.target.value)} placeholder="Search attendees..." aria-label="Search attendees" style={{ width: '100%' }} /></div><div style={{ maxHeight: 220, overflowY: 'auto', padding: 4 }}>{attendeeContacts.slice(0, 100).map((c) => <button key={c.id} type="button" role="option" aria-selected="false" onClick={() => addAttendee(c.id)} style={{ display: 'flex', width: '100%', gap: 6, alignItems: 'center', padding: '6px 8px', border: 0, background: 'none', cursor: 'pointer', textAlign: 'left' }}>{c.name || c.email || `Contact #${c.id}`}</button>)}{attendeeContacts.length === 0 && <div style={{ padding: '8px 10px', fontSize: 12, color: 'var(--text-secondary)' }}>No matches</div>}</div></div>}</div><small className="cp-meeting-info"><Info size={13} /> Attendees will get an email invitation</small>{attendeeList.map((a) => <span key={a.key} className="cp-task-chip"><span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 18, height: 18, borderRadius: '50%', background: '#e5e7eb', color: '#374151', fontSize: 11, fontWeight: 700 }}>{String(a.label || '?').charAt(0).toUpperCase()}</span>{a.label} <button type="button" aria-label="Remove attendee" onClick={() => setAttendeeList((prev) => prev.filter((x) => x.key !== a.key))}><X size={12} /></button></span>)}</div>
      </div></div></div>
      <footer className="cp-meeting-footer"><div /><div><button type="button" className="cp-action-btn" onClick={onClose} disabled={saving}>Cancel</button><button type="submit" className="cp-action-btn cp-action-primary" disabled={saving || !title.trim() || !fromDate}>{saving ? 'Saving…' : 'Save'}</button></div></footer>
      </form>
    </aside></div>;
}

function MeetingDateField({ label, date, setDate, time, setTime, allDay }) {
  return <div className="cp-task-field"><span>{label}</span><span className="cp-task-date-stack"><input className="cp-input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />{!allDay && <input className="cp-input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />}</span></div>;
}

export function LegacyMeetingModal({ contact, onClose, onDone }) {
  const notify = useNotify();
  const [date, setDate] = useState(() => workspaceDayKey(new Date()));
  const [time, setTime] = useState('10:00');
  const [agenda, setAgenda] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    const start = inputInstant(`${date}T${time}`);
    if (Number.isNaN(start.getTime())) {
      notify.error('Choose a valid date and time.');
      return;
    }
    if (start < new Date()) {
      notify.error('Meeting start time must be now or in the future.');
      return;
    }
    setSaving(true);
    try {
      const description = `Meeting on ${date} at ${time}${agenda.trim() ? ` — ${agenda.trim()}` : ''}`;
      const activity = await postActivity(contact.id, { type: 'Meeting', description });
      const end = new Date(start.getTime() + 30 * 60000);
      if (contact.email) {
        await syncMeetingToCalendar({
          title: `Meeting with ${contact.name}`,
          description,
          startTime: start.toISOString(),
          endTime: end.toISOString(),
          attendees: [contact.email],
          contactId: activity?.contactId || contact.id,
        });
      }
      notify.success('Meeting scheduled.');
      onDone();
      onClose();
    } catch {
      notify.error('Failed to schedule meeting.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title={`Schedule meeting with ${contact.name || ''}`} onClose={onClose}>
      <form onSubmit={submit} className="cp-form">
        <FormRow label="Date"><input className="cp-input" type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></FormRow>
        <FormRow label="Time"><input className="cp-input" type="time" required value={time} onChange={(e) => setTime(e.target.value)} /></FormRow>
        <FormRow label="Agenda"><textarea className="cp-textarea" rows={3} value={agenda} onChange={(e) => setAgenda(e.target.value)} placeholder="What is this meeting about?" /></FormRow>
        <div className="cp-btn-row">
          <button type="button" className="cp-action-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="cp-action-btn cp-action-primary" disabled={saving}>{saving ? 'Saving…' : 'Schedule'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function ActivityModal({ contact, presetType, onClose, onDone }) {
  const notify = useNotify();
  const [type, setType] = useState(presetType || 'Note');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await postActivity(contact.id, { type, description: description.trim() });
      notify.success('Activity logged.');
      onDone();
      onClose();
    } catch {
      notify.error('Failed to log activity.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title="Log activity" onClose={onClose}>
      <form onSubmit={submit} className="cp-form">
        <FormRow label="Type">
          <select className="cp-input" value={type} onChange={(e) => setType(e.target.value)}>
            {ACTIVITY_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </FormRow>
        <FormRow label="Details"><textarea className="cp-textarea" required rows={4} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Describe the activity…" /></FormRow>
        <div className="cp-btn-row">
          <button type="button" className="cp-action-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="cp-action-btn cp-action-primary" disabled={saving}>{saving ? 'Saving…' : 'Log activity'}</button>
        </div>
      </form>
    </Modal>
  );
}

const DEAL_TYPES = ['New Business'];
const GENERIC_DEAL_TYPES_SETTING_KEY = 'generic.dealTypes';
const DEFAULT_DEAL_TYPE_STAGES = [
  { id: 'new-deal', name: 'New Deal', color: '#3b82f6', condition: 'positive' },
  { id: 'contracted', name: 'Contracted', color: '#0891b2', condition: 'positive' },
  { id: 'negotiation', name: 'Negotiation', color: '#7c3aed', condition: 'positive' },
  { id: 'won', name: 'Won', color: '#10b981', condition: 'positive' },
  { id: 'lost', name: 'Lost', color: '#ef4444', condition: 'negative' },
];
const DEFAULT_GENERIC_DEAL_TYPES = DEAL_TYPES.map((name, index) => ({
  id: String(name).toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, ''), name, description: '', isDefault: index === 0,
  stages: DEFAULT_DEAL_TYPE_STAGES.map((stage) => ({ ...stage })),
}));
const CURRENCY_OPTIONS = ['USD', 'INR', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD'];

const slugifyStage = (name) => String(name || '')
  .toLowerCase()
  .trim()
  .replace(/\s+/g, '-')
  .replace(/[^a-z0-9-]/g, '');

const stageCondition = (stage) => {
  if (stage?.condition === 'negative' || stage?.negative === true) return 'negative';
  return /(^|\s)(lost|closed[- ]lost)(\s|$)/i.test(String(stage?.name || '')) ? 'negative' : 'positive';
};

const hasValidTerminalDealStages = (stages) => {
  const names = (Array.isArray(stages) ? stages : []).map((stage) => slugifyStage(stage?.name));
  const last = names[names.length - 1];
  return names.includes('won') && names.includes('lost') && (last === 'won' || last === 'lost');
};

const CRM_STAGE_STATUSES = ['Lead', 'Prospect', 'Customer', 'Junk', 'Churned'];
const normalizeDealStageConditions = (stage) => {
  const source = Array.isArray(stage?.conditions) && stage.conditions.length
    ? stage.conditions
    : [{ type: stageCondition(stage), status: stage?.crmStatus || (stageCondition(stage) === 'negative' ? 'Junk' : 'Lead') }];
  return source
    .map((condition, index) => ({
      type: index === 1 ? 'negative' : 'positive',
      label: String(condition?.label || '').trim(),
      reason: String(condition?.reason || '').trim(),
      status: CRM_STAGE_STATUSES.includes(condition?.status) ? condition.status : (index === 1 ? 'Junk' : 'Lead'),
    }))
    .filter((condition, index, all) => all.findIndex((item) => item.type === condition.type) === index)
    .slice(0, 2);
};

const asList = (d) => {
  if (Array.isArray(d)) return d;
  if (Array.isArray(d?.data)) return d.data;
  if (Array.isArray(d?.staff)) return d.staff;
  if (Array.isArray(d?.users)) return d.users;
  return [];
};

const normalizeDealTypes = (raw) => {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (raw == null) return DEFAULT_GENERIC_DEAL_TYPES;
    if (!Array.isArray(parsed) || !parsed.length) return [];
    const normalized = parsed.map((type) => ({
      id: String(type?.id || '').trim(),
      name: String(type?.name || '').trim(),
      description: String(type?.description || ''),
      isDefault: Boolean(type?.isDefault),
      stages: (Array.isArray(type?.stages) ? type.stages : []).map((stage) => {
        const name = String(typeof stage === 'string' ? stage : (stage?.name || stage?.title || stage?.label || '')).trim();
        return {
          id: String((typeof stage === 'object' && stage?.id) || slugifyStage(name)).trim(), name, color: stage?.color || '#3b82f6', condition: stageCondition(typeof stage === 'string' ? { name: stage } : stage),
        };
      }).filter((stage) => stage.id && stage.name),
    })).filter((type) => type.id && type.name && type.stages.length);
    return normalized;
  } catch (_error) {
    return DEFAULT_GENERIC_DEAL_TYPES;
  }
};

function GenericDealTypeManager({ types, onChange, onClose, startNew = false, editType = null }) {
  const notify = useNotify();
  const [editing, setEditing] = useState(editType);
  const [draft, setDraft] = useState(() => editType ? { ...editType, stages: editType.stages.map((stage) => ({ ...stage })) } : (startNew ? { id: '', name: '', description: '', isDefault: false, stages: [{ id: `stage-${Date.now()}`, name: '', color: '#3b82f6' }] } : null));
  const [saving, setSaving] = useState(false);
  const [existingStage, setExistingStage] = useState('');
  useEffect(() => {
    const dialog = document.querySelector('[role="dialog"][aria-label="Deal type configuration"]');
    if (!dialog) return undefined;
    const rows = Array.from(dialog.querySelectorAll('input[placeholder="__legacy-stage-drag__"]'))
      .map((input) => input.parentElement)
      .filter(Boolean);
    rows.forEach((row, sourceIndex) => {
      row.draggable = true;
      row.style.cursor = 'grab';
      const handle = document.createElement('span');
      handle.textContent = '⠿';
      handle.setAttribute('aria-hidden', 'true');
      handle.style.color = 'var(--text-secondary)';
      handle.style.fontSize = '11px';
      handle.style.fontWeight = '600';
      handle.style.whiteSpace = 'nowrap';
      handle.style.marginRight = 'auto';
      row.insertBefore(handle, row.firstChild);
      row.ondragstart = (event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(sourceIndex));
      };
      row.ondragover = (event) => event.preventDefault();
      row.ondrop = (event) => {
        event.preventDefault();
        const targetIndex = rows.indexOf(event.currentTarget);
        const fromIndex = Number(event.dataTransfer.getData('text/plain'));
        if (!Number.isInteger(fromIndex) || fromIndex === targetIndex || targetIndex < 0) return;
        setDraft((current) => {
          const nextStages = [...current.stages];
          const [moved] = nextStages.splice(fromIndex, 1);
          nextStages.splice(targetIndex, 0, moved);
          return { ...current, stages: nextStages };
        });
      };
    });
    return () => rows.forEach((row) => {
      row.draggable = false;
      row.querySelector('span[aria-hidden="true"]')?.remove();
      row.ondragstart = null;
      row.ondragover = null;
      row.ondrop = null;
    });
  }, [draft]);
  useEffect(() => {
    if (!draft) onClose();
  }, [draft, onClose]);
  const openEditor = (type = null) => setDraft(type ? { ...type, stages: type.stages.map((stage) => ({ ...stage })) } : { id: '', name: '', description: '', isDefault: false, stages: [{ id: `stage-${Date.now()}`, name: '', color: '#3b82f6' }] });
  const moveStage = (index, direction) => setDraft((current) => {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= current.stages.length) return current;
    const stages = [...current.stages];
    [stages[index], stages[nextIndex]] = [stages[nextIndex], stages[index]];
    return { ...current, stages };
  });
  const save = async () => {
    const name = draft.name.trim();
    let stages = draft.stages.map((stage) => {
      const conditions = normalizeDealStageConditions(stage);
      return { ...stage, name: stage.name.trim(), condition: stageCondition(stage), conditions };
    }).filter((stage) => stage.name);
    if (!name || !stages.length) { notify.error('Enter a deal type name and at least one stage.'); return; }
    const terminalDefaults = [
      { id: `stage-won-${Date.now()}`, name: 'Won', color: '#10b981', condition: 'positive', conditions: [{ type: 'positive', label: '', reason: '', status: 'Customer' }] },
      { id: `stage-lost-${Date.now() + 1}`, name: 'Lost', color: '#ef4444', condition: 'negative', conditions: [{ type: 'negative', label: '', reason: '', status: 'Churned' }] },
    ];
    const terminalNames = new Set(stages.map((stage) => slugifyStage(stage.name)));
    const missingTerminalStages = terminalDefaults.filter((stage) => !terminalNames.has(slugifyStage(stage.name)));
    const existingTerminalStages = stages.filter((stage) => ['won', 'lost'].includes(slugifyStage(stage.name)));
    const nonTerminalStages = stages.filter((stage) => !['won', 'lost'].includes(slugifyStage(stage.name)));
    const needsTerminalReorder = existingTerminalStages.length > 0 && stages[stages.length - 1] && !['won', 'lost'].includes(slugifyStage(stages[stages.length - 1].name));
    if (missingTerminalStages.length || needsTerminalReorder) {
      stages = [...nonTerminalStages, ...existingTerminalStages, ...missingTerminalStages];
      notify.info('Mandatory final Won/Lost condition stages were added to the end of this deal type.');
    }
    const stageNames = new Set();
    if (stages.some((stage) => {
      const key = stage.name.toLowerCase();
      if (stageNames.has(key)) return true;
      stageNames.add(key);
      return false;
    })) { notify.error('Stage names must be unique within a deal type.'); return; }
    const id = draft.id || slugifyStage(name) || `deal-type-${Date.now()}`;
    const firstType = types.length === 0;
    let next = editing
      ? types.map((type) => type.id === editing.id ? { ...draft, id, name, stages, isDefault: firstType || Boolean(draft.isDefault) } : type)
      : [...types, { ...draft, id, name, stages, isDefault: firstType || Boolean(draft.isDefault) }];
    if (next.some((type) => type.id === id && type.isDefault)) {
      next = next.map((type) => ({ ...type, isDefault: type.id === id }));
    } else if (!next.some((type) => type.isDefault)) {
      next = next.map((type, index) => ({ ...type, isDefault: index === 0 }));
    }
    setSaving(true);
    try {
      await fetchApi(`/api/tenant-settings/${encodeURIComponent(GENERIC_DEAL_TYPES_SETTING_KEY)}`, { method: 'PUT', body: JSON.stringify({ value: JSON.stringify(next), category: 'deals' }) });
      onChange(next);
      onClose();
    } catch (error) { notify.error(error.message || 'Failed to save deal type.'); }
    finally { setSaving(false); }
  };
  const remove = async (type) => {
    if (types.length <= 1) return;
    const next = types.filter((item) => item.id !== type.id);
    if (type.isDefault && next[0]) next[0].isDefault = true;
    try {
      await fetchApi(`/api/tenant-settings/${encodeURIComponent(GENERIC_DEAL_TYPES_SETTING_KEY)}`, { method: 'PUT', body: JSON.stringify({ value: JSON.stringify(next), category: 'deals' }) });
      onChange(next);
    } catch (error) { notify.error(error.message || 'Failed to delete deal type.'); }
  };
  const setDefault = async (type) => {
    const next = types.map((item) => ({ ...item, isDefault: item.id === type.id }));
    try {
      await fetchApi(`/api/tenant-settings/${encodeURIComponent(GENERIC_DEAL_TYPES_SETTING_KEY)}`, { method: 'PUT', body: JSON.stringify({ value: JSON.stringify(next), category: 'deals' }) });
      onChange(next);
    } catch (error) { notify.error(error.message || 'Failed to set default deal type.'); }
  };
  if (draft) return (
    <div className="cp-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label="Deal type configuration">
      <div className="cp-modal cp-stage-manager" onClick={(event) => event.stopPropagation()} style={{ maxWidth: 685, width: 'calc(100% - 32px)' }}>
        <header className="cp-stage-manager-head">
          <div className="cp-stage-manager-title"><span className="cp-stage-manager-title-icon" aria-hidden="true"><ListChecks size={18} /></span><div><strong>{editing ? 'Manage deal stages' : 'New deal type stages'}</strong><p>Add stages or change their sequence for this deal type.</p></div></div>
          <div className="cp-stage-manager-actions"><button type="button" className="cp-action-btn" onClick={() => setDraft({ ...draft, stages: DEFAULT_DEAL_TYPE_STAGES.map((stage) => ({ ...stage })) })}>Default stages</button><button type="button" className="cp-action-btn" onClick={() => setDraft({ ...draft, stages: [...draft.stages, { id: `stage-${Date.now()}-${draft.stages.length}`, name: '', color: '#3b82f6', condition: 'positive' }] })}><Plus size={13} /> Add stage</button><button type="button" className="cp-icon-btn" onClick={onClose} aria-label="Close deal type configuration"><X size={16} /></button></div>
        </header>
        <div className="cp-modal-body">
          <label className="cp-deal-field"><span>Deal type name <b>*</b></span><input className="cp-input" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
          <label className="cp-deal-field"><span><input type="checkbox" checked={Boolean(draft.isDefault)} onChange={(event) => setDraft({ ...draft, isDefault: event.target.checked })} /> Set as default deal type</span></label>
          <label className="cp-deal-field"><span>Add existing stage</span><select className="cp-input" value={existingStage} onChange={(event) => { const value = event.target.value; setExistingStage(''); if (!value) return; const source = types.flatMap((type) => type.stages || []).find((stage) => stage.id === value); if (!source) return; if (draft.stages.some((stage) => stage.name.trim().toLowerCase() === source.name.trim().toLowerCase())) { notify.error('A stage with this name already exists.'); return; } setDraft({ ...draft, stages: [...draft.stages, { ...source, id: `${source.id}-${Date.now()}` }] }); }}><option value="">Select Existing Stage</option>{types.flatMap((type) => type.stages || []).filter((stage, index, all) => all.findIndex((item) => item.name.trim().toLowerCase() === stage.name.trim().toLowerCase()) === index).map((stage) => <option key={stage.id} value={stage.id}>{stage.name}</option>)}</select></label>
          <div className="cp-stage-manager-list">
            {draft.stages.map((stage, index) => { const conditions = normalizeDealStageConditions(stage); return <div className="cp-stage-manager-row" key={stage.id}>
              <div className="cp-stage-manager-order"><span className="cp-stage-manager-number">{index + 1}</span><div className="cp-stage-manager-move"><button type="button" className="cp-icon-btn" aria-label={`Move ${stage.name || 'stage'} up`} disabled={index === 0} onClick={() => moveStage(index, -1)}><ChevronUp size={14} /></button><button type="button" className="cp-icon-btn" aria-label={`Move ${stage.name || 'stage'} down`} disabled={index === draft.stages.length - 1} onClick={() => moveStage(index, 1)}><ChevronDown size={14} /></button></div></div>
              <div className="cp-stage-manager-fields">{conditions.length === 1 ? <><label className="cp-stage-manager-field"><span>Stage name</span><input className="cp-input" value={stage.name} placeholder="Stage name" onChange={(event) => setDraft({ ...draft, stages: draft.stages.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item) })} /></label><label className="cp-stage-manager-field"><span>CRM status</span><select className="cp-input" aria-label={`${stage.name || 'Stage'} CRM status`} value={conditions[0].status} onChange={(event) => setDraft({ ...draft, stages: draft.stages.map((item, itemIndex) => itemIndex === index ? { ...item, conditions: [{ ...normalizeDealStageConditions(item)[0], status: event.target.value }] } : item) })}>{CRM_STAGE_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}</select></label><button type="button" className="cp-stage-manager-add-condition" onClick={() => setDraft({ ...draft, stages: draft.stages.map((item, itemIndex) => itemIndex === index ? { ...item, conditions: [...normalizeDealStageConditions(item), { type: 'negative', label: '', reason: '', status: 'Junk' }] } : item) })}><Plus size={13} /> Add condition</button></> : conditions.map((condition, conditionIndex) => <div className="cp-stage-manager-outcome" key={`${stage.id}-${conditionIndex}`}><label className="cp-stage-manager-field"><span>Condition {conditionIndex + 1}</span><input className="cp-input" aria-label={`${stage.name || 'Stage'} condition ${conditionIndex + 1}`} value={condition.label} placeholder="Condition name" onChange={(event) => setDraft({ ...draft, stages: draft.stages.map((item, itemIndex) => itemIndex === index ? { ...item, conditions: normalizeDealStageConditions(item).map((value, valueIndex) => valueIndex === conditionIndex ? { ...value, label: event.target.value } : value) } : item) })} /></label><label className="cp-stage-manager-field"><span>CRM status</span><select className="cp-input" aria-label={`${stage.name || 'Stage'} condition ${conditionIndex + 1} CRM status`} value={condition.status} onChange={(event) => setDraft({ ...draft, stages: draft.stages.map((item, itemIndex) => itemIndex === index ? { ...item, conditions: normalizeDealStageConditions(item).map((value, valueIndex) => valueIndex === conditionIndex ? { ...value, status: event.target.value } : value) } : item) })}>{CRM_STAGE_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}</select></label><button type="button" className="cp-icon-btn cp-stage-manager-remove-condition" aria-label={`Remove condition ${conditionIndex + 1}`} onClick={() => setDraft({ ...draft, stages: draft.stages.map((item, itemIndex) => itemIndex === index ? { ...item, conditions: normalizeDealStageConditions(item).filter((_, valueIndex) => valueIndex !== conditionIndex) } : item) })}><X size={14} /></button></div>)}</div>
              <button type="button" className="cp-icon-btn cp-stage-manager-delete" title="Delete stage" aria-label={`Delete ${stage.name || 'stage'}`} disabled={draft.stages.length === 1} onClick={() => setDraft({ ...draft, stages: draft.stages.filter((_, itemIndex) => itemIndex !== index) })}><Trash2 size={15} /></button>
            </div>; })}
          </div>
          <footer className="cp-btn-row"><button type="button" className="cp-action-btn" onClick={onClose}>Cancel</button><button type="button" className="cp-action-btn cp-action-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save deal type'}</button></footer>
        </div>
      </div>
    </div>
  );
  return <div className="cp-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label="Deal type configuration"><div className="cp-modal" onClick={(event) => event.stopPropagation()} style={{ maxWidth: 620, width: 'calc(100% - 32px)' }}><header className="cp-modal-head"><div><strong>Deal types</strong><p>Add and configure deal types and their stages.</p></div><button type="button" className="cp-icon-btn" onClick={onClose} aria-label="Close deal type configuration"><X size={16} /></button></header>{draft ? <div className="cp-modal-body"><label className="cp-deal-field"><span>Deal type name <b>*</b></span><input className="cp-input" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label><label className="cp-deal-field"><span>Description</span><textarea className="cp-textarea" value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label><label className="cp-deal-field"><span><input type="checkbox" checked={draft.isDefault} onChange={(event) => setDraft({ ...draft, isDefault: event.target.checked })} /> Set as default deal type</span></label><div className="cp-deal-field"><span>Stages <b>*</b></span>{draft.stages.map((stage, index) => <div key={stage.id} style={{ display: 'flex', gap: 8, marginBottom: 8 }}><input className="cp-input" value={stage.name} placeholder="Stage name" onChange={(event) => setDraft({ ...draft, stages: draft.stages.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item) })} /><button type="button" className="cp-action-btn" onClick={() => setDraft({ ...draft, stages: draft.stages.filter((_, itemIndex) => itemIndex !== index) })}>Remove</button></div>)}<button type="button" className="cp-action-btn" onClick={() => setDraft({ ...draft, stages: [...draft.stages, { id: `stage-${Date.now()}-${draft.stages.length}`, name: '', color: '#3b82f6' }] })}>+ Add stage</button></div><footer className="cp-btn-row"><button type="button" className="cp-action-btn" onClick={() => { setDraft(null); setEditing(null); }}>Cancel</button><button type="button" className="cp-action-btn cp-action-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save deal type'}</button></footer></div> : <div className="cp-modal-body"><button type="button" className="cp-action-btn cp-action-primary" onClick={() => { setEditing(null); openEditor(); }}>+ New deal type</button>{types.map((type) => <div key={type.id} style={{ border: '1px solid var(--border-color)', borderRadius: 8, padding: 12, marginTop: 10 }}><strong>{type.name}</strong>{type.isDefault && <span style={{ marginLeft: 8, color: '#10b981' }}>Default</span>}<p style={{ color: 'var(--text-secondary)', margin: '6px 0' }}>{type.description || 'No description'}</p><span>{type.stages.length} {type.stages.length === 1 ? 'stage' : 'stages'}</span><div className="cp-btn-row"><button type="button" className="cp-action-btn" onClick={() => { setEditing(type); openEditor(type); }}>Edit</button>{!type.isDefault && <button type="button" className="cp-action-btn" onClick={() => setDefault(type)}>Set Default</button>}{!type.isDefault && <button type="button" className="cp-action-btn" onClick={() => remove(type)}>Delete</button>}</div></div>)}</div>}</div></div>;
}

function CreatePipelineModal({ onClose, onCreated, isGeneric = false }) {
  const notify = useNotify();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [stages, setStages] = useState([]);
  const [availableStages, setAvailableStages] = useState([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchApi('/api/pipeline_stages?reusable=true', { silent: true })
      .then((data) => setAvailableStages(asList(data)))
      .catch(() => setAvailableStages([]));
  }, []);

  const addExistingStage = (event) => {
    const stageId = event.target.value;
    event.target.value = '';
    const selected = availableStages.find((stage) => String(stage.id) === String(stageId));
    if (!selected || stages.some((stage) => String(stage.id) === String(selected.id))) return;
    setStages((current) => [...current, { ...selected, isExisting: true }]);
  };

  const save = async () => {
    if (!name.trim()) { notify.error('Pipeline name is required.'); return; }
    if (isGeneric && stages.length === 0) { notify.error('Add at least one stage before creating a pipeline.'); return; }
    if (stages.some((stage) => !stage.name.trim())) { notify.error('Stage name is required.'); return; }
    setSaving(true);
    try {
      const created = await fetchApi('/api/pipelines', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          stages: stages.map((stage) => (stage.id ? { stageId: stage.id } : { name: stage.name.trim(), color: stage.color })),
        }),
      });
      onCreated(created);
    } catch (error) {
      notify.error(error.message || 'Failed to create pipeline.');
    } finally {
      setSaving(false);
    }
  };

  const labelStyle = { display: 'block', fontSize: '0.75rem', fontWeight: 500, marginBottom: '0.375rem', color: 'var(--text-secondary)' };
  const inputStyle = { width: '100%', padding: '0.55rem 0.7rem', border: '1px solid var(--border-color)', borderRadius: '6px', background: 'var(--surface-color)', color: 'var(--text-primary)', fontSize: '0.875rem', boxSizing: 'border-box' };
  const iconButtonStyle = { padding: '0.4rem 0.625rem', borderRadius: '6px', border: '1px solid var(--border-color)', background: 'transparent', color: 'var(--text-primary)', cursor: 'pointer', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' };
  const unselectedStages = availableStages.filter((stage) => !stages.some((selected) => String(selected.id) === String(stage.id)));

  return (
    <div onClick={onClose} role="dialog" aria-modal="true" aria-label="Create Pipeline" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100, backdropFilter: 'blur(4px)' }}>
      <div onClick={(event) => event.stopPropagation()} className="card" style={{ width: '90%', maxWidth: '480px', maxHeight: '90vh', padding: '1.75rem', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--modal-bg, #fff)', opacity: 1, backdropFilter: 'none', WebkitBackdropFilter: 'none' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem' }}><GitBranch size={20} style={{ color: 'var(--accent-color)' }} /><h3 style={{ fontSize: '1.15rem', fontWeight: '600', margin: 0 }}>Create Pipeline</h3></div>
          <button type="button" onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)' }}><X size={20} /></button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', minHeight: 0, overflowY: 'auto' }}>
          <div><label style={labelStyle}>Pipeline Name {isGeneric ? <span style={{ color: '#dc2626' }}>*</span> : '*'}</label><input autoFocus style={inputStyle} type="text" placeholder="e.g. Enterprise Sales" value={name} onChange={(event) => setName(event.target.value)} /></div>
          <div><label style={labelStyle}>Description</label><textarea style={{ ...inputStyle, minHeight: '80px', resize: 'vertical' }} placeholder="Describe what this pipeline is for" value={description} onChange={(event) => setDescription(event.target.value)} /></div>
          <div><div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}><label style={labelStyle}>Stages {isGeneric ? <span style={{ color: '#dc2626' }}>*</span> : '*'}</label><div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}><select aria-label="Select Existing Stage" defaultValue="" onChange={addExistingStage} style={{ ...iconButtonStyle, maxWidth: '180px' }}><option value="">Select Existing Stage</option>{unselectedStages.map((stage) => <option key={stage.id} value={stage.id}>{stage.name}</option>)}</select><button type="button" onClick={() => setStages((current) => [...current, { name: '', color: '#3b82f6' }])} style={iconButtonStyle}><Plus size={13} /> Add Stage</button></div></div><div style={{ maxHeight: 'min(35vh, 300px)', overflowY: 'auto', paddingRight: '0.25rem' }}>{stages.map((stage, index) => <div key={`new-pipeline-stage-${index}`} style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem', alignItems: 'center' }}><input style={{ ...inputStyle, flex: 1 }} placeholder="Stage name" value={stage.name || ''} disabled={Boolean(stage.id)} onChange={(event) => setStages((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item))} /><button type="button" onClick={() => setStages((current) => current.filter((_, itemIndex) => itemIndex !== index))} style={{ ...iconButtonStyle, color: '#ef4444' }} aria-label="Remove stage"><X size={13} /></button></div>)}{stages.length === 0 && <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Add at least one stage.</div>}</div></div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.625rem', marginTop: '1rem', flexShrink: 0 }}><button type="button" onClick={onClose} style={{ ...iconButtonStyle, padding: '0.5rem 1rem' }}>Cancel</button><button type="button" className="btn-primary" onClick={save} disabled={saving} style={{ padding: '0.5rem 1.25rem', fontSize: '0.875rem' }}>{saving ? 'Saving...' : 'Create Pipeline'}</button></div>
      </div>
    </div>
  );
}

export function DealModal({ contact, deal, onClose, onDone, defaultToWon = false }) {
  const notify = useNotify();
  const { tenant } = useContext(AuthContext);
  const isGeneric = !tenant?.vertical || tenant.vertical === 'generic';
  const editing = Boolean(deal?.id);
  const requiresPipeline = isGeneric && !editing;
  const minimumExpectedClose = workspaceDayKey(new Date());
  const initialContact = deal?.contact || contact;
  const [contactId, setContactId] = useState(deal?.contactId ?? initialContact?.id ?? null);
  const [contactName, setContactName] = useState(initialContact?.name || '');
  const [contactType, setContactType] = useState(deal?.contactType || (initialContact?.status === 'Customer' ? 'customer' : 'lead'));
  const [contactQuery, setContactQuery] = useState('');
  const [contactFocused, setContactFocused] = useState(false);
  const [account, setAccount] = useState(initialContact?.company || '');
  const [accountTouched, setAccountTouched] = useState(false);
  const [dealType, setDealType] = useState(deal?.dealType || '');
  const [dealKind, setDealKind] = useState(deal?.dealKind || 'one-time');
  const [billingPeriod, setBillingPeriod] = useState(deal?.billingPeriod || '');
  const [title, setTitle] = useState(deal?.title || (initialContact?.name ? `${initialContact.name} Deal` : (isGeneric ? '' : '')));
  const [titleTouched, setTitleTouched] = useState(Boolean(deal?.title));
  const [currency, setCurrency] = useState(deal?.currency || tenantCurrency());
  const [amount, setAmount] = useState(deal?.amount ?? '');
  const [paymentInfo, setPaymentInfo] = useState(deal?.paymentInfo || '');
  const [notes, setNotes] = useState(deal?.notes || '');
  const [productsOpen, setProductsOpen] = useState(false);
  const [products, setProducts] = useState([]);
  const [stage, setStage] = useState(deal?.stage || '');
  const [pipelineId, setPipelineId] = useState(deal?.pipelineId ? String(deal.pipelineId) : '');
  const [probability, setProbability] = useState(deal?.probability ?? 50);
  const [expectedClose, setExpectedClose] = useState(deal?.expectedClose ? String(deal.expectedClose).slice(0, 10) : '');
  const [ownerId, setOwnerId] = useState(initialContact?.assignedToId ? String(initialContact.assignedToId) : '');
  const [showAll, setShowAll] = useState(false);
  const [contacts, setContacts] = useState([]);
  const [stages, setStages] = useState([]);
  const [pipelines, setPipelines] = useState([]);
  const [dealTypes, setDealTypes] = useState([]);
  const [dealTypeManagerOpen, setDealTypeManagerOpen] = useState(false);
  const [dealTypeManagerEdit, setDealTypeManagerEdit] = useState(null);
  const [staff, setStaff] = useState([]);
  const [listsLoading, setListsLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [validatedFields, setValidatedFields] = useState({});
  const markValidated = (field) => setValidatedFields((current) => ({ ...current, [field]: true }));
  const fieldError = (field, message) => isGeneric && validatedFields[field] && message
    ? <small role="alert" style={{ color: '#dc2626', fontSize: '0.75rem' }}>{message}</small> : null;
  const [createPipelineOpen, setCreatePipelineOpen] = useState(false);
  const [pipelineStagesOpen, setPipelineStagesOpen] = useState(false);
  const shouldApplyWonDefault = useRef(defaultToWon && isGeneric && !editing && !deal?.pipelineId && !deal?.stage);

  const closePipelineStages = useCallback(() => {
    setPipelineStagesOpen(false);
    const stageUrl = pipelineId
      ? `/api/pipeline_stages?pipelineId=${encodeURIComponent(pipelineId)}`
      : (isGeneric ? null : '/api/pipeline_stages');
    if (!stageUrl) {
      setStages([]);
      return;
    }
    fetchApi(stageUrl, { silent: true })
      .then((data) => setStages(asList(data)))
      .catch(() => {});
  }, [isGeneric, pipelineId]);

  useEffect(() => {
    if (!pipelineStagesOpen) return undefined;
    const previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') closePipelineStages();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousBodyOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [closePipelineStages, pipelineStagesOpen]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [c, s, p, u] = await Promise.all([
          isGeneric
            ? fetchApi('/api/contacts?status=Lead&includeCrmStatuses=true&includeDealCount=true&limit=500', { silent: true })
              .then(asList)
              .catch(() => [])
            : fetchApi('/api/contacts?limit=200', { silent: true }).catch(() => []),
          isGeneric ? Promise.resolve([]) : fetchApi('/api/pipeline_stages', { silent: true }).catch(() => []),
          fetchApi('/api/pipelines?fields=summary', { silent: true }).catch(() => []),
          fetchApi('/api/staff?fields=summary', { silent: true }).catch(() => []),
        ]);
        if (!alive) return;
        setContacts(asList(c).filter((item, index, list) => list.findIndex((candidate) => String(candidate.id) === String(item.id)) === index));
        if (!isGeneric) setStages(asList(s));
        setPipelines(asList(p));
        setStaff(asList(u));
      } finally {
        if (alive) setListsLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [isGeneric]);

  useEffect(() => {
    if (!isGeneric || editing || pipelineId || !pipelines.length) return;
    const defaultPipeline = pipelines.find((item) => item.isDefault) || pipelines[0];
    if (defaultPipeline?.id != null) {
      setPipelineId(String(defaultPipeline.id));
    } else {
      shouldApplyWonDefault.current = false;
    }
  }, [editing, isGeneric, pipelineId, pipelines]);

  useEffect(() => {
    if (!isGeneric || !pipelineId) {
      if (isGeneric) setStages([]);
      return undefined;
    }
    let alive = true;
    setStages([]);
    fetchApi(`/api/pipeline_stages?pipelineId=${encodeURIComponent(pipelineId)}`, { silent: true }).then((data) => {
      if (!alive) return;
      const next = asList(data);
      setStages(next);
      if (shouldApplyWonDefault.current) {
        const wonStage = next.find((item) => ['won', 'closed-won'].includes(slugifyStage(item.name)));
        if (wonStage) setStage(slugifyStage(wonStage.name));
        shouldApplyWonDefault.current = false;
      }
    }).catch(() => { if (alive) setStages([]); });
    return () => { alive = false; };
  }, [isGeneric, pipelineId]);

  useEffect(() => {
    if (!isGeneric || !pipelineId || !stages.length || shouldApplyWonDefault.current) return;
    if (stage && !stages.some((item) => slugifyStage(item.name) === stage)) setStage('');
  }, [isGeneric, pipelineId, stage, stages]);

  const stageOptions = useMemo(() => {
    if (requiresPipeline && !pipelineId) return [];
    if (isGeneric && pipelineId) {
      const configured = stages
        .map((item) => ({ value: slugifyStage(item.name), label: item.name }))
        .filter((option) => option.value);
      if (configured.length) return configured;
      const requestedStage = slugifyStage(stage);
      return requestedStage ? [{ value: requestedStage, label: deal?.stage || stage }] : [];
    }
    if (isGeneric) return [];
    const fromApi = stages
      .map((s) => ({ value: slugifyStage(s.name), label: s.name }))
      .filter((o) => o.value);
    const base = fromApi.length > 0 ? fromApi : DEAL_STAGES.map((s) => ({ value: s, label: s }));
    if (deal?.stage && !base.some((o) => o.value === deal.stage)) {
      return [...base, { value: deal.stage, label: deal.stage }];
    }
    return base;
  }, [isGeneric, pipelineId, requiresPipeline, stages, deal?.stage]);

  useEffect(() => {
    if (stageOptions.length > 0 && (!stage || !stageOptions.some((option) => option.value === stage))) {
      setStage(stageOptions.some((o) => o.value === 'lead') ? 'lead' : stageOptions[0].value);
    }
  }, [stage, stageOptions]);

  const companyOptions = useMemo(() => {
    const set = new Set();
    for (const c of contacts) {
      const name = String(c.company || '').trim();
      if (name) set.add(name);
    }
    if (accountTouched && account.trim()) set.add(account.trim());
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [contacts, account, accountTouched]);

  const contactResults = useMemo(() => {
    const q = contactQuery.trim().toLowerCase();
    return contacts
      .filter((c) => !isGeneric || (contactType === 'customer'
        ? Number(c._count?.deals || 0) > 0
        : Number(c._count?.deals || 0) === 0))
      .filter((c) => String(c.id) !== String(contactId))
      .filter((c) => !q
        || String(c.name || '').toLowerCase().includes(q)
        || String(c.email || '').toLowerCase().includes(q)
        || String(c.company || '').toLowerCase().includes(q));
  }, [contacts, contactQuery, contactId, contactType, isGeneric]);

  const currencyOptions = useMemo(() => {
    const tenant = tenantCurrency();
    return [tenant, ...CURRENCY_OPTIONS.filter((c) => c !== tenant)];
  }, []);

  const pickContact = (c) => {
    setContactId(c.id);
    setContactName(c.name || '');
    setContactQuery('');
    setContactFocused(false);
    if (!accountTouched) setAccount(c.company || '');
    if (!titleTouched && c.name) setTitle(`${c.name} Deal`);
  };

  const changeContactType = (nextType) => {
    setContactType(nextType);
    clearContact();
  };

  const clearContact = () => {
    setContactId(null);
    setContactName('');
    setContactQuery('');
    setContactFocused(true);
  };

  const updateProducts = (next) => {
    setProducts(next);
    const total = next.reduce((sum, r) => {
      const q = Number(r.qty);
      const pr = Number(r.price);
      if (!Number.isFinite(q) || !Number.isFinite(pr)) return sum;
      return sum + q * pr;
    }, 0);
    if (next.length > 0) setAmount(total ? Number(total.toFixed(2)) : '');
  };

  const productsTotal = useMemo(() => products.reduce((sum, r) => {
    const q = Number(r.qty);
    const pr = Number(r.price);
    if (!Number.isFinite(q) || !Number.isFinite(pr)) return sum;
    return sum + q * pr;
  }, 0), [products]);

  const handlePipelineCreated = async (created) => {
    let pipeline = created?.pipeline || created;
    if (!pipeline?.id) {
      const latest = await fetchApi('/api/pipelines?fields=summary', { silent: true }).catch(() => []);
      pipeline = asList(latest).find((item) => item.name === created?.name);
    }
    if (!pipeline?.id) return;
    setPipelines((current) => [...current.filter((item) => String(item.id) !== String(pipeline.id)), pipeline]);
    setPipelineId(String(pipeline.id));
    setStage('');
    setCreatePipelineOpen(false);
  };

  const submit = async (e) => {
    e.preventDefault();
    const name = title.trim();
    if (isGeneric) setValidatedFields({ contact: true, title: true, amount: true, pipeline: true, stage: true, billingPeriod: true });
    if (isGeneric && !contactId) return;
    if (isGeneric && !contactType) {
      notify.error('Select a contact type.');
      return;
    }
    if (requiresPipeline && !pipelineId) {
      if (!isGeneric) notify.error('Select a pipeline.');
      return;
    }
    if (isGeneric && dealKind === 'recurring' && !billingPeriod) {
      return;
    }
    if (isGeneric && (!stage || stage === '__new_stage__')) {
      return;
    }
    if (expectedClose && expectedClose < minimumExpectedClose) {
      notify.error('Expected close date cannot be in the past.');
      return;
    }
    if (!name) {
      if (!isGeneric) notify.error('Enter a deal name.');
      return;
    }
    if ((isGeneric && (!/^\d+(?:\.\d+)?$/.test(amount) || Number(amount) > 1e12)) || amount === '' || !Number.isFinite(Number(amount)) || (isGeneric ? Number(amount) <= 0 : Number(amount) < 0)) {
      if (!isGeneric) notify.error('Enter a deal value of 0 or more.');
      return;
    }
    const activeStageConfigs = isGeneric ? stages : undefined;
    if (isGeneric && !editing && !pipelineId && !hasValidTerminalDealStages(activeStageConfigs)) {
      notify.error('This deal type must include Won and Lost terminal stages before creating a deal.');
      return;
    }
    const selectedStageConfig = activeStageConfigs?.find((item) => slugifyStage(item.name) === stage);
    const targetIsNegative = stage === 'lost' || selectedStageConfig?.condition === 'negative' || selectedStageConfig?.negative === true || selectedStageConfig?.conditions?.some((condition, index) => index === 1 || condition?.type === 'negative');
    const previousStageConfig = deal ? activeStageConfigs?.find((item) => slugifyStage(item.name) === deal.stage) : null;
    const previousWasNegative = deal?.stage === 'lost' || previousStageConfig?.condition === 'negative' || previousStageConfig?.negative === true || previousStageConfig?.conditions?.some((condition, index) => index === 1 || condition?.type === 'negative');
    const currentStageKey = slugifyStage(deal?.stage);
    const targetStageKey = slugifyStage(stage);
    if (isGeneric && editing && ((currentStageKey === 'won' && targetStageKey === 'lost') || (currentStageKey === 'lost' && targetStageKey === 'won'))) {
      notify.error('A Won deal cannot be moved to Lost, and a Lost deal cannot be moved to Won.');
      return;
    }
    let negativeReason = '';
    if (editing && targetIsNegative && !previousWasNegative && stage !== deal.stage) {
      negativeReason = await notify.prompt({ title: 'Negative deal stage', message: 'Reason for moving this deal to a negative stage:', confirmText: 'Save reason' });
      if (!negativeReason) return;
    }
    setSaving(true);
    try {
      const payload = {
        title: name,
        amount: Number(amount),
        stage: isGeneric ? stage : (stage || 'lead'),
        probability: Number(probability) || 50,
        currency,
        contactType: isGeneric ? contactType : undefined,
        dealKind: isGeneric ? dealKind : undefined,
        billingPeriod: isGeneric && dealKind === 'recurring' ? billingPeriod : null,
        paymentInfo: isGeneric ? paymentInfo.trim() : undefined,
        notes: isGeneric ? notes.trim() : undefined,
      };
      if (!editing && isGeneric) payload.autoName = true;
      if (dealType && !isGeneric) payload.dealType = dealType;
      if (contactId) payload.contactId = contactId;
      if (pipelineId) payload.pipelineId = Number(pipelineId);
      if (expectedClose) payload.expectedClose = expectedClose;
      if (negativeReason) payload.lostReason = negativeReason;
      if (editing) {
        await updateDeal(deal.id, payload);
        notify.success('Deal updated.');
      } else {
        await createDeal(payload);
        notify.success('Deal created.');
      }
      onDone();
      onClose();
    } catch (error) {
      notify.error(error?.body?.error || error?.message || (editing ? 'Failed to update deal.' : 'Failed to create deal.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="cp-deal-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label={editing ? 'Edit deal' : 'Add deal'}>
      <aside className="cp-deal-drawer" onClick={(e) => e.stopPropagation()}>
        <header className="cp-task-head">
          <h3>{editing ? 'Edit deal' : 'Add deal'}</h3>
          <span className="cp-deal-head-actions">
            <button type="button" className="cp-icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
          </span>
        </header>
        <form onSubmit={submit} onFocusCapture={(event) => {
          if (!isGeneric) return;
          const field = event.target.getAttribute('aria-label');
          if (['Deal name', 'Deal type', 'Billing period', 'Currency', 'Deal value', 'Pipeline', 'Deal stage', 'Payment', 'Notes'].includes(field)) markValidated('contact');
          if (['Deal type', 'Billing period', 'Currency', 'Deal value', 'Pipeline', 'Deal stage', 'Payment', 'Notes'].includes(field)) markValidated('title');
          if (['Pipeline', 'Deal stage', 'Payment', 'Notes'].includes(field)) markValidated('amount');
        }}>
          <div className="cp-deal-body">
            {isGeneric && <label className="cp-deal-field">
              <span>Contact type <b>*</b></span>
              <select aria-label="Contact type" className="cp-input" value={contactType} onChange={(event) => changeContactType(event.target.value)}>
                <option value="lead">New Customer</option>
                <option value="customer">Existing Customer</option>
              </select>
            </label>}
            <div className="cp-deal-field">
              <span>{isGeneric ? 'Related customer' : 'Related contact'} {isGeneric && <b>*</b>}</span>
              {contactId ? (
                <span className="cp-deal-chip">
                  <span className="cp-deal-avatar">{(contactName || '?').charAt(0).toUpperCase()}</span>
                  {contactName || `${isGeneric ? 'Customer' : 'Contact'} #${contactId}`}
                  <button type="button" aria-label={isGeneric ? 'Remove related customer' : 'Remove related contact'} onClick={clearContact}><X size={12} /></button>
                </span>
              ) : (
                <>
                  <input
                    className="cp-input"
                    value={contactQuery}
                    onChange={(e) => { setContactQuery(e.target.value); setContactFocused(true); }}
                    onFocus={() => setContactFocused(true)}
                    onBlur={() => { markValidated('contact'); setTimeout(() => setContactFocused(false), 120); }}
                    placeholder={listsLoading ? 'Loading contacts…' : (isGeneric ? 'Search customer by name' : 'Search contact by name')}
                    aria-label={isGeneric ? 'Search related customer' : 'Search related contact'}
                  />
                  {contactFocused && contactResults.length > 0 && (
                    <div className="cp-deal-results" role="listbox">
                      {contactResults.map((c) => (
                        <button key={c.id} type="button" role="option" aria-selected="false" onMouseDown={(ev) => ev.preventDefault()} onClick={() => pickContact(c)}>
                          <span className="cp-deal-avatar">{String(c.name || '?').charAt(0).toUpperCase()}</span>
                          <span className="cp-deal-result-main">{c.name || `${isGeneric ? 'Customer' : 'Contact'} #${c.id}`}</span>
                          {c.company && <span className="cp-deal-result-sub">{c.company}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
              {fieldError('contact', !contactId && (contactType === 'lead' ? 'Select a related lead.' : 'Select a related contact.'))}
            </div>
            {!isGeneric && <label className="cp-deal-field">
              <span>Deal type</span>
              <select className="cp-input" value={dealType} onChange={(e) => setDealType(e.target.value)}>
                <option value="">Click to select</option>
                {DEAL_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>}
            {!isGeneric && (
              <label className="cp-deal-field">
                <span>Related account</span>
                <select
                  className="cp-input"
                  value={account}
                  onChange={(e) => { setAccount(e.target.value); setAccountTouched(true); }}
                >
                  <option value="">Click to select</option>
                  {companyOptions.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              </label>
            )}
            {isGeneric && <label className="cp-deal-field">
              <span>Deal name <b>*</b></span>
              <input className="cp-input" value={title} onChange={(event) => { setTitle(event.target.value); setTitleTouched(true); }} onBlur={() => markValidated('title')} aria-label="Deal name" />
              {fieldError('title', !title.trim() && 'Enter a deal name.')}
            </label>}
            {isGeneric && <label className="cp-deal-field">
              <span>Deal type <b>*</b></span>
              <select aria-label="Deal type" className="cp-input" value={dealKind} onChange={(event) => { const next = event.target.value; setDealKind(next); if (next !== 'recurring') setBillingPeriod(''); }}>
                <option value="one-time">One-Time Deal</option>
                <option value="recurring">Recurring Deal</option>
              </select>
            </label>}
            {isGeneric && dealKind === 'recurring' && <label className="cp-deal-field">
              <span>Billing period <b>*</b></span>
              <select aria-label="Billing period" className="cp-input" value={billingPeriod} onChange={(event) => setBillingPeriod(event.target.value)} onBlur={() => markValidated('billingPeriod')}>
                <option value="">Select billing period</option>
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
                <option value="half-yearly">Half-Yearly</option>
                <option value="yearly">Yearly</option>
              </select>
              {fieldError('billingPeriod', !billingPeriod && 'Select a billing period for recurring deals.')}
            </label>}
            {!isGeneric && (
              <label className="cp-deal-field">
                <span>Deal name <b>*</b></span>
                <input
                  className="cp-input"
                  value={title}
                  onChange={(e) => { setTitle(e.target.value); setTitleTouched(true); }}
                  placeholder="Deal name"
                  aria-label="Deal name"
                />
              </label>
            )}
            <div className="cp-deal-field">
              <span className="cp-deal-split-label"><span>Currency</span><span>Deal value <b>*</b></span></span>
              <span className="cp-deal-split">
                <select className="cp-input" value={currency} onChange={(e) => setCurrency(e.target.value)} aria-label="Currency">
                  {currencyOptions.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
                <input
                  className="cp-input"
                  type={isGeneric ? 'text' : 'number'}
                  inputMode={isGeneric ? 'decimal' : undefined}
                  min={isGeneric ? undefined : '0'}
                  step={isGeneric ? undefined : 'any'}
                  value={amount}
                  onBlur={() => markValidated('amount')}
                  onChange={(e) => {
                    if (!isGeneric || /^\d*(?:\.\d*)?$/.test(e.target.value)) {
                      setAmount(e.target.value);
                      if (isGeneric && Number(e.target.value) > 1e12) markValidated('amount');
                    }
                  }}
                  placeholder="Enter value"
                  aria-label="Deal value"
                />
              </span>
              {fieldError('amount', Number(amount) > 1e12 ? 'Deal value cannot exceed 1,000,000,000,000.' : (!/^\d+(?:\.\d+)?$/.test(amount) || Number(amount) <= 0) && 'Enter a deal value greater than zero.')}
            </div>
            {!isGeneric && <div className="cp-deal-field">
                {productsOpen ? (
                  <div className="cp-deal-products">
                    <span className="cp-deal-products-head">Products{productsTotal > 0 && <span> · Total {productsTotal.toLocaleString()} {currency}</span>}</span>
                    {products.map((r, i) => (
                      <span key={i} className="cp-deal-prod-row">
                        <input
                          className="cp-input"
                          value={r.name}
                          onChange={(e) => updateProducts(products.map((p, j) => (j === i ? { ...p, name: e.target.value } : p)))}
                          placeholder="Product name"
                          aria-label={`Product ${i + 1} name`}
                        />
                        <input
                          className="cp-input"
                          type="number"
                          min="0"
                          step="any"
                          value={r.qty}
                          onChange={(e) => updateProducts(products.map((p, j) => (j === i ? { ...p, qty: e.target.value } : p)))}
                          placeholder="Qty"
                          aria-label={`Product ${i + 1} quantity`}
                        />
                        <input
                          className="cp-input"
                          type="number"
                          min="0"
                          step="any"
                          value={r.price}
                          onChange={(e) => updateProducts(products.map((p, j) => (j === i ? { ...p, price: e.target.value } : p)))}
                          placeholder="Price"
                          aria-label={`Product ${i + 1} price`}
                        />
                        <button
                          type="button"
                          className="cp-icon-btn"
                          aria-label={`Remove product ${i + 1}`}
                          onClick={() => updateProducts(products.filter((_, j) => j !== i))}
                        >
                          <X size={14} />
                        </button>
                      </span>
                    ))}
                    <span className="cp-deal-prod-actions">
                      <button type="button" className="cp-link-btn" onClick={() => updateProducts([...products, { name: '', qty: 1, price: '' }])}>
                        <Plus size={12} /> Add product
                      </button>
                      {products.length > 0 && (
                        <button type="button" className="cp-link-btn" onClick={() => { setProducts([]); setProductsOpen(false); }}>
                          Done
                        </button>
                      )}
                    </span>
                  </div>
                ) : (
                  <button type="button" className="cp-deal-products-toggle" onClick={() => setProductsOpen(true)}>
                    <PackagePlus size={13} /> Add products
                    {productsTotal > 0 && <span> · {productsTotal.toLocaleString()} {currency}</span>}
                  </button>
                )}
              </div>}
            {(isGeneric || showAll) && (
              <label className="cp-deal-field">
                <span>Pipeline {requiresPipeline && <b aria-hidden="true">*</b>}</span>
                <select aria-label="Pipeline" className="cp-input" value={pipelineId} onBlur={() => markValidated('pipeline')} onChange={(e) => { if (e.target.value === '__create_pipeline__') { setCreatePipelineOpen(true); return; } setPipelineId(e.target.value); if (isGeneric) setStage(''); }}>
                  {!isGeneric && <option value="">Click to select</option>}
                  <option value="__create_pipeline__">+ Create pipeline</option>
                  {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                {fieldError('pipeline', requiresPipeline && !pipelineId && 'Select a pipeline.')}
              </label>
            )}
            <label className="cp-deal-field">
              <span>Deal stage {isGeneric && <b aria-hidden="true">*</b>}</span>
              <select aria-label="Deal stage" className="cp-input" value={stage} disabled={requiresPipeline && !pipelineId} onBlur={() => markValidated('stage')} onChange={(e) => { if (isGeneric && e.target.value === '__new_stage__') { setPipelineStagesOpen(true); return; } setStage(e.target.value); }}>
                {requiresPipeline && !pipelineId && <option value="">Select pipeline first</option>}
                {isGeneric && (!requiresPipeline || pipelineId) && stageOptions.length === 0 && <option value="" disabled>No deal stages configured</option>}
                {isGeneric && (!requiresPipeline || pipelineId) && <option value="__new_stage__">+ Add new stage</option>}
                {!isGeneric && <option value="">Click to select</option>}
                {stageOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              {fieldError('stage', (!stage || stage === '__new_stage__') && 'Select a deal stage.')}
            </label>
            {isGeneric && <label className="cp-deal-field">
              <span>Payment</span>
              <input className="cp-input" value={paymentInfo} onChange={(event) => setPaymentInfo(event.target.value)} aria-label="Payment" />
            </label>}
            {isGeneric && <label className="cp-deal-field">
              <span>Notes</span>
              <textarea className="cp-textarea" rows={4} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Add notes about this deal" aria-label="Notes" />
            </label>}
            {showAll && !isGeneric && (
              <label className="cp-deal-field">
                <span>Probability %</span>
                <input className="cp-input" type="number" min="0" max="100" value={probability} onChange={(e) => setProbability(e.target.value)} />
              </label>
            )}
            {showAll && !isGeneric && (
              <label className="cp-deal-field">
                <span>Expected close</span>
                <input className="cp-input" type="date" min={minimumExpectedClose} value={expectedClose} onChange={(e) => setExpectedClose(e.target.value)} />
              </label>
            )}
            {showAll && (
              <label className="cp-deal-field">
                <span>Owner</span>
                <select className="cp-input" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
                  <option value="">Click to select</option>
                  {staff.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
                </select>
              </label>
            )}
          </div>
          <footer className="cp-deal-footer">
            {!isGeneric && <button type="button" className="cp-action-btn" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
              <span aria-hidden="true">{'</>'}</span> {showAll ? 'Hide extra fields' : 'Show all fields'}
            </button>}
            <span className="cf-footer-btns">
              <button type="button" className="cp-action-btn" onClick={onClose}>Cancel</button>
              <button type="submit" className="cf-save" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
            </span>
          </footer>
        </form>
      </aside>
      {createPipelineOpen && <CreatePipelineModal isGeneric={isGeneric} onClose={() => setCreatePipelineOpen(false)} onCreated={handlePipelineCreated} />}
      {isGeneric && dealTypeManagerOpen && <GenericDealTypeManager types={dealTypes} startNew={!dealTypeManagerEdit} editType={dealTypeManagerEdit} onChange={(next) => { setDealTypes(next); const selected = dealTypeManagerEdit ? next.find((type) => type.id === dealTypeManagerEdit.id) : (next.find((type) => type.isDefault) || next[0]); setDealType(selected?.name || ''); setStage(''); setDealTypeManagerEdit(null); }} onClose={() => { setDealTypeManagerEdit(null); setDealTypeManagerOpen(false); }} />}
      {isGeneric && pipelineStagesOpen && (
        <div role="dialog" aria-modal="true" aria-label="Pipeline stages" onClick={(event) => { event.stopPropagation(); closePipelineStages(); }} style={{ position: 'fixed', inset: 0, zIndex: 1300, padding: 'clamp(1rem, 4vw, 3rem)', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(15, 23, 42, 0.42)', backdropFilter: 'blur(5px)', WebkitBackdropFilter: 'blur(5px)' }}>
          <div onClick={(event) => event.stopPropagation()} style={{ position: 'relative', width: '90%', maxWidth: 480, height: '72vh', maxHeight: 472, overflow: 'hidden' }}>
            <button type="button" className="cp-icon-btn" onClick={closePipelineStages} aria-label="Close pipeline stages" title="Close" style={{ position: 'absolute', top: '1.25rem', right: '1.25rem', zIndex: 1 }}><X size={16} /></button>
            <PipelineStagesManager embedded genericDialog pipelineId={pipelineId} protectTerminalStages={Boolean(pipelines.find((pipeline) => String(pipeline.id) === String(pipelineId))?.isDefault)} />
          </div>
        </div>
      )}
    </div>
  );
}
