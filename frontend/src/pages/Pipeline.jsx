import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Briefcase, ChevronDown, Filter, GripVertical, List, Plus, RefreshCw, Search, Settings, SlidersHorizontal, Sparkles, Trash2, X } from 'lucide-react';
import { fetchApi, getAuthToken } from '../utils/api';
import { useNotify } from '../utils/notify';
import { formatMoney } from '../utils/money';
import { formatDateTime, formatGenericCrmDateTime } from '../utils/date';
import { scopedStorageKey } from '../utils/scopedStorage';
import { SEARCH_DEBOUNCE_MS } from '../utils/timing';
import { readDateRange, setDateRangeParams, readSavedDashboardDateRange } from '../utils/dateRangeNavigation';
import { generatedDealName } from '../utils/dealDisplay';
import { AuthContext } from '../appContexts';

function dealCreatedLabel(deal, isGeneric, locale) {
  if (!deal?.createdAt) return 'Ã¢â‚¬â€';
  return formatGenericCrmDateTime(deal.createdAt);
}
import { io } from 'socket.io-client';
import DealModal from '../components/DealModal';
import { DealModal as ContactDealModal } from '../components/contact/ActionModals';
import PageHeaderInfo from '../components/PageHeaderInfo';

export const VIRTUALIZATION_THRESHOLD = 100;
export const KANBAN_COLUMN_MIN_WIDTH = 220;
export const slugifyStageName = (name) => String(name || '').toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
const GENERIC_DEAL_TYPES_SETTING_KEY = 'generic.dealTypes';
const DEFAULT_GENERIC_DEAL_TYPE = { name: 'New Business', isDefault: true, stages: [{ name: 'New Deal' }, { name: 'Contracted' }, { name: 'Negotiation' }, { name: 'Won' }, { name: 'Lost' }] };

function parseGenericDealTypes(setting) {
  let parsed = setting?.value;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { parsed = []; }
  }
  return Array.isArray(parsed)
    ? parsed.filter((type) => type?.name && Array.isArray(type.stages) && type.stages.length)
    : [];
}

export function normalizePipelineStages(stageData, preserveConfiguredNames = false) {
  const seen = new Set();
  return (Array.isArray(stageData) ? stageData : []).flatMap((stage, index) => {
    const stageName = typeof stage === 'string'
      ? stage
      : (stage?.name || stage?.title || stage?.label || stage?.id);
    const id = slugifyStageName(stageName);
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const title = preserveConfiguredNames
      ? stageName
      : id === 'closed-won' ? 'Won' : id === 'closed-lost' ? 'Lost' : stageName;
    return [{ id, title, dbId: stage?.id, color: stage?.color || STAGE_COLORS[index % STAGE_COLORS.length], position: stage?.position ?? index }];
  });
}

const STAGE_COLORS = ['#2563eb', '#0891b2', '#7c3aed', '#d97706', '#0f766e', '#059669', '#dc2626'];


function dateLabel(value, locale) {
  if (!value) return 'No close date';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'No close date' : date.toLocaleDateString(locale || undefined, { day: '2-digit', month: 'short', year: 'numeric' });
}
function dateInputValue(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
function pipelineDatePresetRange(preset, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysAgo = (days) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - days);
  const quarterStartMonth = Math.floor(today.getMonth() / 3) * 3;
  const quarterMatch = /^q([1-4])$/.exec(preset);
  if (quarterMatch) {
    const startMonth = (Number(quarterMatch[1]) - 1) * 3;
    return { from: dateInputValue(new Date(today.getFullYear(), startMonth, 1)), to: dateInputValue(new Date(today.getFullYear(), startMonth + 3, 0)) };
  }
  if (preset === 'last30') return { from: dateInputValue(daysAgo(29)), to: dateInputValue(today) };
  if (preset === 'thisQuarter') return { from: dateInputValue(new Date(today.getFullYear(), quarterStartMonth, 1)), to: dateInputValue(today) };
  if (preset === 'lastQuarter') return { from: dateInputValue(new Date(today.getFullYear(), quarterStartMonth - 3, 1)), to: dateInputValue(new Date(today.getFullYear(), quarterStartMonth, 0)) };
  if (preset === 'firstQuarter') return { from: dateInputValue(new Date(today.getFullYear(), 0, 1)), to: dateInputValue(new Date(today.getFullYear(), 3, 0)) };
  return { from: dateInputValue(daysAgo(6)), to: dateInputValue(today) };
}
function pipelinePresetForRange(range) {
  return ['last7', 'last30', 'thisQuarter', 'lastQuarter', 'q1', 'q2', 'q3', 'q4'].find((preset) => {
    const candidate = pipelineDatePresetRange(preset);
    return candidate.from === range.from && candidate.to === range.to;
  }) || 'custom';
}
function personName(person) { return person ? (person.name || [person.firstName, person.lastName].filter(Boolean).join(' ') || person.email || '') : ''; }
function dealContact(deal) { return deal.contactName || personName(deal.contact) || deal.company || 'No contact linked'; }
function ownerName(deal) { return personName(deal.contact?.assignedTo) || deal.ownerName || personName(deal.owner) || 'Unassigned'; }
function dealMatchesSearch(deal, rawSearch, generic = false) {
  const term = String(rawSearch || '').trim().toLowerCase();
  if (!term) return true;
  // Match deal names and related contact names, consistent with the API.
  // Hidden company/owner fields are not part of Generic CRM search.
  if (generic) {
    const searchableText = [
      generatedDealName(deal),
      deal?.title,
      deal?.displayName,
      deal?.contactName,
      deal?.contact?.name,
    ].filter(Boolean).join(' ').toLowerCase();
    return searchableText.includes(term);
  }
  return [
    deal?.title,
    deal?.company,
    deal?.contactName,
    deal?.contact?.name,
    deal?.contact?.company,
    deal?.ownerName,
    personName(deal?.owner),
  ].some((value) => String(value || '').toLowerCase().includes(term));
}
function stageIdForDeal(deal, stages, isGeneric = false) {
  const raw = slugifyStageName(deal?.stage);
  if (stages.some((stage) => stage.id === raw)) return raw;
  const aliases = {
    lead: ['new', 'new-lead', 'new-deal'],
    new: isGeneric ? ['new', 'new-lead', 'new-deal'] : ['new'],
    'new-lead': isGeneric ? ['new', 'new-lead', 'new-deal'] : ['new-lead'],
    'new-deal': isGeneric ? ['new', 'new-lead', 'new-deal'] : ['new-deal'],
    contacted: isGeneric ? ['contacted', 'contracted'] : ['contacted'],
    contracted: ['contracted', 'contacted'],
    proposal: ['proposal-sent', 'proposal'],
    'proposal-sent': ['proposal-sent', 'proposal'],
    // Older Generic CRM rows can contain `winner`; keep those deals visible
    // under the configured required `Won` stage instead of creating a second
    // ad-hoc "winner" column. Other verticals retain their existing behavior.
    winner: isGeneric ? ['won', 'closed-won'] : ['winner'],
    won: ['closed-won', 'won'],
    lost: ['closed-lost', 'lost'],
    'closed-won': ['won', 'closed-won'],
    'closed-lost': ['lost', 'closed-lost'],
  };
  return (aliases[raw] || []).find((id) => stages.some((stage) => stage.id === id)) || raw;
}

function StageBadge({ stage, title }) {
  return <span className="deals-pipeline-stage-badge" title={title} style={{ color: stage.color, background: `${stage.color}18`, border: `1px solid ${stage.color}35`, borderRadius: 999, padding: '3px 9px', fontSize: 11, fontWeight: 700, flexShrink: 0, maxWidth: '55%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>;
}

function FilterDropdown({ ariaLabel, value, options, onChange }) {
  if (ariaLabel === 'Lead selector') ariaLabel = 'Lead';
  const [open, setOpen] = useState(false);
  const dropdownRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!dropdownRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [open]);
  const selected = options.find((option) => String(option.value) === String(value)) || options[0];
  return <span ref={dropdownRef} style={{ position: 'relative' }}><select aria-label={ariaLabel} tabIndex={-1} value={value} onChange={onChange} style={hiddenFilterSelect}>{options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select><button type="button" aria-label={`${ariaLabel} selector`} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((current) => !current)} style={filterSelect}>{selected.label}<ChevronDown size={14} /></button>{open && <div role="listbox" aria-label={`${ariaLabel} options`} style={filterMenu} onMouseDown={(event) => event.stopPropagation()}>{options.map((option) => <button type="button" role="option" aria-selected={String(option.value) === String(value)} key={option.value} style={filterOption} onClick={() => { onChange({ target: { value: option.value } }); setOpen(false); }}>{option.label}</button>)}</div>}</span>;
}

function DealCard({ deal, stage, onOpen, onDragStart, onDelete, onScore, cardFields, locale, reportingCurrency, isGenericDeal = false }) {
  const displayName = isGenericDeal ? generatedDealName(deal) : (deal.title || 'Untitled deal');
  const hideProbability = isGenericDeal || document.body?.dataset.vertical === 'generic';
  return <article className="deals-pipeline-card" draggable onDragStart={(event) => onDragStart(event, deal)} onClick={() => onOpen(deal)} style={{ background: 'var(--surface-color)', border: '1px solid var(--border-color)', borderLeft: `3px solid ${stage.color}`, borderRadius: 9, padding: 14, cursor: 'grab', alignSelf: 'start', boxShadow: '0 2px 8px rgba(15,23,42,.04)' }}>
    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}><GripVertical size={15} style={{ color: 'var(--text-secondary)', marginTop: 2, flexShrink: 0 }} aria-hidden="true" /><div style={{ minWidth: 0, flex: 1 }}><h3 className="deals-pipeline-card-title" style={{ margin: 0, fontSize: 13, lineHeight: 1.35, color: 'var(--text-primary)', overflowWrap: 'anywhere' }}>{displayName}</h3>{cardFields.contact && <p className="deals-pipeline-card-contact" style={{ margin: '5px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>{dealContact(deal)}</p>}</div><div style={{ display: 'flex', gap: 5 }}>{!isGenericDeal && <button type="button" onClick={(event) => { event.stopPropagation(); onScore(deal); }} aria-label={`Generate deal score for ${displayName}`} title="Generate deal score" style={iconButton}><Sparkles size={14} /></button>}<button type="button" onClick={(event) => { event.stopPropagation(); onDelete(deal); }} aria-label={`Delete deal ${displayName}`} style={iconButton}><Trash2 size={14} /></button></div></div>
    {(cardFields.amount || (cardFields.probability && !hideProbability)) && <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 14, alignItems: 'center' }}>{cardFields.amount && <strong className="deals-pipeline-card-amount" style={{ fontSize: 13, color: 'var(--text-primary)' }}>{formatMoney(deal.amount || 0, { currency: deal.currency || reportingCurrency })} {deal.currency || reportingCurrency}</strong>}{cardFields.probability && !hideProbability && <span className="deals-pipeline-card-probability" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{Number(deal.probability ?? 0)}%</span>}</div>}
    {(cardFields.owner || cardFields.expectedClose) && <div className="deals-pipeline-card-footer" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 11, paddingTop: 10, borderTop: '1px solid var(--border-color)', fontSize: 11, color: 'var(--text-secondary)' }}>{cardFields.owner && <span>{isGenericDeal && <strong style={{ display: 'block', fontSize: 10, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 2 }}>Sales person</strong>}{ownerName(deal)}</span>}{cardFields.expectedClose && <span>{isGenericDeal && <strong style={{ display: 'block', fontSize: 10, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 2 }}>Expected close</strong>}{dateLabel(deal.expectedClose, locale)}</span>}</div>}
  </article>;
}

export default function Pipeline() {
  const navigate = useNavigate();
  const notify = useNotify();
  const [searchParams, setSearchParams] = useSearchParams();
  const { from: dateFrom, to: dateTo } = readDateRange(searchParams);
  const { user, tenant } = useContext(AuthContext) || {};
  const [datePreset, setDatePreset] = useState(() => dateFrom || dateTo ? 'custom' : 'all');
  const isGeneric = tenant?.vertical === 'generic';
  const locale = user?.locale || tenant?.locale;
  const cardFieldsKey = scopedStorageKey('deals-card-fields-v2', {
    tenantId: tenant?.id ?? user?.tenantId,
    userId: user?.userId,
  });
  const viewKey = scopedStorageKey('deals-pipeline-view', {
    tenantId: tenant?.id ?? user?.tenantId,
    userId: user?.userId,
  });
  const [deals, setDeals] = useState([]); const [stages, setStages] = useState([]); const [stagesPipelineId, setStagesPipelineId] = useState(''); const [pipelines, setPipelines] = useState([]); const [pipelineStageSlugs, setPipelineStageSlugs] = useState({}); const [, setDealTypes] = useState([]);
  const [staff, setStaff] = useState([]); const [leads, setLeads] = useState([]); const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [view, setView] = useState(() => { try { return localStorage.getItem(viewKey) === 'list' ? 'list' : 'kanban'; } catch { return 'kanban'; } }); const [search, setSearch] = useState(''); const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(50); const [total, setTotal] = useState(0); const [totalPages, setTotalPages] = useState(1);
  const [pipelineMenuOpen, setPipelineMenuOpen] = useState(false);
  const pipelineMenuRef = useRef(null);
  const [dealTypeMenuOpen, setDealTypeMenuOpen] = useState(false);
  const dealTypeMenuRef = useRef(null);
  const requestIdRef = useRef(0); const firstLoadRef = useRef(true); const pipelineSelectionResolvedRef = useRef(false); const invalidAmountRangeRef = useRef('');
  const hasAdvancedFilterParams = isGeneric && ['stage', 'ownerId', 'leadId', 'minAmount', 'maxAmount'].some((key) => Boolean(searchParams.get(key)));
  const [stageFilter, setStageFilter] = useState(''); const [ownerFilter, setOwnerFilter] = useState(() => searchParams.get('ownerId') || ''); const [amountMin, setAmountMin] = useState(''); const [amountMax, setAmountMax] = useState(''); const [leadFilter, setLeadFilter] = useState(''); const [pipelineId, setPipelineId] = useState(() => searchParams.get('pipelineId') || ''); const [dealType, setDealType] = useState(() => searchParams.get('dealType') || ''); const [dealKind, setDealKind] = useState(() => searchParams.get('dealKind') || ''); const [showFilters, setShowFilters] = useState(() => hasAdvancedFilterParams); const [settingsOpen, setSettingsOpen] = useState(false); const [showCardCustomizer, setShowCardCustomizer] = useState(false); const [cardFields, setCardFields] = useState(() => { try { return JSON.parse(localStorage.getItem(cardFieldsKey)) || { contact: true, amount: true, probability: true, owner: true, expectedClose: true }; } catch { return { contact: true, amount: true, probability: true, owner: true, expectedClose: true }; } });
  const [expandedStageIds, setExpandedStageIds] = useState([]);
  const [showCreate, setShowCreate] = useState(false); const [createDealDefaults, setCreateDealDefaults] = useState({}); const [selectedDeal, setSelectedDeal] = useState(null); const [dragged, setDragged] = useState(null);
  const genericBoardRef = useRef(null);

  const updateGenericBoardScroll = useCallback(() => {
    const board = genericBoardRef.current || document.querySelector('.generic-deals-pipeline .deals-pipeline-board');
    if (!board || !isGeneric) return;
    genericBoardRef.current = board;
    const canScrollLeft = board.scrollLeft > 1;
    const canScrollRight = board.scrollLeft + board.clientWidth < board.scrollWidth - 1;
    const leftArrow = board.parentElement?.querySelector('.deals-pipeline-scroll-arrow--left');
    const rightArrow = board.parentElement?.querySelector('.deals-pipeline-scroll-arrow--right');
    if (leftArrow) leftArrow.disabled = !canScrollLeft;
    if (rightArrow) rightArrow.disabled = !canScrollRight;
  }, [isGeneric]);

  useEffect(() => {
    if (!isGeneric || view !== 'kanban') return undefined;
    const board = genericBoardRef.current || document.querySelector('.generic-deals-pipeline .deals-pipeline-board');
    if (!board) return undefined;
    genericBoardRef.current = board;
    updateGenericBoardScroll();
    board.addEventListener('scroll', updateGenericBoardScroll, { passive: true });
    window.addEventListener('resize', updateGenericBoardScroll);
    return () => {
      board.removeEventListener('scroll', updateGenericBoardScroll);
      window.removeEventListener('resize', updateGenericBoardScroll);
    };
  }, [isGeneric, view, stages.length, deals.length, updateGenericBoardScroll]);

  const scrollGenericBoard = useCallback((direction) => {
    const board = genericBoardRef.current;
    if (!board) return;
    const distance = Math.max(board.clientWidth * 0.75, KANBAN_COLUMN_MIN_WIDTH);
    if (typeof board.scrollBy === 'function') board.scrollBy({ left: direction * distance, behavior: 'smooth' });
    else board.scrollLeft += direction * distance;
    updateGenericBoardScroll();
  }, [updateGenericBoardScroll]);

  useEffect(() => {
    if (!isGeneric || view !== 'kanban') return undefined;
    const board = document.querySelector('.generic-deals-pipeline .deals-pipeline-board');
    if (!board || board.parentElement.querySelector('.deals-pipeline-scroll-arrow')) return undefined;
    const host = board.parentElement;
    const arrows = [-1, 1].map((direction) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `deals-pipeline-scroll-arrow ${direction < 0 ? 'deals-pipeline-scroll-arrow--left' : 'deals-pipeline-scroll-arrow--right'}`;
      button.setAttribute('aria-label', `Scroll pipeline ${direction < 0 ? 'left' : 'right'}`);
      button.title = `Scroll pipeline ${direction < 0 ? 'left' : 'right'}`;
      button.textContent = direction < 0 ? '‹' : '›';
      button.addEventListener('click', () => scrollGenericBoard(direction));
      host.appendChild(button);
      return button;
    });
    host.style.position = 'relative';
    updateGenericBoardScroll();
    return () => arrows.forEach((button) => button.remove());
  }, [isGeneric, view, stages.length, deals.length, scrollGenericBoard, updateGenericBoardScroll]);

  useEffect(() => {
    if (searchParams.get('create') !== '1') return;
    setCreateDealDefaults({ dealKind: dealKind || 'one-time', stage: stages[0]?.id || undefined });
    setShowCreate(true);
    const next = new URLSearchParams(searchParams);
    next.delete('create');
    setSearchParams(next, { replace: true });
  }, [dealKind, dealType, searchParams, setSearchParams, stages]);

  useEffect(() => { try { localStorage.setItem(viewKey, view); } catch { /* Storage may be unavailable. */ } }, [view, viewKey]);

  // Explicit URL ranges are navigation context, not stale persisted state.
  useEffect(() => {
    if (!dateFrom && !dateTo) return;
    setDatePreset(dateFrom || dateTo ? pipelinePresetForRange({ from: dateFrom, to: dateTo }) : 'all');
  }, [dateFrom, dateTo]);

  useEffect(() => {
    if (hasAdvancedFilterParams) setShowFilters(true);
  }, [hasAdvancedFilterParams]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => { setPage(1); }, [pipelineId, dealKind, dealType, stageFilter, ownerFilter, amountMin, amountMax, leadFilter, debouncedSearch, pageSize, dateFrom, dateTo]);

  const refreshGenericDealTypes = useCallback(async () => {
    let next = [];
    try {
      const setting = await fetchApi(`/api/tenant-settings/${encodeURIComponent(GENERIC_DEAL_TYPES_SETTING_KEY)}`, { silent: true });
      next = Array.isArray(setting) || !setting ? [DEFAULT_GENERIC_DEAL_TYPE] : parseGenericDealTypes(setting);
    } catch {
      try {
        const collection = await fetchApi('/api/tenant-settings', { silent: true });
        const row = Array.isArray(collection?.settings)
          ? collection.settings.find((item) => item.key === GENERIC_DEAL_TYPES_SETTING_KEY)
          : null;
        next = row ? parseGenericDealTypes(row) : [DEFAULT_GENERIC_DEAL_TYPE];
      } catch {
        next = [DEFAULT_GENERIC_DEAL_TYPE];
      }
    }
    setDealTypes(next);
    return next;
  }, []);

  useEffect(() => {
    if (!isGeneric) return undefined;
    let active = true;
    refreshGenericDealTypes()
      .then((next) => {
        if (!active) return;
        const available = next;
        setDealTypes(available);
        setDealType('');
      })
      .catch(() => { if (active) { setDealTypes([DEFAULT_GENERIC_DEAL_TYPE]); setDealType(''); } });
    return () => { active = false; };
  }, [isGeneric, refreshGenericDealTypes]);

  useEffect(() => {
    if (!pipelineMenuOpen) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!pipelineMenuRef.current?.contains(event.target)) setPipelineMenuOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [pipelineMenuOpen]);

  useEffect(() => {
    if (!dealTypeMenuOpen) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!dealTypeMenuRef.current?.contains(event.target)) setDealTypeMenuOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [dealTypeMenuOpen]);

  const load = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    if (firstLoadRef.current) setLoading(true);
    setError('');
    const minAmount = amountMin === '' ? null : Number(amountMin);
    const maxAmount = amountMax === '' ? null : Number(amountMax);
    const invalidAmountRange = isGeneric && minAmount !== null && maxAmount !== null
      && Number.isFinite(minAmount) && Number.isFinite(maxAmount) && minAmount > maxAmount;
    if (invalidAmountRange) {
      const rangeKey = `${amountMin}:${amountMax}`;
      if (invalidAmountRangeRef.current !== rangeKey) {
        invalidAmountRangeRef.current = rangeKey;
        notify.error('Minimum amount cannot be greater than maximum amount.');
      }
      setLoading(false);
      return false;
    }
    invalidAmountRangeRef.current = '';
    try {
      const query = new URLSearchParams({ limit: String(isGeneric && debouncedSearch ? 500 : pageSize), page: String(page) });
      query.set('currency', tenant?.defaultCurrency || 'USD');
      if (pipelineId) query.set('pipelineId', pipelineId);
      if (stageFilter) query.set('stage', stageFilter);
      if (ownerFilter) query.set('ownerId', ownerFilter);
      if (isGeneric && amountMin !== '') query.set('minAmount', amountMin);
      if (isGeneric && amountMax !== '') query.set('maxAmount', amountMax);
      if (isGeneric && leadFilter) query.set('contactId', leadFilter);
      if (debouncedSearch) query.set('search', debouncedSearch);
      if (dateFrom) query.set('from', dateFrom);
      if (dateTo) query.set('to', `${dateTo}T23:59:59.999Z`);
      const statsQuery = new URLSearchParams(query); statsQuery.delete('limit'); statsQuery.delete('page');
      statsQuery.set('currency', tenant?.defaultCurrency || 'USD');
      const [dealData, stageData, pipelineData, statsData, staffData] = await Promise.all([
        fetchApi(`/api/deals?${query.toString()}`),
        isGeneric && pipelineId
          ? fetchApi(`/api/pipeline_stages?pipelineId=${encodeURIComponent(pipelineId)}`)
          : isGeneric
            ? fetchApi('/api/pipeline_stages?assigned=true')
            : fetchApi(pipelineId ? `/api/pipeline_stages?pipelineId=${encodeURIComponent(pipelineId)}` : '/api/pipeline_stages'),
        fetchApi('/api/pipelines?fields=summary'),
        fetchApi(`/api/deals/stats?${statsQuery.toString()}`),
        fetchApi('/api/staff?fields=summary', { silent: true }).catch(() => []),
      ]);
      if (requestId !== requestIdRef.current) return;
      const list = Array.isArray(dealData) ? dealData : (dealData?.data || []); setDeals(list);
      const serverTotal = Array.isArray(dealData) ? list.length : Number(dealData?.total ?? list.length);
      const displayTotal = isGeneric && debouncedSearch
        ? list.filter((deal) => dealMatchesSearch(deal, debouncedSearch, true)).length
        : serverTotal;
      setTotal(displayTotal);
      setTotalPages(Array.isArray(dealData) ? 1 : Math.max(1, Number(dealData?.totalPages) || Math.ceil(displayTotal / pageSize)));
      setStats(statsData && !Array.isArray(statsData) ? statsData : null);
      const normalizedStages = normalizePipelineStages(stageData, isGeneric);
      setStages(normalizedStages);
      setStagesPipelineId(isGeneric && pipelineId ? String(pipelineId) : '');
      setPipelines(Array.isArray(pipelineData) ? pipelineData : []);
      if (isGeneric) {
        if (pipelineId) {
          setPipelineStageSlugs({ [String(pipelineId)]: new Set(normalizedStages.map((stage) => slugifyStageName(stage.name || stage.title || stage.id))) });
        } else {
          const membershipEntries = await Promise.all((Array.isArray(pipelineData) ? pipelineData : []).map(async (pipeline) => {
            const rows = await fetchApi(`/api/pipeline_stages?pipelineId=${encodeURIComponent(pipeline.id)}`).catch(() => []);
            return [String(pipeline.id), new Set(normalizePipelineStages(rows, true).map((stage) => slugifyStageName(stage.name || stage.title || stage.id)))];
          }));
          if (requestId !== requestIdRef.current) return;
          setPipelineStageSlugs(Object.fromEntries(membershipEntries));
        }
      }
      setStaff(Array.isArray(staffData) ? staffData : (staffData?.data || []));
      firstLoadRef.current = false;
      return true;
    } catch (err) {
      if (requestId === requestIdRef.current) setError(err?.body?.error || 'Unable to load deals');
      return false;
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, [dealKind, isGeneric, pipelineId, stageFilter, ownerFilter, amountMin, amountMax, leadFilter, debouncedSearch, dateFrom, dateTo, page, pageSize, tenant?.defaultCurrency, notify]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!isGeneric) {
      setLeads([]);
      return undefined;
    }
    let active = true;
    fetchApi('/api/contacts?includeCrmStatuses=true&fields=summary&limit=500', { silent: true })
      .then((data) => { if (active) setLeads(Array.isArray(data) ? data : (data?.data || [])); })
      .catch(() => { if (active) setLeads([]); });
    return () => { active = false; };
  }, [isGeneric]);

  const refreshDeals = async () => {
    if (await load()) notify.success('Deals refreshed');
  };

  const generateDealScore = async (deal) => {
    try {
      const result = await fetchApi(`/api/ai_scoring/score/${deal.id}`);
      const probability = Number(result?.probability ?? result?.score);
      setDeals((current) => current.map((item) => item.id === deal.id && Number.isFinite(probability) ? { ...item, probability } : item));
      notify.success('Deal score updated');
    } catch {
      notify.error('Unable to generate deal score');
    }
  };

  useEffect(() => {
    if (pipelineSelectionResolvedRef.current || pipelines.length === 0) return;
    const requestedId = searchParams.get('pipelineId');
    const requested = requestedId && pipelines.find((item) => String(item.id) === requestedId);
    const selected = requested || pipelines.find((item) => item.isDefault) || pipelines[0];
    if (!selected) return;
    pipelineSelectionResolvedRef.current = true;
    const selectedId = String(selected.id);
    if (selectedId !== pipelineId) setPipelineId(selectedId);
  }, [isGeneric, pipelineId, pipelines, searchParams]);

  useEffect(() => {
    if (!loading && page > totalPages) setPage(totalPages);
  }, [loading, page, totalPages]);

  useEffect(() => {
    const token = getAuthToken();
    const socket = io('/', { auth: token ? { token } : undefined, reconnection: false, timeout: 5000 });
    const refresh = () => load();
    socket.on('connect', () => {
      const tenantId = tenant?.id ?? user?.tenantId;
      if (tenantId) socket.emit('join_room', `tenant:${tenantId}`);
    });
    socket.on('deal_created', refresh);
    socket.on('deal_updated', refresh);
    socket.on('deal_deleted', refresh);
    socket.on('connect_error', () => {});
    return () => socket.disconnect();
  }, [load, tenant?.id, user?.tenantId]);

  const ownerOptions = useMemo(() => staff.map((member) => [String(member.id), member.name || member.email || `User ${member.id}`]), [staff]);
  const leadOptions = useMemo(() => leads.map((lead) => [String(lead.id), personName(lead) || lead.company || `Lead ${lead.id}`]).filter(([, name]) => name), [leads]);
  // Keep Generic CRM resilient when an older backend/proxy returns the
  // unfiltered page while the search request is in flight. Travel and
  // Wellness keep their existing server-driven behavior.
  const visibleDeals = useMemo(
    () => isGeneric && debouncedSearch ? deals.filter((deal) => dealMatchesSearch(deal, debouncedSearch, true)) : deals,
    [deals, isGeneric, debouncedSearch],
  );
  const effectiveStages = isGeneric && pipelineId && stagesPipelineId !== String(pipelineId) ? [] : stages;
  const stageRows = useMemo(() => {
    const allStages = [...effectiveStages];
    const known = new Set(allStages.map((stage) => stage.id));
    for (const item of isGeneric ? [...visibleDeals, ...(stats?.byStage || [])] : []) {
      const id = stageIdForDeal(item, effectiveStages, isGeneric);
      // Keep matching deals visible even if their stage was removed from
      // configuration, including while searching. This also preserves
      // legacy stages that are not part of the selected deal type's board.
      if (id && !known.has(id)) {
        known.add(id);
        allStages.push({ id, title: item.stage || id, color: '#64748b' });
      }
    }
    return allStages.map((stage) => {
    const rows = visibleDeals.filter((deal) => stageIdForDeal(deal, effectiveStages, isGeneric) === stage.id);
    const aggregate = debouncedSearch ? null : stats?.byStage?.find((item) => stageIdForDeal(item, effectiveStages, isGeneric) === stage.id);
    const searchValue = rows.reduce((totalValue, deal) => totalValue + Number(deal.amount || 0), 0);
    const searchExpectedValue = rows.reduce((totalValue, deal) => totalValue + (Number(deal.amount || 0) * Number(deal.probability ?? 0)) / 100, 0);
    return {
      ...stage,
      rows,
      count: Number(aggregate?.count ?? rows.length),
      value: aggregate ? aggregate.value : (debouncedSearch ? searchValue : (stats ? 0 : null)),
      expectedValue: aggregate ? aggregate.expectedValue : (debouncedSearch ? searchExpectedValue : (stats ? 0 : null)),
    };
    });
  }, [effectiveStages, visibleDeals, stats, isGeneric, debouncedSearch]);
  const reportingCurrency = stats?.currency || tenant?.defaultCurrency || 'USD';
  const kanbanHeight = isGeneric ? 'calc(100vh - 390px)' : 'calc(100vh - 430px)';
  const stageMoney = (amount) => amount == null ? 'Ã¢â‚¬â€' : formatMoney(amount, { currency: reportingCurrency, maximumFractionDigits: 0 });
  const fxWarning = stats?.fx?.missingRateCount
    ? `${stats.fx.missingRateCount} deal(s) have no exchange rate. Affected totals are unavailable.`
    : '';

  const changePipeline = (event) => {
    const nextPipelineId = event.target.value;
    if (!nextPipelineId) return;
    pipelineSelectionResolvedRef.current = true;
    setPipelineId(nextPipelineId);
    setStageFilter('');
    const nextParams = new URLSearchParams(searchParams);
    if (nextPipelineId) nextParams.set('pipelineId', nextPipelineId);
    else nextParams.delete('pipelineId');
    setSearchParams(nextParams, { replace: true });
  };
  const changeDealKind = (event) => {
    const next = event.target.value;
    setDealKind(next);
    setStageFilter('');
    const nextParams = new URLSearchParams(searchParams);
    if (next) nextParams.set('dealKind', next);
    else nextParams.delete('dealKind');
    setSearchParams(nextParams, { replace: true });
  };

  const openDeal = (deal) => { if (deal?.id != null) navigate(`/deals/${deal.id}`); };
  const moveDeal = async (deal, targetStage) => {
    if (!deal || !targetStage || deal.stage === targetStage) return;
    if (isGeneric) {
      if (!deal.pipelineId) {
        notify.error('Assign this deal to a pipeline before moving it between stages.');
        return;
      }
      if (pipelineId && String(deal.pipelineId) !== String(pipelineId)) {
        notify.error('This deal does not belong to the selected pipeline.');
        return;
      }
      const targetBelongsToPipeline = pipelineStageSlugs[String(deal.pipelineId)]?.has(slugifyStageName(targetStage));
      if (!targetBelongsToPipeline) {
        notify.error('The selected stage does not belong to this pipeline.');
        return;
      }
    }
    const currentStageKey = slugifyStageName(deal.stage);
    const targetStageKey = slugifyStageName(targetStage);
    if (isGeneric && ((currentStageKey === 'won' && targetStageKey === 'lost') || (currentStageKey === 'lost' && targetStageKey === 'won'))) {
      notify.error('A Won deal cannot be moved to Lost, and a Lost deal cannot be moved to Won.');
      return;
    }
    const targetConfig = stages.find((stage) => slugifyStageName(stage.name) === targetStage);
    const isNegativeTarget = targetStage === 'lost'
      || (isGeneric && (targetConfig?.condition === 'negative' || targetConfig?.negative === true || targetConfig?.conditions?.some((condition, index) => (index === 1 || condition?.type === 'negative') && condition?.status)));
    const lostReason = isNegativeTarget ? await notify.prompt({ title: 'Negative deal stage', message: 'Reason for moving this deal to a negative stage:', confirmText: 'Save reason' }) : '';
    if (isNegativeTarget && !lostReason) return;
    const previous = deals; setDeals((rows) => rows.map((row) => row.id === deal.id ? { ...row, stage: targetStage, probability: targetStage === 'won' ? 100 : targetStage === 'lost' ? 0 : row.probability } : row));
    try { await fetchApi(`/api/deals/${deal.id}`, { method: 'PUT', body: JSON.stringify({ stage: targetStage, ...(isGeneric ? { pipelineId: Number(deal.pipelineId) } : {}), ...(lostReason ? { lostReason } : {}) }) }); notify.success('Deal stage updated'); } catch (err) { setDeals(previous); notify.error(err?.body?.error || 'Unable to move deal'); }
  };
  
  const deleteDeal = async (deal) => {
    if (!await notify.confirm({
      title: 'Delete deal',
      message: `Delete "${deal.title}"? This cannot be undone.`,
      confirmText: 'Delete',
      destructive: true,
    })) return;
    try {
      await fetchApi(`/api/deals/${deal.id}`, { method: 'DELETE' });
      setDeals((rows) => rows.filter((row) => row.id !== deal.id));
      window.dispatchEvent(new CustomEvent('deal_deleted', { detail: { id: deal.id } }));
      notify.success('Deal deleted');
    } catch (err) { notify.error(err?.body?.error || 'Unable to delete deal'); }
  };

  return <div className={isGeneric ? 'generic-deals-pipeline' : undefined} style={isGeneric
    ? { width: '100%', minWidth: 0, height: 'calc(100dvh - 72px)', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', boxSizing: 'border-box' }
    : { padding: '24px 28px', maxWidth: 1500, margin: '0 auto' }}>
    <style>{'body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .deals-pipeline-search-wrap { position: relative; } body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .deals-pipeline-search-wrap > svg { left: 12px !important; top: 50% !important; transform: translateY(-50%); z-index: 1; pointer-events: none; } body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .deals-pipeline-search { box-sizing: border-box; padding-left: 42px !important; } body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .deals-pipeline-stage-title { font-size: 14px !important; line-height: 1.25 !important; } body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .deals-pipeline-stage-meta, body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .deals-pipeline-stage-badge, body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .deals-pipeline-card-probability, body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .deals-pipeline-card-footer { font-size: 11px !important; } body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .deals-pipeline-card-title, body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .deals-pipeline-card-amount { font-size: 13px !important; line-height: 1.35 !important; } body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .deals-pipeline-card-contact { font-size: 12px !important; } body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .deals-pipeline-add-deal { font-size: 12px !important; }'}</style>
    <style>{'body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .generic-deals-toolbar > div:first-child { height: 38px !important; min-height: 38px !important; box-sizing: border-box; } body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .generic-deals-toolbar > div:first-child > button { height: 30px !important; min-height: 30px !important; box-sizing: border-box !important; padding-block: 0 !important; } body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .generic-deals-toolbar > label button[aria-label="Pipeline"], body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .generic-deals-toolbar > button, body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .generic-deals-toolbar select[aria-label="Date range"], body[data-vertical="generic"] main.generic-page-content .generic-deals-pipeline .generic-deals-toolbar input[aria-label="Search deals"] { height: 38px !important; min-height: 38px !important; box-sizing: border-box; }'}</style>
    <style>{'.generic-deals-pipeline select[tabindex="-1"] option[value=""] { display: none; } .generic-deals-pipeline [role="listbox"][aria-label="Pipeline options"] > button:first-child { display: none; }'}</style>
    {/*
    <section className="generic-deals-toolbar" style={toolbar}><div style={{ display: 'flex', gap: 5, background: 'var(--subtle-bg)', padding: 4, borderRadius: 9 }}><button type="button" style={view === 'kanban' ? activeToggle : toggle} onClick={() => setView('kanban')}><Briefcase size={14} /> Kanban</button><button type="button" style={view === 'list' ? activeToggle : toggle} onClick={() => setView('list')}><List size={14} /> List</button></div>{isGeneric && <label style={control}><span>Deal type</span><div ref={dealTypeMenuRef} style={{ position: 'relative' }}><select tabIndex={-1} value={dealType} onChange={changeDealType} style={hiddenPipelineSelect}><option value="">Select deal type</option>{dealTypes.map((type) => <option key={type.id || type.name} value={type.name}>{type.name}</option>)}</select><button type="button" aria-label="Deal type" aria-haspopup="listbox" aria-expanded={dealTypeMenuOpen} onClick={() => setDealTypeMenuOpen((value) => !value)} style={pipelineSelect}>{dealTypes.find((type) => type.name === dealType)?.name || 'New Business'}<ChevronDown size={14} /></button>{dealTypeMenuOpen && <div role="listbox" aria-label="Deal type options" style={pipelineMenu} onMouseDown={(event) => event.stopPropagation()}>{dealTypes.map((type) => <button type="button" role="option" aria-selected={type.name === dealType} key={type.id || type.name} onClick={() => { changeDealType({ target: { value: type.name } }); setDealTypeMenuOpen(false); }} style={pipelineOption}>{type.name}</button>)}</div>}</div></label>}{!isGeneric && <label style={control}><span>Pipeline</span><div ref={pipelineMenuRef} style={{ position: 'relative' }}><select tabIndex={-1} value={pipelineId} onChange={changePipeline} style={hiddenPipelineSelect}>{pipelines.map((pipeline) => <option key={pipeline.id} value={pipeline.id}>{pipeline.name}</option>)}</select><button type="button" aria-label="Pipeline" aria-haspopup="listbox" aria-expanded={pipelineMenuOpen} onClick={() => setPipelineMenuOpen((value) => !value)} style={pipelineSelect}>{pipelines.find((pipeline) => String(pipeline.id) === String(pipelineId))?.name || 'Default Pipeline'}<ChevronDown size={14} /></button>{pipelineMenuOpen && <div role="listbox" aria-label="Pipeline options" style={pipelineMenu} onMouseDown={(event) => event.stopPropagation()}>{pipelines.map((pipeline) => <button type="button" role="option" aria-selected={String(pipeline.id) === String(pipelineId)} key={pipeline.id} onClick={() => { changePipeline({ target: { value: String(pipeline.id) } }); setPipelineMenuOpen(false); }} style={pipelineOption}>{pipeline.name}</button>)}</div>}</div></label>}<button type="button" style={moreFiltersButton} onClick={() => setShowFilters((value) => !value)}><SlidersHorizontal size={14} /> More filters</button><label style={control}><span>Date range</span><select aria-label="Date range" value={datePreset} onChange={(event) => { const nextPreset = event.target.value; setDatePreset(nextPreset); if (nextPreset !== 'custom') setSearchParams(setDateRangeParams(searchParams, pipelineDatePresetRange(nextPreset)), { replace: true }); }} style={{ ...input, width: 150, height: 44, cursor: 'pointer' }}><option value="last7">Last 7 days</option><option value="last30">Last 30 days</option><option value="thisQuarter">This quarter</option><option value="lastQuarter">Last quarter</option><option value="q1">Q1 (this year)</option><option value="q2">Q2 (this year)</option><option value="q3">Q3 (this year)</option><option value="q4">Q4 (this year)</option><option value="custom">Custom range</option></select>{(dateFrom || dateTo) && <span style={{ whiteSpace: 'nowrap' }}>{dateFrom || 'Any'} to {dateTo || 'Today'}</span>}</label><div className="deals-pipeline-search-wrap" style={{ marginLeft: 'auto', position: 'relative' }}><Search size={15} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-secondary)' }} /><input className="deals-pipeline-search" aria-label="Search deals" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search deals..." style={{ ...input, paddingLeft: 32, width: 210 }} /></div><div style={{ position: 'relative' }}>{!isGeneric && <button type="button" title="Deal settings" aria-label="Deal settings" style={iconButton} onClick={() => setSettingsOpen((value) => !value)}><Settings size={16} /></button>}{settingsOpen && <div role="menu" style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 50, width: 220, padding: 6, border: '1px solid var(--border-color)', borderRadius: 8, background: 'var(--surface-color)', boxShadow: '0 12px 30px rgba(15,23,42,.15)' }}><button type="button" role="menuitem" style={settingsItem} onClick={() => { setSettingsOpen(false); setShowCardCustomizer(true); }}>Customize deal cards</button></div>}</div></section>
    {datePreset === 'custom' && <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '-8px 0 14px', color: 'var(--text-secondary)', fontSize: 12 }}><label style={control}><span>From</span><input type="date" aria-label="Created from" value={dateFrom} max={dateTo || undefined} onChange={(event) => setSearchParams(setDateRangeParams(searchParams, { from: event.target.value, to: dateTo }), { replace: true })} style={{ ...input, width: 150 }} /></label><label style={control}><span>To</span><input type="date" aria-label="Created to" value={dateTo} min={dateFrom || undefined} onChange={(event) => setSearchParams(setDateRangeParams(searchParams, { from: dateFrom, to: event.target.value }), { replace: true })} style={{ ...input, width: 150 }} /></label></div>}
*/}
     <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap', marginBottom: isGeneric ? 12 : 22 }}><div><div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><Briefcase size={21} color="var(--accent-color)" /><h1 style={isGeneric ? genericReportHeading : heading}>Deals and Pipelines</h1>{isGeneric && <PageHeaderInfo popover description="Track and manage your deals across different stages" />}</div>{!isGeneric && <p style={subtitle}>Track and manage your deals across different stages</p>}</div><div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><button type="button" style={secondaryButton} onClick={refreshDeals}><RefreshCw size={14} /> Refresh</button><button type="button" style={primaryButton} onClick={() => { setCreateDealDefaults({ ...(isGeneric ? { pipelineId: pipelineId || undefined, dealKind: dealKind || 'one-time' } : { pipelineId: pipelineId || undefined }), stage: stages[0]?.id || undefined }); setShowCreate(true); }}><Plus size={15} /> Add deal</button></div></header>
     <section className="generic-deals-toolbar" style={toolbar}><div style={{ display: 'flex', gap: 5, background: 'var(--subtle-bg)', padding: 4, borderRadius: 9 }}><button type="button" style={view === 'kanban' ? activeToggle : toggle} onClick={() => setView('kanban')}><Briefcase size={14} /> Kanban</button><button type="button" style={view === 'list' ? activeToggle : toggle} onClick={() => setView('list')}><List size={14} /> List</button></div><label style={control}><span>Pipeline</span><div ref={pipelineMenuRef} style={{ position: 'relative' }}><select tabIndex={-1} value={pipelineId} onChange={changePipeline} style={hiddenPipelineSelect}>{pipelines.map((pipeline) => <option key={pipeline.id} value={pipeline.id}>{pipeline.name}</option>)}</select><button type="button" aria-label="Pipeline" aria-haspopup="listbox" aria-expanded={pipelineMenuOpen} onClick={() => setPipelineMenuOpen((value) => !value)} style={pipelineSelect}>{pipelines.find((pipeline) => String(pipeline.id) === String(pipelineId))?.name || 'Default Pipeline'}<ChevronDown size={14} /></button>{pipelineMenuOpen && <div role="listbox" aria-label="Pipeline options" style={pipelineMenu} onMouseDown={(event) => event.stopPropagation()}>{pipelines.map((pipeline) => <button type="button" role="option" aria-selected={String(pipeline.id) === String(pipelineId)} key={pipeline.id} onClick={() => { changePipeline({ target: { value: String(pipeline.id) } }); setPipelineMenuOpen(false); }} style={pipelineOption}>{pipeline.name}</button>)}</div>}</div></label><button type="button" style={moreFiltersButton} onClick={() => setShowFilters((value) => !value)}><SlidersHorizontal size={14} /> More filters</button><label style={control}><span>Date range</span><select aria-label="Date range" value={datePreset} onChange={(event) => { const nextPreset = event.target.value; setDatePreset(nextPreset); if (nextPreset === 'custom' || nextPreset === 'all') setSearchParams(setDateRangeParams(searchParams, { from: '', to: '' }), { replace: true }); else setSearchParams(setDateRangeParams(searchParams, pipelineDatePresetRange(nextPreset)), { replace: true }); }} style={{ ...input, width: 150, height: 44, cursor: 'pointer' }}><option value="all">All time</option><option value="last7">Last 7 days</option><option value="last30">Last 30 days</option><option value="thisQuarter">This quarter</option><option value="lastQuarter">Last quarter</option><option value="q1">Q1 (this year)</option><option value="q2">Q2 (this year)</option><option value="q3">Q3 (this year)</option><option value="q4">Q4 (this year)</option><option value="custom">Custom range</option></select>{(dateFrom || dateTo) && <span style={{ whiteSpace: 'nowrap' }}>{dateFrom || 'Any'} to {dateTo || 'Today'}</span>}</label><div className="deals-pipeline-search-wrap" style={{ marginLeft: 'auto', position: 'relative' }}><Search size={15} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-secondary)' }} /><input className="deals-pipeline-search" aria-label="Search deals" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search deals..." style={{ ...input, paddingLeft: 32, width: 210 }} /></div><div style={{ position: 'relative' }}>{!isGeneric && <button type="button" title="Deal settings" aria-label="Deal settings" style={iconButton} onClick={() => setSettingsOpen((value) => !value)}><Settings size={16} /></button>}{settingsOpen && <div role="menu" style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 50, width: 220, padding: 6, border: '1px solid var(--border-color)', borderRadius: 8, background: 'var(--surface-color)', boxShadow: '0 12px 30px rgba(15,23,42,.15)' }}><button type="button" role="menuitem" style={settingsItem} onClick={() => { setSettingsOpen(false); setShowCardCustomizer(true); }}>Customize deal cards</button></div>}</div></section>
    {datePreset === 'custom' && <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '-8px 0 14px', color: 'var(--text-secondary)', fontSize: 12 }}><label style={control}><span>From</span><input type="date" aria-label="Created from" value={dateFrom} max={dateTo || undefined} onChange={(event) => { setDatePreset('custom'); setSearchParams(setDateRangeParams(searchParams, { from: event.target.value, to: dateTo }), { replace: true }); }} style={{ ...input, width: 150 }} /></label><label style={control}><span>To</span><input type="date" aria-label="Created to" value={dateTo} min={dateFrom || undefined} onChange={(event) => { setDatePreset('custom'); setSearchParams(setDateRangeParams(searchParams, { from: dateFrom, to: event.target.value }), { replace: true }); }} style={{ ...input, width: 150 }} /></label></div>}
    {!isGeneric && (dateFrom || dateTo) && (
      <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '0 0 14px', color: 'var(--text-secondary)', fontSize: 13 }}>
        Created {dateFrom || 'any time'} to {dateTo || 'today'}
      </div>
    )}
     {showFilters && <section style={{ ...toolbar, marginTop: -12, borderTop: 0 }}><Filter size={15} color="var(--text-secondary)" /><label style={control}><span>Stage</span><FilterDropdown ariaLabel="Stage" value={stageFilter} options={[{ value: '', label: 'All stages' }, ...stages.map((stage) => ({ value: stage.id, label: stage.title }))]} onChange={(event) => setStageFilter(event.target.value)} /></label><label style={control}><span>Owner</span><FilterDropdown ariaLabel="Owner" value={ownerFilter} options={[{ value: '', label: 'All owners' }, ...ownerOptions.map(([id, name]) => ({ value: id, label: name }))]} onChange={(event) => setOwnerFilter(event.target.value)} /></label>{isGeneric && <><label style={control}><span>Lead</span><FilterDropdown ariaLabel="Lead selector" value={leadFilter} options={[{ value: '', label: 'All leads' }, ...leadOptions.map(([id, name]) => ({ value: id, label: name }))]} onChange={(event) => setLeadFilter(event.target.value)} /></label><label style={control}><span>Amount from</span><input aria-label="Minimum amount" type="number" min="0" step="any" value={amountMin} onChange={(event) => setAmountMin(event.target.value)} placeholder="Min amount" style={{ ...input, width: 125 }} /></label><label style={control}><span>Amount to</span><input aria-label="Maximum amount" type="number" min="0" step="any" value={amountMax} onChange={(event) => setAmountMax(event.target.value)} placeholder="Max amount" style={{ ...input, width: 125 }} /></label><div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8 }}><button type="button" onClick={() => { setStageFilter(''); setOwnerFilter(''); setLeadFilter(''); setAmountMin(''); setAmountMax(''); }} style={{ ...moreFiltersButton, color: 'var(--primary-color, var(--accent-color))' }}>Clear filters</button><button type="button" aria-label="Close filters" title="Close filters" onClick={() => setShowFilters(false)} style={{ ...iconButton, width: 30, height: 30 }}><X size={15} /></button></div></>}</section>}
    {/* Stashed navigation variant omitted; keep the current upstream navigation.
     <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap', marginBottom: 22 }}><div><div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>{isGeneric && <button type="button" aria-label="Go back" title="Back" style={backButton} onClick={() => navigate(-1)}><ArrowLeft size={16} /></button>}<Briefcase size={21} color="var(--accent-color)" /><h1 style={isGeneric ? genericReportHeading : heading}>Deals and Pipelines</h1></div><p style={isGeneric ? genericReportSubtitle : subtitle}>Track and manage your deals across different stages</p></div><div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><button type="button" style={secondaryButton} onClick={refreshDeals}><RefreshCw size={14} /> Refresh</button><button type="button" style={primaryButton} onClick={() => { setCreateDealDefaults({ ...(isGeneric ? { pipelineId: pipelineId || undefined, dealType, dealKind: dealKind || 'one-time' } : { pipelineId: pipelineId || undefined }), stage: stages[0]?.id || undefined }); setShowCreate(true); }}><Plus size={15} /> Add deal</button></div></header>
     <section className="generic-deals-toolbar" style={toolbar}><div style={{ display: 'flex', gap: 5, background: 'var(--subtle-bg)', padding: 4, borderRadius: 9 }}><button type="button" style={view === 'kanban' ? activeToggle : toggle} onClick={() => setView('kanban')}><Briefcase size={14} /> Kanban</button><button type="button" style={view === 'list' ? activeToggle : toggle} onClick={() => setView('list')}><List size={14} /> List</button></div><label style={control}><span>Pipeline</span><div ref={pipelineMenuRef} style={{ position: 'relative' }}><select tabIndex={-1} value={pipelineId} onChange={changePipeline} style={hiddenPipelineSelect}>{pipelines.map((pipeline) => <option key={pipeline.id} value={pipeline.id}>{pipeline.name}</option>)}</select><button type="button" aria-label="Pipeline" aria-haspopup="listbox" aria-expanded={pipelineMenuOpen} onClick={() => setPipelineMenuOpen((value) => !value)} style={pipelineSelect}>{pipelines.find((pipeline) => String(pipeline.id) === String(pipelineId))?.name || 'Default Pipeline'}<ChevronDown size={14} /></button>{pipelineMenuOpen && <div role="listbox" aria-label="Pipeline options" style={pipelineMenu} onMouseDown={(event) => event.stopPropagation()}>{pipelines.map((pipeline) => <button type="button" role="option" aria-selected={String(pipeline.id) === String(pipelineId)} key={pipeline.id} onClick={() => { changePipeline({ target: { value: String(pipeline.id) } }); setPipelineMenuOpen(false); }} style={pipelineOption}>{pipeline.name}</button>)}</div>}</div></label><button type="button" style={moreFiltersButton} onClick={() => setShowFilters((value) => !value)}><SlidersHorizontal size={14} /> More filters</button><label style={control}><span>Date range</span><select aria-label="Date range" value={datePreset} onChange={(event) => { const nextPreset = event.target.value; setDatePreset(nextPreset); if (nextPreset === 'custom') setSearchParams(setDateRangeParams(searchParams, { from: '', to: '' }), { replace: true }); else if (nextPreset === 'all') setSearchParams(setDateRangeParams(searchParams, { from: '', to: '' }), { replace: true }); else setSearchParams(setDateRangeParams(searchParams, pipelineDatePresetRange(nextPreset)), { replace: true }); }} style={{ ...input, width: 150, height: 44, cursor: 'pointer' }}><option value="all">All time</option><option value="last7">Last 7 days</option><option value="last30">Last 30 days</option><option value="thisQuarter">This quarter</option><option value="lastQuarter">Last quarter</option><option value="q1">Q1 (this year)</option><option value="q2">Q2 (this year)</option><option value="q3">Q3 (this year)</option><option value="q4">Q4 (this year)</option><option value="custom">Custom range</option></select>{(dateFrom || dateTo) && <span style={{ whiteSpace: 'nowrap' }}>{dateFrom || 'Any'} to {dateTo || 'Today'}</span>}</label>{datePreset === 'custom' && <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', color: 'var(--text-secondary)', fontSize: 12 }}><label style={control}><span>From</span><input type="date" aria-label="Created from" value={dateFrom} max={dateTo || undefined} onChange={(event) => { setDatePreset('custom'); setSearchParams(setDateRangeParams(searchParams, { from: event.target.value, to: dateTo }), { replace: true }); }} style={{ ...input, width: 150 }} /></label><label style={control}><span>To</span><input type="date" aria-label="Created to" value={dateTo} min={dateFrom || undefined} onChange={(event) => { setDatePreset('custom'); setSearchParams(setDateRangeParams(searchParams, { from: dateFrom, to: event.target.value }), { replace: true }); }} style={{ ...input, width: 150 }} /></label></div>}<div className="deals-pipeline-search-wrap" style={{ marginLeft: 'auto', position: 'relative' }}><Search size={15} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-secondary)' }} /><input className="deals-pipeline-search" aria-label="Search deals" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search deals..." style={{ ...input, paddingLeft: 32, width: 210 }} /></div><div style={{ position: 'relative' }}>{!isGeneric && <button type="button" title="Deal settings" aria-label="Deal settings" style={iconButton} onClick={() => setSettingsOpen((value) => !value)}><Settings size={16} /></button>}{settingsOpen && <div role="menu" style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 50, width: 220, padding: 6, border: '1px solid var(--border-color)', borderRadius: 8, background: 'var(--surface-color)', boxShadow: '0 12px 30px rgba(15,23,42,.15)' }}><button type="button" role="menuitem" style={settingsItem} onClick={() => { setSettingsOpen(false); setShowCardCustomizer(true); }}>Customize deal cards</button></div>}</div></section>
    {showFilters && <section style={{ ...toolbar, marginTop: -12, borderTop: 0 }}><Filter size={15} color="var(--text-secondary)" /><label style={control}><span>Stage</span><FilterDropdown ariaLabel="Stage" value={stageFilter} options={[{ value: '', label: 'All stages' }, ...stages.map((stage) => ({ value: stage.id, label: stage.title }))]} onChange={(event) => setStageFilter(event.target.value)} /></label><label style={control}><span>Owner</span><FilterDropdown ariaLabel="Owner" value={ownerFilter} options={[{ value: '', label: 'All owners' }, ...ownerOptions.map(([id, name]) => ({ value: id, label: name }))]} onChange={(event) => setOwnerFilter(event.target.value)} /></label>{isGeneric && <><label style={control}><span>Lead</span><FilterDropdown ariaLabel="Lead" value={leadFilter} options={[{ value: '', label: 'All leads' }, ...leadOptions.map(([id, name]) => ({ value: id, label: name }))]} onChange={(event) => setLeadFilter(event.target.value)} /></label><label style={control}><span>Amount from</span><input aria-label="Minimum amount" type="number" min="0" step="any" value={amountMin} onChange={(event) => setAmountMin(event.target.value)} placeholder="Min amount" style={{ ...input, width: 125 }} /></label><label style={control}><span>Amount to</span><input aria-label="Maximum amount" type="number" min="0" step="any" value={amountMax} onChange={(event) => setAmountMax(event.target.value)} placeholder="Max amount" style={{ ...input, width: 125 }} /></label><div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8 }}><button type="button" onClick={() => { setStageFilter(''); setOwnerFilter(''); setLeadFilter(''); setAmountMin(''); setAmountMax(''); }} style={{ ...moreFiltersButton, color: 'var(--primary-color, var(--accent-color))' }}>Clear filters</button><button type="button" aria-label="Close filters" title="Close filters" onClick={() => setShowFilters(false)} style={{ ...iconButton, width: 30, height: 30 }}><X size={15} /></button></div></>}</section>}
    */}
    {error && <div role="alert" style={alert}>{error}<button type="button" onClick={load} style={linkButton}>Try again</button></div>}
    {fxWarning && <div role="alert" style={alert}>{fxWarning}</div>}
    {loading ? <div style={empty}>Loading deals...</div> : stageRows.length === 0 ? <div style={empty}>{isGeneric ? 'No deal type stages configured.' : 'No pipeline stages configured.'}</div> : view === 'kanban' ? <div className="deals-pipeline-board" aria-label="Deal pipeline board" style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.max(stageRows.length, 1)}, minmax(${KANBAN_COLUMN_MIN_WIDTH}px, 1fr))`, gap: 8, width: '100%', maxWidth: '100%', height: kanbanHeight, minHeight: 360, overflowX: 'auto', overflowY: 'hidden', scrollbarGutter: 'stable', paddingBottom: 12 }}>{stageRows.map((stage) => <section className={`deals-pipeline-stage${expandedStageIds.includes(stage.id) ? " is-expanded" : ""}`} key={stage.id} onDragOver={(event) => event.preventDefault()} onDrop={() => { if (dragged) moveDeal(dragged, stage.id); setDragged(null); }} style={{ minWidth: 0, minHeight: 0, height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--subtle-bg)', border: '1px solid var(--border-color)', borderRadius: 10, padding: 8 }}><div className="deals-pipeline-stage-header" style={{ borderTop: `3px solid ${stage.color}`, padding: '8px 4px 10px' }}><div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}><div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}><h2 className="deals-pipeline-stage-title" title={stage.title} style={{ ...columnTitle, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{stage.title}</h2><span style={countBadge}>{stage.count}</span></div><StageBadge stage={stage} title={stageMoney(stage.value)} /></div>{!isGeneric && stage.rows.some((deal) => deal.probability !== null && deal.probability !== undefined && deal.probability !== '') && <div className="deals-pipeline-stage-meta" style={columnMeta}>Weighted value {stageMoney(stage.expectedValue)}</div>}<button type="button" className="deals-pipeline-stage-toggle" style={{ padding: 0 }} aria-label={`Toggle ${stage.title} deals`} aria-expanded={expandedStageIds.includes(stage.id)} aria-controls={`deals-pipeline-list-${stage.id}`} onClick={() => setExpandedStageIds((current) => current.includes(stage.id) ? current.filter((id) => id !== stage.id) : [...current, stage.id])}><ChevronDown size={16} /></button></div><button type="button" className="deals-pipeline-add-deal" onClick={() => { setCreateDealDefaults({ ...(isGeneric ? { pipelineId: pipelineId || undefined, dealType, dealKind: dealKind || 'one-time' } : { pipelineId: pipelineId || undefined }), stage: stage.id }); setShowCreate(true); }} style={addDealButton}><Plus size={14} /> Add deal</button><div id={`deals-pipeline-list-${stage.id}`} className="deals-kanban-list" style={{ display: 'grid', gap: 8, marginTop: 8, flex: 1, minHeight: 0, overflowY: 'auto', alignContent: 'start', gridAutoRows: 'max-content', paddingRight: 4 }}>{stage.rows.map((deal) => <DealCard key={deal.id} deal={deal} stage={stage} cardFields={cardFields} locale={locale} reportingCurrency={reportingCurrency} onOpen={openDeal} onDragStart={(event, row) => { setDragged(row); event.dataTransfer.effectAllowed = 'move'; }} onDelete={deleteDeal} onScore={generateDealScore} isGenericDeal={isGeneric} />)}{stage.rows.length === 0 && <div style={dropHint}>No deals on this page</div>}</div></section>)}</div> : <div className="deals-pipeline-list-view" style={{ border: '1px solid var(--border-color)', borderRadius: 10, overflow: 'auto' }}><table className="deals-pipeline-table" style={{ width: '100%', borderCollapse: 'collapse', minWidth: 760 }}><thead><tr>{['Deal', 'Contact', 'Stage', 'Owner', 'Amount', 'Created', ...(isGeneric ? [] : ['Probability', 'Expected close'])].map((headingText) => <th key={headingText} style={th}>{headingText}</th>)}</tr></thead><tbody>{visibleDeals.map((deal) => { const stage = stageRows.find((row) => row.id === stageIdForDeal(deal, effectiveStages, isGeneric)) || { id: deal.stage, title: deal.stage, color: '#64748b' }; return <tr key={deal.id} onClick={() => openDeal(deal)} style={{ cursor: 'pointer' }}><td style={td}><strong>{isGeneric ? generatedDealName(deal) : deal.title}</strong></td><td style={td}>{dealContact(deal)}</td><td style={td}><StageBadge stage={stage} title={stage.title} /></td><td style={td}>{ownerName(deal)}</td><td style={td}>{formatMoney(deal.amount || 0, { currency: deal.currency || reportingCurrency })} {deal.currency || reportingCurrency}</td><td style={td}>{dealCreatedLabel(deal, isGeneric, locale)}</td>{!isGeneric && <><td style={td}>{deal.probability ?? 0}%</td><td style={td}>{dateLabel(deal.expectedClose, locale)}</td></>}</tr>; })}</tbody></table>{visibleDeals.length === 0 && <div style={empty}>No deals match your filters.</div>}</div>}
    <div style={paginationBar}><span>Showing {total === 0 ? 0 : (page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total} deals</span><label style={control}><span>Rows</span><select aria-label="Deals per page" value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>{[25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}</select></label><button type="button" style={secondaryButton} disabled={page <= 1 || loading} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</button><span>Page {page} of {totalPages}</span><button type="button" style={isGeneric && (page >= totalPages || loading) ? { ...secondaryButton, opacity: 0.45, cursor: 'not-allowed' } : secondaryButton} disabled={page >= totalPages || loading} onClick={() => setPage((value) => Math.min(totalPages, value + 1))}>Next</button></div>
    {showCardCustomizer && <div role="presentation" style={overlay} onMouseDown={(event) => { if (event.target === event.currentTarget) setShowCardCustomizer(false); }}><div role="dialog" aria-modal="true" style={{ ...formCard, width: 'min(420px, calc(100vw - 32px))' }}><div style={formHeader}><h2 style={{ margin: 0, fontSize: 18 }}>Customize deal cards</h2><button type="button" aria-label="Close" onClick={() => setShowCardCustomizer(false)} style={iconButton}><X size={18} /></button></div>{[['contact', 'Contact'], ['amount', 'Deal value'], ...(isGeneric ? [] : [['probability', 'Probability']]), ['owner', 'Owner'], ['expectedClose', 'Expected close date']].map(([key, label]) => <label key={key} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, color: 'var(--text-primary)' }}><input type="checkbox" checked={cardFields[key]} onChange={(event) => setCardFields((current) => ({ ...current, [key]: event.target.checked }))} />{label}</label>)}<button type="button" style={primaryButton} onClick={() => { localStorage.removeItem('deals-card-fields'); localStorage.setItem(cardFieldsKey, JSON.stringify(cardFields)); setShowCardCustomizer(false); }}>Save</button></div></div>}
    {selectedDeal && <DealModal deal={selectedDeal} onClose={() => setSelectedDeal(null)} />}
    {showCreate && <ContactDealModal deal={createDealDefaults} onClose={() => setShowCreate(false)} onDone={async () => { if (isGeneric) await refreshGenericDealTypes(); await load(); }} />}

   </div>;
}

const heading = { margin: 0, fontSize: 24, fontWeight: 700, color: 'var(--text-primary)' };
const subtitle = { margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 13 };
const genericReportHeading = { ...heading, fontSize: '1.5rem', fontWeight: 700 };
const toolbar = { display: 'flex', gap: 9, alignItems: 'center', flexWrap: 'wrap', padding: 10, marginBottom: 18, border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--surface-color)' };
const paginationBar = { display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: 12, color: 'var(--text-secondary)', fontSize: 12 };
const primaryButton = { display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 14px', border: 0, borderRadius: 8, background: 'var(--primary-color, var(--accent-color))', color: 'var(--accent-text, #fff)', fontWeight: 700, fontSize: 13, cursor: 'pointer' };
const secondaryButton = { display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 12px', border: '1px solid var(--border-color)', borderRadius: 8, background: 'var(--surface-color)', color: 'var(--text-primary)', fontWeight: 600, fontSize: 12, cursor: 'pointer' };
const CONTROL_HEIGHT = 38;
const moreFiltersButton = { ...secondaryButton, height: CONTROL_HEIGHT, boxSizing: 'border-box', padding: '0 14px', borderRadius: 8, fontSize: 13 };
const toggle = { ...secondaryButton, height: CONTROL_HEIGHT, boxSizing: 'border-box', border: 0, padding: '0 10px', background: 'transparent' };
const activeToggle = { ...toggle, background: 'var(--primary-color, var(--accent-color))', color: 'var(--accent-text, #fff)' };
const settingsItem = { display: 'block', width: '100%', padding: '9px 10px', border: 0, borderRadius: 6, background: 'transparent', color: 'var(--text-primary)', textAlign: 'left', fontSize: 12, cursor: 'pointer' };
const formCard = { width: 'min(420px, calc(100vw - 32px))', padding: 22, borderRadius: 12, background: 'var(--modal-bg, var(--surface-color))', border: '1px solid var(--border-color)', boxShadow: '0 20px 60px rgba(0,0,0,.25)', display: 'grid', gap: 14 };
const formHeader = { display: 'flex', justifyContent: 'space-between', alignItems: 'center' };
const overlay = { position: 'fixed', inset: 0, zIndex: 9998, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: 'var(--overlay-bg, rgba(15,23,42,.45))' };
const iconButton = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 30, height: 30, padding: 0, border: '1px solid var(--border-color)', borderRadius: 7, background: 'var(--surface-color)', color: 'var(--text-secondary)', cursor: 'pointer' };
const toolbarIconButton = { ...iconButton, width: CONTROL_HEIGHT, height: CONTROL_HEIGHT, borderRadius: 8 };
const input = { width: '100%', height: CONTROL_HEIGHT, boxSizing: 'border-box', padding: '0 10px', border: '1px solid var(--border-color)', borderRadius: 8, background: 'var(--surface-color)', color: 'var(--text-primary)', fontSize: 13 };
const control = { display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--text-secondary)', fontSize: 12 };
const pipelineSelect = { width: 170, minWidth: 170, height: CONTROL_HEIGHT, padding: '0 13px', border: '1px solid var(--border-color)', borderRadius: 8, background: 'var(--surface-color)', color: 'var(--text-primary)', fontSize: 13, fontWeight: 600, lineHeight: 1.2, cursor: 'pointer', appearance: 'none', WebkitAppearance: 'none', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, boxShadow: '0 1px 2px rgba(15,23,42,.04)' };
const filterSelect = { width: 155, minWidth: 155, height: CONTROL_HEIGHT, padding: '0 13px', border: '1px solid var(--border-color)', borderRadius: 8, background: 'var(--surface-color)', color: 'var(--text-primary)', fontSize: 13, fontWeight: 600, lineHeight: 1.2, cursor: 'pointer', appearance: 'none', WebkitAppearance: 'none', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, boxShadow: '0 1px 2px rgba(15,23,42,.04)' };
const hiddenFilterSelect = { position: 'absolute', width: 1, height: 1, opacity: 0, pointerEvents: 'none' };
const filterMenu = { position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 100, width: '100%', minWidth: 155, maxHeight: 240, overflowY: 'auto', padding: 5, border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--popover-bg, var(--surface-color))', boxShadow: '0 12px 28px rgba(15,23,42,.16)' };
const filterOption = { display: 'block', width: '100%', padding: '9px 10px', border: 0, borderRadius: 6, background: 'transparent', color: 'var(--text-primary)', textAlign: 'left', fontSize: 13, cursor: 'pointer' };
const hiddenPipelineSelect = { position: 'absolute', width: 1, height: 1, opacity: 0, pointerEvents: 'none' };
const pipelineMenu = { position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 100, width: '100%', minWidth: 170, maxHeight: 240, overflowY: 'auto', padding: 5, border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--popover-bg, var(--surface-color))', boxShadow: '0 12px 28px rgba(15,23,42,.16)' };
const pipelineOption = { display: 'block', width: '100%', padding: '9px 10px', border: 0, borderRadius: 6, background: 'transparent', color: 'var(--text-primary)', textAlign: 'left', fontSize: 13, cursor: 'pointer' };
const alert = { padding: 12, marginBottom: 16, borderRadius: 8, background: 'rgba(239,68,68,.1)', color: 'var(--danger-color, #b91c1c)', fontSize: 13 };
const linkButton = { marginLeft: 10, padding: 0, border: 0, background: 'transparent', color: 'inherit', textDecoration: 'underline', cursor: 'pointer' };
const empty = { padding: 52, textAlign: 'center', color: 'var(--text-secondary)', border: '1px dashed var(--border-color)', borderRadius: 10 };
const columnTitle = { margin: 0, fontSize: 14, color: 'var(--text-primary)' };
const countBadge = { minWidth: 20, padding: '2px 6px', borderRadius: 999, background: 'var(--surface-color)', color: 'var(--text-secondary)', fontSize: 11, textAlign: 'center' };
const columnMeta = { marginTop: 8, fontSize: 11, color: 'var(--text-secondary)' };
const addDealButton = { width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5, padding: '8px 0', border: '1px dashed var(--border-color)', borderRadius: 7, background: 'transparent', color: 'var(--accent-color)', cursor: 'pointer', fontSize: 12, fontWeight: 600 };
const dropHint = { padding: '30px 8px', border: '1px dashed var(--border-color)', borderRadius: 8, textAlign: 'center', color: 'var(--text-secondary)', fontSize: 12 };
const th = { padding: '12px 14px', textAlign: 'left', fontSize: 11, color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-color)', background: 'var(--subtle-bg)' };
const td = { padding: '13px 14px', borderBottom: '1px solid var(--border-color)', color: 'var(--text-primary)', fontSize: 13 };

