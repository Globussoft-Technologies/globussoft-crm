import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Mail, Phone, MessageSquare, StickyNote, CheckSquare,
  Video, TrendingUp, Plus, MoreHorizontal, ChevronDown, ChevronUp, ChevronLeft, ChevronRight,
  Calendar, FileText, Handshake, Pencil, Settings, Tag, X, Zap, Image as ImageIcon,
  Copy, Trash2, ListPlus, Download, BellOff, UserX, EyeOff, Eye, ListChecks, XCircle, Search, History, ArrowRight, Maximize2,
  AlignRight,
} from 'lucide-react';
import { fetchApi } from '../utils/api';
import { useNotify } from '../utils/notify';
import { broadcastContactLifecycleUpdate, broadcastContactNoteUpdate, broadcastContactTagsUpdate } from '../utils/contactLifecycleEvents';
import { formatMoney } from '../utils/money';
import { generatedDealName } from '../utils/dealDisplay';
import { formatDate, formatDateTime, formatGenericCrmDateTime, formatTimestamp } from '../utils/date';
import { AuthContext } from '../appContexts';
import { usePermissions } from '../hooks/usePermissions';
import { PROFILE_TABS, SOCIAL_NETWORKS, buildOverviewSections, normalizeSocialUrl } from '../components/contact/contactProfileConfig';
import CustomizeFieldsDrawer, { ALL_OVERVIEW_FIELDS, DEFAULT_VISIBLE_FIELD_KEYS, normalizeVisibleKeys } from '../components/contact/CustomizeFieldsDrawer';
import { assignOwner, deleteActivity, fetchActivities, fetchScore, fetchStaff, patchActivity, patchContact, postActivity } from '../components/contact/contactActions';
import { InlineField, Stars, Modal } from '../components/contact/ProfileWidgets';
import {
  ActivityModal, CallModal, DealModal, EmailModal, MeetingModal, SmsModal, TaskModal, WhatsappModal,
} from '../components/contact/ActionModals';
import {
  AccountsTab, ActivitiesTab, ConversationsTab, DealsTab, FilesTab, InsightsTab,
} from '../components/contact/ProfileTabs';
import ContactDetailsDrawer, { GENERIC_TAG_COLORS, dedupeTags, fallbackTagColor, normalizeTagRecords, tagKey, tagTextColor } from '../components/contact/ContactDetailsDrawer';
import { encodeRichTextHtml, richTextToPlainText, sanitizeGenericRichTextHtml, sanitizeRichTextHtml } from '../utils/richText';
import CallifiedCallDialog from '../components/CallifiedCallDialog';
import CallifiedLeadCallDialog from '../components/CallifiedLeadCallDialog';
import Contacts from './Contacts';
import Leads from './Leads';
import '../components/contact/ContactProfile.css';
import RichTextNotePreview from '../components/contact/RichTextNotePreview';
import { genericLeadStatusLabel } from '../utils/genericLeadStatus';
import { DEFAULT_LEAD_STATUS_STAGES, useGenericLeadStatuses } from '../hooks/useGenericLeadStatuses';
import LeadStatusManager from '../components/LeadStatusManager';

const EDITABLE_TYPES = new Set(['text', 'email', 'phone', 'url', 'number', 'date']);

const PIPELINE_SEGS = [
  {
    id: 'new',
    title: 'New',
    options: [
      { id: 'new', label: 'New', backend: 'Lead', negative: false },
    ],
  },
  {
    id: 'contacted',
    title: 'Contacted',
    options: [
      { id: 'contacted', label: 'Contacted', backend: 'Prospect', negative: false },
    ],
  },
  {
    id: 'interested-unqualified',
    title: 'Interested / Unqualified',
    options: [
      { id: 'interested', label: 'Interested', backend: 'Prospect', negative: false },
      { id: 'unqualified', label: 'Unqualified', backend: 'Junk', negative: true },
    ],
  },
  {
    id: 'qualified-lost',
    title: 'Qualified / Lost',
    options: [
      { id: 'qualified', label: 'Qualified', backend: 'Customer', negative: false },
      { id: 'lost', label: 'Lost', backend: 'Churned', negative: true },
    ],
  },
  {
    id: 'won-churned',
    title: 'Won / Churned',
    options: [
      { id: 'won', label: 'Won', backend: 'Customer', negative: false },
      { id: 'churned', label: 'Churned', backend: 'Churned', negative: true },
    ],
  },
];

const GENERIC_FIXED_STATUS_SEGS = DEFAULT_LEAD_STATUS_STAGES;

const GENERIC_LIFECYCLE_SETTING_KEY = 'generic.contactLifecycleStages';
const GENERIC_LIFECYCLE_DRAFT_PREFIX = 'crm:generic-lifecycle-draft:v1';
const GENERIC_LEADS_PAGINATION_STORAGE_PREFIX = 'globuscrm.leads.pagination.v1';
const cloneLifecycleSegments = (segments) => segments.map((segment) => ({
  ...segment,
  options: segment.options.map((option) => ({ ...option })),
}));

const readLifecycleDraft = (storageKey) => {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (!Array.isArray(parsed) || !parsed.length) return null;
    const draft = parsed.map((segment) => ({
      id: String(segment?.id || ''),
      title: String(segment?.title ?? ''),
      options: (Array.isArray(segment?.options) ? segment.options : []).map((option, optionIndex) => ({
        id: String(option?.id || ''),
        label: String(option?.label ?? ''),
        backend: ['Lead', 'Prospect', 'Customer', 'Junk', 'Churned'].includes(option?.backend)
          ? option.backend
          : 'Lead',
        negative: optionIndex > 0 || Boolean(option?.negative),
      })).filter((option) => option.id),
    })).filter((segment) => segment.id && segment.options.length);
    return draft.length ? draft : null;
  } catch (_error) {
    return null;
  }
};

const normalizeLifecycleSegments = (raw) => {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed) || !parsed.length) return cloneLifecycleSegments(PIPELINE_SEGS);
    const normalized = parsed.map((segment) => ({
      id: String(segment.id || ''),
      title: String(segment.title || '').trim(),
      options: (Array.isArray(segment.options) ? segment.options : []).map((option, optionIndex) => ({
        id: String(option.id || ''),
        label: String(option.label || '').trim(),
        backend: option.status || option.backend,
        negative: optionIndex > 0 || Boolean(option.negative),
      })),
    })).filter((segment) => segment.id && segment.title && segment.options.length);
    return normalized.length ? normalized : cloneLifecycleSegments(PIPELINE_SEGS);
  } catch (_error) {
    return cloneLifecycleSegments(PIPELINE_SEGS);
  }
};

const WELLNESS_PIPELINE_SEGS = [
  { title: 'New', options: [{ label: 'New', backend: 'Lead', negative: false }] },
  { title: 'Contacted', options: [{ label: 'Contacted', backend: 'Prospect', negative: false }] },
  { title: 'Consultation', options: [{ label: 'Consultation', backend: 'Prospect', negative: false }] },
  { title: 'Treatment Plan', options: [{ label: 'Treatment Plan', backend: 'Prospect', negative: false }] },
  { title: 'Active', options: [{ label: 'Active', backend: 'Customer', negative: false }] },
  { title: 'Completed', options: [{ label: 'Completed', backend: 'Customer', negative: false }] },
];

const TRAVEL_PIPELINE_SEGS = [
  { title: 'Contact', options: [{ label: 'Contact', backend: 'Lead', negative: false }] },
  { title: 'Lead', options: [{ label: 'Lead', backend: 'Prospect', negative: false }] },
  { title: 'Deal', options: [{ label: 'Deal', backend: 'Customer', negative: false }] },
  { title: 'Trip', options: [{ label: 'Trip', backend: 'Customer', negative: false }] },
  { title: 'Payment', options: [{ label: 'Payment', backend: 'Customer', negative: false }] },
];

const segOption = (label, segments = PIPELINE_SEGS) => {
  for (const seg of segments) {
    const found = seg.options.find((o) => o.label === label);
    if (found) return found;
  }
  return null;
};

const segOptionById = (id, segments = PIPELINE_SEGS) => {
  for (const seg of segments) {
    const found = seg.options.find((option) => option.id === id);
    if (found) return found;
  }
  return null;
};

const segmentDisplayTitle = (segment) => {
  if (!Array.isArray(segment?.options) || segment.options.length < 2) return segment?.title || '';
  return segment.options.map((option) => option.label).filter(Boolean).join(' / ');
};

const segIndexOf = (label, segments = PIPELINE_SEGS) => segments.findIndex((seg) => seg.options.some((o) => o.label === label));

const defaultStageFor = (status, wellness = false, travel = false) => {
  if (travel) {
    if (status === 'Prospect') return 'Lead';
    if (status === 'Customer') return 'Deal';
    return 'Contact';
  }
  if (wellness) {
    if (status === 'Customer') return 'Active';
    if (status === 'Prospect') return 'Contacted';
    return 'New';
  }
  if (status === 'Lead') return 'New';
  if (status === 'Prospect') return 'Contacted';
  if (status === 'Customer') return 'Qualified';
  if (status === 'Churned') return 'Churned';
  if (status === 'Junk') return 'Unqualified';
  return 'New';
};

const defaultVisibleFields = () => {
  const map = {};
  for (const f of ALL_OVERVIEW_FIELDS) map[f.key] = DEFAULT_VISIBLE_FIELD_KEYS.includes(f.key);
  return map;
};

const DEFAULT_PREFS = {
  scoring: true,
  blocks: true,
  timeline: true,
  showLifecycle: true,
  showSummary: true,
  showTags: true,
  visibleFields: defaultVisibleFields(),
  fieldOrder: [...DEFAULT_VISIBLE_FIELD_KEYS],
};

const loadPrefs = () => {
  const fresh = () => ({
    ...DEFAULT_PREFS,
    visibleFields: defaultVisibleFields(),
    fieldOrder: [...DEFAULT_VISIBLE_FIELD_KEYS],
  });
  try {
    const raw = JSON.parse(localStorage.getItem('cp-overview-prefs') || '{}');
    const visibleFields = { ...defaultVisibleFields(), ...(raw.visibleFields || {}) };
    const fieldOrder = Array.isArray(raw.fieldOrder) && raw.fieldOrder.length > 0
      ? normalizeVisibleKeys(raw.fieldOrder).filter((k) => visibleFields[k])
      : normalizeVisibleKeys(visibleFields);
    for (const f of ALL_OVERVIEW_FIELDS) {
      if (visibleFields[f.key] && !fieldOrder.includes(f.key)) fieldOrder.push(f.key);
    }
    return {
      ...DEFAULT_PREFS,
      ...raw,
      visibleFields,
      fieldOrder,
    };
  } catch (_e) {
    return fresh();
  }
};

const orderedVisibleKeys = (prefs) => {
  const order = Array.isArray(prefs.fieldOrder) ? prefs.fieldOrder : [];
  const out = order.filter((k) => prefs.visibleFields[k]);
  for (const f of ALL_OVERVIEW_FIELDS) {
    if (prefs.visibleFields[f.key] && !out.includes(f.key)) out.push(f.key);
  }
  return out;
};

function isEmpty(v) {
  return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
}

// Excel/CSV imports can leave large Generic CRM identifiers in scientific
// notation (for example, "4.02E+11"). Keep the stored value unchanged, but
// render the complete number so users can read and copy it accurately.
function expandScientificNumber(value) {
  if (value === null || value === undefined) return value;
  const text = String(value).trim();
  const match = text.match(/^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if (!match) return value;

  const sign = match[1] === '-' ? '-' : '';
  const integerPart = match[2];
  const fractionPart = match[3] || '';
  const exponent = Number(match[4]);
  if (!Number.isInteger(exponent)) return value;

  const digits = `${integerPart}${fractionPart}`;
  const decimalIndex = integerPart.length + exponent;
  if (decimalIndex <= 0) return `${sign}0.${'0'.repeat(Math.abs(decimalIndex))}${digits}`;
  if (decimalIndex >= digits.length) return `${sign}${digits}${'0'.repeat(decimalIndex - digits.length)}`;
  return `${sign}${digits.slice(0, decimalIndex)}.${digits.slice(decimalIndex)}`
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
}

function timeAgo(v) {
  if (!v) return null;
  const d = new Date(v).getTime();
  if (Number.isNaN(d)) return null;
  const s = Math.floor((Date.now() - d) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  const days = Math.floor(s / 86400);
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return formatDate(v);
}

function linkDisplay(raw, type, onClick) {
  if (isEmpty(raw)) return undefined;
  if (type === 'email') return <a href={`mailto:${raw}`} onClick={onClick}>{String(raw)}</a>;
  if (type === 'phone') return <a href={`tel:${String(raw).replace(/\s/g, '')}`}>{String(raw)}</a>;
  if (type === 'url') {
    const href = /^https?:\/\//i.test(String(raw)) ? String(raw) : `https://${String(raw)}`;
    return <a href={href} target="_blank" rel="noopener noreferrer">{String(raw)}</a>;
  }
  return undefined;
}

function ReadValue({ contact, field, onEmailClick, isGeneric = false }) {
  const raw = field.value !== undefined ? field.value : contact[field.key === 'tags' ? 'tags' : field.key];
  if (isEmpty(raw)) return <span style={{ color: 'var(--text-secondary)' }}>Not available</span>;
  const displayRaw = isGeneric ? expandScientificNumber(raw) : raw;
  if (field.type === 'email' || field.type === 'phone' || field.type === 'url') return <span>{linkDisplay(displayRaw, field.type, field.type === 'email' ? onEmailClick : undefined)}</span>;
  if (field.type === 'date') return <span>{formatDate(displayRaw)}</span>;
  if (field.type === 'datetime') return <span>{formatDateTime(displayRaw)}</span>;
  if (field.type === 'relative') return <span>{timeAgo(displayRaw) || formatDate(displayRaw)}</span>;
  if (field.type === 'money') return <span>{formatMoney(displayRaw)}</span>;
  if (field.type === 'boolean') return <span>{displayRaw ? 'Yes' : 'No'}</span>;
  if (field.type === 'status') return <span className="cp-pill">{String(displayRaw)}</span>;
  if (field.type === 'tags') {
    const arr = Array.isArray(displayRaw) ? displayRaw : [displayRaw];
    return <span>{arr.map((t) => <span key={String(t)} className="cp-chip">{String(t)}</span>)}</span>;
  }
  return <span>{String(displayRaw)}</span>;
}

export default function ContactDetail({ renderBackdrop = true } = {}) {
  const { id } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const notify = useNotify();
  const { tenant, user } = useContext(AuthContext);
  const isWellness = tenant?.vertical === 'wellness';
  const isTravel = tenant?.vertical === 'travel';
  const { hasPermission, isReady: permissionsReady } = usePermissions();
  const canAssignOwner = permissionsReady &&
    (hasPermission('contacts', 'update') || hasPermission('leads', 'update'));
  const isGeneric = !isWellness && !isTravel;
  const isLeadsDetail = location.pathname.startsWith('/leads/');
  const isGenericLeadsDetail = isGeneric && isLeadsDetail;
  const leadStatuses = useGenericLeadStatuses(isGenericLeadsDetail);
  const [leadStatusManagerOpen, setLeadStatusManagerOpen] = useState(false);
  const canManageLeadStatuses = permissionsReady && hasPermission('settings', 'manage');
  const renderStandaloneLeadPage = isGenericLeadsDetail
    && !renderBackdrop
    && (!location.state?.leadsListState || location.state?.openFullPage);
  const showGenericLeadsBackdrop = renderBackdrop && isGenericLeadsDetail;
  const lifecycleDraftStorageKey = `${GENERIC_LIFECYCLE_DRAFT_PREFIX}:${tenant?.id || user?.tenantId || 'generic'}:${user?.id || user?.userId || 'current'}`;
  const [genericLifecycleSegments, setGenericLifecycleSegments] = useState(() => cloneLifecycleSegments(PIPELINE_SEGS));
  const [lifecycleDraft, setLifecycleDraft] = useState(() => cloneLifecycleSegments(PIPELINE_SEGS));
  const [lifecycleDraftReady, setLifecycleDraftReady] = useState(false);
  const skipLifecycleDraftPersistRef = useRef(false);
  const lifecycleStageListRef = useRef(null);
  const pendingLifecycleStageIdRef = useRef(null);
  const lifecycleSegments = isWellness ? WELLNESS_PIPELINE_SEGS : isTravel ? TRAVEL_PIPELINE_SEGS : genericLifecycleSegments;
  const statusPipelineSegments = isGenericLeadsDetail ? leadStatuses.stages : isGeneric ? GENERIC_FIXED_STATUS_SEGS : lifecycleSegments;
  const stageHistorySegments = isGeneric ? statusPipelineSegments : genericLifecycleSegments;
  const defaultListPath = location.pathname.startsWith('/leads/') ? '/leads' : '/contacts';
  const detailParams = new URLSearchParams(location.search);
  const queryDetailPage = Number(detailParams.get('page'));
  const queryDetailPageSize = Number(detailParams.get('limit'));
  const stateListPageIndex = Number(location.state?.leadsListState?.pageIndex);
  const stateListPageSize = Number(location.state?.leadsListState?.pageSize);
  const leadPaginationStorageKey = `${GENERIC_LEADS_PAGINATION_STORAGE_PREFIX}.${tenant?.id || 'tenant'}.${user?.userId || user?.id || 'user'}`;
  const storedLeadsListState = useMemo(() => {
    if (!isGenericLeadsDetail || typeof window === 'undefined') return null;
    try {
      const stored = JSON.parse(window.sessionStorage.getItem(leadPaginationStorageKey) || 'null');
      const pageIndex = Number(stored?.pageIndex);
      const pageSize = Number(stored?.pageSize);
      if (!Number.isInteger(pageIndex) || pageIndex < 0 || !Number.isInteger(pageSize) || pageSize < 1) {
        return null;
      }
      const returnTo = typeof stored?.returnTo === 'string'
        && stored.returnTo.startsWith('/')
        && !stored.returnTo.startsWith('//')
        ? stored.returnTo
        : null;
      return { pageIndex, pageSize, returnTo };
    } catch {
      return null;
    }
  }, [isGenericLeadsDetail, leadPaginationStorageKey]);
  // The detail URL carries the page from which this lead was opened. Prefer
  // that value over router/session snapshots, which may lag behind a recent
  // pagination change while the list is rendering.
  const detailPage = Number.isInteger(queryDetailPage) && queryDetailPage >= 1
    ? queryDetailPage
    : Number.isInteger(stateListPageIndex) && stateListPageIndex >= 0
      ? stateListPageIndex + 1
      : storedLeadsListState
        ? storedLeadsListState.pageIndex + 1
        : null;
  const detailPageSize = Number.isInteger(queryDetailPageSize) && queryDetailPageSize >= 1
    ? queryDetailPageSize
    : Number.isInteger(stateListPageSize) && stateListPageSize >= 1
      ? stateListPageSize
      : storedLeadsListState?.pageSize || 10;
  const withLeadPage = (returnTo, pageOverride = detailPage, pageSizeOverride = detailPageSize) => {
    if (typeof returnTo !== 'string' || !returnTo.startsWith('/') || returnTo.startsWith('//')) {
      return null;
    }
    if (!pageOverride) return returnTo;
    const hashIndex = returnTo.indexOf('#');
    const hash = hashIndex >= 0 ? returnTo.slice(hashIndex) : '';
    const withoutHash = hashIndex >= 0 ? returnTo.slice(0, hashIndex) : returnTo;
    const queryIndex = withoutHash.indexOf('?');
    const pathname = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
    const params = new URLSearchParams(queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : '');
    params.set('page', String(pageOverride));
    params.set('limit', String(pageSizeOverride));
    return `${pathname}?${params.toString()}${hash}`;
  };
  const storedLeadReturnTo = storedLeadsListState?.returnTo
    ? withLeadPage(storedLeadsListState.returnTo, detailPage, detailPageSize)
    : null;
  const detailLeadsReturnTo = isGenericLeadsDetail && detailPage
    ? `/leads?page=${detailPage}&limit=${detailPageSize}`
    : null;
  const requestedBackTo = isGenericLeadsDetail
    ? withLeadPage(location.state?.returnTo || location.state?.backTo)
      || storedLeadReturnTo
      || detailLeadsReturnTo
    : location.state?.returnTo || location.state?.backTo || detailLeadsReturnTo;
  const returnListPage = renderStandaloneLeadPage
    && Number.isInteger(stateListPageIndex)
    && stateListPageIndex >= 0
    ? stateListPageIndex + 1
    : detailPage;
  const returnListPageSize = renderStandaloneLeadPage
    && Number.isInteger(stateListPageSize)
    && stateListPageSize >= 1
    ? stateListPageSize
    : detailPageSize;
  // Derive the Leads return URL from the originating list snapshot for a
  // standalone profile, and from the detail URL for direct/drawer profiles.
  // Either way, the back target is rebuilt with an explicit page and limit.
  const canonicalLeadClosePath = isGenericLeadsDetail && detailPage
    ? withLeadPage(requestedBackTo || '/leads', returnListPage, returnListPageSize)
    : null;
  const leadsBackdropListState = showGenericLeadsBackdrop && detailPage
    ? { pageIndex: detailPage - 1, pageSize: detailPageSize }
    : null;
  const closePath = canonicalLeadClosePath || (typeof requestedBackTo === 'string'
    && requestedBackTo.startsWith('/')
    && !requestedBackTo.startsWith('//')
    ? requestedBackTo
    : defaultListPath);
  const requestedBackPath = typeof requestedBackTo === 'string'
    ? requestedBackTo.split(/[?#]/, 1)[0]
    : null;
  const shouldRenderListBackdrop = renderBackdrop
    && (!requestedBackPath || requestedBackPath === '/contacts' || requestedBackPath === '/leads');
  const closeLabel = typeof (location.state?.returnLabel || location.state?.backLabel) === 'string'
    ? (location.state.returnLabel || location.state.backLabel)
    : `Back to ${defaultListPath === '/leads' ? 'Leads' : 'Contacts'}`;
  const closeNavigationState = useMemo(() => {
    const { openFullPage: _openFullPage, focusTags: _focusTags, ...rest } = location.state && typeof location.state === 'object'
      ? location.state
      : {};
    if (!isGenericLeadsDetail || !returnListPage) {
      return Object.keys(rest).length ? rest : undefined;
    }

    // The detail URL is the authoritative source for the originating Leads
    // page. Keep the router snapshot in sync as well, so returning from a
    // standalone profile cannot restore an older page index from stale state.
    const pageIndex = returnListPage - 1;
    const pageSize = returnListPageSize;
    const leadsListState = {
      ...(rest.leadsListState && typeof rest.leadsListState === 'object'
        ? rest.leadsListState
        : {}),
      pageIndex,
      pageSize,
    };
    const leadsTableState = rest.leadsTableState && typeof rest.leadsTableState === 'object'
      ? { ...rest.leadsTableState, pageIndex, pageSize }
      : rest.leadsTableState;

    return {
      ...rest,
      returnTo: closePath,
      leadsListState,
      ...(leadsTableState ? { leadsTableState } : {}),
    };
  }, [closePath, isGenericLeadsDetail, location.state, returnListPage, returnListPageSize]);
  const closeProfile = useCallback(() => navigate(closePath, {
    replace: Boolean(requestedBackTo),
    state: closeNavigationState,
  }), [closeNavigationState, closePath, navigate, requestedBackTo]);
  const openStandaloneProfile = useCallback(() => {
    navigate(`${location.pathname}${location.search}`, {
      state: {
        ...(location.state && typeof location.state === 'object' ? location.state : {}),
        openFullPage: true,
      },
    });
  }, [location.pathname, location.search, location.state, navigate]);
  const [contact, setContact] = useState(null);
  const [liveScore, setLiveScore] = useState(null);
  const [overviewActivities, setOverviewActivities] = useState([]);
  const [collapsedOverviewNoteIds, setCollapsedOverviewNoteIds] = useState(() => new Set());
  const [overviewActivityPage, setOverviewActivityPage] = useState(1);
  const [overviewActivityTotal, setOverviewActivityTotal] = useState(0);
  const [overviewActivityTotalPages, setOverviewActivityTotalPages] = useState(1);
  const [overviewActivitiesLoading, setOverviewActivitiesLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('overview');
  const [summaryOpen, setSummaryOpen] = useState(true);
  const [staff, setStaff] = useState([]);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteSaving, setNoteSaving] = useState(false);
  const [deletingNoteId, setDeletingNoteId] = useState(null);
  const [noteImageUploading, setNoteImageUploading] = useState(false);
  const [noteComposerOpen, setNoteComposerOpen] = useState(false);
  const [highlightedNoteId, setHighlightedNoteId] = useState(null);
  const [editingNote, setEditingNote] = useState(null);
  const [noteFormatting, setNoteFormatting] = useState({});
  const noteComposerRef = useRef(null);
  const noteImageInputRef = useRef(null);
  const noteSelectionRef = useRef(null);
  const genericNoteInitialValueRef = useRef('');
  const [tagDraft, setTagDraft] = useState('');
  const [tagSaving, setTagSaving] = useState(false);
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [tagCatalog, setTagCatalog] = useState([]);
  const [tagCatalogLoading, setTagCatalogLoading] = useState(false);
  const [tagSearch, setTagSearch] = useState('');
  const [pendingTags, setPendingTags] = useState([]);
  const [tagSelectionSaving, setTagSelectionSaving] = useState(false);
  const [tagMutationError, setTagMutationError] = useState('');
  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState(GENERIC_TAG_COLORS[0]);
  const [tagCreating, setTagCreating] = useState(false);
  const [tagColorSaving, setTagColorSaving] = useState('');
  const [tagDeleting, setTagDeleting] = useState('');
  const [modal, setModal] = useState(null);
  const [genericCallLead, setGenericCallLead] = useState(null);
  const [activitiesRefreshKey, setActivitiesRefreshKey] = useState(0);
  const [conversationRefreshKey, setConversationRefreshKey] = useState(0);
  const [wellnessCallTarget, setWellnessCallTarget] = useState(null);
  const [activityPreset, setActivityPreset] = useState('Note');
  const [dealModal, setDealModal] = useState({ open: false, deal: null });
  const [stageSel, setStageSel] = useState(null);
  const [openSeg, setOpenSeg] = useState(null);
  const [pendingStageTransition, setPendingStageTransition] = useState(null);
  const [prefs, setPrefs] = useState(loadPrefs);
  const [isCustomizing, setIsCustomizing] = useState(false);
  const [fieldPickerOpen, setFieldPickerOpen] = useState(false);
  const [overviewEditOpen, setOverviewEditOpen] = useState(false);
  const [overviewEdit, setOverviewEdit] = useState({ lifecycle: 'Lead', status: 'Lead' });
  const [overviewEditSaving, setOverviewEditSaving] = useState(false);
  const [defaultStagesWarningOpen, setDefaultStagesWarningOpen] = useState(false);
  const [lifecycleHistoryOpen, setLifecycleHistoryOpen] = useState(false);
  const [lifecycleHistoryLoading, setLifecycleHistoryLoading] = useState(false);
  const [lifecycleHistory, setLifecycleHistory] = useState([]);
  const [lifecycleStageSelections, setLifecycleStageSelections] = useState({});
  const [statusPipelineOverflow, setStatusPipelineOverflow] = useState(false);
  const [statusPipelineCanScrollLeft, setStatusPipelineCanScrollLeft] = useState(false);
  const [statusPipelineCanScrollRight, setStatusPipelineCanScrollRight] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [seqPicker, setSeqPicker] = useState(false);
  const [sequences, setSequences] = useState([]);
  const [seqLoading, setSeqLoading] = useState(false);
  const [confirmAction, setConfirmAction] = useState(null);
  const [socEdit, setSocEdit] = useState(null);
  const [socDraft, setSocDraft] = useState('');
  const notesRef = useRef(null);
  const noteInputRef = useRef(null);
  const tagsRowRef = useRef(null);
  const moreRef = useRef(null);
  const statusPipelineRef = useRef(null);
  const contactTagManagerEnabled = isGeneric;
  const tagFocusRequested = isGenericLeadsDetail && location.state?.focusTags === true;
  const [tagFocusActive, setTagFocusActive] = useState(false);

  useEffect(() => {
    if (!tagFocusRequested || !contact?.id) {
      setTagFocusActive(false);
      return undefined;
    }

    setSummaryOpen(true);
    setActiveTab('overview');
    setTagFocusActive(true);
    const frame = requestAnimationFrame(() => {
      tagsRowRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    });
    const timer = window.setTimeout(() => setTagFocusActive(false), 3000);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [contact?.id, tagFocusRequested]);

  useEffect(() => {
    if (!isGeneric) return undefined;
    const pipeline = statusPipelineRef.current;
    if (!pipeline) return undefined;
    const updateScrollState = () => {
      const hasOverflow = pipeline.scrollWidth > pipeline.clientWidth + 1;
      setStatusPipelineOverflow(hasOverflow);
      setStatusPipelineCanScrollLeft(pipeline.scrollLeft > 1);
      setStatusPipelineCanScrollRight(pipeline.scrollLeft + pipeline.clientWidth < pipeline.scrollWidth - 1);
    };
    updateScrollState();
    pipeline.addEventListener('scroll', updateScrollState, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateScrollState);
    observer?.observe(pipeline);
    if (isGenericLeadsDetail) Array.from(pipeline.children).forEach((stage) => observer?.observe(stage));
    return () => {
      pipeline.removeEventListener('scroll', updateScrollState);
      observer?.disconnect();
    };
  }, [isGeneric, isGenericLeadsDetail, contact?.id, statusPipelineSegments]);

  const moveStatusPipeline = useCallback((direction) => {
    const pipeline = statusPipelineRef.current;
    if (!pipeline) return;
    const distance = isGenericLeadsDetail ? Math.max(140, pipeline.clientWidth * 0.75) : 180;
    pipeline.scrollBy({ left: direction * distance, behavior: 'smooth' });
  }, [isGenericLeadsDetail]);

  useEffect(() => {
    if (!isGeneric) return undefined;
    let active = true;
    setLifecycleDraftReady(false);
    fetchApi(`/api/tenant-settings/${encodeURIComponent(GENERIC_LIFECYCLE_SETTING_KEY)}`, { silent: true })
      .then((setting) => {
        if (!active) return;
        const next = normalizeLifecycleSegments(setting?.value);
        setGenericLifecycleSegments(next);
        skipLifecycleDraftPersistRef.current = true;
        setLifecycleDraft(readLifecycleDraft(lifecycleDraftStorageKey) || cloneLifecycleSegments(next));
        setLifecycleDraftReady(true);
      })
      .catch(() => {
        if (!active) return;
        const stored = readLifecycleDraft(lifecycleDraftStorageKey);
        if (stored) {
          skipLifecycleDraftPersistRef.current = true;
          setLifecycleDraft(stored);
        }
        setLifecycleDraftReady(true);
      });
    return () => { active = false; };
  }, [isGeneric, lifecycleDraftStorageKey]);

  useEffect(() => {
    if (!isGeneric || !lifecycleDraftReady) return;
    if (skipLifecycleDraftPersistRef.current) {
      skipLifecycleDraftPersistRef.current = false;
      return;
    }
    try {
      localStorage.setItem(lifecycleDraftStorageKey, JSON.stringify(lifecycleDraft));
    } catch (_error) {
      // A storage quota/privacy failure must not interrupt lifecycle editing.
    }
  }, [isGeneric, lifecycleDraft, lifecycleDraftReady, lifecycleDraftStorageKey]);

  useEffect(() => {
    if (!isGeneric) return undefined;
    let active = true;
    fetchApi(`/api/contacts/${id}/lifecycle-history`, { silent: true })
      .then((result) => {
        if (!active) return;
        const history = Array.isArray(result?.data) ? result.data : [];
        const selections = {};
        for (const entry of history) {
          const stageKey = entry?.to?.stageKey;
          const segment = stageHistorySegments.find((item) => item.options.some((option) => option.id === stageKey));
          if (segment && !selections[segment.id]) selections[segment.id] = stageKey;
        }
        setLifecycleHistory(history);
        setLifecycleStageSelections(selections);
      })
      .catch(() => {
        if (active) setLifecycleStageSelections({});
      });
    return () => { active = false; };
  }, [stageHistorySegments, id, isGeneric]);

  useEffect(() => {
    if (!isGeneric || !contact?.lifecycleStageKey) return;
    const segment = stageHistorySegments.find((item) => item.options.some((option) => option.id === contact.lifecycleStageKey));
    if (!segment) return;
    setLifecycleStageSelections((current) => ({ ...current, [segment.id]: contact.lifecycleStageKey }));
  }, [contact?.lifecycleStageKey, stageHistorySegments, isGeneric]);

  useEffect(() => {
    const pendingId = pendingLifecycleStageIdRef.current;
    if (!pendingId || !overviewEditOpen) return undefined;
    const frame = requestAnimationFrame(() => {
      const row = Array.from(lifecycleStageListRef.current?.querySelectorAll('[data-stage-id]') || [])
        .find((element) => element.dataset.stageId === pendingId);
      row?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
      row?.querySelector('input')?.focus();
      pendingLifecycleStageIdRef.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [lifecycleDraft, overviewEditOpen]);

  useEffect(() => {
    if (!contactTagManagerEnabled) return undefined;
    let active = true;
    setTagCatalogLoading(true);
    fetchApi('/api/contacts/tags', { silent: true }).then((data) => {
      if (active) setTagCatalog(normalizeTagRecords(data));
    }).catch(() => {
      if (active) setTagMutationError('Could not load tags.');
    }).finally(() => {
      if (active) setTagCatalogLoading(false);
    });
    return () => { active = false; };
  }, [contactTagManagerEnabled]);

  const openWellnessBooking = () => {
    if (!isWellness) return;
    const params = new URLSearchParams({
      contactId: String(contact.id),
      returnTo: `/contacts/${contact.id}?tab=deals`,
    });
    if (contact.patientId) params.set('patientId', String(contact.patientId));
    params.set('mode', 'staff');
    navigate(`/wellness/book-appointment?${params.toString()}`);
  };

  const loadContact = useCallback(() => {
    setLoading(true);
    fetchApi(`/api/contacts/${id}`)
      .then((data) => {
        setContact(data);
        setLoading(false);
        return fetchScore(id)
          .then((score) => setLiveScore(score?.liveComputedScore ?? data.aiScore ?? null))
          .catch(() => setLiveScore(data.aiScore ?? null));
      })
      .catch(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    setContact(null);
    setLiveScore(null);
    setOverviewActivityPage(1);
    setActiveTab(new URLSearchParams(location.search).get('tab') === 'deals' ? 'deals' : 'overview');
    setSummaryOpen(true);
    setModal(null);
    setDealModal({ open: false, deal: null });
    setStageSel(null);
    setOpenSeg(null);
    setTagDraft('');
    setMoreOpen(false);
    setSeqPicker(false);
    setLifecycleHistoryOpen(false);
    setLifecycleHistory([]);
    setConfirmAction(null);
    loadContact();
  }, [id, location.search, loadContact]);

  useEffect(() => {
    let current = true;
    const path = isTravel && user?.role !== 'ADMIN' && canAssignOwner
      ? '/api/contacts/assignees'
      : '/api/staff?fields=summary';
    fetchStaff(path).then((rows) => { if (current) setStaff(rows); });
    return () => { current = false; };
  }, [isTravel, user?.role, canAssignOwner]);

  const overviewContactId = contact?.id;
  const overviewActivityRefreshId = contact?.activities?.[0]?.id;
  const overviewNoteActivities = overviewActivities.filter((activity) => activity.type === 'Note');
  const latestGenericNoteActivity = isGeneric
    ? [...overviewNoteActivities, ...(contact?.activities || [])]
      .filter((activity) => activity.type === 'Note' && activity.description)
      .reduce((latest, activity) => (
        !latest || new Date(activity.createdAt) > new Date(latest.createdAt)
          ? activity
          : latest
      ), null)
    : null;

  useEffect(() => {
    if (!overviewContactId) return undefined;
    let cancelled = false;
    setOverviewActivitiesLoading(true);
    const overviewPage = isGeneric ? 1 : overviewActivityPage;
    const overviewLimit = isGeneric ? 100 : 5;
    fetchActivities(overviewContactId, overviewPage, overviewLimit)
      .then((result) => {
        if (cancelled) return;
        setOverviewActivities(result.data);
        setOverviewActivityTotal(result.total);
        setOverviewActivityTotalPages(result.totalPages);
      })
      .catch(() => {
        if (cancelled) return;
        setOverviewActivities([]);
        setOverviewActivityTotal(0);
        setOverviewActivityTotalPages(1);
      })
      .finally(() => { if (!cancelled) setOverviewActivitiesLoading(false); });
    return () => { cancelled = true; };
  }, [overviewContactId, overviewActivityRefreshId, overviewActivityPage, isGeneric]);

  useEffect(() => {
    if (!moreOpen) return undefined;
    const onDown = (e) => { if (moreRef.current && !moreRef.current.contains(e.target)) setMoreOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setMoreOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);

  useEffect(() => {
    if (modal || dealModal.open || seqPicker || confirmAction || isCustomizing || overviewEditOpen || lifecycleHistoryOpen || leadStatusManagerOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') closeProfile(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, dealModal.open, seqPicker, confirmAction, isCustomizing, overviewEditOpen, lifecycleHistoryOpen, leadStatusManagerOpen, closeProfile]);

  useEffect(() => {
    if (!overviewEditOpen) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape' && !overviewEditSaving && !defaultStagesWarningOpen) setOverviewEditOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [defaultStagesWarningOpen, overviewEditOpen, overviewEditSaving]);

  useEffect(() => {
    if (!lifecycleHistoryOpen) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') setLifecycleHistoryOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lifecycleHistoryOpen]);

  useEffect(() => {
    if (!isCustomizing) { setFieldPickerOpen(false); }
  }, [isCustomizing]);

  const patchField = useCallback(async (data) => {
    const prev = contact;
    setContact({ ...contact, ...data });
    try {
      const updated = await patchContact(id, data);
      setContact(updated);
      if (Object.prototype.hasOwnProperty.call(data, 'tags')) {
        broadcastContactTagsUpdate(id, updated.tags ?? data.tags);
      }
      fetchScore(id)
        .then((score) => setLiveScore(score?.liveComputedScore ?? updated.aiScore ?? null))
        .catch(() => setLiveScore(updated.aiScore ?? null));
      // The update response is a flat Contact row. Reload after a status
      // change so the newly-created lifecycle activity is available to the
      // separate Activities tab immediately.
      if (Object.prototype.hasOwnProperty.call(data, 'status') && prev.status !== updated.status) {
        await loadContact();
      }
      notify.success('Saved.');
    } catch {
      setContact(prev);
      notify.error('Could not save changes.');
      throw new Error('save failed');
    }
  }, [contact, id, loadContact, notify]);

  const changeStatus = async (
    status,
    lifecycleStageKey,
    lifecycleTransitionReason = '',
    genericTransitionPath = null,
  ) => {
    if (!contact || (contact.status === status && (!isGeneric || !lifecycleStageKey || contact.lifecycleStageKey === lifecycleStageKey))) return;
    const prev = contact;
    const prevLifecycleStageSelections = lifecycleStageSelections;
    const transitionPath = isGeneric && Array.isArray(genericTransitionPath) && genericTransitionPath.length
      ? genericTransitionPath
      : [{ backend: status, id: lifecycleStageKey, label: isGeneric ? genericLeadStatusLabel(status) : status }];
    const finalStep = transitionPath[transitionPath.length - 1];
    const previousStageIndex = isGeneric
      ? statusPipelineSegments.findIndex((segment) => segment.options.some((option) => option.id === contact.lifecycleStageKey))
      : -1;
    const finalStageIndex = isGeneric
      ? statusPipelineSegments.findIndex((segment) => segment.options.some((option) => option.id === finalStep.id))
      : -1;
    const movedBackward = previousStageIndex >= 0 && finalStageIndex >= 0 && finalStageIndex < previousStageIndex;
    const optimisticPayload = {
      status: finalStep.backend,
      ...(isGeneric && finalStep.id ? { lifecycleStageKey: finalStep.id } : {}),
    };
    const optimisticContact = { ...contact, ...optimisticPayload };
    setContact(optimisticContact);
    broadcastContactLifecycleUpdate(optimisticContact);
    try {
      let updated = contact;
      for (let index = 0; index < transitionPath.length; index += 1) {
        const step = transitionPath[index];
        const payload = {
          status: step.backend,
          ...(isGenericLeadsDetail ? { leadStatusStages: true } : {}),
          ...(isGeneric && step.id ? { lifecycleStageKey: step.id } : {}),
          ...(isGeneric && index === transitionPath.length - 1 && lifecycleTransitionReason
            ? { lifecycleTransitionReason }
            : {}),
        };
        updated = await patchContact(id, payload);
      }
      setContact(updated);
      broadcastContactLifecycleUpdate({
        ...updated,
        status: updated?.status ?? optimisticPayload.status,
        lifecycleStageKey: updated?.lifecycleStageKey ?? optimisticPayload.lifecycleStageKey,
      });
      if (isGeneric) {
        setLifecycleStageSelections((current) => {
          const next = { ...current };
          if (movedBackward) {
            statusPipelineSegments.slice(finalStageIndex + 1).forEach((segment) => {
              delete next[segment.id];
            });
          }
          for (const step of transitionPath) {
            const segment = statusPipelineSegments.find((item) => item.options.some((option) => option.id === step.id));
            if (segment) next[segment.id] = step.id;
          }
          return next;
        });
      }
      notify.success(`Status changed to ${finalStep.label || genericLeadStatusLabel(finalStep.backend)}.`);
    } catch {
      setContact(prev);
      broadcastContactLifecycleUpdate(prev);
      setLifecycleStageSelections(prevLifecycleStageSelections);
      if (isGeneric) await loadContact().catch(() => {});
      notify.error('Could not update status.');
    }
  };

  const changeOwner = async (userId) => {
    if (!canAssignOwner) return;
    const prev = contact.assignedToId ?? null;
    const next = userId === '' ? null : parseInt(userId, 10);
    setContact({ ...contact, assignedToId: next });
    try {
      const updated = await assignOwner(id, next);
      setContact((c) => ({ ...c, assignedTo: updated.assignedTo, assignedToId: updated.assignedToId ?? next }));
      notify.success('Owner updated.');
    } catch {
      setContact({ ...contact, assignedToId: prev });
      notify.error('Could not update owner.');
    }
  };

  const pickStage = (stageIdOrLabel) => {
    setOpenSeg(null);
    const opt = segOptionById(stageIdOrLabel, statusPipelineSegments) || segOption(stageIdOrLabel, statusPipelineSegments);
    if (!opt) return;
    const nextStageIndex = statusPipelineSegments.findIndex((segment) => segment.options.some((option) => option.id === opt.id));
    const currentStageLabel = isGeneric
      ? (isGenericLeadsDetail ? leadStatuses.label(contact?.status) : genericLeadStatusLabel(contact?.status))
      : defaultStageFor(contact?.status, isWellness, isTravel);
    const currentStageIndex = contact?.lifecycleStageKey
      ? statusPipelineSegments.findIndex((segment) => segment.options.some((option) => option.id === contact.lifecycleStageKey))
      : segIndexOf(currentStageLabel, statusPipelineSegments);
    const currentStageOption = contact?.lifecycleStageKey
      ? segOptionById(contact.lifecycleStageKey, statusPipelineSegments)
      : segOption(currentStageLabel, statusPipelineSegments);
    if (isGeneric && currentStageOption?.negative && nextStageIndex > currentStageIndex) return;
    const isBackward = isGeneric && currentStageIndex >= 0 && nextStageIndex >= 0 && nextStageIndex < currentStageIndex;
    if (isGeneric && (opt.negative || isBackward)) {
      setPendingStageTransition({ option: opt, isBackward, reason: '', currentStageIndex, nextStageIndex });
      return;
    }
    setStageSel(opt.id || opt.label);
    const transitionPath = isGeneric && nextStageIndex > currentStageIndex
      ? statusPipelineSegments
        .slice(currentStageIndex + 1, nextStageIndex + 1)
        .map((segment, index, segments) => (
          index === segments.length - 1 ? opt : segment.options.find((option) => !option.negative)
        )).filter(Boolean)
      : [opt];
    changeStatus(opt.backend, opt.id, '', transitionPath);
  };

  const confirmStageTransition = async () => {
    const pending = pendingStageTransition;
    if (!pending) return;
    const reason = pending.reason.trim();
    if (pending.option.negative && !reason) {
      notify.error('Enter a reason for selecting this negative stage.');
      return;
    }
    setPendingStageTransition(null);
    if (isGeneric) {
      setStageSel(pending.option.id || pending.option.label);
      const transitionPath = !pending.isBackward && pending.nextStageIndex > pending.currentStageIndex
        ? statusPipelineSegments
          .slice(pending.currentStageIndex + 1, pending.nextStageIndex + 1)
          .map((segment, index, segments) => (
            index === segments.length - 1 ? pending.option : segment.options.find((option) => !option.negative)
          )).filter(Boolean)
        : [pending.option];
      await changeStatus(pending.option.backend, pending.option.id, reason, transitionPath);
    } else {
      setStageSel(pending.option.id || pending.option.label);
      await changeStatus(pending.option.backend, pending.option.id, reason);
    }
  };

  const persistPrefs = (next) => {
    try {
      localStorage.setItem('cp-overview-prefs', JSON.stringify(next));
    } catch (_e) {
      notify.error('Could not save preference.');
    }
  };

  const togglePref = (key) => {
    setPrefs((p) => {
      const next = { ...p, [key]: !p[key] };
      persistPrefs(next);
      return next;
    });
  };

  const saveVisibleFields = (orderedKeys) => {
    const clean = normalizeVisibleKeys(orderedKeys);
    const visibleFields = defaultVisibleFields();
    for (const k of clean) visibleFields[k] = true;
    setPrefs((p) => {
      const next = { ...p, visibleFields, fieldOrder: clean };
      persistPrefs(next);
      return next;
    });
    setFieldPickerOpen(false);
  };

  const goNeighbor = async (dir) => {
    try {
      const neighborListUrl = isGenericLeadsDetail
        ? '/api/contacts?status=Lead&includeCrmStatuses=true&limit=200'
        : isLeadsDetail
          ? '/api/contacts?status=Lead&limit=200'
          : '/api/contacts?limit=200';
      const list = await fetchApi(
        neighborListUrl,
        { silent: true },
      );
      const arr = Array.isArray(list) ? list : list?.data || [];
      const idx = arr.findIndex((c) => String(c.id) === String(id));
      const target = idx >= 0 ? arr[idx + dir] : null;
      if (target) {
        const targetBase = `${isLeadsDetail ? '/leads' : '/contacts'}/${target.id}`;
        const targetPath = isGenericLeadsDetail && detailPage
          ? `${targetBase}?page=${detailPage}&limit=${detailPageSize}`
          : targetBase;
        navigate(targetPath, { state: location.state });
      } else {
        const recordLabel = isLeadsDetail ? 'lead' : 'contact';
        notify.info(dir > 0 ? `This is the last ${recordLabel}.` : `This is the first ${recordLabel}.`);
      }
    } catch {
      notify.error(`Could not load ${isLeadsDetail ? 'leads' : 'contacts'}.`);
    }
  };

  const refresh = useCallback(() => loadContact(), [loadContact]);

  const sections = useMemo(() => (contact ? buildOverviewSections(contact) : []), [contact]);
  const extraSections = sections.filter((s) => s.title !== 'Summary');
  const meetings = useMemo(() => (contact?.activities || []).filter((a) => a.type === 'Meeting'), [contact]);
  const lastTouch = useMemo(
    () => (contact?.activities || []).find((a) => ['Call', 'Email', 'Meeting'].includes(a.type)) || null,
    [contact],
  );
  const deals = contact?.deals || [];
  const appointments = contact?.appointments || [];
  const tags = Array.isArray(contact?.tags) ? contact.tags : [];
  const wellnessTagRecords = [...tagCatalog, ...tags
    .filter((tag) => !tagCatalog.some((record) => tagKey(record.name) === tagKey(tag)))
    .map((name) => ({ name: String(name), color: fallbackTagColor(name) }))];
  const filteredWellnessTags = wellnessTagRecords.filter((record) => !tagSearch.trim() || record.name.toLowerCase().includes(tagSearch.trim().toLowerCase()));
  const authorOf = (a) => staff.find((u) => String(u.id) === String(a.userId))?.name
    || (a.userId ? `User #${a.userId}` : 'System');

  const closeMore = () => setMoreOpen(false);

  const downloadJson = (filename, data) => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(link.href);
  };

  const handleClone = async () => {
    closeMore();
    try {
      // Cloning is an explicit user action, so intentionally bypass the
      // normal duplicate preflight and preserve the source contact values.
      const cloneStamp = Date.now().toString(36);
      const cloneEmail = isGeneric
        ? contact.email
        : (contact.email && contact.email.includes('@') ? contact.email.replace('@', `+clone-${cloneStamp}@`) : `clone-${cloneStamp}@placeholder.local`);
      const created = await fetchApi(`/api/contacts${isGeneric ? '?force=true' : ''}`, {
        method: 'POST',
        body: JSON.stringify({
          name: `${contact.name} (Copy)`,
          email: cloneEmail,
          phone: isGeneric ? contact.phone || undefined : undefined,
          company: contact.company || undefined,
          title: contact.title || undefined,
          status: contact.status || 'Lead',
          source: contact.source || undefined,
          tags: tags.length ? tags : undefined,
        }),
      });
      notify.success('Contact cloned.');
      if (created?.id) navigate(`/contacts/${created.id}`);
    } catch { /* fetchApi surfaces the error toast */ }
  };

  const askDelete = () => {
    closeMore();
    setConfirmAction({
      key: 'delete',
      title: `Delete ${contact.name}?`,
      body: isGeneric
        ? 'Do you want to delete this contact permanently? This action cannot be undone.'
        : 'The contact will be moved to trash. You can restore it later from the contacts list.',
      confirmLabel: 'Delete',
    });
  };

  const askForget = () => {
    closeMore();
    setConfirmAction({
      key: 'forget',
      title: `Forget ${contact.name}?`,
      body: 'This permanently erases personal data (messages, calls, consent records) and anonymizes the contact per GDPR. This cannot be undone.',
      confirmLabel: 'Forget',
    });
  };

  const runConfirmAction = async () => {
    const key = confirmAction?.key;
    setConfirmAction(null);
    try {
      if (key === 'delete') {
        await fetchApi(`/api/contacts/${contact.id}`, { method: 'DELETE' });
        notify.success('Contact deleted.');
        closeProfile();
      } else if (key === 'forget') {
        await fetchApi(`/api/gdpr/contact/${contact.id}`, { method: 'DELETE' });
        notify.success('Contact data erased (GDPR).');
        closeProfile();
      }
    } catch { /* fetchApi surfaces the error toast */ }
  };

  const openSeqPicker = async () => {
    closeMore();
    setSeqPicker(true);
    setSeqLoading(true);
    try {
      const list = await fetchApi('/api/sequences?fields=summary', { silent: true });
      setSequences(Array.isArray(list) ? list : []);
    } catch {
      setSequences([]);
    } finally {
      setSeqLoading(false);
    }
  };

  const enrollInSequence = async (seq) => {
    try {
      await fetchApi(`/api/sequences/${seq.id}/enroll`, {
        method: 'POST',
        body: JSON.stringify({ contactId: contact.id }),
      });
      notify.success(`Added to sequence "${seq.name}".`);
      setSeqPicker(false);
    } catch { /* fetchApi surfaces the error toast (e.g. already enrolled) */ }
  };

  const handleExport = async () => {
    closeMore();
    try {
      const data = await fetchApi(`/api/gdpr/export/contact/${contact.id}`, { method: 'POST' });
      const exportLabel = isGeneric ? 'lead' : 'contact';
      downloadJson(`${exportLabel}-${contact.id}-export.json`, data);
      notify.success(`${isGeneric ? 'Lead' : 'Contact'} data exported.`);
    } catch { /* fetchApi surfaces the error toast (Admin/Manager only) */ }
  };

  const handleUnsubscribe = async () => {
    closeMore();
    try {
      await fetchApi('/api/gdpr/consent', {
        method: 'POST',
        body: JSON.stringify({ contactId: contact.id, type: 'email', granted: false, source: 'contact-profile-menu' }),
      });
      notify.success('Contact unsubscribed from marketing emails.');
    } catch { /* fetchApi surfaces the error toast */ }
  };

  const openAction = (kind) => {
    if (kind === 'email' && !contact.email) {
      notify.error('Add an email address before composing.');
      return;
    }
    if (kind === 'call' && isGeneric && !contact.phone) {
      notify.error('Phone number is required to make a call.');
      return;
    }
    if (kind === 'call' && isGeneric) {
      setGenericCallLead(contact);
      return;
    }
    if (kind === 'whatsapp' && !(contact.whatsappPhone || contact.phone)) {
      notify.error('Add a WhatsApp or phone number first.');
      return;
    }
    if ((kind === 'call' || kind === 'sms') && !contact.phone) {
      notify.error('Add a phone number first.');
      return;
    }
    if (kind === 'email' && isTravel) {
      navigate(`/inbox?travelComposeTo=${encodeURIComponent(contact.email)}`);
      return;
    }
    if (kind === 'email' && isWellness) {
      const returnTo = `${location.pathname}${location.search}${location.hash}`;
      navigate(`/inbox?wellnessComposeTo=${encodeURIComponent(contact.email)}&wellnessComposeReturnTo=${encodeURIComponent(returnTo)}`);
      return;
    }
    if (kind === 'meeting' && isTravel) {
      navigate(`/inbox?travelScheduleContactId=${encodeURIComponent(contact.id)}`);
      return;
    }
    if (kind === 'meeting' && isWellness) {
      const returnTo = `${location.pathname}${location.search}${location.hash}`;
      navigate(`/inbox?wellnessScheduleContactId=${encodeURIComponent(contact.id)}&wellnessScheduleReturnTo=${encodeURIComponent(returnTo)}`);
      return;
    }
    if (kind === 'task' && isTravel) {
      const returnTo = `${location.pathname}${location.search}${location.hash}`;
      navigate(`/tasks?create=1&contactId=${encodeURIComponent(contact.id)}&returnTo=${encodeURIComponent(returnTo)}`);
      return;
    }
    setModal(kind);
  };

  const openTravelEmail = (event) => {
    if (!isTravel && !isWellness) return;
    event.preventDefault();
    openAction('email');
  };

  const openContactCall = () => {
    if (isGeneric) {
      if (!contact?.phone) {
        notify.error('Phone number is required to make a call.');
        return;
      }
      setGenericCallLead(contact);
      return;
    }
    if (!isWellness) {
      openAction('call');
      return;
    }
    const appointment = appointments[0];
    if (!appointment) {
      notify.info('No appointment available.');
      return;
    }
    setWellnessCallTarget(appointment);
  };

  const openContactDeal = () => {
    if (isTravel) {
      const returnTo = `/contacts/${contact.id}?tab=deals`;
      navigate(`/travel/pipeline?newDeal=1&contactId=${encodeURIComponent(contact.id)}&returnTo=${encodeURIComponent(returnTo)}`);
      return;
    }
    if (isWellness) {
      openWellnessBooking();
      return;
    }
    setDealModal({ open: true, deal: null });
  };

  const openExistingDeal = (deal) => {
    if (isGeneric && deal?.id) {
      navigate(`/deals/${deal.id}`);
      return;
    }
    setDealModal({ open: true, deal });
  };

  const focusNotes = () => {
    setEditingNote(null);
    if (isGeneric) {
      genericNoteInitialValueRef.current = noteDraft;
      setNoteComposerOpen(true);
      return;
    }
    setNoteComposerOpen(true);
    setTimeout(() => {
      if (!noteComposerRef.current) return;
      noteComposerRef.current.textContent = '';
      noteComposerRef.current.focus();
    }, 60);
  };

  const highlightedNotesForContactRef = useRef(null);
  useEffect(() => {
    const requestedNoteId = location.state?.highlightNoteId;
    if (
      !isGeneric ||
      !contact?.id ||
      requestedNoteId == null ||
      highlightedNotesForContactRef.current === `${contact.id}:${requestedNoteId}`
    ) return;
    highlightedNotesForContactRef.current = `${contact.id}:${requestedNoteId}`;
    setActiveTab('overview');
    setSummaryOpen(true);
    setPrefs((current) => ({ ...current, timeline: true }));
    setHighlightedNoteId(String(requestedNoteId));
    const { highlightNoteId: _highlightNoteId, ...remainingState } = location.state;
    navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: remainingState,
    });
  }, [contact?.id, isGeneric, location.pathname, location.search, location.state, navigate]);

  useEffect(() => {
    if (!highlightedNoteId || overviewActivitiesLoading || !notesRef.current) return undefined;
    const note = Array.from(notesRef.current.querySelectorAll('[data-note-activity-id]'))
      .find((item) => item.getAttribute('data-note-activity-id') === String(highlightedNoteId));
    (note || notesRef.current).scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    const timeoutId = window.setTimeout(() => setHighlightedNoteId(null), 2000);
    return () => window.clearTimeout(timeoutId);
  }, [highlightedNoteId, overviewActivities, overviewActivitiesLoading]);

  const openNoteEditor = (activity) => {
    setEditingNote(activity);
    if (isGeneric) {
      genericNoteInitialValueRef.current = activity.description || '';
      setNoteComposerOpen(true);
      return;
    }
    setNoteComposerOpen(true);
    setTimeout(() => {
      if (!noteComposerRef.current) return;
      noteComposerRef.current.innerHTML = sanitizeRichTextHtml(activity.description || '');
      noteComposerRef.current.focus();
    }, 60);
  };

  const deleteGenericNote = async (activity) => {
    if (!isGeneric || deletingNoteId !== null) return;
    const confirmed = await notify.confirm({
      message: 'Delete this note?',
      confirmText: 'Delete',
      destructive: true,
    });
    if (!confirmed) return;
    setDeletingNoteId(activity.id);
    try {
      await deleteActivity(id, activity.id);
      setOverviewActivities((current) => current.filter((item) => item.id !== activity.id));
      setOverviewActivityTotal((current) => Math.max(0, current - 1));
      setContact((current) => current ? {
        ...current,
        activities: (current.activities || []).filter((item) => item.id !== activity.id),
      } : current);
      notify.success('Note deleted.');
    } catch (error) {
      notify.error(error?.body?.error || error?.message || 'Failed to delete note.');
    } finally {
      setDeletingNoteId(null);
    }
  };

  useEffect(() => {
    if (!isGeneric || !noteComposerOpen || !noteComposerRef.current) return;
    // Initialise immediately after the generic composer mounts. The previous
    // delayed callback could clear characters entered during its 60 ms window.
    noteComposerRef.current.innerHTML = sanitizeGenericRichTextHtml(genericNoteInitialValueRef.current);
    noteComposerRef.current.focus();
  }, [isGeneric, noteComposerOpen, editingNote]);

  const saveContactDetailsField = useCallback(async (field, value) => {
    if (field.custom) {
      const customFields = { [field.key]: value };
      const updated = await patchContact(id, { customFields });
      setContact({ ...updated, customFields: { ...(contact.customFields || {}), ...customFields } });
      notify.success('Saved.');
      return;
    }
    if (field.key === 'firstName' || field.key === 'lastName') {
      const parts = String(contact.name || '').trim().split(/\s+/).filter(Boolean);
      const first = field.key === 'firstName' ? value : (contact.firstName || parts[0] || '');
      const last = field.key === 'lastName' ? value : (contact.lastName || parts.slice(1).join(' '));
      await patchField({ name: [first, last].filter(Boolean).join(' ') });
      return;
    }
    await patchField({ [field.key]: value });
  }, [contact, id, notify, patchField]);

  const handleContactDetailsAction = (action) => {
    if (action === 'see-all-details') { setActiveTab('details'); return; }
    if (action === 'manage-fields') { setIsCustomizing(true); return; }
    if (['email', 'call', 'sms'].includes(action)) openAction(action);
    if (action === 'note') focusNotes();
    if (action === 'task' || action === 'meeting') openAction(action);
    if (action === 'activities') { setActivityPreset('Call'); setModal('activity'); }
    if (action === 'deal') setDealModal({ open: true, deal: null });
  };

  const formatNote = (command, value = null) => {
    noteComposerRef.current?.focus();
    if (typeof document.execCommand === 'function') document.execCommand(command, false, value);
    const isActive = typeof document.queryCommandState === 'function'
      ? document.queryCommandState(command)
      : false;
    setNoteFormatting((current) => ({ ...current, [command]: isActive }));
  };

  const insertNoteImage = (event) => {
    event.preventDefault();
    const selection = window.getSelection?.();
    if (selection?.rangeCount && noteComposerRef.current) {
      const range = selection.getRangeAt(0);
      const container = range.commonAncestorContainer.nodeType === Node.TEXT_NODE
        ? range.commonAncestorContainer.parentNode
        : range.commonAncestorContainer;
      if (container && noteComposerRef.current.contains(container)) {
        noteSelectionRef.current = range.cloneRange();
      }
    }
    noteImageInputRef.current?.click();
  };

  const handleNoteImageFile = async (event) => {
    const image = event.target.files?.[0];
    event.target.value = '';
    if (!image || !image.type.startsWith('image/')) return;
    setNoteImageUploading(true);
    try {
      const formData = new FormData();
      formData.append('image', image, image.name);
      formData.append('purpose', 'generic-crm-note');
      const uploaded = await fetchApi('/api/uploads/image', { method: 'POST', body: formData });
      if (!uploaded?.url) throw new Error('Image upload returned no URL');
      const editor = noteComposerRef.current;
      if (!editor) return;
      editor.focus();
      const selection = window.getSelection?.();
      if (selection && noteSelectionRef.current) {
        selection.removeAllRanges();
        selection.addRange(noteSelectionRef.current);
      }
      const imageCount = editor.querySelectorAll('img').length;
      if (typeof document.execCommand === 'function') {
        document.execCommand('insertImage', false, uploaded.url);
      }
      if (editor.querySelectorAll('img').length === imageCount) {
        const element = document.createElement('img');
        element.src = uploaded.url;
        element.alt = image.name || 'Selected image';
        editor.appendChild(element);
      }
      noteSelectionRef.current = null;
    } catch (error) {
      notify.error(error?.body?.error || error?.message || 'Failed to upload image');
    } finally {
      setNoteImageUploading(false);
    }
  };

  const handleNotePaste = (event) => {
    const image = Array.from(event.clipboardData?.files || []).find((file) => file.type.startsWith('image/'));
    if (image) {
      event.preventDefault();
      const reader = new FileReader();
      reader.onload = () => {
        noteComposerRef.current?.focus();
        document.execCommand('insertImage', false, String(reader.result || ''));
      };
      reader.readAsDataURL(image);
      return;
    }
    if (event.clipboardData?.getData('text/html')) return;
    const pastedText = event.clipboardData?.getData('text/plain')?.trim() || '';
    if (!/^(?:https?:\/\/|mailto:)[^\s]+$/i.test(pastedText)) return;
    event.preventDefault();
    const safeText = pastedText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    document.execCommand('insertHTML', false, `<a href="${safeText}" target="_blank" rel="noopener noreferrer">${safeText}</a>`);
  };

  useEffect(() => {
    if (!noteComposerOpen) return undefined;
    const updateFormatting = () => {
      if (!noteComposerRef.current?.contains(document.activeElement)) return;
      const commands = ['bold', 'italic', 'underline', 'insertUnorderedList', 'insertOrderedList', 'justifyLeft', 'justifyCenter'];
      const queryCommandState = (command) => (
        typeof document.queryCommandState === 'function' ? document.queryCommandState(command) : false
      );
      setNoteFormatting(Object.fromEntries(commands.map((command) => [command, queryCommandState(command)])));
    };
    document.addEventListener('selectionchange', updateFormatting);
    return () => document.removeEventListener('selectionchange', updateFormatting);
  }, [noteComposerOpen]);

  const handleRichNoteSave = async () => {
    const editorHtml = noteComposerRef.current?.innerHTML || '';
    const html = isGeneric
      ? sanitizeGenericRichTextHtml(editorHtml)
      : sanitizeRichTextHtml(editorHtml);
    const body = noteComposerRef.current?.innerText?.trim()
      || noteComposerRef.current?.textContent?.trim()
      || '';
    if (!body && !html.includes('<img')) return;
    setNoteSaving(true);
    try {
      const richPayload = isGeneric
        ? { description: html, richDescriptionBase64: encodeRichTextHtml(html) }
        : { description: html };
      const savedActivity = editingNote
        ? await patchActivity(id, editingNote.id, richPayload)
        : await postActivity(id, { type: 'Note', ...richPayload });
      const activity = {
        ...savedActivity,
        type: savedActivity?.type || 'Note',
        description: savedActivity?.description || html,
        createdAt: savedActivity?.createdAt || new Date().toISOString(),
      };
      notify.success(editingNote ? 'Note updated.' : 'Note added.');
      setNoteComposerOpen(false);
      setEditingNote(null);
      setNoteDraft('');
      if (noteComposerRef.current) noteComposerRef.current.innerHTML = '';
      setOverviewActivities((current) => editingNote
        ? current.map((item) => (item.id === activity.id ? activity : item))
        : [activity, ...current]);
      broadcastContactNoteUpdate(id, activity);
    } catch {
      notify.error(editingNote ? 'Failed to update note.' : 'Failed to add note.');
    } finally {
      setNoteSaving(false);
    }
  };

  const handleAddTag = async (e) => {
    e.preventDefault();
    const t = tagDraft.trim();
    if (!t || tags.includes(t)) {
      setTagDraft('');
      return;
    }
    setTagSaving(true);
    try {
      await patchField({ tags: [...tags, t] });
      setTagDraft('');
    } finally {
      setTagSaving(false);
    }
  };

  const openWellnessTagPicker = () => {
    setPendingTags(dedupeTags(tags));
    setTagSearch('');
    setNewTagName('');
    setNewTagColor(GENERIC_TAG_COLORS[0]);
    setTagMutationError('');
    setTagPickerOpen(true);
  };

  const toggleWellnessTag = (nameValue) => {
    setPendingTags((current) => current.some((tag) => tagKey(tag) === tagKey(nameValue))
      ? current.filter((tag) => tagKey(tag) !== tagKey(nameValue))
      : [...current, nameValue]);
  };

  const applyWellnessTags = async () => {
    setTagSelectionSaving(true);
    try {
      await patchField({ tags: dedupeTags(pendingTags) });
      setTagPickerOpen(false);
    } catch {
      setTagMutationError('Could not save tags.');
    } finally {
      setTagSelectionSaving(false);
    }
  };

  const removeWellnessTag = async (nameValue) => {
    setTagSaving(true);
    try {
      await patchField({ tags: tags.filter((tag) => tagKey(tag) !== tagKey(nameValue)) });
    } finally {
      setTagSaving(false);
    }
  };

  const createWellnessTag = async () => {
    const nameValue = newTagName.trim();
    if (!nameValue || tagCatalog.some((record) => tagKey(record.name) === tagKey(nameValue))) {
      setTagMutationError(nameValue ? 'That tag already exists.' : 'Enter a tag name.');
      return;
    }
    setTagCreating(true);
    try {
      const created = await fetchApi('/api/contacts/tags', {
        method: 'POST',
        body: JSON.stringify({ name: nameValue, color: newTagColor }),
      });
      const record = normalizeTagRecords([created])[0] || { name: nameValue, color: newTagColor };
      setTagCatalog((current) => [...current, record]);
      setPendingTags((current) => [...current, record.name]);
      setNewTagName('');
      setTagMutationError('');
    } catch {
      setTagMutationError('Could not create tag.');
    } finally {
      setTagCreating(false);
    }
  };

  const changeWellnessTagColor = async (nameValue, color) => {
    const key = tagKey(nameValue);
    const previous = tagCatalog;
    setTagColorSaving(key);
    setTagCatalog((current) => current.map((record) => tagKey(record.name) === key ? { ...record, color } : record));
    try {
      await fetchApi(`/api/contacts/tags/${encodeURIComponent(nameValue)}`, {
        method: 'PATCH',
        body: JSON.stringify({ color }),
      });
    } catch {
      setTagCatalog(previous);
      setTagMutationError('Could not update tag color.');
    } finally {
      setTagColorSaving('');
    }
  };

  const deleteGenericOverviewTag = async (nameValue) => {
    const key = tagKey(nameValue);
    if (!isGeneric || !key || tagDeleting) return;
    const confirmed = await notify.confirm({
      title: 'Delete saved tag?',
      message: `Delete "${nameValue}" from every lead in this pipeline? This cannot be undone.`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      destructive: true,
    });
    if (!confirmed) return;

    setTagDeleting(key);
    setTagMutationError('');
    try {
      const result = await fetchApi('/api/contacts/tags', {
        method: 'DELETE',
        body: JSON.stringify({ tag: nameValue, status: 'Lead' }),
      });
      setTagCatalog((current) => current.filter((record) => tagKey(record.name) !== key));
      setPendingTags((current) => current.filter((tag) => tagKey(tag) !== key));
      setContact((current) => current
        ? { ...current, tags: dedupeTags(current.tags).filter((tag) => tagKey(tag) !== key) }
        : current);
      notify.success(`Deleted "${nameValue}" from ${result?.updatedContacts ?? 0} lead${(result?.updatedContacts ?? 0) === 1 ? '' : 's'}`);
    } catch {
      setTagMutationError('Could not delete tag.');
    } finally {
      setTagDeleting('');
    }
  };

  const shell = (content) => {
    if (renderStandaloneLeadPage) {
      return (
        <section className={`cp-full-page${isGenericLeadsDetail ? ' cp-profile-fixed--generic cp-profile-fixed--standalone' : ''}`} aria-label="Contact profile">
          <div className="cp-full-page-toolbar">
            <button type="button" className="cp-back" onClick={closeProfile} aria-label={closeLabel}>
              <ChevronLeft size={16} />
              {closeLabel}
            </button>
          </div>
          <div className="cp-full-page-scroll">
            <div className="cp-wrap">
              {content}
            </div>
          </div>
        </section>
      );
    }

    return (
      <div className="cp-slide-root">
        {shouldRenderListBackdrop && (
          <div className="cp-slide-bg">
            {showGenericLeadsBackdrop
              ? <Leads initialListState={leadsBackdropListState} />
              : <Contacts />}
          </div>
        )}
        <div className="cp-backdrop" onClick={closeProfile} aria-hidden="true" />
        <aside className={`cp-slide-panel${isGenericLeadsDetail ? ' cp-profile-fixed--generic' : ''}`} aria-label="Contact profile">
          <button type="button" className="cp-slide-close" onClick={closeProfile} aria-label="Close profile" title={closeLabel}>
            <X size={15} />
          </button>
          <div className="cp-slide-scroll">
            <div className="cp-wrap">
              {content}
            </div>
          </div>
        </aside>
      </div>
    );
  };

  if (loading) return shell(<p style={{ color: 'var(--text-secondary)' }}>Loading contact…</p>);
  if (!contact) {
    return shell(
      <div className="cp-soon"><h3>Contact not found</h3><button className="cp-action-btn" onClick={closeProfile}>{closeLabel}</button></div>,
    );
  }

  const displayedScore = liveScore ?? contact.aiScore ?? 0;
  const fitStars = Math.max(0, Math.min(5, Math.round((Number(displayedScore) || 0) / 20)));
  const ownerName = contact.assignedTo?.name || contact.assignedTo?.email || null;

  const saveSocLink = async (e, network) => {
    e.preventDefault();
    const clean = normalizeSocialUrl(socDraft);
    if (!clean) {
      notify.error('Enter a valid URL.');
      return;
    }
    setSocEdit(null);
    setSocDraft('');
    try {
      await patchField({ [network.key]: clean });
    } catch { /* patchField surfaces the error toast */ }
  };
  const selectedStageOption = (stageSel && (segOptionById(stageSel, statusPipelineSegments) || segOption(stageSel, statusPipelineSegments)))
    || (isGeneric && contact.lifecycleStageKey ? segOptionById(contact.lifecycleStageKey, statusPipelineSegments) : null);
  const statusStageOption = isGeneric
    ? statusPipelineSegments.flatMap((segment) => segment.options).find((option) => (
      [option.backend, option.status, option.label].some((value) => (
        String(value || '').trim().toLowerCase() === String(contact?.status || '').trim().toLowerCase()
      ))
    ))
    : null;
  const fallbackStageOption = statusPipelineSegments.flatMap((segment) => segment.options).find((option) => option.backend === contact.status);
  const selectedStageMatchesStatus = selectedStageOption && [
    selectedStageOption.backend,
    selectedStageOption.status,
    selectedStageOption.label,
  ].some((value) => String(value || '').trim().toLowerCase() === String(contact?.status || '').trim().toLowerCase());
  const historyStageOption = isGeneric
    ? lifecycleHistory
      .map((entry) => entry?.to)
      .find((entry) => String(entry?.status || '').trim().toLowerCase() === String(contact?.status || '').trim().toLowerCase())
    : null;
  const historyStage = historyStageOption ? segOptionById(historyStageOption.stageKey, statusPipelineSegments) : null;
  const activeStage = isGeneric
    ? (selectedStageMatchesStatus
      ? selectedStageOption.label
      : statusStageOption?.label || historyStage?.label || genericLeadStatusLabel(contact?.status) || 'New')
    : selectedStageOption && (isTravel || selectedStageOption.backend === contact.status)
      ? selectedStageOption.label
      : (fallbackStageOption?.label || defaultStageFor(contact.status, isWellness, isTravel));
  const activeSeg = segIndexOf(activeStage, statusPipelineSegments);
  const activeNegative = Boolean(segOption(activeStage, statusPipelineSegments)?.negative);
  const openOverviewEditor = () => {
    if (isGeneric) {
      setOverviewEditOpen(true);
      return;
    }
    const lifecycle = isWellness
      ? defaultStageFor(contact.status, true)
      : isTravel
        ? (contact.status === 'Customer' ? 'Customer' : contact.status === 'Prospect' ? 'Sales Qualified Lead' : 'Lead')
        : (contact.status === 'Customer'
        ? 'Customer'
        : contact.status === 'Prospect'
          ? 'Sales Qualified Lead'
          : 'Lead');
    setOverviewEdit({ lifecycle, status: contact.status || 'Lead' });
    setOverviewEditOpen(true);
  };

  const saveOverviewEditor = async () => {
    setOverviewEditSaving(true);
    try {
      if (isGeneric) {
        const cleaned = lifecycleDraft.map((segment) => ({
          id: segment.id,
          title: segmentDisplayTitle(segment).trim(),
          options: segment.options.map((option, optionIndex) => ({
            id: option.id,
            label: option.label.trim(),
            status: option.backend,
            negative: optionIndex > 0 || Boolean(option.negative),
          })),
        }));
        if (cleaned.some((segment) => !segment.title || segment.options.some((option) => !option.label))) {
          notify.error('Every stage and condition needs a name.');
          return;
        }
        await fetchApi(`/api/tenant-settings/${encodeURIComponent(GENERIC_LIFECYCLE_SETTING_KEY)}`, {
          method: 'PUT',
          body: JSON.stringify({ value: JSON.stringify(cleaned), category: 'lifecycle' }),
        });
        const next = normalizeLifecycleSegments(cleaned);
        setGenericLifecycleSegments(next);
        try {
          localStorage.removeItem(lifecycleDraftStorageKey);
        } catch (_error) {
          // Saving succeeded; unavailable browser storage needs no recovery.
        }
        skipLifecycleDraftPersistRef.current = true;
        setLifecycleDraft(cloneLifecycleSegments(next));
        setOverviewEditOpen(false);
        notify.success('Lifecycle stages updated everywhere they are linked.');
        return;
      }
      const updated = await patchContact(id, { status: overviewEdit.status });
      setContact(updated);
      await loadContact();
      setStageSel(isTravel
        ? activeStage
        : defaultStageFor(updated.status, isWellness, isTravel));
      setOverviewEditOpen(false);
      notify.success('Saved.');
    } catch {
      notify.error('Could not save changes.');
    } finally {
      setOverviewEditSaving(false);
    }
  };

  const addLifecycleStage = () => {
    const idValue = `custom-${Date.now()}-${lifecycleDraft.length}`;
    pendingLifecycleStageIdRef.current = idValue;
    setLifecycleDraft((current) => [...current, {
      id: idValue,
      title: 'New stage',
      options: [{ id: idValue, label: 'New stage', backend: 'Lead', negative: false }],
    }]);
  };

  const showDefaultLifecycleStages = () => {
    setDefaultStagesWarningOpen(true);
  };

  const applyDefaultLifecycleStages = () => {
    pendingLifecycleStageIdRef.current = PIPELINE_SEGS[0].id;
    setLifecycleDraft(cloneLifecycleSegments(PIPELINE_SEGS));
    setDefaultStagesWarningOpen(false);
  };

  const addLifecycleCondition = (stageIndex) => {
    setLifecycleDraft((current) => current.map((segment, index) => {
      if (index !== stageIndex || segment.options.length >= 2) return segment;
      const conditionId = `${segment.id}-condition-${Date.now()}`;
      return {
        ...segment,
        options: [...segment.options, {
          id: conditionId,
          label: 'New condition',
          backend: 'Lead',
          negative: true,
        }],
      };
    }));
  };

  const removeLifecycleCondition = (stageIndex, conditionIndex) => {
    setLifecycleDraft((current) => current.map((segment, index) => {
      if (index !== stageIndex || segment.options.length <= 1) return segment;
      const options = segment.options.filter((_, optionIndex) => optionIndex !== conditionIndex);
      return { ...segment, title: options[0]?.label || segment.title, options };
    }));
  };

  const openLifecycleHistory = async () => {
    setLifecycleHistoryOpen(true);
    setLifecycleHistoryLoading(true);
    try {
      const result = await fetchApi(`/api/contacts/${id}/lifecycle-history`, { silent: true });
      setLifecycleHistory(Array.isArray(result?.data) ? result.data : []);
    } catch {
      setLifecycleHistory([]);
      notify.error(`Could not load ${isGeneric ? 'status' : 'lifecycle'} history.`);
    } finally {
      setLifecycleHistoryLoading(false);
    }
  };

  const moveLifecycleStageTo = (index, target) => {
    setLifecycleDraft((current) => {
      if (!Number.isInteger(target) || target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const renderField = (f) => {
    if (f.key === '__owner') {
      if (!canAssignOwner) return ownerName || 'Unassigned';
      return (
        <select className="cp-input" value={contact.assignedToId ?? ''} onChange={(e) => changeOwner(e.target.value)} aria-label={isWellness ? 'Treatment owner' : 'Sales owner'}>
          <option value="">Unassigned</option>
          {staff.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
        </select>
      );
    }
    const raw = contact[f.key === 'tags' ? 'tags' : f.key];
    if (EDITABLE_TYPES.has(f.type)) {
      return (
        <InlineField
          value={raw ?? ''}
          display={linkDisplay(raw, f.type, f.type === 'email' ? openTravelEmail : undefined)}
          type={f.type === 'phone' ? 'text' : f.type}
          onSave={(v) => patchField({ [f.key]: v })}
        />
      );
    }
    return <ReadValue contact={contact} field={f} onEmailClick={openTravelEmail} isGeneric={isGeneric} />;
  };

  const overviewText = (raw) => (isEmpty(raw) ? (
    <span style={{ color: 'var(--text-secondary)' }}>Not available</span>
  ) : (
    <span>{String(raw)}</span>
  ));

  const renderOverviewField = (key) => {
    const configuredLabel = (ALL_OVERVIEW_FIELDS.find((f) => f.key === key) || {}).label || key;
    const label = key === 'leadId'
      ? 'Lead ID'
      : isWellness && key === 'owner'
        ? 'Assigned staff'
        : configuredLabel;
    const cell = (value) => (
      <div className="cp-field" key={key}>
        <div className="cp-label">{label}</div>
        <div className="cp-value">{value}</div>
      </div>
    );
    if (key === 'location') {
      const locationValue = contact.stateCode ?? contact.billingStateCode ?? '';
      return cell(
        <InlineField
          value={locationValue}
          display={locationValue || <span style={{ color: 'var(--text-secondary)' }}>Not available</span>}
          onSave={(v) => patchField({ stateCode: v })}
          placeholder="Enter location"
        />,
      );
    }
    if (key === 'phone') {
      return cell(
        <InlineField
          value={contact.phone ?? ''}
          display={linkDisplay(contact.phone, 'phone')}
          type="text"
          onSave={(v) => patchField({ phone: v })}
        />,
      );
    }
    if (key === 'company') {
      return cell(
        <button type="button" className="cp-link-btn" onClick={() => setActiveTab('accounts')}>
          {contact.company || 'Click to add'}
        </button>,
      );
    }
    if (key === 'owner') {
      return cell(
        !canAssignOwner ? (ownerName || 'Unassigned') : <select className="cp-input" value={contact.assignedToId ?? ''} onChange={(e) => changeOwner(e.target.value)} aria-label={isWellness ? 'Treatment owner' : 'Sales owner'}>
          <option value="">Unassigned</option>
          {staff.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
        </select>,
      );
    }
    if (key === 'email') {
      return cell(
        <InlineField
          value={contact.email ?? ''}
          display={contact.email ? (
            <span className="cp-email-value" title={contact.email}>
              {linkDisplay(contact.email, 'email', openTravelEmail)}
            </span>
          ) : undefined}
          type="text"
          onSave={(v) => patchField({ email: v })}
        />,
      );
    }
    if (key === 'createdAt') {
      return cell(isGeneric
        ? formatGenericCrmDateTime(contact.createdAt)
        : (timeAgo(contact.createdAt) || formatDate(contact.createdAt)));
    }
    if (key === 'leadId') {
      return cell(contact.id);
    }
    const nameParts = String(contact.name || '').split(' ').filter(Boolean);
    const extra = {
      firstName: contact.firstName ?? nameParts[0] ?? null,
      lastName: contact.lastName ?? (nameParts.length > 1 ? nameParts.slice(1).join(' ') : null),
      jobTitle: contact.title,
      workPhone: contact.workPhone,
      keyword: contact.keyword,
      note: latestGenericNoteActivity
        ? richTextToPlainText(latestGenericNoteActivity.description)
        : contact.note,
      medium: contact.medium ?? contact.source,
      monthlyBudget: contact.monthlyBudget,
    };
    if (isGeneric && key === 'note') {
      const noteValue = latestGenericNoteActivity?.description || contact.note;
      return cell(isEmpty(noteValue)
        ? <span style={{ color: 'var(--text-secondary)' }}>Not available</span>
        : <RichTextNotePreview value={noteValue} />);
    }
    if (key === 'website') {
      const raw = contact.website;
      return cell(isEmpty(raw) ? <span style={{ color: 'var(--text-secondary)' }}>Not available</span> : <span>{linkDisplay(raw, 'url')}</span>);
    }
    if (key === 'workPhone') {
      const raw = extra.workPhone;
      return cell(isEmpty(raw) ? <span style={{ color: 'var(--text-secondary)' }}>Not available</span> : <span>{linkDisplay(raw, 'phone')}</span>);
    }
    if (key === 'monthlyBudget') {
      const raw = extra.monthlyBudget;
      if (isEmpty(raw)) return cell(<span style={{ color: 'var(--text-secondary)' }}>Not available</span>);
      const num = Number(raw);
      return cell(Number.isFinite(num) ? <span>{formatMoney(num)}</span> : <span>{String(raw)}</span>);
    }
    if (key === 'messenger') {
      const raw = contact.telegram ?? contact.whatsapp ?? contact.teams ?? contact.messenger;
      return cell(overviewText(raw));
    }
    if (key === 'medium') {
      const raw = contact.medium ?? contact.source;
      return cell(
        <InlineField
          value={raw ?? ''}
          display={overviewText(raw)}
          onSave={(v) => patchField({ source: v })}
        />,
      );
    }
    if (key === 'adPlatform') {
      const raw = contact.advertisingPlatform ?? contact.adPlatform;
      const customKey = Object.keys(contact.customFields || {}).find((k) => ['advertising_platform', 'advertisingPlatform', 'ad_platform'].includes(k)) || 'advertising_platform';
      return cell(
        <InlineField
          value={raw ?? ''}
          display={overviewText(raw)}
          onSave={(v) => patchField({ customFields: { [customKey]: v } })}
        />,
      );
    }
    if (key === 'utmSource') return cell(overviewText(contact.utmSource));
    if (key === 'utmMedium') return cell(overviewText(contact.utmMedium));
    if (key === 'utmCampaign') return cell(overviewText(contact.utmCampaign));
    if (Object.prototype.hasOwnProperty.call(extra, key)) return cell(overviewText(extra[key]));
    return cell(overviewText(contact[key]));
  };

  const renderSection = (section) => {
    const visible = section.fields.filter((f) => {
      if (f.type === 'hidden') return false;
      if (f.key === '__owner') return true;
      if (EDITABLE_TYPES.has(f.type)) return true;
      return !isEmpty(contact[f.key === 'tags' ? 'tags' : f.key]);
    });
    if (visible.length === 0) return null;
    return (
      <div className="cp-card" key={section.title}>
        <h3>{section.title}</h3>
        <div className="cp-grid">
          {visible.map((f) => (
            <div className="cp-field" key={f.key + f.label}>
              <div className="cp-label">{f.label}</div>
              <div className="cp-value">{renderField(f)}</div>
            </div>
          ))}
        </div>
      </div>
    );
  };

  return shell(
    <>
      <div className="cp-header">
        <div className="cp-avatar">{(contact.name || '?').charAt(0).toUpperCase()}</div>
        <div className="cp-header-main">
          <h1 className="cp-name">
            <InlineField value={contact.name} onSave={(v) => patchField({ name: v })} />
          </h1>
          {(contact.title || contact.company) && (
            <p className="cp-sub">{[contact.title, contact.company].filter(Boolean).join(' • ')}</p>
          )}
          <div className="cp-contact-line">
            {contact.email && <a href={`mailto:${contact.email}`} onClick={openTravelEmail}>{contact.email}</a>}
            {contact.phone && <a href={`tel:${String(contact.phone).replace(/\s/g, '')}`}>{contact.phone}</a>}
            {ownerName && <span>Owner: {ownerName}</span>}
          </div>
          <div className="cp-socials" style={{ marginTop: '0.5rem' }}>
            {SOCIAL_NETWORKS.map((n) => {
              const Icon = n.icon;
              const url = contact[n.key];
              const editing = socEdit === n.key;
              return (
                <div key={n.key} className="cp-soc-wrap">
                  {url ? (
                    <a className="cp-soc" style={{ color: n.color }} href={url} target="_blank" rel="noreferrer" title={`${n.label}: ${url}`} aria-label={`${n.label} profile`}>
                      <Icon size={15} />
                    </a>
                  ) : (
                    <button type="button" className="cp-soc cp-soc-off" onClick={() => { setSocEdit(editing ? null : n.key); setSocDraft(''); }} title={`Add ${n.label} link`} aria-label={`Add ${n.label} link`} aria-expanded={editing}>
                      <Icon size={15} />
                    </button>
                  )}
                  {editing && !url && (
                    <form className="cp-soc-pop" onSubmit={(e) => saveSocLink(e, n)}>
                      <input
                        className="cp-input"
                        value={socDraft}
                        onChange={(e) => setSocDraft(e.target.value)}
                        placeholder={n.placeholder}
                        aria-label={`${n.label} URL`}
                        autoFocus
                      />
                      <div className="cp-btn-row">
                        <button type="button" className="cp-action-btn" onClick={() => setSocEdit(null)}>Cancel</button>
                        <button type="submit" className="cp-action-btn cp-action-primary">Save</button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        <div className="cp-header-mid">
          <div className="cp-score-block">
            <div className="cp-label">Score</div>
            <div className="cp-score-val">{Number(displayedScore) || 0}</div>
          </div>
          <div className="cp-score-block">
            <div className="cp-label">Customer fit</div>
            <Stars value={fitStars} />
            {!isGeneric && <button type="button" className="cp-link-btn" onClick={() => setActiveTab('ai-insights')}>Show key scoring factors</button>}
          </div>
        </div>
        <div className="cp-header-right">
          {isGenericLeadsDetail && !renderStandaloneLeadPage && (
            <button type="button" className="cp-action-btn" onClick={openStandaloneProfile}>
              <Maximize2 size={13} /> Open full page
            </button>
          )}
          <button type="button" className="cp-action-btn" onClick={() => setActiveTab('details')}><FileText size={13} /> See all details</button>
          <div className="cp-nav-btns">
            <button type="button" className="cp-action-btn" onClick={() => goNeighbor(-1)} title={`Previous ${isLeadsDetail ? 'lead' : 'contact'}`} aria-label={`Previous ${isLeadsDetail ? 'lead' : 'contact'}`}><ChevronLeft size={14} /></button>
            <button type="button" className="cp-action-btn" onClick={() => goNeighbor(1)} title={`Next ${isLeadsDetail ? 'lead' : 'contact'}`} aria-label={`Next ${isLeadsDetail ? 'lead' : 'contact'}`}><ChevronRight size={14} /></button>
          </div>
        </div>
      </div>

      <div className="cp-actions-bar">
        {isGeneric ? (
          <>
            {contact.email && <button type="button" className="cp-action-btn" onClick={() => openAction('email')}><Mail size={13} /> Email</button>}
            {contact.phone && <button type="button" className="cp-action-btn" onClick={() => openAction('sms')}><MessageSquare size={13} /> SMS</button>}
            {(contact.whatsappPhone || contact.phone) && <button type="button" className="cp-action-btn" onClick={() => openAction('whatsapp')}><MessageSquare size={13} /> WhatsApp</button>}
            <button type="button" className="cp-action-btn" onClick={openContactCall}><Phone size={13} /> Call</button>
            <button type="button" className="cp-action-btn" onClick={() => openAction('meeting')}><Video size={13} /> Meeting</button>
            <button type="button" className="cp-action-btn" onClick={focusNotes}><StickyNote size={13} /> Note</button>
            <button type="button" className="cp-action-btn" onClick={() => openAction('task')}><CheckSquare size={13} /> Task</button>
            <button type="button" className="cp-action-btn" onClick={openContactDeal}><Plus size={13} /> Add deal</button>
          </>
        ) : (
          <>
            {contact.email && <button type="button" className="cp-action-btn" onClick={() => openAction('email')}><Mail size={13} /> Email</button>}
            {!isTravel && contact.phone && <button type="button" className="cp-action-btn" onClick={openContactCall}><Phone size={13} /> Call</button>}
            <button type="button" className="cp-action-btn" onClick={focusNotes}><StickyNote size={13} /> Note</button>
            <button type="button" className="cp-action-btn" onClick={() => (isWellness ? navigate('/tasks') : openAction('task'))}><CheckSquare size={13} /> Task</button>
            <button type="button" className="cp-action-btn" onClick={() => openAction('meeting')}><Video size={13} /> Meeting</button>
            <button type="button" className="cp-action-btn" onClick={() => { setActivityPreset('Call'); setModal('activity'); }}><TrendingUp size={13} /> {isWellness ? 'Care activities' : 'Sales activities'}</button>
            <button type="button" className="cp-action-btn cp-action-primary" onClick={openContactDeal}><Plus size={13} /> {isWellness ? 'Add appointment' : 'Add deal'}</button>
          </>
        )}
        <div className={`cp-more-wrap${isGeneric ? ' cp-more-wrap--generic' : ''}`} ref={moreRef}>
          <button type="button" className="cp-action-btn" onClick={() => setMoreOpen((o) => !o)} title="More actions" aria-label="More actions" aria-haspopup="menu" aria-expanded={moreOpen}><MoreHorizontal size={13} /></button>
          {moreOpen && (
            <div className="cp-more-menu" role="menu">
              {!isGeneric && <button type="button" role="menuitem" onClick={() => { closeMore(); setActiveTab('details'); }}><Pencil size={13} /> Edit</button>}
              {!isGeneric && <button type="button" role="menuitem" onClick={handleClone}><Copy size={13} /> Clone</button>}
              {isGeneric && <button type="button" role="menuitem" onClick={() => { closeMore(); openLifecycleHistory(); }}><History size={13} /> View status history</button>}
              <button type="button" role="menuitem" className="neg" onClick={askDelete}><Trash2 size={13} /> Delete</button>
              {!isGeneric && !isTravel && <button type="button" role="menuitem" onClick={openSeqPicker}><ListPlus size={13} /> Add to sequence</button>}
              <button type="button" role="menuitem" onClick={handleExport}><Download size={13} /> Export</button>
              {!isGeneric && !isTravel && <button type="button" role="menuitem" onClick={handleUnsubscribe}><BellOff size={13} /> Unsubscribe</button>}
              {!isGeneric && <button type="button" role="menuitem" className="neg" onClick={askForget}><UserX size={13} /> Forget</button>}
            </div>
          )}
        </div>
      </div>

      <div className="cp-layout">
        <nav className="cp-side" aria-label="Contact sections">
          {PROFILE_TABS.map((t) => {
            const Icon = t.icon;
            const tabLabel = isWellness && t.key === 'details'
              ? 'Patient details'
              : isWellness && t.key === 'deals'
                ? 'Appointments'
                : isGenericLeadsDetail && t.key === 'details' ? 'Lead details' : t.label;
            return (
              <button
                key={t.key}
                type="button"
                className={`cp-nav-item${activeTab === t.key ? ' active' : ''}`}
                onClick={() => setActiveTab(t.key)}
                title={tabLabel}
              >
                <Icon size={15} /> <span className="cp-nav-label">{tabLabel}</span>
              </button>
            );
          })}
        </nav>

        <div className="cp-main">
          {activeTab === 'overview' && (
            <div className={`cp-ov-card${isCustomizing ? ' cp-customizing' : ''}`}>
              <div className="cp-ov-head">
                <h2>Overview</h2>
                <div className="cp-ov-head-actions">
                  {isCustomizing ? (
                    <>
                      {!isTravel && <button type="button" className="cp-action-btn cp-action-primary" onClick={() => { persistPrefs(prefs); setIsCustomizing(false); }}>Apply</button>}
                      <button type="button" className="cp-action-btn" onClick={() => setIsCustomizing(false)}><XCircle size={13} /> Cancel customization</button>
                    </>
                  ) : (
                    <button type="button" className="cp-action-btn" onClick={() => setIsCustomizing(true)}><Settings size={13} /> Customize overview</button>
                  )}
                </div>
              </div>
              {overviewEditOpen && (
                isGeneric ? (
                <div className="cp-overlay" onClick={() => { if (!overviewEditSaving) setOverviewEditOpen(false); }}>
                  <div className="cp-modal cp-lifecycle-modal cp-stage-manager" role="dialog" aria-modal="true" aria-label="Manage lifecycle stages" onClick={(event) => event.stopPropagation()}>
                    <div className="cp-stage-manager-head">
                      <div className="cp-stage-manager-title">
                        <span className="cp-stage-manager-title-icon" aria-hidden="true"><ListChecks size={18} /></span>
                        <div><strong>Manage lifecycle stages</strong><p>Add stages or change their sequence. Updates apply anywhere this lifecycle is shown.</p></div>
                      </div>
                      <div className="cp-stage-manager-actions">
                        <button type="button" className="cp-action-btn" onClick={showDefaultLifecycleStages}><ListChecks size={13} /> Default stages</button>
                        <button type="button" className="cp-action-btn" onClick={addLifecycleStage}><Plus size={13} /> Add stage</button>
                        <button type="button" className="cp-icon-btn" onClick={() => setOverviewEditOpen(false)} disabled={overviewEditSaving} aria-label="Close lifecycle stage editor"><X size={16} /></button>
                      </div>
                    </div>
                    <div className="cp-stage-manager-list" ref={lifecycleStageListRef}>
                      {lifecycleDraft.map((segment, index) => (
                        <div className="cp-stage-manager-row" key={segment.id} data-stage-id={segment.id}>
                          <div className="cp-stage-manager-order">
                            <span className="cp-stage-manager-number" aria-hidden="true">{index + 1}</span>
                            <div className="cp-stage-manager-move">
                              <button type="button" className="cp-icon-btn" aria-label={`Move ${segment.title} up`} title="Move up" disabled={index === 0} onClick={() => moveLifecycleStageTo(index, index - 1)}><ChevronUp size={14} /></button>
                              <button type="button" className="cp-icon-btn" aria-label={`Move ${segment.title} down`} title="Move down" disabled={index === lifecycleDraft.length - 1} onClick={() => moveLifecycleStageTo(index, index + 1)}><ChevronDown size={14} /></button>
                            </div>
                          </div>
                          <div className="cp-stage-manager-fields">
                            {segment.options.length === 1 && <label className="cp-stage-manager-field">
                              <span>Stage name</span>
                              <input
                                className="cp-input"
                                aria-label={`Stage ${index + 1} name`}
                                value={segment.title}
                                onChange={(event) => setLifecycleDraft((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, title: event.target.value, options: item.options.length === 1 ? [{ ...item.options[0], label: event.target.value }] : item.options } : item))}
                              />
                            </label>}
                            {segment.options.map((option, optionIndex) => (
                              <div className="cp-stage-manager-outcome" key={option.id}>
                                {segment.options.length > 1 && <label className="cp-stage-manager-field"><span>Condition {optionIndex + 1}</span><input className="cp-input" aria-label={`${segment.title} condition ${optionIndex + 1}`} value={option.label} onChange={(event) => setLifecycleDraft((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, options: item.options.map((value, valueIndex) => valueIndex === optionIndex ? { ...value, label: event.target.value } : value) } : item))} /></label>}
                                <label className="cp-stage-manager-field">
                                  <span>CRM status</span>
                                  <select className="cp-input" aria-label={`${option.label} CRM status`} value={option.backend} onChange={(event) => setLifecycleDraft((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, options: item.options.map((value, valueIndex) => valueIndex === optionIndex ? { ...value, backend: event.target.value, negative: valueIndex > 0 || ['Junk', 'Churned'].includes(event.target.value) } : value) } : item))}>
                                    {['Lead', 'Prospect', 'Customer', 'Junk', 'Churned'].map((status) => <option key={status} value={status}>{status}</option>)}
                                  </select>
                                </label>
                                {segment.options.length > 1 && (
                                  <button type="button" className="cp-icon-btn cp-stage-manager-remove-condition" onClick={() => removeLifecycleCondition(index, optionIndex)} aria-label={`Remove condition ${optionIndex + 1} from ${segment.title}`} title="Remove condition"><X size={14} /></button>
                                )}
                              </div>
                            ))}
                            {segment.options.length < 2 && (
                              <button type="button" className="cp-stage-manager-add-condition" onClick={() => addLifecycleCondition(index)}><Plus size={13} /> Add condition</button>
                            )}
                          </div>
                          <button type="button" className="cp-icon-btn cp-stage-manager-delete" title="Delete stage" aria-label={`Delete ${segment.title}`} disabled={lifecycleDraft.length === 1} onClick={() => setLifecycleDraft((current) => current.filter((_, itemIndex) => itemIndex !== index))}><Trash2 size={15} /></button>
                        </div>
                      ))}
                    </div>
                    <div className="cp-stage-manager-footer">
                      <span>{lifecycleDraft.length} {lifecycleDraft.length === 1 ? 'stage' : 'stages'} in this lifecycle</span>
                      <div className="cp-btn-row">
                        <button type="button" className="cp-action-btn" onClick={() => setOverviewEditOpen(false)} disabled={overviewEditSaving}>Cancel</button>
                        <button type="button" className="cp-action-btn cp-action-primary" onClick={saveOverviewEditor} disabled={overviewEditSaving}>{overviewEditSaving ? 'Saving…' : 'Save stages'}</button>
                      </div>
                    </div>
                  </div>
                </div>
                ) : (
                <div className="cp-overview-editor" role="dialog" aria-label="Edit overview">
                  <label className="cp-form-row">
                    <span className="cp-form-label">Lifecycle stage</span>
                    <select
                      className="cp-input"
                      value={overviewEdit.lifecycle}
                      onChange={(e) => {
                        const lifecycle = e.target.value;
                        const status = isTravel
                          ? ({ Lead: 'Lead', 'Sales Qualified Lead': 'Prospect', Customer: 'Customer' }[lifecycle] || 'Lead')
                          : isWellness
                          ? ({ New: 'Lead', Contacted: 'Prospect', Consultation: 'Prospect', 'Treatment Plan': 'Prospect', Active: 'Customer', Completed: 'Customer' }[lifecycle] || 'Lead')
                          : (lifecycle === 'Lead' ? 'Lead' : lifecycle === 'Sales Qualified Lead' ? 'Prospect' : 'Customer');
                        setOverviewEdit({ lifecycle, status });
                      }}
                    >
                      {!isTravel && <option value="Lead">Lead</option>}
                      {isTravel ? (
                        <>
                          <option value="Lead">Lead</option>
                          <option value="Sales Qualified Lead">Sales Qualified Lead</option>
                          <option value="Customer">Customer</option>
                        </>
                      ) : isWellness ? (
                        <>
                          <option value="Contacted">Contacted</option>
                          <option value="Consultation">Consultation</option>
                          <option value="Treatment Plan">Treatment Plan</option>
                          <option value="Active">Active</option>
                          <option value="Completed">Completed</option>
                        </>
                      ) : (
                        <>
                          <option value="Sales Qualified Lead">Sales Qualified Lead</option>
                          <option value="Customer">Customer</option>
                        </>
                      )}
                    </select>
                  </label>
                  <label className="cp-form-row">
                    <span className="cp-form-label">Status</span>
                    <select
                      className="cp-input"
                      value={overviewEdit.status}
                        onChange={(e) => {
                          setOverviewEdit((current) => ({ ...current, status: e.target.value }));
                        }}
                    >
                      {isTravel ? (
                        <>
                          <option value="Lead">Contact</option>
                          <option value="Prospect">Lead</option>
                          <option value="Customer">Deal</option>
                          <option value="Customer">Trip</option>
                          <option value="Customer">Payment</option>
                        </>
                      ) : (
                        <>
                          <option value="Lead">New</option>
                          <option value="Prospect">Contacted</option>
                          <option value="Customer">Qualified</option>
                          <option value="Junk">Unqualified</option>
                          <option value="Churned">Churned</option>
                        </>
                      )}
                    </select>
                  </label>
                  <div className="cp-btn-row">
                    <button type="button" className="cp-action-btn" onClick={() => setOverviewEditOpen(false)} disabled={overviewEditSaving}>Cancel</button>
                    <button type="button" className="cp-action-btn cp-action-primary" onClick={saveOverviewEditor} disabled={overviewEditSaving}>{overviewEditSaving ? 'Saving…' : 'Save'}</button>
                  </div>
                </div>
                )
              )}
              {isCustomizing ? (
                <div className="cp-custom-box" aria-label="Lifecycle stage customization">
                  <button type="button" className="cp-custom-pill" onClick={() => togglePref('showLifecycle')}>
                    {prefs.showLifecycle ? <EyeOff size={12} /> : <Eye size={12} />}
                    {prefs.showLifecycle ? 'Hide Lifecycle stage' : 'Show Lifecycle stage'}
                  </button>
                  <div className="cp-custom-skel cp-custom-skel-bar" aria-hidden="true" />
                </div>
              ) : prefs.showLifecycle ? (
              <div className={`cp-lifecycle-row${isGeneric ? ' cp-lifecycle-row--generic' : ''}${isGenericLeadsDetail ? ' cp-lifecycle-row--generic-lead' : ''}`}>
                {!isGeneric && <div className="cp-lifecycle-left">
                  <div className="cp-lifecycle-label">
                    <div className="cp-lifecycle-label-main">
                      <div className="cp-label">{isGeneric ? 'Status' : 'Lifecycle stage'}</div>
                      <button type="button" className="cp-action-btn cp-lifecycle-edit" onClick={openOverviewEditor} aria-label="Edit lifecycle stage and status" title="Edit lifecycle stage and status"><Pencil size={13} /></button>
                    </div>
                  </div>
                  <div className="cp-lifecycle-current">{activeStage}</div>
                </div>}
                <div
                  className="cp-lifecycle-right"
                >
                  <div className="cp-lifecycle-status-head">
                    {isGenericLeadsDetail ? (
                      <div className="cp-lifecycle-label-main">
                        <div className="cp-label cp-lead-status-heading">Status</div>
                        {canManageLeadStatuses && (
                          <button type="button" className="cp-icon-btn" aria-label="Customize statuses" disabled={!leadStatuses.ready || leadStatuses.error} title={leadStatuses.error ? 'Could not load statuses. Refresh the page to retry.' : 'Edit statuses'} onClick={() => setLeadStatusManagerOpen(true)}><Pencil size={14} /></button>
                        )}
                      </div>
                    ) : <div className="cp-label">Status</div>}
                    {isGenericLeadsDetail && activeSeg < 0 && <span className="cp-pill">Current: {leadStatuses.label(contact.status)}</span>}
                    {!isGeneric && (
                      <button type="button" className="cp-icon-btn cp-lifecycle-history-btn" onClick={openLifecycleHistory} aria-label="View lifecycle history" title="View lifecycle history"><History size={15} /></button>
                    )}
                  </div>
                  <div className={`cp-lifecycle-stage-scroller${statusPipelineOverflow ? ' cp-lifecycle-stage-scroller--overflow' : ' cp-lifecycle-stage-scroller--fit'}`}>
                    {isGeneric && statusPipelineOverflow && (
                      <button type="button" className="cp-lifecycle-stage-nav" onClick={() => moveStatusPipeline(-1)} disabled={!statusPipelineCanScrollLeft} aria-label="Show previous stages" title="Show previous stages"><ChevronLeft size={16} /></button>
                    )}
                    <div ref={isGeneric ? statusPipelineRef : undefined} className={`cp-pipeline${openSeg ? ' cp-pipeline--menu-open' : ''}`} role="group" aria-label={isGeneric ? 'Lead status stages' : 'Lifecycle stage'}>
                    {statusPipelineSegments.map((seg) => {
                      const i = statusPipelineSegments.indexOf(seg);
                      const stageClass = isGeneric ? ` cp-generic-status-${seg.id}` : '';
                      const selectedSegmentOption = isGeneric && i <= activeSeg
                        ? seg.options.find((option) => (
                          option.id === (lifecycleStageSelections[seg.id] || contact.lifecycleStageKey)
                          || option.label === activeStage
                        ))
                        : null;
                      // A grouped Generic stage shows its selected value in the
                      // bar while its menu continues to offer both choices.
                      // Future stages have no selection and retain the grouped
                      // placeholder (for example, Qualified / Unqualified).
                      const displayTitle = selectedSegmentOption?.label || segmentDisplayTitle(seg);
                      const selectedSegmentIsNegative = Boolean(selectedSegmentOption?.negative);
                      const isBlockedAfterNegative = isGeneric && activeNegative && i > activeSeg;
                      const stageIsDone = i < activeSeg && (!isGeneric || seg.options.some((option) => !option.negative));
                      const stageButtonTitle = isBlockedAfterNegative
                        ? `Choose a positive status before moving to ${displayTitle}`
                        : `Move to ${displayTitle}`;
                      return (
                      <div className="cp-chev-wrap" key={seg.id || seg.title}>
                        {seg.options.length === 1 ? (
                          <button
                            type="button"
                            title={stageButtonTitle}
                            disabled={isBlockedAfterNegative}
                            onClick={() => pickStage(seg.options[0].id || seg.options[0].label)}
                            className={`cp-chev${stageClass}${stageIsDone ? ' done' : ''}${i === activeSeg ? ' current' : ''}${selectedSegmentIsNegative ? ' lost' : ''}`}
                          ><span className="cp-chev-label">{displayTitle}</span></button>
                        ) : (
                          <>
                            <button
                              type="button"
                              title={stageButtonTitle}
                              disabled={isBlockedAfterNegative}
                              onClick={() => setOpenSeg(openSeg === seg.id ? null : seg.id)}
                              className={`cp-chev${stageClass}${stageIsDone ? ' done' : ''}${i === activeSeg ? ' current' : ''}${selectedSegmentIsNegative || (i === activeSeg && activeNegative) ? ' lost' : ''}`}
                            ><span className="cp-chev-label">{displayTitle}</span> <ChevronDown size={12} /></button>
                            {openSeg === seg.id && (
                              <div className="cp-chev-menu">
                                {seg.options.map((o) => (
                                  <button
                                    key={o.id || o.label}
                                    type="button"
                                    className={o.negative ? 'neg' : ''}
                                    onClick={(event) => {
                                      event.preventDefault();
                                      event.stopPropagation();
                                      pickStage(o.id || o.label);
                                    }}
                                  >{o.label}</button>
                                ))}
                              </div>
                            )}
                          </>
                        )}
                      </div>
                      );
                    })}
                    </div>
                    {isGeneric && statusPipelineOverflow && (
                      <button type="button" className="cp-lifecycle-stage-nav" onClick={() => moveStatusPipeline(1)} disabled={!statusPipelineCanScrollRight} aria-label="Show next stages" title="Show next stages"><ChevronRight size={16} /></button>
                    )}
                  </div>
                </div>
              </div>
              ) : null}
              <div className="cp-ov-body">
                {leadStatusManagerOpen && isGenericLeadsDetail && <LeadStatusManager stages={leadStatuses.stages} scope={leadStatuses.scope} onClose={() => { setLeadStatusManagerOpen(false); setOpenSeg(null); }} />}
                <div className="cp-ov-main">
                  {isCustomizing ? (
                    <>
                      <div className="cp-custom-box" aria-label="Contact summary customization">
                        <button type="button" className="cp-custom-pill" onClick={() => togglePref('showSummary')}>
                          {prefs.showSummary ? <EyeOff size={12} /> : <Eye size={12} />}
                          {prefs.showSummary ? 'Hide contact Summary' : 'Show contact Summary'}
                        </button>
                        <div className="cp-custom-skel-row" aria-hidden="true">
                          <span className="cp-custom-skel cp-custom-skel-chip" />
                          <span className="cp-custom-skel cp-custom-skel-chip" />
                          <span className="cp-custom-skel cp-custom-skel-chip" />
                        </div>
                      </div>
                      <div className="cp-custom-box" aria-label="Tags customization">
                        <button type="button" className="cp-custom-pill" onClick={() => togglePref('showTags')}>
                          {prefs.showTags ? <EyeOff size={12} /> : <Eye size={12} />}
                          {prefs.showTags ? 'Hide Tags' : 'Show Tags'}
                        </button>
                        <div className="cp-custom-skel-row" aria-hidden="true">
                          <span className="cp-custom-skel cp-custom-skel-chip" />
                          <span className="cp-custom-skel cp-custom-skel-chip" />
                          <span className="cp-custom-skel cp-custom-skel-chip" />
                          <span className="cp-custom-skel cp-custom-skel-chip" />
                        </div>
                      </div>
                      <div className="cp-custom-box" aria-label="Fields customization">
                        <div className="cp-custom-pill-wrap">
                          <button type="button" className="cp-custom-pill" onClick={() => setFieldPickerOpen(true)}>
                            <ListChecks size={12} /> Select the fields to show here
                          </button>
                        </div>
                        <div className="cp-custom-fields-grid" aria-hidden="true">
                          {[0, 1, 2].map((col) => (
                            <div key={col} className="cp-custom-fields-col">
                              <span className="cp-custom-skel cp-custom-skel-label" />
                              <span className="cp-custom-skel cp-custom-skel-line" />
                              <span className="cp-custom-skel cp-custom-skel-label" />
                              <span className="cp-custom-skel cp-custom-skel-line" />
                            </div>
                          ))}
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                  <button type="button" className="cp-summary-bar" onClick={() => setSummaryOpen((o) => !o)} aria-expanded={summaryOpen}>
                    <span className="cp-summary-title"><Tag size={13} /> Summary</span>
                    <ChevronDown size={15} className={summaryOpen ? 'cp-flip' : ''} />
                  </button>
                  {(prefs.showSummary || tagFocusRequested) && summaryOpen && (
                    <>
                      {(prefs.showTags || tagFocusRequested) && (
                      <div
                        ref={tagsRowRef}
                        className={`cp-tags-row${tagPickerOpen ? ' cp-tags-row-picker-open' : ''}${tagFocusActive ? ' cp-tags-row-focused' : ''}`}
                        onClick={(event) => { if (contactTagManagerEnabled && !event.target.closest('button, input')) openWellnessTagPicker(); }}
                      >
                        <Tag size={13} />
                        {tags.length === 0 && <button type="button" className="cp-link-btn" onClick={openWellnessTagPicker}>Click to add tags</button>}
                        {tags.map((t) => { const record = wellnessTagRecords.find((item) => tagKey(item.name) === tagKey(t)); const color = record?.color || fallbackTagColor(t); return <span key={String(t)} className="cp-chip" style={{ background: color, color: tagTextColor(color), borderColor: color }}>{String(t)}<button type="button" aria-label={`Remove tag ${String(t)}`} onClick={() => removeWellnessTag(t)} disabled={tagSaving}>×</button></span>; })}
                        {!contactTagManagerEnabled && <form onSubmit={handleAddTag} className="cp-tag-form">
                          <input
                            className="cp-tag-input"
                            value={tagDraft}
                            onChange={(e) => setTagDraft(e.target.value)}
                            placeholder={tags.length === 0 ? '' : 'Add tag'}
                            aria-label="Add tag"
                          />
                          {tagDraft.trim() && (
                            <button type="submit" className="cp-link-btn" disabled={tagSaving}>{tagSaving ? 'Adding…' : 'Add'}</button>
                          )}
                        </form>}
                        {tags.length > 0 && <button type="button" className="cp-link-btn" onClick={openWellnessTagPicker}>+ Add tag</button>}
                        {tagPickerOpen && (
                          <div className="cd-tag-picker cp-contact-tag-picker" role="dialog" aria-label="Tag selector">
                            <div className="cd-tag-picker-head"><strong>Add tags</strong><button type="button" className="cd-tag-picker-close" onClick={() => setTagPickerOpen(false)} aria-label="Close tag selector"><X size={14} /></button></div>
                            <label className="cd-tag-picker-search"><Search size={13} /><input value={tagSearch} onChange={(e) => setTagSearch(e.target.value)} placeholder="Search tags" aria-label="Search tags" /></label>
                            <div className="cd-tag-picker-list" role="listbox" aria-multiselectable="true">
                              {tagCatalogLoading ? <div className="cd-tag-picker-message">Loading tags...</div> : filteredWellnessTags.length ? filteredWellnessTags.map((record) => { const selected = pendingTags.some((tag) => tagKey(tag) === tagKey(record.name)); return <div className={`cd-tag-option${selected ? ' is-selected' : ''}`} key={record.name}>
                                <button type="button" role="option" aria-selected={selected} onClick={() => toggleWellnessTag(record.name)}><span className="cd-tag-option-check">{selected ? '✓' : ''}</span><span className="cd-tag-chip" style={{ background: record.color, borderColor: record.color, color: tagTextColor(record.color) }}>{record.name}</span></button>
                                {isGeneric ? (
                                  <button
                                    type="button"
                                    className="cd-tag-option-delete"
                                    onClick={() => deleteGenericOverviewTag(record.name)}
                                    disabled={Boolean(tagDeleting)}
                                    aria-label={`Delete saved tag ${record.name}`}
                                    title={`Delete ${record.name}`}
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                ) : (
                                  <label className="cd-tag-color"><input type="color" value={record.color} onChange={(e) => changeWellnessTagColor(record.name, e.target.value)} disabled={tagColorSaving === tagKey(record.name)} aria-label={`Change color for ${record.name}`} /></label>
                                )}
                              </div>; }) : <div className="cd-tag-picker-message">No tags available.</div>}
                            </div>
                            <form className="cd-create-tag" onSubmit={(e) => { e.preventDefault(); createWellnessTag(); }}><strong>Create new tag</strong><div className="cd-create-tag-row"><input value={newTagName} onChange={(e) => setNewTagName(e.target.value)} placeholder="Tag name" aria-label="Add tag" /><input type="color" value={newTagColor} onChange={(e) => setNewTagColor(e.target.value)} aria-label="New tag color" /><button type="submit" disabled={tagCreating}>{tagCreating ? 'Creating...' : 'Create'}</button></div></form>
                            {tagMutationError && <div className="cd-tag-picker-error" role="alert">{tagMutationError}</div>}
                            <div className="cd-tag-picker-actions"><button type="button" className="cd-tag-picker-cancel" onClick={() => setTagPickerOpen(false)}>Cancel</button><button type="button" className="cd-tag-picker-apply" onClick={applyWellnessTags} disabled={tagSelectionSaving || tagCreating}>{tagSelectionSaving ? 'Applying...' : 'Apply tags'}</button></div>
                          </div>
                        )}
                      </div>
                      )}
                      <div className="cp-info-grid">
                        {isGeneric && renderOverviewField('leadId')}
                        {(() => {
                          const keys = orderedVisibleKeys(prefs);
                          if (keys.length === 0) {
                            return (
                              <span className="cp-info-empty">
                                No fields selected. Use Customize overview to choose fields.
                              </span>
                            );
                          }
                          return keys.map((key) => renderOverviewField(key));
                        })()}
                      </div>
                      <button type="button" className="cp-link-btn cp-overview-show-all" onClick={() => setActiveTab('details')}>Show all</button>
                    </>
                  )}
                  {(isGeneric || prefs.blocks) && (
                    <div className="cp-blocks">
                      <div className="cp-block">
                        <span className="cp-block-icon teal"><Handshake size={16} /></span>
                        <div>
                          {(isWellness ? appointments.length === 0 : deals.length === 0) ? (
                            <p>{isWellness ? 'No open appointments associated with' : 'No open deals associated with'} {contact.name}.</p>
                          ) : (
                            isWellness
                              ? appointments.slice(0, 1).map((appointment) => (
                                <div className="cp-row" key={appointment.id}>
                                  <span style={{ flex: 1, fontWeight: 600 }}>{appointment.serviceName || 'General appointment'}</span>
                                  <span style={{ color: 'var(--text-secondary)', fontSize: '0.72rem' }}>{formatDate(appointment.appointmentDate)}</span>
                                </div>
                              ))
                              : deals.map((d) => (
                                <div className="cp-row" key={d.id}>
                                  <button type="button" onClick={() => openExistingDeal(d)} className="cp-link-btn" style={{ fontWeight: 600 }}>{isGeneric ? generatedDealName(d) : d.title}</button>
                                  <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>{formatMoney(d.amount, { currency: d.currency })}</span>
                                </div>
                              ))
                          )}
                          <button type="button" className="cp-link-btn" onClick={openContactDeal}><Plus size={12} /> {isWellness ? 'Add appointment' : 'Add deal'}</button>
                        </div>
                      </div>
                      <div className="cp-block">
                        <span className="cp-block-icon purple"><Calendar size={16} /></span>
                        <div>
                          {meetings.length === 0 ? (
                            <p>No upcoming meetings with {contact.name}.</p>
                          ) : (
                            meetings.slice(0, 3).map((m) => (
                              <div className="cp-row" key={m.id}>
                                <span style={{ flex: 1 }}>{m.description}</span>
                                <span style={{ color: 'var(--text-secondary)', fontSize: '0.72rem' }}>{timeAgo(m.createdAt)}</span>
                              </div>
                            ))
                          )}
                          <button type="button" className="cp-link-btn" onClick={() => openAction('meeting')}><Plus size={12} /> Add meeting</button>
                        </div>
                      </div>
                      <div className="cp-block">
                        <span className="cp-block-icon orange"><Mail size={16} /></span>
                        <div>
                          {lastTouch ? (
                            <p>Last contacted {timeAgo(lastTouch.createdAt)} via {lastTouch.type.toLowerCase()}.</p>
                          ) : (
                            <p>{contact.name} hasn&rsquo;t been contacted yet.</p>
                          )}
                          <p>
                            <button type="button" className="cp-link-btn" onClick={() => openAction('email')}><Mail size={12} /> Send email</button>
                            <span style={{ color: 'var(--text-secondary)', margin: '0 0.4rem' }}>·</span>
                            <button type="button" className="cp-link-btn" onClick={openContactCall}><Phone size={12} /> Make call</button>
                          </p>
                        </div>
                      </div>
                      {!isWellness && !isTravel && (
                        <div className="cp-block">
                          <span className="cp-block-icon blue"><Zap size={16} /></span>
                          <div>
                            <p>{contact.name} is not part of any sales sequence.</p>
                            <Link to="/marketing?tab=campaigns" className="cp-link-btn"><Plus size={12} /> Add to a sequence</Link>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                    </>
                  )}
                </div>
                {!isCustomizing && prefs.timeline && (
                  <aside className={`cp-ov-side${highlightedNoteId ? ' cp-note-area-highlight' : ''}`} ref={notesRef}>
                    <form className="cp-note-yellow" onSubmit={(e) => { e.preventDefault(); focusNotes(); }}>
                      <textarea
                        ref={noteInputRef}
                        value={noteDraft}
                        onChange={(e) => setNoteDraft(e.target.value)}
                        placeholder="Add a note..."
                        rows={3}
                        onFocus={() => setNoteComposerOpen(true)}
                      />
                      {noteDraft.trim() && (
                        <button type="submit" className="cp-action-btn cp-action-primary" disabled={noteSaving}>
                          {noteSaving ? 'Adding…' : 'Add note'}
                        </button>
                      )}
                    </form>
                    <div className="cp-timeline">
                      {overviewActivitiesLoading ? (
                        <div className="cp-empty">Loading activity...</div>
                      ) : overviewNoteActivities.map((a) => (
                        <div
                          key={a.id}
                          data-note-activity-id={String(a.id)}
                          className="cp-timeline-entry"
                        >
                          <div className="cp-timeline-title" style={!isWellness && !isTravel ? { whiteSpace: 'pre-wrap' } : undefined}>
                            {isGeneric && a.type === 'Note' ? (
                              <div className="cp-generic-note-list-item">
                                <span className="cp-generic-note-bullet" aria-hidden="true">�</span>
                                <div className="cp-generic-note-body">
                                  <div className="cp-generic-note-toggle-row">
                                    <button
                                      type="button"
                                      className="cp-generic-note-toggle"
                                      aria-label={collapsedOverviewNoteIds.has(a.id) ? 'Expand comment' : 'Collapse comment'}
                                      aria-expanded={!collapsedOverviewNoteIds.has(a.id)}
                                      title={collapsedOverviewNoteIds.has(a.id) ? 'Expand comment' : 'Collapse comment'}
                                      onClick={() => setCollapsedOverviewNoteIds((current) => {
                                        const next = new Set(current);
                                        if (next.has(a.id)) next.delete(a.id);
                                        else next.add(a.id);
                                        return next;
                                      })}
                                    >
                                      <ChevronDown size={14} aria-hidden="true" />
                                    </button>
                                  </div>
                                  {!collapsedOverviewNoteIds.has(a.id) && <RichTextNotePreview value={a.description || ''} />}
                                  <div className="cp-generic-note-meta">
                                    <span className="cp-generic-note-attribution">
                                      {authorOf(a)} <span aria-hidden="true">�</span>
                                      <time dateTime={a.createdAt} title={formatDateTime(a.createdAt)}>{timeAgo(a.createdAt)}</time>
                                    </span>
                                    <span className="cp-generic-note-actions">
                                      <button type="button" className="cp-note-edit" onClick={() => openNoteEditor(a)} aria-label={`Edit note ${a.description || a.id}`} title="Edit note"><Pencil size={11} /></button>
                                      <button type="button" className="cp-note-edit cp-note-delete" onClick={() => deleteGenericNote(a)} aria-label={`Delete note ${a.description || a.id}`} title="Delete note" disabled={deletingNoteId === a.id}><Trash2 size={11} /></button>
                                    </span>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <>
                                {a.type}{a.description ? ' / ' : ''}
                                {a.description && isGeneric && a.type === 'Email' ? <RichTextNotePreview value={a.description} /> : a.description || null}
                              </>
                            )}
                          </div>
                          {!(isGeneric && a.type === 'Note') && (
                            <div className="cp-timeline-meta">
                              <Pencil size={11} />
                              {authorOf(a)} <span>•</span> {timeAgo(a.createdAt)}
                            </div>
                          )}
                        </div>
                      ))}
                      {!overviewActivitiesLoading && overviewNoteActivities.length === 0 && (
                        <div className="cp-empty">No activity yet.</div>
                      )}
                    </div>
                    {!isGeneric && overviewNoteActivities.length > 0 && overviewActivityTotal > 0 && (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', marginTop: '0.65rem' }}>
                        <span style={{ color: 'var(--text-secondary)', fontSize: '0.68rem' }}>
                          Showing {((overviewActivityPage - 1) * 5) + 1} - {Math.min(overviewActivityPage * 5, overviewActivityTotal)} of {overviewActivityTotal}
                        </span>
                        <div style={{ display: 'flex', gap: '0.25rem' }}>
                          <button type="button" className="cp-filter" aria-label="Previous overview activities" disabled={overviewActivityPage <= 1} onClick={() => setOverviewActivityPage((current) => Math.max(1, current - 1))}><ChevronLeft size={12} /></button>
                          <button type="button" className="cp-filter" aria-label="Next overview activities" disabled={overviewActivityPage >= overviewActivityTotalPages} onClick={() => setOverviewActivityPage((current) => Math.min(overviewActivityTotalPages, current + 1))}><ChevronRight size={12} /></button>
                        </div>
                      </div>
                    )}
                  </aside>
                )}
              </div>
            </div>
          )}

          {activeTab === 'details' && <ContactDetailsDrawer inline genericLeadView={isGenericLeadsDetail} contact={contact} latestNote={isGeneric ? latestGenericNoteActivity?.description : undefined} staff={staff} hideSms={isTravel || isWellness} genericTagsEnabled={isGeneric} onOwnerChange={canAssignOwner ? changeOwner : undefined} onFieldSave={saveContactDetailsField} onAction={handleContactDetailsAction} />}
          {activeTab === 'conversations' && <ConversationsTab key={`conversation-${conversationRefreshKey}`} contact={contact} contactId={id} hideSms={isTravel || isWellness} showWhatsapp={isGeneric} onOpenAction={openAction} richText={!isWellness && !isTravel} />}
          {activeTab === 'activities' && <ActivitiesTab contact={contact} staff={staff} onAddActivity={() => { setActivityPreset('Note'); setModal('activity'); }} richText={!isWellness && !isTravel} refreshKey={activitiesRefreshKey} />}
          {activeTab === 'accounts' && <AccountsTab contact={contact} refresh={refresh} patchField={patchField} isTravel={isTravel} />}
          {activeTab === 'deals' && <DealsTab contact={contact} refresh={refresh} isWellness={isWellness} isTravel={isTravel} isGeneric={!isWellness && !isTravel} onOpenAppointment={openWellnessBooking} onOpenTravelDeal={openContactDeal} onOpenDeal={openExistingDeal} />}
          {activeTab === 'ai-insights' && <InsightsTab contactId={id} />}
          {activeTab === 'files' && <FilesTab contactId={id} />}
        </div>
      </div>

      {modal === 'email' && <EmailModal contact={contact} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'call' && !isGeneric && <CallModal contact={contact} onClose={() => setModal(null)} onDone={refresh} />}
      {isGeneric && genericCallLead && (
        <CallifiedLeadCallDialog
          lead={genericCallLead}
          onClose={() => setGenericCallLead(null)}
          onCalled={() => {
            notify.success('Call initiated successfully.');
            setActivitiesRefreshKey((current) => current + 1);
            refresh();
          }}
        />
      )}
      {wellnessCallTarget && (
        <CallifiedCallDialog
          customer={{ name: contact.name, phone: contact.phone, subtitle: wellnessCallTarget.serviceName || null }}
          endpoints={{
            context: `/api/wellness/callified/visits/${wellnessCallTarget.id}/context`,
            campaigns: '/api/wellness/callified/campaigns',
            aiCall: `/api/wellness/callified/visits/${wellnessCallTarget.id}/ai-call`,
            manualCall: `/api/wellness/callified/visits/${wellnessCallTarget.id}/manual-call`,
          }}
          onClose={() => setWellnessCallTarget(null)}
        />
      )}
      {modal === 'sms' && <SmsModal contact={contact} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'whatsapp' && <WhatsappModal contact={contact} onClose={() => setModal(null)} onDone={() => { setConversationRefreshKey((current) => current + 1); refresh(); }} />}
      {modal === 'task' && <TaskModal
        contact={contact}
        staff={staff}
        onClose={() => setModal(null)}
        onDone={() => {
          if (isGeneric) setActivitiesRefreshKey((current) => current + 1);
          refresh();
        }}
      />}
      {modal === 'meeting' && <MeetingModal contact={contact} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'activity' && <ActivityModal contact={contact} presetType={activityPreset} onClose={() => setModal(null)} onDone={refresh} />}
      {lifecycleHistoryOpen && (
        <div className="cp-overlay" onClick={() => setLifecycleHistoryOpen(false)}>
          <div className="cp-modal cp-lifecycle-history-modal" role="dialog" aria-modal="true" aria-label={isGeneric ? 'Status history' : 'Lifecycle history'} onClick={(event) => event.stopPropagation()}>
            <div className="cp-modal-head">
              <div className="cp-lifecycle-history-title"><span><History size={17} /></span><div><h3>{isGeneric ? 'Status history' : 'Lifecycle history'}</h3><p>Every recorded {isGeneric ? 'status' : 'stage and status'} change for {contact.name}.</p></div></div>
              <button type="button" className="cp-icon-btn" onClick={() => setLifecycleHistoryOpen(false)} aria-label={`Close ${isGeneric ? 'status' : 'lifecycle'} history`}><X size={16} /></button>
            </div>
            <div className="cp-modal-body cp-lifecycle-history-body">
              {lifecycleHistoryLoading ? (
                <div className="cp-lifecycle-history-empty">Loading history…</div>
              ) : lifecycleHistory.length === 0 ? (
                <div className="cp-lifecycle-history-empty"><History size={24} /><strong>No {isGeneric ? 'status' : 'lifecycle'} changes yet</strong><span>Changes will appear here after {isGeneric ? 'a status' : 'a stage or status'} is updated.</span></div>
              ) : (
                <div className="cp-lifecycle-history-list">
                  {lifecycleHistory.map((entry) => (
                    <article className="cp-lifecycle-history-item" key={entry.id}>
                      <span className="cp-lifecycle-history-dot" aria-hidden="true" />
                      <div className="cp-lifecycle-history-meta">
                        <strong>{entry.changedBy?.name || entry.changedBy?.email || 'System'}</strong>
                        <time dateTime={entry.changedAt}>{formatDateTime(entry.changedAt)}</time>
                      </div>
                      <div className="cp-lifecycle-history-change">
                        <div><span>From</span><strong>{(isGeneric ? entry.from?.status : entry.from?.stage) || '(not set)'}</strong>{!isGeneric && entry.from?.status && <small>CRM status: {entry.from.status}</small>}</div>
                        <ArrowRight size={18} aria-hidden="true" />
                        <div><span>To</span><strong>{(isGeneric ? entry.to?.status : entry.to?.stage) || '(not set)'}</strong>{!isGeneric && entry.to?.status && <small>CRM status: {entry.to.status}</small>}</div>
                      </div>
                      {entry.reason && <div className="cp-lifecycle-history-reason"><strong>Reason:</strong> {entry.reason}</div>}
                      {entry.changedBy?.email && <div className="cp-lifecycle-history-email">{entry.changedBy.email}</div>}
                    </article>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {noteComposerOpen && (
        <div className="cp-overlay cp-note-overlay" onClick={() => { setNoteComposerOpen(false); setEditingNote(null); }} role="dialog" aria-modal="true" aria-label={editingNote ? 'Edit note' : 'Add note'}>
          <div className="cp-note-composer" onClick={(e) => e.stopPropagation()}>
            <div className="cp-modal-head">
              <h3>{editingNote ? 'Edit note' : 'Add note'}</h3>
              <button type="button" className="cp-icon-btn" onClick={() => { setNoteComposerOpen(false); setEditingNote(null); }} aria-label="Close"><X size={16} /></button>
            </div>
            <div className="cp-note-related">{isGeneric ? 'Lead' : 'Contact'}: <strong>{contact.name}</strong></div>
            <input ref={noteImageInputRef} type="file" accept="image/*" onChange={handleNoteImageFile} hidden aria-hidden="true" />
            <div
              ref={noteComposerRef}
              className={`cp-note-editor${isGeneric ? ' cp-note-editor--generic' : ''}`}
              contentEditable
              suppressContentEditableWarning
              onPaste={handleNotePaste}
              data-placeholder="Start typing your note..."
              role="textbox"
              aria-label="Note content"
            />
            <div className="cp-note-toolbar" aria-label="Note formatting">
              <select aria-label="Font size" defaultValue="3" onChange={(e) => formatNote('fontSize', e.target.value)}>
                <option value="2">12</option><option value="3">14</option><option value="4">16</option><option value="5">18</option>
              </select>
              <button type="button" className={noteFormatting.bold ? 'active' : ''} onClick={() => formatNote('bold')} aria-label="Bold" aria-pressed={Boolean(noteFormatting.bold)}><strong>B</strong></button>
              <button type="button" className={noteFormatting.italic ? 'active' : ''} onClick={() => formatNote('italic')} aria-label="Italic" aria-pressed={Boolean(noteFormatting.italic)}><em>I</em></button>
              <button type="button" className={noteFormatting.underline ? 'active' : ''} onClick={() => formatNote('underline')} aria-label="Underline" aria-pressed={Boolean(noteFormatting.underline)}><u>U</u></button>
              {!isGeneric && <button type="button" className={noteFormatting.insertUnorderedList ? 'active' : ''} onClick={() => formatNote('insertUnorderedList')} aria-label="Bulleted list" aria-pressed={Boolean(noteFormatting.insertUnorderedList)}>•≡</button>}
              {!isGeneric && <button type="button" className={noteFormatting.insertOrderedList ? 'active' : ''} onClick={() => formatNote('insertOrderedList')} aria-label="Numbered list" aria-pressed={Boolean(noteFormatting.insertOrderedList)}>1≡</button>}
              <button type="button" className={noteFormatting.justifyLeft ? 'active' : ''} onClick={() => formatNote('justifyLeft')} aria-label="Align left" aria-pressed={Boolean(noteFormatting.justifyLeft)}>≡</button>
              <button type="button" className={noteFormatting.justifyCenter ? 'active' : ''} onClick={() => formatNote('justifyCenter')} aria-label="Align center" aria-pressed={Boolean(noteFormatting.justifyCenter)}>☰</button>
              {isGeneric && <button type="button" onClick={() => formatNote('justifyRight')} aria-label="Align right"><AlignRight size={14} /></button>}
              <button type="button" onMouseDown={insertNoteImage} aria-label="Insert image" title={noteImageUploading ? 'Uploading image...' : 'Insert image'} disabled={noteImageUploading}><ImageIcon size={14} /></button>
            </div>
            <div className="cp-btn-row">
              <button type="button" className="cp-action-btn" onClick={() => { setNoteComposerOpen(false); setEditingNote(null); }}>Cancel</button>
              <button type="button" className="cp-action-btn cp-action-primary" onClick={handleRichNoteSave} disabled={noteSaving || noteImageUploading}>{noteImageUploading ? 'Uploading…' : noteSaving ? 'Saving…' : 'Done'}</button>
            </div>
          </div>
        </div>
      )}
      {fieldPickerOpen && (
        <CustomizeFieldsDrawer
          visibleKeys={orderedVisibleKeys(prefs)}
          onSave={saveVisibleFields}
          onClose={() => setFieldPickerOpen(false)}
        />
      )}
      {dealModal.open && <DealModal contact={contact} deal={dealModal.deal} defaultToWon onClose={() => setDealModal({ open: false, deal: null })} onDone={refresh} />}
      {seqPicker && (
        <Modal title={isWellness ? 'Add to estimate' : 'Add to sequence'} onClose={() => setSeqPicker(false)}>
          {seqLoading ? (
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>Loading {isWellness ? 'estimates' : 'sequences'}…</p>
          ) : sequences.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>No {isWellness ? 'estimates' : 'sequences'} yet. Create one under {isWellness ? 'Finance → Estimates' : 'Marketing → Sequences'}.</p>
          ) : (
            <div className="cp-seq-list">
              {sequences.map((s) => (
                <button key={s.id} type="button" className="cp-seq-item" onClick={() => enrollInSequence(s)}>
                  <span>{s.name}</span>
                  {s.isActive === false && <span className="cp-chip">Paused</span>}
                </button>
              ))}
            </div>
          )}
        </Modal>
      )}
      {confirmAction && (
        <Modal title={confirmAction.title} onClose={() => setConfirmAction(null)}>
          <p style={{ fontSize: '0.85rem', margin: '0 0 1rem' }}>{confirmAction.body}</p>
          <div className="cp-btn-row">
            <button type="button" className="cp-action-btn" onClick={() => setConfirmAction(null)}>Cancel</button>
            <button type="button" className="cp-action-btn cp-action-primary" onClick={runConfirmAction}>{confirmAction.confirmLabel}</button>
          </div>
        </Modal>
      )}
      {defaultStagesWarningOpen && (
        <Modal title="Reset to default stages?" onClose={() => setDefaultStagesWarningOpen(false)}>
          <div className="cp-stage-reset-warning" role="alert">
            This will replace the current lifecycle draft with the five default stages. Custom stages and unsaved stage changes will be removed.
          </div>
          <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', margin: '0.75rem 0 1rem' }}>
            The Overview will not change until you click Save stages.
          </p>
          <div className="cp-btn-row">
            <button type="button" className="cp-action-btn" onClick={() => setDefaultStagesWarningOpen(false)}>Cancel</button>
            <button type="button" className="cp-action-btn cp-action-primary" onClick={applyDefaultLifecycleStages}>Use default stages</button>
          </div>
        </Modal>
      )}
      {pendingStageTransition && (
        <Modal title={pendingStageTransition.option.negative ? 'Reason required' : 'Go back to a previous stage?'} onClose={() => setPendingStageTransition(null)}>
          <p style={{ fontSize: '0.85rem', margin: '0 0 1rem' }}>
            {pendingStageTransition.isBackward
              ? `Are you sure you want to move back to ${pendingStageTransition.option.label}?`
              : `Tell us why ${pendingStageTransition.option.label} was selected.`}
          </p>
          {pendingStageTransition.option.negative && (
            <label className="cp-form-row">
              <span className="cp-form-label">Reason</span>
              <textarea
                className="cp-input"
                rows={3}
                autoFocus
                value={pendingStageTransition.reason}
                onChange={(event) => setPendingStageTransition((current) => ({ ...current, reason: event.target.value }))}
                placeholder="Enter the reason for this negative stage"
                aria-label="Negative stage reason"
              />
            </label>
          )}
          <div className="cp-btn-row">
            <button type="button" className="cp-action-btn" onClick={() => setPendingStageTransition(null)}>Cancel</button>
            <button type="button" className="cp-action-btn cp-action-primary" onClick={confirmStageTransition}>
              {pendingStageTransition.isBackward ? 'Yes, go back' : 'Confirm stage'}
            </button>
          </div>
        </Modal>
      )}
    </>,
  );
}
