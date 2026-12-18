import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { registerGlobalNotify } from './api';
import { AuthContext } from '../appContexts';

/**
 * useNotify — drop-in replacement for window.alert / confirm / prompt.
 *
 * The native browser dialogs ("crm.globusdemos.com says…") block automated
 * QA tooling and look unprofessional. This module provides HTML modals +
 * toasts with a tiny API surface that mirrors the natives, so call-site
 * migration is mechanical:
 *
 *   alert('Saved')                         → notify.success('Saved')
 *   alert('Failed: ' + err.message)        → notify.error('Failed: ' + err.message)
 *   if (confirm('Delete?')) { ... }        → if (await notify.confirm('Delete?')) { ... }
 *   const v = prompt('Name', 'default')    → const v = await notify.prompt('Name', 'default')
 *
 * confirm() and prompt() return Promises, so the calling function must be
 * async. Every call site we touch already is, or is trivially convertible.
 *
 * Wrap the app in <NotifyProvider> once; call useNotify() anywhere below it.
 */

const NotifyContext = createContext(null);

let _idSeq = 0;

export function NotifyProvider({ children }) {
  const { tenant } = useContext(AuthContext);
  const [toasts, setToasts] = useState([]);
  const [modal, setModal] = useState(null); // { kind, title, message, defaultValue, resolve, ... }
  const modalQueueRef = useRef([]);

  // ── Toast surface ────────────────────────────────────────────────
  const pushToast = useCallback((kind, message, opts = {}) => {
    const id = ++_idSeq;
    // #540 (PT-07) — bumped from 3500/6000 to 4500/8000 so users can
    // actually read the toast text. Pen-test report flagged dismissals
    // happening too fast for screen readers + slow displays. Manual-
    // dismiss already works (close button); hover-to-pause is a follow-up
    // (would require per-toast state + setTimeout management).
    const ttl = opts.ttl ?? (kind === 'error' ? 8000 : 4500);
    setToasts((prev) => {
      // #275: dedupe identical (kind, message) toasts within a 1.5s window.
      // Now that fetchApi auto-toasts errors, page-level .catch() handlers that
      // re-toast the same string would otherwise stack a second toast.
      const recent = prev.find(
        (t) => t.kind === kind && t.message === message && Date.now() - t.createdAt < 1500,
      );
      if (recent) return prev;
      return [...prev, { id, kind, message, onClick: opts.onClick, createdAt: Date.now() }];
    });
    if (ttl > 0) {
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, ttl);
    }
  }, []);

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // ── Modal surface (confirm + prompt). Single slot; queue overflow ─
  const openModal = useCallback((cfg) => {
    return new Promise((resolve) => {
      const entry = { ...cfg, resolve };
      setModal((current) => {
        if (current) {
          modalQueueRef.current.push(entry);
          return current;
        }
        return entry;
      });
    });
  }, []);

  const closeModal = useCallback((value) => {
    setModal((current) => {
      if (current?.resolve) current.resolve(value);
      const next = modalQueueRef.current.shift();
      return next || null;
    });
  }, []);

  // ── Public API ────────────────────────────────────────────────────
  const api = useMemo(() => {
    const success = (message, opts) => pushToast('success', message, opts);
    const error = (message, opts) => pushToast('error', message, opts);
    const info = (message, opts) => pushToast('info', message, opts);
    const warning = (message, opts) => pushToast('warning', message, opts);

    // confirm: accepts a string OR an options object.
    //   notify.confirm('Delete?')
    //   notify.confirm({ title, message, confirmText, cancelText, destructive })
    const confirm = (input) => {
      const cfg = typeof input === 'string'
        ? { message: input }
        : (input || {});
      if (cfg.skipRender) return Promise.resolve(cfg.confirmValue ?? true);
      return openModal({
        kind: 'confirm',
        title: cfg.title || 'Confirm',
        message: cfg.message || '',
        confirmText: cfg.confirmText || 'Confirm',
        cancelText: cfg.cancelText || 'Cancel',
        confirmValue: cfg.confirmValue ?? true,
        cancelValue: cfg.cancelValue ?? false,
        dismissValue: cfg.dismissValue,
        dismissible: !!cfg.dismissible,
        destructive: !!cfg.destructive,
      });
    };

    // prompt: accepts (message, defaultValue) OR an options object.
    //   notify.prompt('Name', 'default')
    //   notify.prompt({ title, message, defaultValue, placeholder, confirmText })
    const prompt = (a, b) => {
      const cfg = typeof a === 'string'
        ? { message: a, defaultValue: b ?? '' }
        : (a || {});
      return openModal({
        kind: 'prompt',
        title: cfg.title || 'Input',
        message: cfg.message || '',
        defaultValue: cfg.defaultValue ?? '',
        placeholder: cfg.placeholder || '',
        confirmText: cfg.confirmText || 'OK',
        cancelText: cfg.cancelText || 'Cancel',
      });
    };

    return { success, error, info, warning, confirm, prompt };
  }, [pushToast, openModal]);

  // #275: register the toast API with utils/api.js so fetchApi can surface
  // errors as toasts globally — even on pages that forget to .catch().
  useEffect(() => {
    registerGlobalNotify(api);
    return () => registerGlobalNotify(null);
  }, [api]);

  return (
    <NotifyContext.Provider value={api}>
      {children}
      <ToastStack toasts={toasts} onDismiss={dismissToast} generic={tenant?.vertical === 'generic'} />
      <ModalSlot modal={modal} close={closeModal} />
    </NotifyContext.Provider>
  );
}

export function useNotify() {
  const ctx = useContext(NotifyContext);
  if (!ctx) {
    // Fallback — if anything calls useNotify outside the provider (e.g. in
    // a test that doesn't wrap), degrade to native so we don't crash.
    return {
      success: (m) => console.warn('[notify.success]', m),
      error: (m) => console.warn('[notify.error]', m),
      info: (m) => console.warn('[notify.info]', m),
      warning: (m) => console.warn('[notify.warning]', m),
      confirm: (input) => Promise.resolve(window.confirm(typeof input === 'string' ? input : input?.message || '')),
      prompt: (a, b) => {
        const cfg = typeof a === 'string' ? { message: a, defaultValue: b ?? '' } : (a || {});
        return Promise.resolve(window.prompt(cfg.message || '', cfg.defaultValue ?? ''));
      },
    };
  }
  return ctx;
}

// ── Renderers ──────────────────────────────────────────────────────

const TOAST_COLORS = {
  success: { bg: 'rgba(16,185,129,0.12)', border: 'rgba(16,185,129,0.4)', text: '#10b981', icon: '✓' },
  error: { bg: 'var(--toast-error-bg, #451a1d)', border: 'var(--toast-error-border, #fb7185)', text: 'var(--toast-error-text, #ffe4e6)', iconColor: 'var(--toast-error-border, #fb7185)', icon: '✕' },
  info: { bg: 'rgba(59,130,246,0.12)', border: 'rgba(59,130,246,0.4)', text: '#3b82f6', icon: 'i' },
};

const GENERIC_TOAST_COLORS = {
  success: { bg: '#00b94b', icon: '✓' },
  error: { bg: '#f42b26', icon: '×' },
  info: { bg: '#b600b9', icon: 'i' },
  warning: { bg: '#ff9f1c', icon: '!' },
};

function ToastStack({ toasts, onDismiss, generic }) {
  if (toasts.length === 0) return null;
  return createPortal((
    // #399: bumped `top` from 24px (~1.5rem) to 80px (~5rem) so the toast
    // stack clears the global header in the top-right (Notifications bell,
    // profile menu, Logout). Prior placement overlapped those controls and
    // both visually obscured them and stole pointer events on the bell.
    <div
      role="region"
      aria-label="Notifications"
      style={{
        position: 'fixed', top: 80, right: 24, zIndex: 20000,
        display: 'flex', flexDirection: 'column', gap: 10,
        maxWidth: 420, pointerEvents: 'none',
      }}
    >
      {toasts.map((t) => {
        const c = TOAST_COLORS[t.kind] || TOAST_COLORS.info;
        const genericColor = generic ? GENERIC_TOAST_COLORS[t.kind] || GENERIC_TOAST_COLORS.info : null;
        return (
          <div
            key={t.id}
            role={t.kind === 'error' ? 'alert' : 'status'}
            data-notify-toast={t.kind}
            style={{
              pointerEvents: 'auto',
              background: genericColor?.bg || c.bg,
              border: genericColor ? '1px solid transparent' : `1px solid ${c.border}`,
              color: genericColor ? '#fff' : t.kind === 'info' ? 'var(--toast-info-text, var(--text-primary, #111827))' : c.text,
              padding: genericColor ? '0.95rem 1.1rem' : '0.75rem 1rem',
              borderRadius: genericColor ? 4 : 10,
              boxShadow: '0 6px 24px rgba(0,0,0,0.18)',
              display: 'flex', alignItems: 'flex-start', gap: '0.65rem',
              fontSize: genericColor ? '0.95rem' : '0.9rem',
              backdropFilter: genericColor ? undefined : 'blur(8px)',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 22, height: 22, borderRadius: '50%',
                background: genericColor ? '#fff' : c.iconColor || c.text,
                color: genericColor ? genericColor.bg : '#fff', fontSize: '0.75rem', fontWeight: 700,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                flexShrink: 0, marginTop: 1,
              }}
            >{genericColor?.icon || c.icon}</span>
            {t.onClick ? (
              <button
                type="button"
                onClick={() => { t.onClick(); onDismiss(t.id); }}
                style={{
                  flex: 1, minWidth: 0, textAlign: 'left', padding: 0,
                  border: 'none', background: 'transparent', color: 'inherit',
                  cursor: 'pointer', font: 'inherit', textDecoration: 'underline',
                  whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
                }}
              >{t.message}</button>
            ) : (
              <span style={{ flex: 1, minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{t.message}</span>
            )}
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              aria-label="Dismiss notification"
              style={{
                background: 'transparent', border: 'none', cursor: 'pointer',
                color: genericColor ? '#fff' : 'var(--text-secondary, #6b7280)', fontSize: '1rem', padding: 0,
                lineHeight: 1,
              }}
            >×</button>
          </div>
        );
      })}
    </div>
  ), document.body);
}

function ModalSlot({ modal, close }) {
  const inputRef = useRef(null);
  const [value, setValue] = useState('');

  // Reset value when a new prompt modal opens
  React.useEffect(() => {
    if (modal?.kind === 'prompt') {
      setValue(modal.defaultValue ?? '');
      // Focus the input on mount
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [modal]);

  // Esc to cancel
  React.useEffect(() => {
    if (!modal) return;
    const onKey = (e) => {
      if (e.key === 'Escape') close(modal.dismissValue ?? (modal.kind === 'confirm' ? false : null));
      if (e.key === 'Enter' && modal.kind === 'prompt') close(value);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, value, close]);

  if (!modal) return null;

  const cancelValue = modal.kind === 'confirm' ? (modal.cancelValue ?? false) : null;
  const confirmValue = modal.kind === 'confirm' ? (modal.confirmValue ?? true) : value;

  return createPortal((
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="notify-modal-title"
      data-notify-modal={modal.kind}
      onClick={() => close(modal.dismissValue ?? (modal.dismissible ? false : cancelValue))}
      style={{
        position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
        width: '100vw', height: '100vh', minHeight: '100dvh', zIndex: 10001,
        boxSizing: 'border-box', maxWidth: 'none', maxHeight: 'none',
        background: 'rgba(0,0,0,0.55)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: '1rem',
        backdropFilter: 'blur(2px)',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--modal-bg, var(--surface-color, #ffffff))',
          color: 'var(--text-primary, #1f2937)',
          padding: '1.5rem',
          borderRadius: 12,
          boxSizing: 'border-box',
          minWidth: 0,
          maxWidth: 480,
          maxHeight: '85vh',
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 20px 60px rgba(0,0,0,0.35)',
          border: '1px solid var(--border-color, rgba(0,0,0,0.08))',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1rem', marginBottom: '0.5rem', flexShrink: 0 }}>
          <h3
            id="notify-modal-title"
            style={{ margin: 0, fontSize: '1.05rem', fontWeight: 600 }}
          >{modal.title}</h3>
          {modal.dismissible && <button
            type="button"
            onClick={() => close(false)}
            aria-label="Close dialog"
            style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary, #6b7280)', cursor: 'pointer', fontSize: '1.25rem', lineHeight: 1, padding: 0 }}
          >{"\u00D7"}</button>}
        </div>
        {modal.message && (
          // maxHeight + scroll — an unbounded message (e.g. a long list built
          // by a caller) must never push the confirm/cancel buttons below the
          // fold; this box has no outer scroll of its own to fall back on.
          <p style={{
            margin: 0, marginBottom: '1rem',
            color: 'var(--text-secondary, #6b7280)',
            fontSize: '0.9rem', lineHeight: 1.45, whiteSpace: 'pre-wrap',
            maxHeight: '50vh', overflowY: 'auto',
          }}>{modal.message}</p>
        )}

        {modal.kind === 'prompt' && (
          <input
            ref={inputRef}
            type="text"
            value={value}
            placeholder={modal.placeholder}
            onChange={(e) => setValue(e.target.value)}
            style={{
              width: '100%',
              padding: '0.55rem 0.75rem',
              borderRadius: 8,
              border: '1px solid var(--border-color, rgba(0,0,0,0.15))',
              background: 'var(--input-bg, rgba(0,0,0,0.03))',
              color: 'var(--text-primary, #1f2937)',
              fontSize: '0.9rem',
              marginBottom: '1rem',
              outline: 'none',
            }}
          />
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', flexShrink: 0 }}>
          <button
            type="button"
            onClick={() => close(cancelValue)}
            data-notify-action="cancel"
            style={{
              padding: '0.5rem 1rem',
              background: 'transparent',
              border: '1px solid var(--border-color, rgba(0,0,0,0.15))',
              color: 'var(--text-primary, #1f2937)',
              borderRadius: 8,
              cursor: 'pointer',
              fontSize: '0.9rem',
            }}
          >{modal.cancelText}</button>
          <button
            type="button"
            onClick={() => close(confirmValue)}
            data-notify-action="confirm"
            autoFocus={modal.kind === 'confirm'}
            style={{
              padding: '0.5rem 1rem',
              background: modal.destructive ? '#ef4444' : 'var(--primary-color, var(--accent-color, #3b82f6))',
              border: 'none',
              color: modal.destructive ? '#fff' : 'var(--accent-text, #fff)',
              borderRadius: 8,
              cursor: 'pointer',
              fontSize: '0.9rem',
              fontWeight: 500,
            }}
          >{modal.confirmText}</button>
        </div>
      </div>
    </div>
  ), document.body);
}
