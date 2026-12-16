/**
 * Marketing.jsx — Email / SMS / Push campaigns + Embedded Forms builder.
 *
 * Wave W2-E (closes #487 #493 #494 #495 #499 #500 #501 #502 #504):
 *  - #493/#494: SMS + Push CTAs renamed to honestly describe destination
 *               ("Open SMS Templates & Settings" / "Open Push Templates &
 *               Settings"); Channels deep-link query param `?tab=push` is
 *               also passed through so once Channels.jsx wires up the
 *               selector it lands on the right sub-tab.
 *  - #495    : Email Campaign cards are now clickable. Click opens a detail
 *               editor modal (subject, preheader, body HTML, audience filter,
 *               schedule, save / send / cancel).
 *  - #501    : Campaign Name input gets maxLength=100, live counter, trim,
 *               and an XSS-looking-input warning hint when `<` / `>` is typed.
 *  - #502    : SMS Campaigns tab gets an in-tab Blast composer (recipient
 *               phone OR contact-segment selector + body + character counter
 *               + send button) calling POST /api/sms/send. No fake "Coming
 *               Soon" buttons that 404.
 *  - #499    : Embedded Forms gain backend persistence. Reuses Campaign
 *               table with channel='FORM' (avoids a schema migration). Save
 *               button + saved-forms list + load-into-builder + delete are
 *               all wired through fetchApi.
 *  - #500    : Snippet generator now maps field name → input type correctly
 *               (full_name → text, email → email, phone → tel, company_name
 *                → text). Previously every non-email field was rendered as
 *               type="email" which blocked browser-side validation in prod.
 *  - #504    : New fields default to text (not email-cloned-from-previous);
 *               Required + Placeholder controls per row; "Copied!" toast
 *               + button-state flip; formId is generated ONCE in state and
 *               reused across renders (was Date.now() inline, regenerating).
 *  - #487    : Tab strip becomes overflow-x: auto with a fade gradient on
 *               the right edge as a scroll cue. Strip now also wraps on
 *               narrow viewports as a secondary fallback.
 *
 * Backend contracts touched (existing — no schema migration):
 *   GET    /api/marketing/campaigns?channel=EMAIL|SMS|FORM
 *   POST   /api/marketing/campaigns                  → name, channel, budget
 *   PUT    /api/marketing/campaigns/:id              → name, channel, status
 *   DELETE /api/marketing/campaigns/:id
 *   POST   /api/marketing/campaigns/:id/schedule     → scheduledAt + filters
 *   POST   /api/sms/send                             → to, body
 *
 * Embedded forms persist via Campaign rows with channel='FORM'. The
 * scheduleFilters TEXT column carries the JSON-serialised builder state
 * ({ formId, fields }). This keeps everything within existing routes and
 * the existing sanitize-helper coverage, with no new model required.
 */
import React, { useState, useEffect, useMemo, useContext, useRef } from 'react';
import { ArrowLeft, ArrowRight, Copy, Code, Layout, Blocks, CheckCircle2, GripVertical, Megaphone, Plus, BarChart, Send, MousePointerClick, MessageSquare, X, Save, Trash2, Edit3, Calendar, FileText, Pause, Play, Settings2 } from 'lucide-react';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { UNSAFE_NavigationContext } from 'react-router-dom';
import { fetchApi } from '../utils/api';
import { useNotify } from '../utils/notify';
import { DateRangeFilter, resolveDateRange, EMPTY_DATE_FILTER } from '../components/wellness/DateRangeFilter';
import { AuthContext } from '../appContexts';
import GenericCampaignWizard from '../components/GenericCampaignWizard';
import GenericCampaignTemplates from '../components/GenericCampaignTemplates';
import GenericWebhookManager from '../components/GenericWebhookManager';
import GenericWhatsAppTriggerMappings from '../components/GenericWhatsAppTriggerMappings';
import GenericChannelTriggerMappings from '../components/GenericChannelTriggerMappings';
import TwilioSettingsCard from '../components/TwilioSettingsCard';
import WhatsAppMetaConfigCard from '../components/WhatsAppMetaConfigCard';
import { GENERIC_SEQUENCE_TRIGGERS, GENERIC_WHATSAPP_SEQUENCE_TRIGGERS } from '../utils/genericSequenceTriggers';
import { installFormNavigationGuard } from '../utils/formNavigationGuard';
import { usePermissions } from '../hooks/usePermissions';
import SettingsHelp from '../components/settings/SettingsHelp';

const NAME_MAX = 100;
const SMS_BODY_MAX = 480; // 3 segments worth — provider chunks into 160-char SMSes

// Field-name → HTML input type map. #500: was hard-coded "email" for every
// non-Full-Name field which broke phone + company validation in production.
const FIELD_TYPE_MAP = {
  full_name: 'text',
  email: 'email',
  phone: 'tel',
  company_name: 'text',
};
const FIELD_LABEL_MAP = {
  full_name: 'Full Name',
  email: 'Email',
  phone: 'Phone',
  company_name: 'Company',
};

function generateFormId() {
  return `form_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function looksLikeXss(str) {
  if (typeof str !== 'string') return false;
  return /<|>|javascript:|on\w+\s*=/i.test(str);
}

function parseCampaignMetadata(campaign) {
  if (!campaign?.scheduleFilters) return {};
  try {
    const parsed = JSON.parse(campaign.scheduleFilters);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function formatTrigger(metadata) {
  const eventName = metadata.eventTrigger || metadata.triggerEvent;
  const eventTrigger = [...GENERIC_SEQUENCE_TRIGGERS, ...GENERIC_WHATSAPP_SEQUENCE_TRIGGERS].find(trigger => trigger.value === eventName);
  if (eventTrigger) return eventTrigger.label;
  const trigger = Array.isArray(metadata.trigger) ? metadata.trigger[0] : null;
  if (!trigger?.field) return 'Not configured';
  const field = String(trigger.field).replace(/^contact\./, '').replace(/[._]/g, ' ');
  const operator = ({ eq: 'eq', neq: 'not eq', contains: 'contains', notContains: 'not contains', empty: 'is empty', notEmpty: 'is not empty' })[trigger.op] || trigger.op || 'eq';
  const value = trigger.value ? ` ${trigger.value}` : '';
  return `${field} ${operator}${value}`;
}

function formatWindow(metadata) {
  if (!metadata.timezone && metadata.startHour == null && metadata.endHour == null) return 'All day';
  const timezone = metadata.timezone || 'UTC';
  const start = String(Number(metadata.startHour ?? 0)).padStart(2, '0');
  const end = String(Number(metadata.endHour ?? 23)).padStart(2, '0');
  return `${timezone} (${start}:00–${end}:00)`;
}

function GenericCampaignCard({ campaign, onOpen, onPause, onPlay, onCopy, onDelete, selected, onSelect, selectionMode, selectionDisabled, entityLabel = 'campaign', orderIndex, orderTotal, orderDisabled, onMoveOrder }) {
  const metadata = parseCampaignMetadata(campaign);
  const steps = Array.isArray(metadata.steps) ? metadata.steps : [];
  const statusLabel = campaign.status === 'Active' ? 'Running' : campaign.status || 'Draft';
  const category = metadata.category || 'Add your own category';
  const channel = campaign.channel || 'EMAIL';
  const description = metadata.description || '';
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: String(campaign.id), disabled: orderDisabled });

  return (
    <div
      ref={setNodeRef}
      className="card campaign-card generic-sequence-card"
      data-dragging={isDragging ? 'true' : undefined}
      data-selected={selectionMode && selected ? 'true' : undefined}
      style={{
        padding: '1.25rem 1.35rem',
        border: selectionMode
          ? (selected ? '2px solid var(--primary-color, var(--accent-color))' : '1px solid var(--border-color)')
          : '1px solid rgba(79, 93, 255, 0.75)',
        boxShadow: selectionMode && !selected ? 'none' : '0 8px 24px rgba(40, 52, 120, 0.12)',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.85rem',
        boxSizing: 'border-box',
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.72 : 1,
        zIndex: isDragging ? 2 : 'auto',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', margin: '-0.45rem -0.45rem 0', color: 'var(--text-secondary)' }}>
        <button type="button" aria-label={`Drag sequence ${campaign.name} to reorder`} title="Drag to reorder" disabled={orderDisabled} {...attributes} {...listeners} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 0, background: 'transparent', color: 'inherit', padding: '0.3rem', cursor: orderDisabled ? 'not-allowed' : 'grab', touchAction: 'none' }}><GripVertical size={17} /></button>
        <span style={{ fontSize: '0.7rem', marginRight: 'auto' }}>Drag to reorder</span>
        <button type="button" aria-label={`Move sequence ${campaign.name} earlier`} title="Move earlier" disabled={orderDisabled || orderIndex === 0} onClick={() => onMoveOrder(orderIndex, -1)} style={cardOrderButtonStyle}><ArrowLeft size={14} /></button>
        <button type="button" aria-label={`Move sequence ${campaign.name} later`} title="Move later" disabled={orderDisabled || orderIndex === orderTotal - 1} onClick={() => onMoveOrder(orderIndex, 1)} style={cardOrderButtonStyle}><ArrowRight size={14} /></button>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ color: 'var(--primary-color, var(--accent-color))', fontSize: '0.65rem', letterSpacing: '0.05em', textTransform: 'uppercase', marginBottom: '0.35rem' }}>
              {category} · {channel}
          </div>
          <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: '700', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{campaign.name}</h3>
          {description && <p style={{ margin: '0.4rem 0 0', color: 'var(--text-secondary)', fontSize: '0.75rem', lineHeight: 1.45 }}>{description}</p>}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '0.45rem', flexShrink: 0 }}>
          {selectionMode && campaign.status === 'Draft' && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.3rem 0.5rem', border: '1px solid var(--border-color)', borderRadius: '7px', background: selected ? 'var(--subtle-bg-3)' : 'var(--surface-color, #fff)', cursor: selectionDisabled ? 'default' : 'pointer', fontSize: '0.72rem', fontWeight: 600 }}>
              <input type="checkbox" checked={selected} disabled={selectionDisabled} onChange={onSelect} aria-label={`Select Draft sequence ${campaign.name}`} style={{ width: 15, height: 15, margin: 0, accentColor: 'var(--primary-color, var(--accent-color))' }} />
              Select
            </label>
          )}
          <span style={{ fontSize: '0.7rem', padding: '0.25rem 0.6rem', color: statusLabel === 'Running' ? '#047857' : 'var(--text-primary)', background: statusLabel === 'Running' ? 'rgba(16, 185, 129, 0.12)' : 'var(--subtle-bg-3)', border: statusLabel === 'Running' ? '1px solid rgba(16, 185, 129, 0.35)' : 'none', borderRadius: '6px' }}>
            {statusLabel}
          </span>
          <CampaignMetric value={campaign.sent ?? 0} label="Sent" />
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '0.3rem 1rem', padding: '0.65rem 0.75rem', background: 'var(--subtle-bg-2)', borderRadius: '8px', fontSize: '0.7rem' }}>
        <span style={{ color: 'var(--text-secondary)' }}>Trigger:</span><strong style={{ textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{formatTrigger(metadata)}</strong>
        <span style={{ color: 'var(--text-secondary)' }}>Sequence:</span><strong style={{ textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{metadata.sequenceName || 'Not configured'}{steps.length ? ` (${steps.length} steps)` : ''}</strong>
        <span style={{ color: 'var(--text-secondary)' }}>Window:</span><strong style={{ textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{formatWindow(metadata)}</strong>
      </div>

      {selectionMode && campaign.status === 'Draft' && (
        <div style={{ marginTop: 'auto', fontSize: '0.74rem', fontWeight: selected ? 600 : 400, color: selected ? 'var(--primary-color, var(--accent-color))' : 'var(--text-secondary)' }}>
          {selected ? 'Selected for deletion' : 'Select to include in bulk delete'}
        </div>
      )}
      {!selectionMode && <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap', paddingTop: '0.15rem', marginTop: 'auto', minHeight: '36px' }}>
        {campaign.status === 'Active' ? (
          <span style={{ fontSize: '0.7rem', color: 'var(--primary-color, var(--accent-color))', background: 'rgba(79, 93, 255, 0.08)', borderRadius: '6px', padding: '0.35rem 0.55rem' }}>
            Active Selection
          </span>
        ) : <span />}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <button type="button" onClick={campaign.status === 'Active' ? onPause : onPlay} aria-label={`${campaign.status === 'Active' ? 'Pause' : 'Play'} ${entityLabel} ${campaign.name}`} title={campaign.status === 'Active' ? `Pause ${entityLabel}` : `Play ${entityLabel}`} className="btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', padding: '0.45rem', fontSize: '0.72rem' }}>
            {campaign.status === 'Active' ? <Pause size={13} /> : <Play size={13} />}
          </button>
          <button type="button" onClick={onCopy} aria-label={`Copy ${entityLabel} ${campaign.name}`} title={`Copy ${entityLabel}`} className="btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', padding: '0.45rem', fontSize: '0.72rem' }}>
            <Copy size={13} />
          </button>
          <button type="button" onClick={onDelete} aria-label={`Delete ${entityLabel} ${campaign.name}`} title={`Delete ${entityLabel}`} className="btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', padding: '0.45rem', fontSize: '0.72rem', color: 'var(--danger-color, #ef4444)' }}>
            <Trash2 size={13} />
          </button>
          <button type="button" onClick={onOpen} className="btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', padding: '0.45rem 0.7rem', fontSize: '0.72rem' }}>
          <Edit3 size={13} /> Edit {entityLabel[0].toUpperCase() + entityLabel.slice(1)}
          </button>
        </div>
      </div>}
    </div>
  );
}

function CampaignMetric({ value, label }) {
  return (
    <div style={{ textAlign: 'center', minWidth: 0 }}>
      <div style={{ color: 'var(--text-secondary)', fontSize: '0.62rem', textTransform: 'uppercase', marginBottom: '0.25rem' }}>{label}</div>
      <strong style={{ fontSize: '0.9rem' }}>{value}</strong>
    </div>
  );
}

function confirmSequenceDiscard(notify) {
  return notify.confirm({
    title: 'Leave this sequence?',
    message: 'You have unsaved sequence changes. Leaving now will discard them.',
    confirmText: 'Continue editing',
    cancelText: 'Discard changes',
    confirmValue: false,
    cancelValue: true,
    dismissValue: false,
  });
}

function SequenceUnsavedChangesGuard({ active, notify, onDiscard }) {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const activeRef = useRef(active);
  const notifyRef = useRef(notify);
  const onDiscardRef = useRef(onDiscard);
  const bypassRef = useRef(false);
  activeRef.current = active;
  notifyRef.current = notify;
  onDiscardRef.current = onDiscard;

  useEffect(() => installFormNavigationGuard({
    navigator,
    bypassRef,
    isActive: () => activeRef.current,
    onDiscard: () => onDiscardRef.current(),
    confirm: () => confirmSequenceDiscard(notifyRef.current),
  }), [navigator]);

  useEffect(() => {
    if (!active) return undefined;
    const warnBeforeUnload = event => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => window.removeEventListener('beforeunload', warnBeforeUnload);
  }, [active]);

  return null;
}

// The tab strip, as data.
//
// SMS and Push are hidden for now. Their tab bodies, loaders and API calls are
// left untouched below — hiding is a strip-level decision, so restoring either
// one is deleting its `hidden` flag, not rebuilding a feature.
const MARKETING_TABS = [
  { key: 'templates', label: 'Templates', color: 'var(--primary-color)', genericOnly: true },
  { key: 'campaigns', label: 'Email Campaigns', genericLabel: 'Email Sequences', color: 'var(--primary-color)', channel: 'EMAIL' },
  { key: 'sms', label: 'SMS Campaigns', genericLabel: 'SMS Sequences', color: 'var(--primary-color)', hidden: true },
  { key: 'whatsapp', label: 'WhatsApp Campaigns', genericLabel: 'WhatsApp Sequences', color: 'var(--primary-color)', channel: 'WHATSAPP' },
  { key: 'push', label: 'Push Campaigns', genericLabel: 'Push Sequences', color: '#8b5cf6', hidden: true },
  { key: 'forms', label: 'Embedded Forms', color: 'var(--primary-color)' },
];

export default function Marketing({ initialTab = null } = {}) {
  const notify = useNotify();
  const { tenant } = useContext(AuthContext);
  const isGeneric = !tenant?.vertical || tenant.vertical === 'generic';
  const { hasPermission } = usePermissions();
  const pageTitle = isGeneric ? 'Marketing Sequences' : 'Marketing';
  const [activeTab, setActiveTab] = useState(() => {
    const requestedTab = new URLSearchParams(window.location.search).get('tab');
    if (initialTab && ['templates', 'webhooks', 'campaigns', 'sms', 'whatsapp', 'push', 'forms'].includes(initialTab)) return initialTab;
    return ['templates', 'webhooks', 'campaigns', 'sms', 'whatsapp', 'push', 'forms'].includes(requestedTab) ? requestedTab : 'campaigns';
  }); // 'campaigns', 'templates', 'sms', 'push', 'forms'
  const templateChannelForView = useRef(
    activeTab === 'campaigns' ? 'EMAIL' : (activeTab === 'sms' ? 'SMS' : (activeTab === 'whatsapp' ? 'WHATSAPP' : '')),
  );

  // ───── Forms State ─────
  const [formName, setFormName] = useState('My Contact Form');
  const [fields, setFields] = useState([
    { id: 1, name: 'full_name', label: 'Full Name', required: true, placeholder: 'Jane Doe' },
  ]);
  // #504: formId persists in state — was inline Date.now() that regenerated
  // on every render, so two reads of the same snippet got different ids.
  const [formId, setFormId] = useState(() => generateFormId());
  const [savedForms, setSavedForms] = useState([]);
  const [loadedFormCampaignId, setLoadedFormCampaignId] = useState(null); // id of the Campaign row backing the currently-loaded form
  const [copied, setCopied] = useState(false);
  const API_ENDPOINT = '/api/marketing/submit';

  // ───── Campaigns State ─────
  const [campaigns, setCampaigns] = useState([]);
  const campaignRequest = useRef(0);
  useEffect(() => () => { campaignRequest.current += 1; }, []);
  const [campaignPage, setCampaignPage] = useState(1);
  const [campaignPagination, setCampaignPagination] = useState({ page: 1, pageSize: 8, total: 0, totalPages: 1 });
  const [reorderingSequences, setReorderingSequences] = useState(false);
  const [selectedDraftIds, setSelectedDraftIds] = useState(() => new Set());
  const [allDraftsSelected, setAllDraftsSelected] = useState(false);
  const [selectingDrafts, setSelectingDrafts] = useState(false);
  const [deletingDrafts, setDeletingDrafts] = useState(false);
  const [bulkStatusPending, setBulkStatusPending] = useState(false);
  const draftSelectionVersion = useRef(0);
  const [showCreateCampaign, setShowCreateCampaign] = useState(false);
  const [newCampaignName, setNewCampaignName] = useState('');
  const [editingCampaign, setEditingCampaign] = useState(null); // { id, name, subject, body, ... } open in detail modal
  const [editingSequenceId, setEditingSequenceId] = useState(null);
  const [sequenceBuilderOpen, setSequenceBuilderOpen] = useState(false);
  const [sequenceBuilderDirty, setSequenceBuilderDirty] = useState(false);
  const [channelConfigOpen, setChannelConfigOpen] = useState(null);
  const [campaignDateFilter, setCampaignDateFilter] = useState(EMPTY_DATE_FILTER);
  const [campaignRangeStart, campaignRangeEnd] = resolveDateRange(campaignDateFilter);
  const sequenceSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const campaignRangeStartTime = campaignRangeStart?.getTime();
  const campaignRangeEndTime = campaignRangeEnd?.getTime();
  const visibleCampaigns = (!isGeneric && campaignRangeStart && campaignRangeEnd)
    ? campaigns.filter((c) => {
        const ts = new Date(c.createdAt).getTime();
        return ts >= campaignRangeStart.getTime() && ts <= campaignRangeEnd.getTime();
      })
    : campaigns;
  const displayedCampaigns = isGeneric
    ? (activeTab === 'campaigns'
      ? visibleCampaigns
      : visibleCampaigns.filter(c => (activeTab === 'sms' ? c.channel === 'SMS' : c.channel === 'WHATSAPP')))
    : visibleCampaigns;
  const activeSequenceChannel = activeTab === 'whatsapp' ? 'WHATSAPP' : (activeTab === 'sms' ? 'SMS' : 'EMAIL');
  const activeSequenceLabel = activeTab === 'whatsapp' ? 'WhatsApp' : (activeTab === 'sms' ? 'SMS' : 'email');
  const activeSequenceDisplayLabel = activeTab === 'whatsapp' ? 'WhatsApp' : (activeTab === 'sms' ? 'SMS' : 'Email');
  const isGenericSequencePage = isGeneric && ['campaigns', 'sms', 'whatsapp'].includes(activeTab);
  const pageDraftIds = isGeneric && ['campaigns', 'sms', 'whatsapp'].includes(activeTab)
    ? displayedCampaigns.filter(c => c.status === 'Draft' && (c.channel || 'EMAIL') === activeSequenceChannel).map(c => c.id)
    : [];
  const pageDraftsSelected = pageDraftIds.length > 0 && pageDraftIds.every(id => selectedDraftIds.has(id));
  const clearDraftSelection = () => { draftSelectionVersion.current += 1; setSelectedDraftIds(new Set()); setAllDraftsSelected(false); };
  const togglePageDrafts = () => {
    setAllDraftsSelected(false);
    setSelectedDraftIds(previous => {
      const next = allDraftsSelected ? new Set(pageDraftIds) : new Set(previous);
      if (pageDraftsSelected || allDraftsSelected) pageDraftIds.forEach(id => next.delete(id));
      else pageDraftIds.forEach(id => next.add(id));
      return next;
    });
  };

  // ───── SMS Blast Composer State (#502) ─────
  const [smsTo, setSmsTo] = useState('');
  const [smsBody, setSmsBody] = useState('');
  const [smsSending, setSmsSending] = useState(false);
  const [smsHistory, setSmsHistory] = useState([]); // recent SMS-channel campaigns

  useEffect(() => {
    if (isGeneric && ['campaigns', 'sms', 'whatsapp'].includes(activeTab)) loadCampaigns();
    else if (['campaigns', 'whatsapp'].includes(activeTab)) loadCampaigns();
    if (activeTab === 'sms' && !isGeneric) loadSmsHistory();
    if (activeTab === 'forms') loadSavedForms();
  }, [activeTab, campaignPage, campaignRangeStartTime, campaignRangeEndTime, isGeneric]);

  useEffect(() => { setEditingSequenceId(null); }, [activeTab]);

  const loadCampaigns = async () => {
    const requestId = ++campaignRequest.current;
    try {
      const dateQuery = isGeneric && campaignRangeStart && campaignRangeEnd
        ? `&createdFrom=${encodeURIComponent(campaignRangeStart.toISOString())}&createdTo=${encodeURIComponent(campaignRangeEnd.toISOString())}`
        : '';
      const channel = activeTab === 'whatsapp' ? 'WHATSAPP' : (activeTab === 'sms' ? 'SMS' : 'EMAIL');
      const data = await fetchApi(isGeneric
        ? `/api/marketing/campaigns?paginate=1&page=${campaignPage}&limit=8&channel=${channel}${dateQuery}`
        : `/api/marketing/campaigns?channel=${channel}`);
      if (requestId !== campaignRequest.current) return;
      const items = Array.isArray(data) ? data : data?.items;
      if (isGeneric && data?.pagination) setCampaignPagination(data.pagination);
      // Defensive — older rows may have channel=null (treat as EMAIL).
      setCampaigns(Array.isArray(items)
        ? items.filter(c => isGeneric
          ? !c.channel || ['EMAIL', 'SMS', 'WHATSAPP'].includes(c.channel)
          : (!c.channel && channel === 'EMAIL') || c.channel === channel)
        : []);
    } catch (err) {
      console.error(err);
    }
  };

  const persistSequenceOrder = async (nextCampaigns) => {
    if (!isGeneric || reorderingSequences || nextCampaigns.length < 2) return;
    const previous = campaigns;
    setCampaigns(nextCampaigns);
    setReorderingSequences(true);
    try {
      await fetchApi('/api/marketing/campaigns/reorder', {
        method: 'PUT',
        body: JSON.stringify({ channel: activeSequenceChannel, orderedIds: nextCampaigns.map(campaign => campaign.id) }),
      });
      notify.success('Sequence order saved');
    } catch (error) {
      setCampaigns(previous);
      notify.error(error?.message || 'Failed to reorder sequences');
    } finally {
      setReorderingSequences(false);
    }
  };

  const moveSequence = (index, direction) => {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= displayedCampaigns.length || reorderingSequences) return;
    persistSequenceOrder(arrayMove(displayedCampaigns, index, nextIndex));
  };

  const handleSequenceDragEnd = ({ active, over }) => {
    if (!over || active.id === over.id || reorderingSequences) return;
    const oldIndex = displayedCampaigns.findIndex(campaign => String(campaign.id) === String(active.id));
    const newIndex = displayedCampaigns.findIndex(campaign => String(campaign.id) === String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;
    persistSequenceOrder(arrayMove(displayedCampaigns, oldIndex, newIndex));
  };

  const loadSmsHistory = async () => {
    try {
      const data = await fetchApi('/api/marketing/campaigns?channel=SMS');
      setSmsHistory(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error(err);
    }
  };

  const loadSavedForms = async () => {
    try {
      const data = await fetchApi('/api/marketing/campaigns?channel=FORM');
      setSavedForms(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error(err);
    }
  };

  // ───── Campaign Create + Edit ─────

  const nameWarning = useMemo(() => {
    const trimmed = newCampaignName.trim();
    if (!trimmed) return null;
    if (looksLikeXss(trimmed)) return 'Angle brackets and "javascript:" will be stripped on save.';
    if (trimmed.length >= NAME_MAX) return `Maximum ${NAME_MAX} characters.`;
    return null;
  }, [newCampaignName]);

  const handleCreateCampaign = async (e) => {
    e.preventDefault();
    const trimmed = newCampaignName.trim();
    if (!trimmed) return;
    try {
      await fetchApi('/api/marketing/campaigns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed.slice(0, NAME_MAX), channel: activeTab === 'whatsapp' ? 'WHATSAPP' : 'EMAIL', budget: 0 }),
      });
      setNewCampaignName('');
      setShowCreateCampaign(false);
      notify.success('Campaign created');
      loadCampaigns();
    } catch (err) {
      notify.error('Failed to create campaign');
    }
  };

  const startCreateCampaign = () => {
    if (!isGeneric) {
      setShowCreateCampaign(true);
      return;
    }
    setEditingCampaign({
      id: null,
      name: '',
      status: 'Draft',
      channel: activeTab === 'whatsapp' ? 'WHATSAPP' : (activeTab === 'sms' ? 'SMS' : 'EMAIL'),
      budget: 0,
      scheduledAt: '',
      originalScheduledAt: '',
      subject: '',
      preheader: '',
      body: '',
      audienceFilter: { status: '' },
    });
  };

  const openEditor = async (camp) => {
    let sourceCampaign = camp;
    if (isGeneric && camp?.id) {
      sourceCampaign = await fetchApi(`/api/marketing/campaigns/${camp.id}`, { silent: true }).catch(() => camp);
    }
    // Pull subject/body/preheader out of scheduleFilters JSON (campaigns
    // don't have first-class subject/body columns — this matches the
    // pattern used elsewhere where a side payload rides scheduleFilters).
    let extra = {};
    if (sourceCampaign.scheduleFilters) {
      try { extra = JSON.parse(sourceCampaign.scheduleFilters) || {}; } catch { /* ignore parse errors */ }
    }
    setEditingCampaign({
      id: sourceCampaign.id,
      name: sourceCampaign.name,
      status: sourceCampaign.status,
      sequenceId: sourceCampaign.sequenceId || '',
      scheduleFilters: sourceCampaign.scheduleFilters || '',
      channel: sourceCampaign.channel || 'EMAIL',
      budget: sourceCampaign.budget || 0,
      scheduledAt: sourceCampaign.scheduledAt || '',
      // #610: snapshot the saved scheduledAt so a no-op Save doesn't overwrite
      // the persisted Mon–Fri value with the +1yr placeholder. We compare
      // against this on save and keep the original if the user didn't touch
      // the field. The "today" defaulter is only legal in CREATE mode now.
      originalScheduledAt: sourceCampaign.scheduledAt || '',
      subject: extra.subject || '',
      preheader: extra.preheader || '',
      body: extra.body || '',
      audienceFilter: extra.audienceFilter || { status: '' },
    });
  };

  const saveEditor = async () => {
    if (!editingCampaign) return;
    const trimmedName = (editingCampaign.name || '').trim();
    if (!trimmedName) {
      notify.error('Campaign name is required');
      return;
    }
    try {
      // Persist name + status. Subject / body / preheader / audience filter
      // ride along inside scheduleFilters (TEXT JSON) so we don't need a
      // schema change for richer campaign metadata. Backend's
      // sanitizeJsonForStringColumn (#398/#447 sweep) sanitises every
      // string field in the JSON before storing.
      const filterPayload = {
        subject: editingCampaign.subject || '',
        preheader: editingCampaign.preheader || '',
        body: editingCampaign.body || '',
        audienceFilter: editingCampaign.audienceFilter || {},
      };
      let campaignId = editingCampaign.id;
      if (campaignId) {
        await fetchApi(`/api/marketing/campaigns/${campaignId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: trimmedName.slice(0, NAME_MAX),
            status: editingCampaign.status || 'Draft',
            ...(isGeneric ? { channel: editingCampaign.channel || 'EMAIL' } : {}),
          }),
        });
      } else {
        const created = await fetchApi('/api/marketing/campaigns', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: trimmedName.slice(0, NAME_MAX), channel: isGeneric ? editingCampaign.channel : 'EMAIL', budget: 0 }),
        });
        campaignId = created?.id;
        if (!campaignId) throw new Error('Campaign creation returned no id');
      }
      // #610: preserve the saved scheduledAt when the user didn't touch the
      // picker. Pre-fix, an empty picker fell through to a +1yr placeholder
      // which silently overwrote the saved Mon–Fri value. Now: if the user
      // typed a real date use it; otherwise keep whatever was already on
      // the row (which may itself be empty for a fresh draft, in which case
      // we still need a placeholder so the metadata write succeeds).
      let scheduledAt;
      if (editingCampaign.scheduledAt) {
        scheduledAt = new Date(editingCampaign.scheduledAt).toISOString();
      } else if (editingCampaign.originalScheduledAt) {
        scheduledAt = new Date(editingCampaign.originalScheduledAt).toISOString();
      } else {
        scheduledAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(); // +1yr placeholder, CREATE mode only
      }
      await fetchApi(`/api/marketing/campaigns/${campaignId}/schedule`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scheduledAt, filters: filterPayload }),
      });
      // If user didn't actually schedule it (and there's no pre-existing
      // schedule), immediately pause so it doesn't dispatch on the
      // placeholder date.
      if (!editingCampaign.scheduledAt && !editingCampaign.originalScheduledAt) {
        await fetchApi(`/api/marketing/campaigns/${campaignId}/pause`, { method: 'POST' });
      }
      notify.success('Campaign saved');
      setEditingCampaign(null);
      loadCampaigns();
    } catch (err) {
      notify.error('Failed to save campaign');
    }
  };

  const deleteCampaign = async (id) => {
    const ok = await notify.confirm({
      title: 'Delete campaign?',
      message: 'This permanently removes the campaign and its scheduled metadata.',
      destructive: true,
      confirmText: 'Delete',
    });
    if (!ok) return;
    try {
      await fetchApi(`/api/marketing/campaigns/${id}`, { method: 'DELETE' });
      notify.success('Campaign deleted');
      setSelectedDraftIds(previous => { const next = new Set(previous); next.delete(id); return next; });
      setEditingCampaign(null);
      loadCampaigns();
    } catch {
      notify.error('Failed to delete campaign');
    }
  };

  const deleteSelectedDrafts = async () => {
    if (deletingDrafts || (!allDraftsSelected && selectedDraftIds.size === 0)) return;
    const selectionVersion = draftSelectionVersion.current;
    setDeletingDrafts(true);
    try {
      const dateFilter = campaignRangeStart && campaignRangeEnd
        ? { createdFrom: campaignRangeStart.toISOString(), createdTo: campaignRangeEnd.toISOString() }
        : {};
      let count = selectedDraftIds.size;
      if (allDraftsSelected) {
        const dateQuery = Object.entries(dateFilter).map(([key, value]) => `&${key}=${encodeURIComponent(value)}`).join('');
        const data = await fetchApi(`/api/marketing/campaigns?paginate=1&page=1&limit=1&channel=${activeSequenceChannel}&status=Draft${dateQuery}`);
        count = data?.pagination?.total || 0;
      }
      if (selectionVersion !== draftSelectionVersion.current) return;
      if (count === 0) {
        clearDraftSelection();
        setSelectingDrafts(false);
        loadCampaigns();
        return;
      }
      const ok = await notify.confirm({
        title: `Delete ${count} Draft sequence${count === 1 ? '' : 's'}?`,
        message: `This permanently removes the selected Draft ${activeSequenceLabel} sequences. Running, scheduled, and completed sequences are excluded.`,
        destructive: true,
        confirmText: `Delete ${count}`,
      });
      if (!ok || selectionVersion !== draftSelectionVersion.current) return;
      const result = await fetchApi('/api/marketing/campaigns/bulk', {
        method: 'DELETE',
        body: JSON.stringify(allDraftsSelected
          ? { allDrafts: true, channel: activeSequenceChannel, ...dateFilter }
          : { ids: [...selectedDraftIds], channel: activeSequenceChannel }),
      });
      notify.success(`${result.deleted} Draft sequence${result.deleted === 1 ? '' : 's'} deleted`);
      clearDraftSelection();
      setSelectingDrafts(false);
      if (campaignPage !== 1) setCampaignPage(1);
      else loadCampaigns();
    } catch (error) {
      notify.error(error?.body?.error || 'Failed to delete Draft sequences');
    } finally {
      setDeletingDrafts(false);
    }
  };

  const pauseCampaign = async (campaign) => {
    try {
      await fetchApi(`/api/marketing/campaigns/${campaign.id}/pause`, { method: 'POST' });
      // Keep the card in its current position. Refetching here caused the
      // backend's updated-at ordering to move the toggled sequence to the top.
      setCampaigns(current => current.map(item => item.id === campaign.id
        ? { ...item, status: 'Draft' }
        : item));
      notify.success('Campaign paused');
    } catch {
      notify.error('Failed to pause campaign');
    }
  };

  const playCampaign = async (campaign) => {
    try {
      await fetchApi(`/api/marketing/campaigns/${campaign.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'Active', sequenceId: campaign.sequenceId || null }),
      });
      if (campaign.sequenceId) {
        await fetchApi(`/api/sequences/${campaign.sequenceId}/toggle`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ isActive: true }),
        });
      }
      // Activate in place for Email, SMS and WhatsApp. A list refetch sorts
      // the freshly updated row first, which made the card jump to the top.
      setCampaigns(current => current.map(item => item.id === campaign.id
        ? { ...item, status: 'Active' }
        : item));
      notify.success('Campaign activated');
    } catch {
      notify.error('Failed to activate campaign');
    }
  };

  const changeAllSequenceStatuses = async (status) => {
    if (!isGeneric || bulkStatusPending) return;
    const activating = status === 'Active';
    const action = activating ? 'Activate' : 'Deactivate';
    const confirmed = await notify.confirm({
      title: `${action} all ${activeSequenceDisplayLabel} sequences?`,
      message: `This will ${action.toLowerCase()} every ${activeSequenceDisplayLabel} sequence across all pages. Other sequence channels are not affected.`,
      confirmText: `${action} all`,
      destructive: !activating,
    });
    if (!confirmed) return;
    setBulkStatusPending(true);
    try {
      const result = await fetchApi('/api/marketing/campaigns/bulk-status', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: activeSequenceChannel, status }),
      });
      const count = Number(result?.updated) || 0;
      notify.success(`${count} ${activeSequenceDisplayLabel} sequence${count === 1 ? '' : 's'} ${activating ? 'activated' : 'deactivated'}`);
      loadCampaigns();
    } catch (error) {
      notify.error(error?.body?.error || `Failed to ${action.toLowerCase()} ${activeSequenceDisplayLabel} sequences`);
    } finally {
      setBulkStatusPending(false);
    }
  };

  const copyCampaign = async (campaign) => {
    try {
      const metadata = parseCampaignMetadata(campaign);
      const created = await fetchApi('/api/marketing/campaigns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `${campaign.name} Copy`.slice(0, NAME_MAX),
          channel: campaign.channel || 'EMAIL',
          budget: campaign.budget || 0,
          sequenceId: campaign.sequenceId || null,
        }),
      });
      if (created?.id && Object.keys(metadata).length) {
        await fetchApi(`/api/marketing/campaigns/${created.id}/schedule`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scheduledAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
            filters: metadata,
          }),
        });
        await fetchApi(`/api/marketing/campaigns/${created.id}/pause`, { method: 'POST' });
      }
      notify.success('Campaign copied');
      loadCampaigns();
    } catch {
      notify.error('Failed to copy campaign');
    }
  };

  const sendCampaignNow = async () => {
    if (!editingCampaign) return;
    const ok = await notify.confirm({
      title: 'Send now?',
      message: `This dispatches "${editingCampaign.name}" to the selected audience immediately.`,
      confirmText: 'Send Now',
    });
    if (!ok) return;
    try {
      await fetchApi(`/api/marketing/campaigns/${editingCampaign.id}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filters: editingCampaign.audienceFilter || {} }),
      });
      notify.success('Campaign dispatched');
      setEditingCampaign(null);
      loadCampaigns();
    } catch (err) {
      notify.error('Failed to send campaign');
    }
  };

  // ───── SMS Blast (#502) ─────
  // #516: posts ONCE to /send-bulk; the route walks the recipient array
  // server-side. Was N HTTP round-trips client-side previously. Single-
  // recipient case still works (back-compat: parseSmsRecipients accepts
  // either a comma-separated string OR an array).
  const handleSendSmsBlast = async (e) => {
    e.preventDefault();
    const to = smsTo.trim();
    const body = smsBody.trim();
    if (!to || !body) {
      notify.error('Recipient and message body are required');
      return;
    }
    const recipients = to.split(/[,\s\n]+/).map(s => s.trim()).filter(Boolean);
    setSmsSending(true);
    try {
      const result = await fetchApi('/api/sms/send-bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: recipients, body }),
      });
      const sent = result?.totalSent ?? 0;
      const failed = result?.totalFailed ?? 0;
      if (sent > 0) {
        notify.success(`SMS sent: ${sent} OK${failed ? `, ${failed} failed` : ''}`);
      } else if (failed > 0) {
        notify.error(`SMS send failed: 0 of ${recipients.length} delivered`);
      } else {
        notify.success(`SMS queued for ${recipients.length}`);
      }
      setSmsTo('');
      setSmsBody('');
      loadSmsHistory();
    } catch (err) {
      notify.error(err?.message || 'Failed to send SMS — check provider config under Channels.');
    } finally {
      setSmsSending(false);
    }
  };

  // ───── Embedded Forms (#499 / #500 / #504) ─────

  const embedCode = useMemo(() => {
    return `<form action="${API_ENDPOINT}" method="POST" style="display: flex; flex-direction: column; gap: 1rem; font-family: sans-serif; max-width: 400px; padding: 2rem; border-radius: 8px; box-shadow: 0 4px 6px -1px rgb(0 0 0 / 0.1);">
  <h3 style="margin: 0; font-size: 1.25rem; font-weight: 600; color: #1e293b;">${formName}</h3>
  <input type="hidden" name="formId" value="${formId}" />
${fields.map(f => {
      const inputType = FIELD_TYPE_MAP[f.name] || 'text';
      const placeholder = f.placeholder ? ` placeholder="${f.placeholder}"` : '';
      const required = f.required ? ' required' : '';
      const inputmode = inputType === 'tel' ? ' inputmode="tel"' : '';
      return `  <div style="display: flex; flex-direction: column; gap: 0.25rem;">
    <label style="font-size: 0.875rem; font-weight: 500; color: #475569;">${f.label}</label>
    <input type="${inputType}" name="${f.name}"${required}${placeholder}${inputmode} style="padding: 0.75rem; border: 1px solid #cbd5e1; border-radius: 0.375rem; outline: none;" />
  </div>`;
    }).join('\n')}
  <button type="submit" style="margin-top: 0.5rem; padding: 0.75rem; background-color: #3b82f6; color: white; font-weight: 600; border: none; border-radius: 0.375rem; cursor: pointer;">Submit Request</button>
</form>`;
  }, [formName, formId, fields]);

  const copyToClipboard = () => {
    navigator.clipboard.writeText(embedCode).then(() => {
      setCopied(true);
      notify.success('Snippet copied to clipboard');
      setTimeout(() => setCopied(false), 2000);
    }, () => notify.error('Copy failed — your browser blocked clipboard access.'));
  };

  const addField = () => {
    // #504: new fields default to a generic text type, not whatever the
    // last field was. Auto-suggest a name from unused options if any.
    const usedNames = new Set(fields.map(f => f.name));
    const candidate = ['full_name', 'email', 'phone', 'company_name'].find(n => !usedNames.has(n)) || 'full_name';
    setFields([...fields, {
      id: Date.now(),
      name: candidate,
      label: FIELD_LABEL_MAP[candidate] || 'Field',
      required: false,
      placeholder: '',
    }]);
  };

  const updateField = (idx, patch) => {
    const next = [...fields];
    next[idx] = { ...next[idx], ...patch };
    // If the user picked a new name and didn't customise the label, sync it.
    if (patch.name && next[idx].label === (FIELD_LABEL_MAP[fields[idx].name] || fields[idx].label)) {
      next[idx].label = FIELD_LABEL_MAP[patch.name] || next[idx].label;
    }
    setFields(next);
  };

  const removeField = (id) => setFields(fields.filter(f => f.id !== id));

  const newForm = () => {
    setFormName('My Contact Form');
    setFields([{ id: Date.now(), name: 'full_name', label: 'Full Name', required: true, placeholder: '' }]);
    setFormId(generateFormId());
    setLoadedFormCampaignId(null);
  };

  const saveForm = async () => {
    const trimmed = (formName || '').trim();
    if (!trimmed) {
      notify.error('Form name is required');
      return;
    }
    if (fields.length === 0) {
      notify.error('Add at least one field before saving');
      return;
    }
    try {
      const filterPayload = { formId, fields };
      const placeholderScheduledAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();

      if (loadedFormCampaignId) {
        // Update existing
        await fetchApi(`/api/marketing/campaigns/${loadedFormCampaignId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: trimmed.slice(0, NAME_MAX) }),
        });
        await fetchApi(`/api/marketing/campaigns/${loadedFormCampaignId}/schedule`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scheduledAt: placeholderScheduledAt, filters: filterPayload }),
        });
        await fetchApi(`/api/marketing/campaigns/${loadedFormCampaignId}/pause`, { method: 'POST' });
        notify.success('Form updated');
      } else {
        // Create new — note channel='FORM' lives in the same Campaign
        // table as Email/SMS, but is filtered out of the campaign UI by
        // the channel=EMAIL list call above.
        const created = await fetchApi('/api/marketing/campaigns', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: trimmed.slice(0, NAME_MAX), channel: 'FORM', budget: 0 }),
        });
        if (created && created.id) {
          await fetchApi(`/api/marketing/campaigns/${created.id}/schedule`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ scheduledAt: placeholderScheduledAt, filters: filterPayload }),
          });
          await fetchApi(`/api/marketing/campaigns/${created.id}/pause`, { method: 'POST' });
          setLoadedFormCampaignId(created.id);
        }
        notify.success('Form saved');
      }
      loadSavedForms();
    } catch (err) {
      notify.error('Failed to save form');
    }
  };

  const loadForm = (savedRow) => {
    let payload = {};
    try { payload = JSON.parse(savedRow.scheduleFilters || '{}') || {}; } catch { /* ignore */ }
    setFormName(savedRow.name || 'Untitled Form');
    setFormId(payload.formId || generateFormId());
    const loadedFields = Array.isArray(payload.fields) && payload.fields.length > 0
      ? payload.fields.map((f, i) => ({
        id: f.id || (Date.now() + i),
        name: f.name || 'full_name',
        label: f.label || FIELD_LABEL_MAP[f.name] || 'Field',
        required: !!f.required,
        placeholder: f.placeholder || '',
      }))
      : [{ id: Date.now(), name: 'full_name', label: 'Full Name', required: true, placeholder: '' }];
    setFields(loadedFields);
    setLoadedFormCampaignId(savedRow.id);
    notify.info(`Loaded "${savedRow.name}"`);
  };

  const deleteForm = async (id, name) => {
    const ok = await notify.confirm({
      title: 'Delete form?',
      message: `This permanently removes "${name}". Existing snippets in the wild will continue to submit but the form definition will be gone.`,
      destructive: true,
      confirmText: 'Delete',
    });
    if (!ok) return;
    try {
      await fetchApi(`/api/marketing/campaigns/${id}`, { method: 'DELETE' });
      notify.success('Form deleted');
      if (loadedFormCampaignId === id) newForm();
      loadSavedForms();
    } catch {
      notify.error('Failed to delete form');
    }
  };

  const leaveSequenceBuilder = async (action) => {
    if (sequenceBuilderOpen && sequenceBuilderDirty) {
      const discard = await confirmSequenceDiscard(notify);
      if (!discard) return;
    }
    setSequenceBuilderDirty(false);
    action();
  };

  const showSavedSequences = () => leaveSequenceBuilder(() => {
    setSequenceBuilderOpen(false);
    setEditingSequenceId(null);
  });

  const selectMarketingTab = tab => leaveSequenceBuilder(() => {
    const opensGenericSequenceBuilder = isGeneric
      && ['campaigns', 'sms', 'whatsapp'].includes(tab)
      && tab !== activeTab;
    if (tab === 'templates') {
      templateChannelForView.current = activeTab === 'whatsapp' ? 'WHATSAPP' : (activeTab === 'sms' ? 'SMS' : 'EMAIL');
    }
    clearDraftSelection();
    setSelectingDrafts(false);
    setCampaignPage(1);
    setActiveTab(tab);
    if (!initialTab) {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', tab);
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    }
    setSequenceBuilderOpen(opensGenericSequenceBuilder);
    setEditingSequenceId(null);
  });

  // ───── Render ─────
  if (editingCampaign && isGeneric) {
    return (
      <GenericCampaignWizard
        campaign={editingCampaign}
        onClose={() => setEditingCampaign(null)}
        onSaved={() => { setEditingCampaign(null); loadCampaigns(); }}
      />
    );
  }

  const wellnessWhatsAppView = !isGeneric && activeTab === 'whatsapp';

  return (
    <div
      className={`marketing-page${tenant?.vertical === 'wellness' && activeTab === 'whatsapp' ? ' wellness-wa-campaigns' : ''}${isGeneric ? ' marketing-page--generic' : ''}${isGenericSequencePage ? ' marketing-page--generic-sequence' : ''}${isGeneric && activeTab === 'templates' ? ' marketing-page--generic-templates' : ''}`}
      style={{
        padding: '2rem',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        animation: 'fadeIn 0.5s ease-out',
        ...(isGeneric ? { width: '100%', maxWidth: '100%', minWidth: 0, boxSizing: 'border-box', overflowX: 'hidden' } : {}),
      }}
    >
      {isGeneric && <SequenceUnsavedChangesGuard active={sequenceBuilderOpen && sequenceBuilderDirty} notify={notify} onDiscard={() => setSequenceBuilderDirty(false)} />}
      <header className="marketing-page__header" style={{ marginBottom: '0.75rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
            <h1 style={{ fontSize: '2rem', fontWeight: 'bold' }}>{wellnessWhatsAppView ? 'WhatsApp Campaigns' : pageTitle}</h1>
            {isGeneric ? (
              <SettingsHelp label="Marketing Sequences">
                Manage outbound campaigns and inbound lead capture forms.
              </SettingsHelp>
            ) : null}
          </div>
          {!isGeneric ? (
            <p style={{ color: 'var(--text-secondary)', marginTop: '0.25rem' }}>{wellnessWhatsAppView ? 'Create and manage WhatsApp campaigns for your wellness practice.' : 'Manage outbound campaigns and inbound lead capture forms.'}</p>
          ) : null}
        </div>

        {/* #487: tab strip becomes overflow-x: auto on narrow viewports
            with a fade gradient on the right edge as a scroll cue. The
            wrapper handles the gradient overlay; the inner container does
            the scrolling. flex-wrap kicks in as a secondary fallback when
            there's enough vertical space. */}
        <div style={{ display: initialTab ? 'none' : 'flex', alignItems: 'center', gap: '2rem', maxWidth: '100%' }}>
          {isGeneric && (
            <div style={{ background: 'var(--subtle-bg)', borderRadius: '8px', padding: '0.25rem' }}>
              <button
                type="button"
                onClick={() => selectMarketingTab('templates')}
                style={tabButtonStyle(activeTab === 'templates', 'var(--primary-color, var(--accent-color))')}
              >
                Templates
              </button>
            </div>
          )}
          <div style={{ position: 'relative', maxWidth: '100%' }}>
            <div
            data-marketing-tabs
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              background: 'var(--subtle-bg)',
              borderRadius: '8px',
              padding: '0.25rem',
              overflowX: 'auto',
              scrollbarWidth: 'thin',
              maxWidth: '100%',
            }}
          >
            {MARKETING_TABS.filter((tab) => tab.key !== 'templates' && (!tab.hidden || (isGeneric && ['sms'].includes(tab.key))) && !(isGeneric && tab.key === 'forms') && (!tab.genericOnly || isGeneric)).map((tab) => (
              <button
                key={tab.key}
                onClick={() => selectMarketingTab(tab.key)}
                style={tabButtonStyle(activeTab === tab.key, tab.color)}
              >
                {isGeneric && tab.genericLabel ? tab.genericLabel : tab.label}
              </button>
            ))}
            {isGeneric && (
              <button
                type="button"
                onClick={() => selectMarketingTab('webhooks')}
                style={tabButtonStyle(activeTab === 'webhooks', 'var(--primary-color, var(--accent-color))')}
              >
                Webhooks
              </button>
            )}
          </div>
          {/* Right-edge fade scroll cue — purely decorative, pointer-events:none */}
          <div
            aria-hidden="true"
            style={{
              position: 'absolute', top: 0, right: 0, bottom: 0, width: '24px',
              background: 'linear-gradient(to left, var(--subtle-bg), transparent)',
              pointerEvents: 'none', borderRadius: '0 8px 8px 0',
            }}
          />
          </div>
        </div>
      </header>

      {/* ─── Email Campaigns Tab ─── */}
      {(activeTab === 'campaigns' || activeTab === 'whatsapp' || (isGeneric && activeTab === 'sms')) && (
        <div className="marketing-page__sequence-surface" style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
          {isGeneric && sequenceBuilderOpen && activeTab === 'whatsapp' && <GenericWhatsAppTriggerMappings
            campaigns={campaigns}
            editCampaignId={editingSequenceId}
            onEditLoaded={() => setEditingSequenceId(null)}
            onDirty={() => setSequenceBuilderDirty(true)}
            onViewSequences={showSavedSequences}
            onConfigure={hasPermission('settings', 'manage') ? () => setChannelConfigOpen('whatsapp') : undefined}
            onSaved={() => { setSequenceBuilderDirty(false); setSequenceBuilderOpen(false); setEditingSequenceId(null); loadCampaigns(); }}
          />}
          {isGeneric && sequenceBuilderOpen && activeTab === 'campaigns' && <GenericChannelTriggerMappings channel="EMAIL" campaigns={campaigns} editCampaignId={editingSequenceId} onEditLoaded={() => setEditingSequenceId(null)} onDirty={() => setSequenceBuilderDirty(true)} onViewSequences={showSavedSequences} onSaved={() => { setSequenceBuilderDirty(false); setSequenceBuilderOpen(false); setEditingSequenceId(null); loadCampaigns(); }} />}
          {isGeneric && sequenceBuilderOpen && activeTab === 'sms' && <GenericChannelTriggerMappings channel="SMS" campaigns={campaigns} editCampaignId={editingSequenceId} onEditLoaded={() => setEditingSequenceId(null)} onDirty={() => setSequenceBuilderDirty(true)} onViewSequences={showSavedSequences} onConfigure={hasPermission('settings', 'manage') ? () => setChannelConfigOpen('sms') : undefined} onSaved={() => { setSequenceBuilderDirty(false); setSequenceBuilderOpen(false); setEditingSequenceId(null); loadCampaigns(); }} />}
          {isGeneric && !sequenceBuilderOpen && <div className="marketing-sequence-actions--generic" style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginBottom: '1.25rem' }}>
            <button
              type="button"
              className="btn-secondary"
              aria-label={`Activate all ${activeSequenceDisplayLabel} sequences`}
              disabled={bulkStatusPending || displayedCampaigns.length === 0}
              onClick={() => changeAllSequenceStatuses('Active')}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
            >
              <Play size={15} /> {bulkStatusPending ? 'Updating…' : 'Activate All'}
            </button>
            <button
              type="button"
              className="btn-secondary"
              aria-label={`Deactivate all ${activeSequenceDisplayLabel} sequences`}
              disabled={bulkStatusPending || displayedCampaigns.length === 0}
              onClick={() => changeAllSequenceStatuses('Draft')}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
            >
              <Pause size={15} /> {bulkStatusPending ? 'Updating…' : 'Deactivate All'}
            </button>
            {['sms', 'whatsapp'].includes(activeTab) && hasPermission('settings', 'manage') && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setChannelConfigOpen(activeTab)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
              >
                <Settings2 size={15} /> Configure {activeTab === 'sms' ? 'SMS' : 'WhatsApp'}
              </button>
            )}
            <button type="button" className="btn-primary" onClick={() => { setSequenceBuilderDirty(false); setEditingSequenceId(null); setSequenceBuilderOpen(true); }} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
              <Plus size={16} /> Add a condition
            </button>
          </div>}
          {(!isGeneric || !sequenceBuilderOpen) && <div className="marketing-sequence-scroll-region">
          {!isGeneric && !sequenceBuilderOpen && <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1.5rem' }}>
            {!isGeneric && (campaigns.length > 0 ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <DateRangeFilter value={campaignDateFilter} onChange={(value) => { setCampaignDateFilter(value); if (isGeneric) { setCampaignPage(1); clearDraftSelection(); } }} label="Filter by created date" />
                    {displayedCampaigns.length !== campaigns.length && (
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                    {displayedCampaigns.length} of {campaigns.length}
                  </span>
                )}
              </div>
              ) : <span />)}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              {!isGeneric && (
                <button className="btn-primary" onClick={startCreateCampaign} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <Plus size={18} /> Create Campaign
                </button>
              )}
            </div>
          </div>}

          {isGeneric && selectingDrafts && (
            <div role="group" aria-label="Draft sequence selection" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1.25rem', padding: '0.7rem 0.85rem', border: '1px solid var(--border-color)', borderRadius: '10px', background: 'var(--subtle-bg-2)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: '0.84rem' }}>{allDraftsSelected ? 'All Drafts selected' : `${selectedDraftIds.size} selected`}</strong>
                <span style={{ color: 'var(--text-secondary)', fontSize: '0.78rem' }}>Draft {activeSequenceLabel} sequences only</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                <button type="button" className="btn-secondary" disabled={pageDraftIds.length === 0 || deletingDrafts} onClick={togglePageDrafts} aria-pressed={pageDraftsSelected && !allDraftsSelected} style={{ fontSize: '0.78rem' }}>
                  {pageDraftsSelected && !allDraftsSelected ? 'Clear page' : 'Select page'}
                </button>
                <button type="button" className="btn-secondary" disabled={deletingDrafts} onClick={() => { if (allDraftsSelected) clearDraftSelection(); else { setSelectedDraftIds(new Set()); setAllDraftsSelected(true); } }} aria-pressed={allDraftsSelected} title={allDraftsSelected ? 'Clear the Draft selection across all pages' : `Select every Draft ${activeSequenceLabel} sequence across all pages`} style={{ fontSize: '0.78rem' }}>
                  {allDraftsSelected ? 'Clear all Drafts' : 'Select all Drafts'}
                </button>
                <button type="button" className="btn-secondary" onClick={() => { clearDraftSelection(); setSelectingDrafts(false); }} disabled={deletingDrafts} style={{ fontSize: '0.78rem' }}>Done</button>
                <button type="button" onClick={deleteSelectedDrafts} disabled={deletingDrafts || (!allDraftsSelected && selectedDraftIds.size === 0)} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.48rem 0.7rem', borderRadius: '7px', border: '1px solid #dc2626', background: '#dc2626', color: '#fff', cursor: deletingDrafts || (!allDraftsSelected && selectedDraftIds.size === 0) ? 'not-allowed' : 'pointer', opacity: deletingDrafts || (!allDraftsSelected && selectedDraftIds.size === 0) ? 0.5 : 1, fontSize: '0.78rem', fontWeight: 600 }}>
                  <Trash2 size={14} /> {deletingDrafts ? 'Deleting…' : 'Delete selected'}
                </button>
              </div>
            </div>
          )}

          {(!isGeneric || !sequenceBuilderOpen) && <DndContext sensors={sequenceSensors} collisionDetection={closestCenter} onDragEnd={handleSequenceDragEnd}>
            <SortableContext items={displayedCampaigns.map(campaign => String(campaign.id))} strategy={rectSortingStrategy}>
            <div className="marketing-campaign-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(350px, 1fr))', gap: '1.5rem' }}>
            {displayedCampaigns.map((camp, index) => isGeneric ? (
              <GenericCampaignCard
                key={camp.id}
                campaign={camp}
                onOpen={() => { setSequenceBuilderDirty(false); setEditingSequenceId(camp.id); setSequenceBuilderOpen(true); }}
                onPause={() => pauseCampaign(camp)}
                onPlay={() => playCampaign(camp)}
                onCopy={() => copyCampaign(camp)}
                onDelete={() => deleteCampaign(camp.id)}
                selected={camp.status === 'Draft' && (camp.channel || 'EMAIL') === activeSequenceChannel && (allDraftsSelected || selectedDraftIds.has(camp.id))}
                selectionMode={selectingDrafts}
                selectionDisabled={deletingDrafts}
                onSelect={() => {
                  setAllDraftsSelected(false);
                  setSelectedDraftIds(previous => {
                    const next = new Set(allDraftsSelected ? pageDraftIds : previous);
                    if (next.has(camp.id)) next.delete(camp.id);
                    else next.add(camp.id);
                    return next;
                  });
                }}
                entityLabel="sequence"
                orderIndex={index}
                orderTotal={displayedCampaigns.length}
                orderDisabled={reorderingSequences || selectingDrafts}
                onMoveOrder={moveSequence}
              />
            ) : (
              // #495: card is now a button so click + keyboard (Enter/Space)
              // both open the editor. role=button + tabIndex make it
              // discoverable by accessibility tooling.
              <div
                key={camp.id}
                className="card campaign-card"
                role="button"
                tabIndex={0}
                onClick={() => openEditor(camp)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openEditor(camp); } }}
                style={{ padding: '1.5rem', cursor: 'pointer' }}
                aria-label={`Edit campaign ${camp.name}`}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', minWidth: 0 }}>
                    <div style={{ background: 'rgba(59, 130, 246, 0.1)', padding: '0.6rem', borderRadius: '8px', color: '#3b82f6', flexShrink: 0 }}>
                      <Megaphone size={20} />
                    </div>
                    <h3 style={{ fontSize: '1.125rem', fontWeight: 'bold', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{camp.name}</h3>
                  </div>
                  <span style={{ fontSize: '0.75rem', padding: '0.2rem 0.6rem', background: 'var(--subtle-bg-3)', borderRadius: '12px', flexShrink: 0 }}>{camp.status}</span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '1rem', marginTop: '1.5rem' }}>
                  <Stat icon={Send} value={camp.sent} label="Sent" />
                  <Stat icon={BarChart} value={`${camp.opened}%`} label="Open Rate" />
                  <Stat icon={MousePointerClick} value={`${camp.clicked}%`} label="Click Rate" />
                </div>
                <div style={{ marginTop: '1rem', fontSize: '0.75rem', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <Edit3 size={12} /> Click to edit
                </div>
              </div>
            ))}

            {campaigns.length === 0 && !isGeneric && (
              <div style={{ gridColumn: '1 / -1', padding: '4rem', textAlign: 'center', background: 'var(--subtle-bg-2)', borderRadius: '12px', border: '1px dashed var(--border-color)' }}>
                <Megaphone size={48} color="var(--text-secondary)" style={{ opacity: 0.3, margin: '0 auto 1rem' }} />
                <h3 style={{ fontSize: '1.25rem', fontWeight: '600', marginBottom: '0.5rem' }}>{isGeneric ? 'No sequences found' : 'No campaigns found'}</h3>
                <p style={{ color: 'var(--text-secondary)' }}>{isGeneric
                  ? activeTab === 'whatsapp'
                    ? 'Choose a trigger and an approved WhatsApp template above, then save to create and activate the sequence.'
                    : `Choose a trigger and ${activeTab === 'sms' ? 'SMS' : 'email'} template above, then save to create and activate the sequence.`
                  : activeTab === 'whatsapp'
                    ? 'Create your first WhatsApp campaign to start reaching patients.'
                    : 'Launch your first email campaign to start tracking engagement.'}</p>
              </div>
            )}
            {isGeneric && displayedCampaigns.length === 0 && (
              <div role="status" aria-label="Empty sequence list" style={{ gridColumn: '1 / -1', padding: '4rem', textAlign: 'center', background: 'var(--subtle-bg-2)', borderRadius: '12px', border: '1px dashed var(--border-color)' }}>
                <Megaphone size={48} color="var(--text-secondary)" style={{ opacity: 0.3, margin: '0 auto 1rem' }} />
                <h3 style={{ fontSize: '1.25rem', fontWeight: '600' }}>
                  {`No ${activeTab === 'sms' ? 'SMS' : activeTab === 'whatsapp' ? 'WhatsApp' : 'Email'} sequence available.`}
                </h3>
              </div>
            )}
            </div>
            </SortableContext>
          </DndContext>}
          {isGeneric && !sequenceBuilderOpen && campaignPagination.totalPages > 1 && (
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', padding: '1.25rem 0 0.25rem' }}>
              <button type="button" className="btn-secondary" disabled={campaignPage <= 1} onClick={() => setCampaignPage((page) => Math.max(1, page - 1))}>Previous</button>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Page {campaignPage} of {campaignPagination.totalPages}</span>
              <button type="button" className="btn-secondary" disabled={campaignPage >= campaignPagination.totalPages} onClick={() => setCampaignPage((page) => Math.min(campaignPagination.totalPages, page + 1))}>Next</button>
            </div>
          )}
          </div>}
        </div>
      )}

      {/* ─── Create Campaign Modal (#501 validation) ─── */}
      {showCreateCampaign && !isGeneric && (
        <div style={modalBackdropStyle}>
          <form role="dialog" aria-label="Create campaign" className="card modal" onSubmit={handleCreateCampaign} style={{ padding: '2.5rem', width: '500px', maxWidth: '95vw', border: '1px solid var(--border-color)', boxShadow: '0 25px 50px rgba(0,0,0,0.8)' }}>
            <h3 style={{ fontSize: '1.25rem', fontWeight: 'bold', marginBottom: '1.5rem' }}>Create New Campaign</h3>
            <div style={{ marginBottom: '1.5rem' }}>
              <label style={{ display: 'block', marginBottom: '0.5rem', fontSize: '0.875rem', color: 'var(--text-secondary)' }}>Campaign Name</label>
              <input
                type="text"
                required
                autoFocus
                maxLength={NAME_MAX}
                className="input-field"
                value={newCampaignName}
                onChange={e => setNewCampaignName(e.target.value)}
                placeholder="e.g. Q4 Product Launch"
                aria-describedby="new-campaign-name-hint"
              />
              <div id="new-campaign-name-hint" style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.4rem', fontSize: '0.75rem', color: nameWarning ? '#f59e0b' : 'var(--text-secondary)' }}>
                <span>{nameWarning || 'Letters, numbers, spaces. Max 100 chars.'}</span>
                <span>{newCampaignName.length}/{NAME_MAX}</span>
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '1rem' }}>
              <button type="button" onClick={() => { setShowCreateCampaign(false); setNewCampaignName(''); }} style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={!newCampaignName.trim()}>Create Campaign</button>
            </div>
          </form>
        </div>
      )}

      {/* ─── Campaign Editor Modal (#495) ─── */}
      {activeTab === 'templates' && isGeneric && <GenericCampaignTemplates initialChannel={templateChannelForView.current} />}
      {activeTab === 'webhooks' && isGeneric && <GenericWebhookManager />}
      {isGeneric && channelConfigOpen && (
        <div style={channelConfigBackdropStyle} onClick={() => setChannelConfigOpen(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={channelConfigOpen === 'sms' ? 'messaging-config-title' : undefined}
            aria-label={channelConfigOpen === 'whatsapp' ? 'Configure WhatsApp' : undefined}
            className={`modal marketing-channel-config-dialog${channelConfigOpen === 'whatsapp' ? ' marketing-channel-config-dialog--whatsapp' : ''}`}
            onClick={(event) => event.stopPropagation()}
            style={{ width: 'min(900px, 96vw)', maxHeight: channelConfigOpen === 'sms' ? 'none' : '92vh', overflowY: channelConfigOpen === 'sms' ? 'visible' : 'auto', padding: '1.25rem', border: '1px solid var(--border-color)', borderRadius: 16, background: 'var(--modal-bg)', color: 'var(--text-primary)', opacity: 1, backdropFilter: 'none', WebkitBackdropFilter: 'none', boxShadow: '0 25px 50px rgba(0,0,0,0.35)' }}
          >
            {channelConfigOpen === 'sms' ? (
              <div className="marketing-channel-config-dialog__header" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1rem', marginBottom: '1rem' }}>
                <div>
                  <h2 id="messaging-config-title" style={{ margin: 0, fontSize: '1.3rem' }}>Configure SMS</h2>
                  <p style={{ margin: '0.35rem 0 0', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                    Connect the SMS channel used by your Generic CRM sequences.
                  </p>
                </div>
                <button type="button" className="btn-secondary" onClick={() => setChannelConfigOpen(null)} aria-label="Close SMS configuration" style={{ padding: '0.45rem' }}>
                  <X size={18} />
                </button>
              </div>
            ) : (
              <button type="button" className="btn-secondary marketing-channel-config-dialog__close" onClick={() => setChannelConfigOpen(null)} aria-label="Close WhatsApp configuration" style={{ padding: '0.45rem' }}>
                <X size={18} />
              </button>
            )}
            <div className="marketing-channel-config-dialog__body">
              {channelConfigOpen === 'sms' ? <TwilioSettingsCard embedded hideIntro /> : <WhatsAppMetaConfigCard embedded onCancel={() => setChannelConfigOpen(null)} />}
            </div>
          </div>
        </div>
      )}
      {editingCampaign && !isGeneric && (
        <div style={modalBackdropStyle} onClick={() => setEditingCampaign(null)}>
          <div role="dialog" aria-label={editingCampaign.id ? 'Edit campaign' : 'Create campaign'} className="card modal" onClick={(e) => e.stopPropagation()} style={{ padding: '2rem', width: '720px', maxWidth: '95vw', maxHeight: '90vh', overflowY: 'auto', border: '1px solid var(--border-color)', boxShadow: '0 25px 50px rgba(0,0,0,0.8)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
              <h3 style={{ fontSize: '1.25rem', fontWeight: 'bold' }}>{editingCampaign.id ? 'Edit Campaign' : 'Create New Campaign'}</h3>
              <button type="button" onClick={() => setEditingCampaign(null)} aria-label="Close" style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)' }}>
                <X size={20} />
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginBottom: '1rem' }}>
              <div>
                <label style={fieldLabelStyle}>Campaign Name</label>
                <input
                  type="text"
                  required
                  autoFocus={!editingCampaign.id}
                  className="input-field"
                  maxLength={NAME_MAX}
                  value={editingCampaign.name}
                  onChange={e => setEditingCampaign({ ...editingCampaign, name: e.target.value })}
                  placeholder="e.g. Q4 Product Launch"
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.4rem', fontSize: '0.75rem', color: looksLikeXss(editingCampaign.name || '') ? '#f59e0b' : 'var(--text-secondary)' }}>
                  <span>{looksLikeXss(editingCampaign.name || '') ? 'Angle brackets and "javascript:" will be stripped on save.' : 'Letters, numbers, spaces. Max 100 chars.'}</span>
                  <span>{(editingCampaign.name || '').length}/{NAME_MAX}</span>
                </div>
              </div>
              <div>
                <label style={fieldLabelStyle}>Status</label>
                <select
                  className="input-field"
                  value={editingCampaign.status}
                  onChange={e => setEditingCampaign({
                    ...editingCampaign,
                    status: e.target.value,
                    ...(isGeneric && e.target.value !== 'Scheduled' ? { scheduledAt: '' } : {}),
                  })}
                >
                  <option value="Draft">Draft</option>
                  <option value="Scheduled">Scheduled</option>
                  <option value="Active">Active</option>
                  <option value="Completed">Completed</option>
                </select>
              </div>
            </div>

            <div style={{ marginBottom: '1rem' }}>
              <label style={fieldLabelStyle}>Subject Line</label>
              <input
                type="text"
                className="input-field"
                maxLength={200}
                value={editingCampaign.subject}
                onChange={e => setEditingCampaign({ ...editingCampaign, subject: e.target.value })}
                placeholder="The first line your recipients see in their inbox"
              />
            </div>

            {isGeneric && (
              <div style={{ marginBottom: '1rem' }}>
                <label style={fieldLabelStyle}>Campaign Channel</label>
                <select
                  className="input-field"
                  value={editingCampaign.channel || 'EMAIL'}
                  onChange={e => setEditingCampaign({ ...editingCampaign, channel: e.target.value })}
                >
                  <option value="EMAIL">Email</option>
                  <option value="SMS">SMS</option>
                  <option value="WHATSAPP">WhatsApp</option>
                </select>
              </div>
            )}

            {!isGeneric && (
              <>
                <div style={{ marginBottom: '1rem' }}>
                  <label style={fieldLabelStyle}>Preheader (preview text)</label>
                  <input
                    type="text"
                    className="input-field"
                    maxLength={150}
                    value={editingCampaign.preheader}
                    onChange={e => setEditingCampaign({ ...editingCampaign, preheader: e.target.value })}
                    placeholder="Optional preview text shown next to the subject"
                  />
                </div>

                <div style={{ marginBottom: '1rem' }}>
                  <label style={fieldLabelStyle}>Body (HTML)</label>
                  <textarea
                    className="input-field"
                    rows={8}
                    value={editingCampaign.body}
                    onChange={e => setEditingCampaign({ ...editingCampaign, body: e.target.value })}
                    placeholder="<p>Hello {{contact.firstName}}, ...</p>"
                    style={{ fontFamily: 'monospace', fontSize: '0.85rem' }}
                  />
                </div>
              </>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginBottom: '1.5rem' }}>
              <div>
                <label style={fieldLabelStyle}>Audience Status Filter</label>
                <select
                  className="input-field"
                  value={editingCampaign.audienceFilter?.status || ''}
                  onChange={e => setEditingCampaign({
                    ...editingCampaign,
                    audienceFilter: { ...(editingCampaign.audienceFilter || {}), status: e.target.value },
                  })}
                >
                  <option value="">All contacts with email</option>
                  <option value="Lead">Leads only</option>
                  <option value="Customer">Customers only</option>
                  <option value="Active">Active only</option>
                </select>
              </div>
              {(isGeneric ? editingCampaign.status === 'Scheduled' : true) && (
                <div>
                  <label style={fieldLabelStyle}><Calendar size={12} style={{ display: 'inline', marginRight: '0.25rem' }} />Schedule (optional)</label>
                  <input
                    type="datetime-local"
                    className="input-field"
                    value={editingCampaign.scheduledAt ? new Date(editingCampaign.scheduledAt).toISOString().slice(0, 16) : ''}
                    onChange={e => setEditingCampaign({ ...editingCampaign, scheduledAt: e.target.value })}
                  />
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap', borderTop: '1px solid var(--border-color)', paddingTop: '1rem' }}>
              {editingCampaign.id ? (
                <button type="button" onClick={() => deleteCampaign(editingCampaign.id)} style={{ background: 'transparent', border: '1px solid var(--danger-color, #ef4444)', color: 'var(--danger-color, #ef4444)', padding: '0.5rem 1rem', borderRadius: '6px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <Trash2 size={14} /> Delete
                </button>
              ) : <span />}
              <div style={{ display: 'flex', gap: '0.75rem' }}>
                <button type="button" onClick={() => setEditingCampaign(null)} style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}>Cancel</button>
                <button type="button" onClick={saveEditor} className="btn-secondary" disabled={!editingCampaign.id && !(editingCampaign.name || '').trim()} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <Save size={14} /> {editingCampaign.id ? 'Save' : 'Create Campaign'}
                </button>
                {editingCampaign.id && (
                  <button type="button" onClick={sendCampaignNow} className="btn-primary" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <Send size={14} /> Send Now
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─── SMS Campaigns Tab (#493 + #502) ─── */}
      {activeTab === 'sms' && !isGeneric && (
        <div className="marketing-sms-grid" style={{ flex: 1, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '1.5rem', alignContent: 'start' }}>
          {/* Blast Composer */}
          <form onSubmit={handleSendSmsBlast} className="card" style={{ padding: '1.5rem' }}>
            <h3 style={{ fontSize: '1.125rem', fontWeight: '600', marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <MessageSquare size={18} color="#10b981" /> Send SMS Blast
            </h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '1rem' }}>
              Quick one-off SMS via your configured provider (MSG91 / Twilio under <a href="/channels" style={{ color: 'var(--accent-color)' }}>Channels</a>). Recipient is a single E.164 phone number for now — bulk segment send is on the roadmap.
            </p>

            <div style={{ marginBottom: '1rem' }}>
              <label style={fieldLabelStyle}>Recipient phone</label>
              <input
                type="tel"
                className="input-field"
                value={smsTo}
                onChange={e => setSmsTo(e.target.value)}
                placeholder="+919876543210"
                required
                disabled={smsSending}
              />
            </div>

            <div style={{ marginBottom: '1rem' }}>
              <label style={fieldLabelStyle}>Message body</label>
              <textarea
                className="input-field"
                rows={5}
                maxLength={SMS_BODY_MAX}
                value={smsBody}
                onChange={e => setSmsBody(e.target.value)}
                placeholder="Hi {{contact.firstName}}, ..."
                disabled={smsSending}
                required
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.4rem', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                <span>Each 160 chars = 1 SMS segment.</span>
                <span>{smsBody.length}/{SMS_BODY_MAX}</span>
              </div>
            </div>

            <div style={{ display: 'flex', gap: '0.75rem' }}>
              <button type="submit" className="btn-primary" disabled={smsSending || !smsTo.trim() || !smsBody.trim()} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', background: '#10b981', border: 'none' }}>
                <Send size={14} /> {smsSending ? 'Sending…' : 'Send SMS'}
              </button>
              <a href="/channels?tab=sms" style={{ alignSelf: 'center', color: 'var(--accent-color)', fontWeight: 500, textDecoration: 'none', fontSize: '0.85rem' }}>Open SMS Templates &amp; Settings →</a>
            </div>
          </form>

          {/* Recent SMS-channel campaigns / blasts history */}
          <div className="card" style={{ padding: '1.5rem' }}>
            <h3 style={{ fontSize: '1.125rem', fontWeight: '600', marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <BarChart size={18} color="#10b981" /> Recent SMS Campaigns
            </h3>
            {smsHistory.length === 0 ? (
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                No SMS campaign blasts yet. The composer on the left fires one-off sends; for richer scheduled SMS campaigns, create one from Email Campaigns and switch the channel.
              </p>
            ) : (
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {smsHistory.slice(0, 10).map(c => (
                  <li key={c.id} style={{ padding: '0.5rem 0.75rem', background: 'var(--subtle-bg-2)', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.875rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
                    <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>{c.sent || 0} sent · {c.status}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* ─── Push Campaigns Tab (#494) ─── */}
      {activeTab === 'push' && (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ textAlign: 'center', padding: '4rem', background: 'var(--subtle-bg-2)', borderRadius: '12px', border: '1px dashed var(--border-color)', maxWidth: '560px' }}>
            <Megaphone size={48} color="#8b5cf6" style={{ opacity: 0.85, margin: '0 auto 1rem' }} />
            <h3 style={{ fontSize: '1.25rem', fontWeight: '600', marginBottom: '0.5rem' }}>Push Campaigns</h3>
            <p style={{ color: 'var(--text-secondary)', marginBottom: '0.5rem' }}>
              Push notification templates (title, body, deep link) and provider settings live in Channels. Web Push uses the standard W3C Push API — no native app required.
            </p>
            <p style={{ color: 'var(--text-secondary)', marginBottom: '1.5rem', fontSize: '0.85rem' }}>
              Send to all subscribers or a contact segment from the Push Notifications sub-tab in Channels.
            </p>
            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center', flexWrap: 'wrap' }}>
              {/* #494: label now describes the actual destination (Channels →
                  Push Notifications config + templates). The ?tab=push deep
                  link is forwards-compatible — Channels.jsx can wire it up
                  in a future change to land on the right sub-tab. */}
              <a href="/channels?tab=push" className="btn-primary" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', textDecoration: 'none', background: '#8b5cf6', border: 'none' }}>
                <Send size={14} /> Open Push Templates &amp; Settings
              </a>
              <a href="/channels?tab=push" style={{ alignSelf: 'center', color: 'var(--accent-color)', fontWeight: 500, textDecoration: 'none' }}>VAPID settings →</a>
            </div>
          </div>
        </div>
      )}

      {/* ─── Embedded Forms Tab (#499 / #500 / #504) ─── */}
      {activeTab === 'forms' && (
        <div className="marketing-forms-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2rem', flex: 1, minHeight: 0 }}>
          {/* Builder View */}
          <div className="card" style={{ padding: '2rem', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
              <h3 style={{ fontSize: '1.25rem', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Layout size={20} color="var(--accent-color)" /> Builder
              </h3>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button type="button" className="btn-secondary" onClick={newForm} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85rem' }}>
                  <Plus size={14} /> New
                </button>
                <button type="button" className="btn-primary" onClick={saveForm} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <Save size={14} /> {loadedFormCampaignId ? 'Update' : 'Save'}
                </button>
              </div>
            </div>

            <div style={{ marginBottom: '2rem' }}>
              <label style={fieldLabelStyle}>Form Name</label>
              <input
                type="text"
                className="input-field"
                maxLength={NAME_MAX}
                value={formName}
                onChange={e => setFormName(e.target.value)}
              />
              <div style={{ marginTop: '0.4rem', fontSize: '0.7rem', color: 'var(--text-secondary)', fontFamily: 'monospace' }}>
                formId: <code>{formId}</code>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginBottom: '2rem' }}>
              <h4 style={{ fontSize: '1rem', fontWeight: '600' }}>Fields</h4>
              {fields.map((field, idx) => (
                <div key={field.id} style={{ background: 'var(--subtle-bg-2)', padding: '0.85rem', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                  {/* wrap: the builder sits in a half-width column, so on a
                      narrow viewport this row would otherwise overflow its
                      card rather than reflowing. */}
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '0.5rem', flexWrap: 'wrap' }}>
                    <div style={{ width: '24px', height: '24px', borderRadius: '50%', background: 'var(--subtle-bg-3)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.75rem', flexShrink: 0 }}>{idx + 1}</div>
                    <input
                      type="text"
                      className="input-field"
                      value={field.label}
                      onChange={e => updateField(idx, { label: e.target.value })}
                      style={{ margin: 0, flex: 1 }}
                      placeholder="Label"
                    />
                    {/* 140px could not fit "Full Name (text)" plus the dropdown
                        arrow, and with no flexShrink the flex row squeezed it
                        further — the selected option rendered clipped as
                        "Full Name (te". Size it to the longest option and stop
                        flex from shrinking it; the label input (flex:1) is the
                        one that should absorb a narrow row. */}
                    <select
                      className="input-field"
                      value={field.name}
                      onChange={e => updateField(idx, { name: e.target.value })}
                      style={{ margin: 0, minWidth: '165px', flexShrink: 0 }}
                    >
                      <option value="full_name">Full Name (text)</option>
                      <option value="email">Email</option>
                      <option value="company_name">Company (text)</option>
                      <option value="phone">Phone (tel)</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => removeField(field.id)}
                      style={{ background: 'transparent', border: 'none', color: 'var(--danger-color)', cursor: 'pointer', fontWeight: 'bold', flexShrink: 0 }}
                      aria-label={`Remove field ${field.label}`}
                    >
                      Remove
                    </button>
                  </div>
                  {/* #504: Required toggle + Placeholder per field */}
                  <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', marginLeft: '32px' }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8rem', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={!!field.required}
                        onChange={e => updateField(idx, { required: e.target.checked })}
                      />
                      Required
                    </label>
                    <input
                      type="text"
                      className="input-field"
                      value={field.placeholder || ''}
                      onChange={e => updateField(idx, { placeholder: e.target.value })}
                      style={{ margin: 0, flex: 1, fontSize: '0.8rem', padding: '0.4rem 0.6rem' }}
                      placeholder="Placeholder (optional)"
                    />
                  </div>
                </div>
              ))}
              <button type="button" className="btn-secondary" onClick={addField} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', justifyContent: 'center', padding: '1rem', borderStyle: 'dashed' }}>
                <Blocks size={18} /> Add Form Field
              </button>
            </div>

            {/* Saved Forms List (#499) */}
            <div>
              <h4 style={{ fontSize: '1rem', fontWeight: '600', marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <FileText size={16} /> Saved Forms ({savedForms.length})
              </h4>
              {savedForms.length === 0 ? (
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>No saved forms yet. Click <strong>Save</strong> above to persist this builder.</p>
              ) : (
                <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {savedForms.map(sf => (
                    <li key={sf.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.5rem 0.75rem', background: loadedFormCampaignId === sf.id ? 'var(--subtle-bg-3)' : 'var(--subtle-bg-2)', borderRadius: '6px', border: loadedFormCampaignId === sf.id ? '1px solid var(--accent-color)' : '1px solid transparent' }}>
                      <button type="button" onClick={() => loadForm(sf)} style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', textAlign: 'left', flex: 1, padding: 0, fontSize: '0.875rem' }}>
                        {sf.name} {loadedFormCampaignId === sf.id && <span style={{ fontSize: '0.7rem', color: 'var(--accent-color)' }}>(loaded)</span>}
                      </button>
                      <button type="button" onClick={() => deleteForm(sf.id, sf.name)} aria-label={`Delete ${sf.name}`} style={{ background: 'transparent', border: 'none', color: 'var(--danger-color)', cursor: 'pointer' }}>
                        <Trash2 size={14} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Output View */}
          <div className="card" style={{ padding: '2rem', display: 'flex', flexDirection: 'column', background: 'var(--surface-color)', border: '1px solid var(--border-color)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
              <h3 style={{ fontSize: '1.25rem', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Code size={20} color="#3b82f6" /> Embed Snippet
              </h3>
              {/* #504: Copy gets visual + toast feedback. */}
              <button
                type="button"
                className={copied ? "btn-success" : "btn-primary"}
                onClick={copyToClipboard}
                style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', background: copied ? 'var(--success-color, #10b981)' : '' }}
                aria-live="polite"
              >
                {copied ? <CheckCircle2 size={16} /> : <Copy size={16} />} {copied ? 'Copied!' : 'Copy Snippet'}
              </button>
            </div>

            <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem', marginBottom: '1.5rem' }}>
              Paste this HTML snippet directly into your website (Wordpress, Webflow, Shopify). Submissions will automatically sync to your pipeline.
            </p>

            <div style={{ flex: 1, background: 'var(--input-bg)', borderRadius: '8px', padding: '1rem', overflow: 'auto', position: 'relative' }}>
              {/* Colour MUST come from the theme token. This was hardcoded to
                  #e2e8f0 — a near-white slate — while the wrapper above uses
                  the theme-aware --input-bg. In dark mode that reads fine, but
                  light mode sets --input-bg to rgba(255,255,255,0.8), so the
                  snippet rendered near-white on near-white and was effectively
                  unreadable. */}
              <pre style={{ margin: 0, color: 'var(--text-primary)', fontSize: '0.875rem', fontFamily: 'monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                <code>{embedCode}</code>
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ───── Style helpers ─────
const cardOrderButtonStyle = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '0.25rem', border: '1px solid var(--border-color)', borderRadius: 6, background: 'transparent', color: 'var(--text-secondary)', cursor: 'pointer' };

const tabButtonStyle = (active, activeBg) => ({
  padding: '0.5rem 1rem',
  borderRadius: '6px',
  border: 'none',
  cursor: 'pointer',
  background: active ? activeBg : 'transparent',
  color: active ? 'var(--accent-text, #fff)' : 'var(--text-secondary)',
  fontWeight: active ? '600' : '400',
  whiteSpace: 'nowrap',
  flexShrink: 0,
});

const modalBackdropStyle = {
  position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
  background: 'var(--campaign-backdrop, rgba(15, 23, 42, 0.9))',
  backdropFilter: 'blur(8px)',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  zIndex: 1000,
  padding: '1rem',
};

const channelConfigBackdropStyle = {
  ...modalBackdropStyle,
  background: 'transparent',
  backdropFilter: 'none',
};

const fieldLabelStyle = {
  display: 'block',
  marginBottom: '0.4rem',
  fontSize: '0.8rem',
  color: 'var(--text-secondary)',
};

function Stat({ icon: Icon, value, label }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', background: 'var(--table-header-bg)', padding: '0.75rem', borderRadius: '8px' }}>
      <Icon size={16} color="var(--text-secondary)" style={{ marginBottom: '0.25rem' }} />
      <span style={{ fontSize: '1.25rem', fontWeight: '600' }}>{value}</span>
      <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>{label}</span>
    </div>
  );
}
