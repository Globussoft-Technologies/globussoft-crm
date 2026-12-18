import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';

import { Link, useNavigate } from 'react-router-dom';

import { PanelTop, Plus, Copy, Trash2, Globe, FileEdit, Sparkles, ExternalLink, LayoutGrid, Megaphone, Calendar, X } from 'lucide-react';

import { fetchApi } from '../utils/api';

import { formatPercent } from '../utils/percent';

import { DateRangeFilter, resolveDateRange, EMPTY_DATE_FILTER } from '../components/wellness/DateRangeFilter';

import { useNotify } from '../utils/notify';

import { AuthContext } from '../App';
import { DEFAULT_WELLNESS_LANDING_LAYOUT, DEFAULT_WELLNESS_LANDING_THEME, WELLNESS_LANDING_LAYOUTS, WELLNESS_LANDING_THEMES } from '../utils/wellnessLandingThemes';
import { getWellnessColorOverrides, resolveWellnessLandingTheme } from '../utils/wellnessLandingThemes';
import { DEFAULT_GENERIC_LANDING_LAYOUT, DEFAULT_GENERIC_LANDING_THEME, GENERIC_LANDING_LAYOUTS, GENERIC_LANDING_THEMES } from '../utils/genericLandingThemes';
import WellnessPaletteEditor from '../components/landing-pages/WellnessPaletteEditor';
import SettingsHelp from '../components/settings/SettingsHelp';



const STATUS_COLORS = {

  DRAFT: { bg: 'rgba(59,130,246,0.1)', color: '#3b82f6' },

  PUBLISHED: { bg: 'rgba(16,185,129,0.1)', color: '#10b981' },

  ARCHIVED: { bg: 'rgba(107,114,128,0.1)', color: '#6b7280' },

};

function friendlyAiError(rawError) {

  if (!rawError) return null;

  const m = String(rawError).toLowerCase();

  if (/(?:gemini).*limit has been exhausted|quota exceeded|exceeded.*quota|rate limit|too many requests|resource[_ -]?exhausted/.test(m)) {

    return "Gemini limit has been exhausted. Please try again later.";

  }

  return null;

}

// Proper in-modal message when the Generate call is blocked on AI access
// (no BYOK key + no funded subscription, or credits exhausted). Shown via
// setGenError so it renders inside the Generate dialog — not a toast that
// vanishes, and not a silent stub draft.
function aiBlockedMessage(code) {

  if (code === 'AI_CREDITS_EXHAUSTED') {

    return 'AI credits for this workspace are exhausted. Top up the AI subscription or add your own provider key in Settings → AI, then try again.';

  }

  return 'AI is not configured for this workspace. Ask your administrator to add an AI provider key (or fund the CRM AI subscription) in Settings → AI, then try again.';

}



const SECTOR_OPTIONS = [

  { key: 'general', label: 'General', description: 'Generic service or brand landing page' },

  { key: 'travel', label: 'Travel', description: 'Trips, tours, destinations, packages' },

  { key: 'health', label: 'Health', description: 'Campaigns, camps, clinics, enquiries' },

  { key: 'hospital', label: 'Hospital', description: 'Appointments, camp pages, patient leads' },

  { key: 'real_estate', label: 'Real Estate', description: 'Projects, site visits, brochure requests' },

  { key: 'education', label: 'Education', description: 'Admissions, open houses, parent leads' },

  { key: 'law_firm', label: 'Law Firm', description: 'Consultations and case enquiries' },

  { key: 'nonprofit', label: 'Nonprofit', description: 'Donation drives and community campaigns' },

  { key: 'hospitality', label: 'Hospitality', description: 'Bookings, events, venue enquiries' },

  { key: 'retail', label: 'Retail', description: 'Offers, catalogue requests, store visits' },

  { key: 'technology', label: 'Technology', description: 'Demo requests and product trials' },

  { key: 'fitness', label: 'Fitness', description: 'Trials, memberships, assessments' },

  { key: 'finance', label: 'Finance', description: 'Consultations and product enquiries' },

];



function buildTemplateType(sectorKey) {

  return `generic-site-${sectorKey}-v2`;

}

const EVENT_DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

function normalizeDateInputValue(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;

  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return '';

  return [
    parsed.getFullYear(),
    String(parsed.getMonth() + 1).padStart(2, '0'),
    String(parsed.getDate()).padStart(2, '0'),
  ].join('-');
}

function normalizeTimeInputValue(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (/^\d{2}:\d{2}$/.test(text)) return text;

  const rangeMatch = text.match(/^(.+?)(?:\s*-\s*.+)?$/);
  const candidate = String(rangeMatch?.[1] || text).trim();
  const ampmMatch = candidate.match(/^(\d{1,2})(?::(\d{2}))?\s*([AaPp][Mm])$/);
  if (ampmMatch) {
    let hour = Number(ampmMatch[1]);
    const minute = Number(ampmMatch[2] || '0');
    const suffix = ampmMatch[3].toUpperCase();
    if (suffix === 'PM' && hour !== 12) hour += 12;
    if (suffix === 'AM' && hour === 12) hour = 0;
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  }

  return '';
}

function formatDateForPrompt(value) {
  const normalized = normalizeDateInputValue(value);
  if (!normalized) return String(value || '').trim();

  const [year, month, day] = normalized.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return EVENT_DATE_FORMATTER.format(date);
}

function formatTimeForPrompt(value) {
  const normalized = normalizeTimeInputValue(value);
  if (!normalized) return String(value || '').trim();

  const [hourText, minuteText] = normalized.split(':');
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const displayHour = hour % 12 || 12;
  return `${displayHour}:${String(minute).padStart(2, '0')} ${suffix}`;
}

function formatLocalDateValue(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function formatLocalTimeValue(date) {
  return [
    String(date.getHours()).padStart(2, '0'),
    String(date.getMinutes()).padStart(2, '0'),
  ].join(':');
}

function parseLocalDateTime(dateValue, timeValue) {
  const normalizedDate = normalizeDateInputValue(dateValue);
  const normalizedTime = normalizeTimeInputValue(timeValue);
  if (!normalizedDate || !normalizedTime) return null;

  const [year, month, day] = normalizedDate.split('-').map(Number);
  const [hour, minute] = normalizedTime.split(':').map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

function isPastEventSlot(dateValue, timeValue, now = new Date()) {
  const selected = parseLocalDateTime(dateValue, timeValue);
  if (!selected) return false;
  return selected.getTime() < now.getTime();
}

function getEventSlotError(dateValue, timeValue, now = new Date()) {
  const normalizedDate = normalizeDateInputValue(dateValue);
  const normalizedTime = normalizeTimeInputValue(timeValue);

  if (normalizedDate && normalizedDate < formatLocalDateValue(now)) {
    return 'Event date cannot be in the past.';
  }

  if (normalizedDate && normalizedTime && isPastEventSlot(normalizedDate, normalizedTime, now)) {
    return normalizedDate === formatLocalDateValue(now)
      ? 'Event time cannot be earlier than the current time.'
      : 'Event date and time cannot be in the past.';
  }

  return null;
}

function useDocumentTheme() {
  const [theme, setTheme] = useState(() => (
    typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark'
      ? 'dark'
      : 'light'
  ));

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;

    const root = document.documentElement;
    const updateTheme = () => {
      setTheme(root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
    };

    updateTheme();

    const observer = new MutationObserver(updateTheme);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });

    return () => observer.disconnect();
  }, []);

  return theme;
}



export default function LandingSites() {

  const notify = useNotify();

  const reportGenerationError = (message) => {
    const text = message || 'Generation failed.';
    setGenError(text);
    notify.error(text);
  };

  const navigate = useNavigate();

  const auth = useContext(AuthContext) || {};

  const tenantVertical = auth?.user?.tenant?.vertical || auth?.tenant?.vertical || 'generic';
  const tenantId = auth?.user?.tenant?.id || auth?.tenant?.id || '';

  const isWellnessTenant = tenantVertical === 'wellness';
  const isGenericTenant = tenantVertical === 'generic';
  const isCampaignTenant = tenantVertical === 'generic' || isWellnessTenant;
  const paletteOptions = isWellnessTenant ? WELLNESS_LANDING_THEMES : GENERIC_LANDING_THEMES;
  const layoutOptions = isWellnessTenant ? WELLNESS_LANDING_LAYOUTS : GENERIC_LANDING_LAYOUTS;
  const themeName = useDocumentTheme();
  const isDarkTheme = themeName === 'dark';
  const [clockNow, setClockNow] = useState(() => Date.now());
  const now = new Date(clockNow);
  const todayDateValue = formatLocalDateValue(now);
  const todayTimeValue = formatLocalTimeValue(now);

  const [pages, setPages] = useState([]);

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [pageIndex, setPageIndex] = useState(1);

  const [dateFilter, setDateFilter] = useState(EMPTY_DATE_FILTER);

  const [showGenerateModal, setShowGenerateModal] = useState(false);

  const [generating, setGenerating] = useState(false);

  const [genError, setGenError] = useState(null);

  const [copiedId, setCopiedId] = useState(null);
  const [pinnedPage, setPinnedPage] = useState(null);
  const [hasBlankSite, setHasBlankSite] = useState(false);
  const scrollContainerRef = useRef(null);
  const sentinelRef = useRef(null);
  const requestSeqRef = useRef(0);
  const PAGE_SIZE = 12;
  const defaultFormState = (wellness = false) => ({

    sectorKey: wellness ? 'wellness' : 'general',

    campaignName: '',

    campaignGoal: '',

    businessName: '',

    audience: '',

    location: '',

    eventDate: '',

    eventTime: '',

    eventLocation: '',

    tone: '',

    ctaText: 'Get Started',

    imageMode: 'auto',

    wellnessTheme: wellness ? DEFAULT_WELLNESS_LANDING_THEME : DEFAULT_GENERIC_LANDING_THEME,

    wellnessCustomColors: null,

    wellnessCustomBaseThemeId: wellness ? DEFAULT_WELLNESS_LANDING_THEME : DEFAULT_GENERIC_LANDING_THEME,

    wellnessLayout: wellness ? DEFAULT_WELLNESS_LANDING_LAYOUT : DEFAULT_GENERIC_LANDING_LAYOUT,

  });

  const [form, setForm] = useState(defaultFormState(isWellnessTenant));
  const liveEventSlotError = getEventSlotError(form.eventDate, form.eventTime, now);
  const genericHeaderControlStyle = isGenericTenant
    ? { boxSizing: 'border-box', height: '28px', padding: '0 0.7rem', lineHeight: 'normal', boxShadow: 'none' }
    : undefined;
  const genericHeaderTitleStyle = isGenericTenant
    ? { fontSize: '1.625rem', lineHeight: '28px', margin: 0 }
    : undefined;
  const genericDateFilterStyle = isGenericTenant
    ? { boxSizing: 'border-box', height: '28px', minHeight: '28px', padding: '0 0.6rem', lineHeight: 'normal' }
    : undefined;
  const libraryShellStyle = useMemo(() => ({
    padding: '1.4rem',
    border: isDarkTheme ? '1px solid rgba(255,255,255,0.08)' : '1px solid rgba(200,154,78,0.16)',
    background: isDarkTheme
      ? 'linear-gradient(180deg, rgba(16, 19, 25, 0.96), rgba(10, 12, 16, 0.92))'
      : 'linear-gradient(180deg, rgba(255,255,255,0.66), rgba(255,255,255,0.38))',
    boxShadow: isDarkTheme ? '0 22px 60px rgba(0, 0, 0, 0.46)' : '0 18px 48px rgba(25, 28, 33, 0.08)',
    borderRadius: '20px',
    flex: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
  }), [isDarkTheme]);
  const libraryBadgeStyle = useMemo(() => ({
    width: '38px',
    height: '38px',
    borderRadius: '12px',
    display: 'grid',
    placeItems: 'center',
    background: isDarkTheme ? 'rgba(200,154,78,0.14)' : 'rgba(200,154,78,0.12)',
    color: '#b8893b',
    border: isDarkTheme ? '1px solid rgba(200,154,78,0.14)' : 'none',
  }), [isDarkTheme]);
  const emptyStateStyle = useMemo(() => ({
    padding: '4rem',
    textAlign: 'center',
    background: isDarkTheme ? 'rgba(15, 18, 24, 0.88)' : 'rgba(255,255,255,0.55)',
    border: isDarkTheme ? '1px solid rgba(255,255,255,0.08)' : '1px solid rgba(200,154,78,0.12)',
  }), [isDarkTheme]);



  React.useEffect(() => {

    setForm((current) => ({ ...defaultFormState(isWellnessTenant), ...current }));

  }, [isWellnessTenant]);

  React.useEffect(() => {
    if (!showGenerateModal) return undefined;

    const syncClock = () => setClockNow(Date.now());
    syncClock();

    const timerId = window.setInterval(syncClock, 1000);
    return () => window.clearInterval(timerId);
  }, [showGenerateModal]);

  const [rangeStart, rangeEnd] = resolveDateRange(dateFilter);

  const loadPages = async ({ reset = false, nextPage = 1 } = {}) => {
    const requestId = ++requestSeqRef.current;

    if (reset) {
      setLoading(true);
      setLoadingMore(false);
    } else {
      setLoadingMore(true);
    }

    try {
      const params = new URLSearchParams({
        page: String(nextPage),
        limit: String(PAGE_SIZE),
      });
      if (rangeStart) params.set('createdAfter', rangeStart.toISOString());
      if (rangeEnd) params.set('createdBefore', rangeEnd.toISOString());

      const data = await fetchApi(`/api/landing-sites?${params.toString()}`);
      if (requestId !== requestSeqRef.current) return;

      const list = Array.isArray(data) ? data : Array.isArray(data?.pages) ? data.pages : [];
      const pinned = !Array.isArray(data) && data?.pinnedPage ? data.pinnedPage : null;
      const dedupe = (items) => Array.from(new Map(items.map((item) => [item.id, item])).values());

      setPages((current) => (reset ? list : dedupe([...current, ...list])));
      setPinnedPage(pinned);
      setHasBlankSite(Boolean(data?.hasBlankSite));
      setHasMore(typeof data?.hasMore === 'boolean' ? data.hasMore : list.length === PAGE_SIZE);
      setPageIndex(nextPage);
    } catch {
      if (requestId !== requestSeqRef.current) return;
      if (reset) {
        setPages([]);
        setPinnedPage(null);
      }
      setHasMore(false);
    } finally {
      if (requestId === requestSeqRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    setPages([]);
    setPinnedPage(null);
    setHasMore(true);
    setPageIndex(1);
    loadPages({ reset: true, nextPage: 1 });
    // `loadPages` intentionally depends on the current date filter and tenant
    // vertical so the infinite list resets when the wellness date range or
    // workspace scope changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateFilter, isWellnessTenant]);

  const visiblePages = useMemo(() => {

    const mergedPages = pinnedPage
      ? [pinnedPage, ...pages.filter((p) => p.id !== pinnedPage.id)]
      : pages;

    const filteredPages = (rangeStart && rangeEnd)
      ? mergedPages.filter((p) => {
        const ts = new Date(p.createdAt).getTime();
        return ts >= rangeStart.getTime() && ts <= rangeEnd.getTime();
      })
      : mergedPages;

    return [...filteredPages].sort((a, b) => {

      const rank = (p) => (p.status === 'PUBLISHED' ? 0 : p.status === 'DRAFT' ? 1 : 2);

      const sortStamp = (p) => new Date(p.publishedAt || p.updatedAt || p.createdAt || 0).getTime();

      return rank(a) - rank(b) || sortStamp(b) - sortStamp(a);

    });

  }, [pages, pinnedPage, rangeStart, rangeEnd]);

  const totalLibraryPages = pages.length + (
    pinnedPage && !pages.some((page) => page.id === pinnedPage.id) ? 1 : 0
  );

  useEffect(() => {
    if (!hasMore || loading || loadingMore) return;
    const node = sentinelRef.current;
    const root = scrollContainerRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      setPageIndex((currentPage) => {
        const nextPage = currentPage + 1;
        loadPages({ reset: false, nextPage });
        return nextPage;
      });
    }, {
      root,
      rootMargin: '300px 0px',
    });

    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loading, loadingMore, dateFilter, isWellnessTenant]);

  const handleCreateBlank = async () => {

    try {

      const sectorKey = isWellnessTenant ? 'wellness' : 'general';

      const page = await fetchApi('/api/landing-pages', {

        method: 'POST',

        headers: { 'Content-Type': 'application/json' },

        body: JSON.stringify({

          title: isWellnessTenant ? 'Untitled Wellness Event Landing Site' : 'Untitled Landing Site',

          templateType: isWellnessTenant ? 'wellness-site-wellness-v1' : buildTemplateType(sectorKey),

          content: JSON.stringify([]),

          description: isWellnessTenant ? 'Wellness event landing site' : 'General landing site',

        }),

        silent: true,

      });

      navigate(`/landing-sites/builder/${page.id}`);

    } catch (err) {

      notify.error(err?.message || 'Failed to create landing site');

    }

  };



  const handleGenerate = async () => {

    const sectorKey = form.sectorKey || 'general';
    const slotError = getEventSlotError(form.eventDate, form.eventTime, now);

    if (!form.campaignName.trim()) {

      reportGenerationError('Campaign name is required.');

      return;

    }

    if (isGenericTenant && !form.businessName.trim()) {

      reportGenerationError('Business or organization is required.');

      return;

    }

    if (!form.campaignGoal.trim()) {

      reportGenerationError(isGenericTenant ? 'Campaign objective is required.' : 'Campaign goal is required.');

      return;

    }

    if (!form.audience.trim()) {

      reportGenerationError(isGenericTenant ? 'Target audience is required.' : 'Audience is required.');

      return;

    }

    if (slotError) {
      reportGenerationError(slotError);
      return;
    }



    setGenError(null);

    setGenerating(true);

    try {

      const res = await fetchApi('/api/landing-sites/generate', {

        method: 'POST',

        headers: { 'Content-Type': 'application/json' },

        // Silent: AI-blocked failures (AI_NOT_CONFIGURED / credits) are
        // shown as the in-modal genError message — the global 5xx popup
        // toast would double-report the same failure.
        silent: true,

        body: JSON.stringify({

          sectorKey,

          campaignName: form.campaignName.trim(),

          campaignGoal: form.campaignGoal.trim(),

          businessName: form.businessName.trim(),

          audience: form.audience.trim(),

          location: form.location.trim(),

          eventDate: formatDateForPrompt(form.eventDate),

          eventTime: formatTimeForPrompt(form.eventTime),

          eventLocation: form.eventLocation.trim() || form.location.trim(),

          tone: form.tone.trim(),

          ctaText: form.ctaText.trim(),

          imageMode: form.imageMode,

          wellnessTheme: isCampaignTenant ? form.wellnessTheme : undefined,

          wellnessCustomColors: isCampaignTenant && form.wellnessTheme === 'custom' ? form.wellnessCustomColors : undefined,

          wellnessCustomBaseThemeId: isCampaignTenant && form.wellnessTheme === 'custom' ? form.wellnessCustomBaseThemeId : undefined,

          wellnessLayout: isCampaignTenant ? form.wellnessLayout : undefined,

          autoCreate: true,

        }),

      });

      if (!res?.page?.id) throw new Error('Generation succeeded but no page was returned.');

      // AI access blocked but a page still came back (e.g. autoCreate
      // callers on older backends): stop here with a proper message
      // instead of navigating into a silent stub draft.
      if (res.generation?.aiBlockedCode === 'AI_NOT_CONFIGURED' || res.generation?.aiBlockedCode === 'AI_CREDITS_EXHAUSTED') {

        setGenError(aiBlockedMessage(res.generation.aiBlockedCode));

        return;

      }

      if (res.generation?.realModeError) {

        const friendly = friendlyAiError(res.generation.realModeError);

        if (friendly) notify.error(friendly);

      }

      if (res.generation?.verdict === 'fallback') {

        notify.info('The generator fell back to a safe draft. Review before publishing.');

      } else {

        notify.success('Landing site generated successfully. Opening the builder.');

      }

      setShowGenerateModal(false);

      setForm(defaultFormState(isWellnessTenant));

      navigate(`/landing-sites/builder/${res.page.id}?ai=1`);

    } catch (err) {

      if (err?.status === 429 && err?.code === 'LLM_BUDGET_EXCEEDED') {

        reportGenerationError('This tenant has reached its monthly LLM spend cap.');

      } else if (err?.status === 429 && err?.code === 'GEMINI_LIMIT_EXHAUSTED') {

        reportGenerationError('Gemini limit has been exhausted. Please try again later.');

      } else if (err?.code === 'AI_NOT_CONFIGURED' || err?.code === 'AI_CREDITS_EXHAUSTED') {

        reportGenerationError(aiBlockedMessage(err.code));

      } else {

        reportGenerationError(err?.message || 'Generation failed.');

      }

    } finally {

      setGenerating(false);

    }

  };



  const handlePublish = async (page) => {
    try {
      await fetchApi(`/api/landing-pages/${page.id}/${page.status === 'PUBLISHED' ? 'unpublish' : 'publish'}`, { method: 'POST' });
      notify.success(page.status === 'PUBLISHED' ? 'Unpublished.' : 'Published. Public URL is live.');
      loadPages();
    } catch (err) {
      notify.error(err?.message || 'Publish failed.');
    }
  };

  const handleDuplicate = async (id) => {

    try {

      await fetchApi(`/api/landing-pages/${id}/duplicate`, { method: 'POST' });

      loadPages();

    } catch (err) {

      notify.error(err?.message || 'Duplicate failed.');

    }

  };



  const handleDelete = async (page) => {

    const ok = await notify.confirm(`Delete "${page.title}"? This cannot be undone.`);

    if (!ok) return;

    try {

      await fetchApi(`/api/landing-pages/${page.id}`, { method: 'DELETE' });

      // Remove the deleted card immediately, including the separately
      // pinned published site. The follow-up reset fetch also keeps the
      // current list and pagination metadata in sync with the server.
      setPages((current) => current.filter((item) => item.id !== page.id));
      setPinnedPage((current) => (current?.id === page.id ? null : current));
      setCopiedId((current) => (current === page.id ? null : current));
      await loadPages({ reset: true, nextPage: 1 });

    } catch (err) {

      notify.error(err?.message || 'Delete failed.');

    }

  };



  const handleCopyUrl = (page) => {

    const publicBase = isWellnessTenant ? `/wellness/landing-sites/${tenantId}` : `/landing-sites/${tenantId}`;
    const url = `${window.location.origin}${publicBase}/${page.slug}`;

    navigator.clipboard.writeText(url).then(() => {

      setCopiedId(page.id);

      setTimeout(() => setCopiedId(null), 1800);

    });

  };



  return (

    <div
      className={`landing-sites-page${tenantVertical === 'generic' ? ' landing-sites-page--generic' : ''}`}
      style={{ padding: '2rem', height: '100%', minHeight: 0, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', overflow: 'hidden', animation: 'fadeIn 0.3s ease' }}
    >

      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: isGenericTenant ? '0.75rem' : '1.75rem', gap: '1rem', flexWrap: 'wrap' }}>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>

          <PanelTop size={24} style={{ color: 'var(--accent-color)' }} />

          <div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <h2 style={{ fontSize: '1.5rem', fontWeight: 800, ...genericHeaderTitleStyle }}>Landing Sites</h2>
              {tenantVertical === 'generic' ? (
                <SettingsHelp label="Landing Sites">
                  Build no-code landing sites for any sector. Browse, publish, and manage your generic landing sites.
                </SettingsHelp>
              ) : null}
            </div>

            {tenantVertical !== 'generic' ? (
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>Build no-code landing sites for any sector</p>
            ) : null}

          </div>

        </div>

        <div className="landing-sites-page__header-actions" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', marginLeft: 'auto' }}>

          <button onClick={() => { setShowGenerateModal(true); setGenError(null); }} className="btn-primary landing-sites-page__header-control" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', width: 'max-content', ...genericHeaderControlStyle }}>

            <Sparkles size={16} /> Generate Landing Site

          </button>

          {(!isGenericTenant || (!loading && !hasBlankSite)) && <button className="landing-sites-page__header-control" onClick={handleCreateBlank} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', width: 'max-content', padding: '0.55rem 1rem', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--surface-color)', color: 'var(--text-primary)', cursor: 'pointer', fontWeight: 600, ...genericHeaderControlStyle }}>

            <Plus size={16} /> Create Blank

          </button>}

          {isGenericTenant && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
              <DateRangeFilter className="landing-sites-page__date-filter" value={dateFilter} onChange={setDateFilter} label={null} controlStyle={genericDateFilterStyle} />
              {visiblePages.length !== totalLibraryPages && (
                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  {visiblePages.length} of {totalLibraryPages}
                </span>
              )}
            </div>
          )}

        </div>

      </header>



      <section
        className="card"
        style={libraryShellStyle}
      >
        {!isGenericTenant && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
              <div style={libraryBadgeStyle}>
                <LayoutGrid size={20} />
              </div>
              <div>
                <h3 style={{ fontSize: '1rem', fontWeight: 800, marginBottom: '0.1rem' }}>Landing Site Library</h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.82rem' }}>Browse, publish, and manage your {isWellnessTenant ? 'wellness' : 'generic'} landing sites.</p>
              </div>
            </div>

            {isCampaignTenant && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '0.35rem' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                    <Calendar size={14} /> Filter by created date
                  </span>
                  <DateRangeFilter value={dateFilter} onChange={setDateFilter} label={null} />
                </div>
                {visiblePages.length !== totalLibraryPages && (
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                    {visiblePages.length} of {totalLibraryPages}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        <div
          ref={scrollContainerRef}
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            paddingRight: '0.2rem',
          }}
        >
          {loading ? (

            <p style={{ textAlign: 'center', padding: '3rem 1rem', color: 'var(--text-secondary)' }}>Loading...</p>

          ) : visiblePages.length === 0 ? (

            <div className="card" style={emptyStateStyle}>

              <LayoutGrid size={48} style={{ color: 'var(--text-secondary)', opacity: 0.3, marginBottom: '1rem' }} />

              <h3 style={{ marginBottom: '0.5rem' }}>No pages in the selected range.</h3>

              <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem', marginBottom: '1.5rem' }}>Create a blank site or generate one from a sector brief.</p>

              <button className="btn-primary" onClick={() => setShowGenerateModal(true)}><Plus size={16} style={{ marginRight: '0.375rem', verticalAlign: 'middle' }} /> Generate Landing Site</button>

            </div>

          ) : (
            <>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '1.5rem' }}>

          {visiblePages.map((page) => {

            const sc = STATUS_COLORS[page.status] || STATUS_COLORS.DRAFT;

            const convRate = page.visits > 0 ? (page.submissions / page.visits) * 100 : 0;
            const isPinned = page.status === 'PUBLISHED';
            const publicPath = isWellnessTenant
              ? `/wellness/landing-sites/${tenantId}/${page.slug}`
              : `/landing-sites/${tenantId}/${page.slug}`;

            return (

              <div key={page.id} className="card" style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '0.8rem', ...(isPinned ? { border: '1.5px solid rgba(200,154,78,0.45)', boxShadow: '0 0 0 3px rgba(200,154,78,0.08)' } : {}) }}>

                {isPinned && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.7rem', fontWeight: 700, color: '#b8893b', marginBottom: '0.6rem', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M16 3a1 1 0 0 1 .7 1.7l-1.4 1.4 1 5-4.3 2.5V20l-1 1-1-1v-6.4L5.7 11.1l1-5L5.3 4.7A1 1 0 0 1 7 3.3L8.4 4.7A3 3 0 0 1 12 4a3 3 0 0 1 3.6.7L17 3.3A1 1 0 0 1 16 3z"/></svg>
                    Pinned - Active Site
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>

                  <div style={{ minWidth: 0 }}>

                    <div style={{ display: 'inline-flex', gap: '0.35rem', alignItems: 'center', marginBottom: '0.5rem', flexWrap: 'wrap' }}>

                      <span style={{ padding: '0.18rem 0.55rem', borderRadius: 999, fontSize: '0.7rem', fontWeight: 700, background: 'color-mix(in srgb, var(--primary-color, var(--accent-color)) 12%, transparent)', color: 'var(--primary-color, var(--accent-color))' }}>{page.sectorLabel || 'General'}</span>

                      {isPinned && (
                        <span style={{ padding: '0.18rem 0.55rem', borderRadius: 999, fontSize: '0.7rem', fontWeight: 700, background: 'rgba(184,137,59,0.15)', color: '#b8893b' }}>Pinned</span>
                      )}

                      <span style={{ padding: '0.18rem 0.55rem', borderRadius: 999, fontSize: '0.7rem', fontWeight: 700, background: sc.bg, color: sc.color }}>{page.status}</span>

                    </div>

                    <h3 style={{ fontWeight: 700, fontSize: '1.05rem', marginBottom: '0.25rem' }}>{page.title}</h3>

                    <p style={{ color: 'var(--text-secondary)', fontSize: '0.86rem' }}>{page.description || 'No description yet.'}</p>

                  </div>

                </div>



                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.75rem' }}>

                  <div style={{ textAlign: 'center', padding: '0.5rem', background: 'var(--subtle-bg)', borderRadius: '6px' }}>

                    <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>{page.visits || 0}</div>

                    <div style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Visits</div>

                  </div>

                  <div style={{ textAlign: 'center', padding: '0.5rem', background: 'var(--subtle-bg)', borderRadius: '6px' }}>

                    <div style={{ fontSize: '1.15rem', fontWeight: 700 }}>{page.submissions || 0}</div>

                    <div style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Leads</div>

                  </div>

                  <div style={{ textAlign: 'center', padding: '0.5rem', background: 'var(--subtle-bg)', borderRadius: '6px' }}>

                    <div style={{ fontSize: '1.15rem', fontWeight: 700, color: '#10b981' }}>{formatPercent(convRate)}</div>

                    <div style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Conv.</div>

                  </div>

                </div>



                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>

                  <Link to={`/landing-sites/builder/${page.id}`} className="btn-primary" style={{ padding: '0.4rem 0.75rem', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.25rem', textDecoration: 'none' }}>

                    <FileEdit size={13} /> Edit

                  </Link>

                  <button
                    onClick={() => handlePublish(page)}
                    title={page.status === 'PUBLISHED' ? 'Take this landing site offline' : 'Publish this landing site'}
                    style={{ padding: '0.4rem 0.75rem', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '0.25rem', border: '1px solid var(--border-color)', borderRadius: '6px', background: 'none', color: page.status === 'PUBLISHED' ? '#f59e0b' : '#10b981', cursor: 'pointer' }}>
                    <Globe size={13} /> {page.status === 'PUBLISHED' ? 'Unpublish' : 'Publish'}
                  </button>

                  <button onClick={() => handleDuplicate(page.id)} title="Duplicate" style={{ padding: '0.4rem 0.75rem', fontSize: '0.8rem', border: '1px solid var(--border-color)', borderRadius: '6px', background: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}>

                    <Copy size={13} />

                  </button>

                  <button onClick={() => handleDelete(page)} title="Delete" style={{ padding: '0.4rem 0.75rem', fontSize: '0.8rem', border: '1px solid var(--border-color)', borderRadius: '6px', background: 'none', color: '#ef4444', cursor: 'pointer' }}>

                    <Trash2 size={13} />

                  </button>

                </div>



                {page.status === 'PUBLISHED' && (

                  <div style={{ marginTop: '0.25rem', paddingTop: '0.9rem', borderTop: '1px solid var(--border-color)' }}>

                    <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '0.45rem' }}>Public Link</div>

                    <div style={{ display: 'flex', gap: '0.4rem', marginBottom: '0.6rem' }}>

                      <input readOnly value={`${window.location.origin}${publicPath}`} onClick={(e) => e.target.select()} style={{ flex: 1, fontSize: '0.72rem', padding: '5px 8px', borderRadius: '5px', border: '1px solid var(--border-color)', background: 'var(--subtle-bg)', color: 'var(--text-primary)', minWidth: 0, cursor: 'text' }} />

                      <button onClick={() => handleCopyUrl(page)} title="Copy public URL" style={{ padding: '5px 10px', borderRadius: '5px', border: '1px solid var(--border-color)', background: copiedId === page.id ? '#10b981' : 'none', color: copiedId === page.id ? '#fff' : 'var(--text-secondary)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '3px', fontSize: '0.72rem', fontWeight: 600, flexShrink: 0, transition: 'background 0.2s, color 0.2s' }}>

                        <Copy size={11} /> {copiedId === page.id ? 'Copied!' : 'Copy'}

                      </button>

                      <a href={`${window.location.origin}${publicPath}`} target="_blank" rel="noreferrer" title="Open public page in new tab" style={{ padding: '5px 8px', borderRadius: '5px', border: '1px solid var(--border-color)', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', textDecoration: 'none', flexShrink: 0 }}>

                        <ExternalLink size={12} />

                      </a>

                    </div>

                  </div>

                )}

              </div>

            );

          })}

            </div>
              <div ref={sentinelRef} aria-hidden="true" style={{ height: '1px' }} />
              {loadingMore && (
                <p style={{ marginTop: '1rem', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                  Loading more landing sites...
                </p>
              )}

            </>
          )}
        </div>
      </section>




      {showGenerateModal && (

        <div role="dialog" aria-modal="true" aria-labelledby="landing-site-generate-title" style={{ position: 'fixed', inset: 0, background: 'var(--overlay-bg, rgba(0,0,0,0.5))', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100 }} onClick={(e) => { if (e.target === e.currentTarget && !generating) setShowGenerateModal(false); }}>

          <div
            className={`card landing-site-generate-modal${isGenericTenant ? ' landing-site-generate-modal--generic' : ''}`}
            style={{
              padding: '1.75rem',
              width: 'min(640px, 94vw)',
              maxHeight: '90vh',
              overflowY: 'auto',
              background: 'var(--modal-bg, #fff)',
              color: 'var(--text-primary)',
              opacity: 1,
              backdropFilter: 'none',
              WebkitBackdropFilter: 'none',
            }}
          >

            <div className="landing-site-generate-modal__header">
            <div className="landing-site-generate-modal__title-row">
            <h3 id="landing-site-generate-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 800, margin: 0, fontSize: '1.2rem' }}>

              <Megaphone size={20} style={{ color: '#4f46e5' }} /> Generate Landing Site

            </h3>
            <button
              type="button"
              className="landing-site-generate-modal__close"
              aria-label="Close"
              onClick={() => setShowGenerateModal(false)}
              disabled={generating}
            >
              <X size={18} aria-hidden="true" />
            </button>
            </div>

            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '1.1rem' }}>

              Pick a sector, describe the campaign, and we?ll draft a public landing site you can edit in the builder.

            </p>
            </div>

            <div className="landing-site-generate-modal__body">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.9rem' }}>

                            <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>

                <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>Sector</span>

                {isWellnessTenant ? (

                  <input className="input-field" value="wellness" readOnly aria-readonly="true" />

                ) : (

                  <select value={form.sectorKey} onChange={(e) => setForm((s) => ({ ...s, sectorKey: e.target.value }))} className="input-field">

                    {SECTOR_OPTIONS.filter((sector) => !['travel', 'wellness', 'health', 'hospital', 'fitness'].includes(sector.key)).map((sector) => <option key={sector.key} value={sector.key}>{sector.label}</option>)}

                  </select>

                )}

              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>

                <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>Campaign name <span style={{ color: '#ef4444' }}>*</span></span>

                <input className="input-field" value={form.campaignName} onChange={(e) => setForm((s) => ({ ...s, campaignName: e.target.value }))} placeholder={isWellnessTenant ? 'Hair Treatment Consultation' : 'Q4 Product Launch'} />

              </label>

              {isCampaignTenant && (
                <div style={{ gridColumn: '1 / -1', border: '1px solid rgba(31,138,112,0.2)', borderRadius: 14, padding: '0.8rem', background: 'rgba(31,138,112,0.04)' }}>
                  <div style={{ fontSize: '0.8rem', fontWeight: 700, marginBottom: '0.25rem' }}>{isWellnessTenant ? 'Wellness campaign palette' : 'Generic campaign palette'}</div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginBottom: '0.65rem' }}>Choose the visual direction for this campaign. You can change it later in the builder.</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '0.55rem' }}>
                    {paletteOptions.map((theme) => {
                      const selected = form.wellnessTheme === theme.id;
                      return (
                        <button
                          key={theme.id}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setForm((current) => ({ ...current, wellnessTheme: theme.id, wellnessCustomColors: null, wellnessCustomBaseThemeId: theme.id }))}
                          style={{ border: `1px solid ${selected ? theme.colors[0] : 'var(--border-color)'}`, borderRadius: 10, padding: '0.55rem', background: selected ? `${theme.colors[2]}88` : 'var(--surface-color)', cursor: 'pointer', textAlign: 'left', color: 'var(--text-primary)' }}
                        >
                          <span style={{ display: 'block', height: 20, borderRadius: 6, marginBottom: 6, background: `linear-gradient(135deg, ${theme.colors[0]}, ${theme.colors[1]})` }} />
                          <strong style={{ display: 'block', fontSize: '0.76rem' }}>{theme.label}</strong>
                        </button>
                      );
                    })}
                  </div>
                  <div style={{ marginTop: '0.85rem', borderTop: '1px solid rgba(31,138,112,0.16)', paddingTop: '0.75rem' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.55rem', fontSize: '0.82rem', fontWeight: 700, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={form.wellnessTheme === 'custom'}
                        onChange={(event) => setForm((current) => {
                          const baseTheme = WELLNESS_LANDING_THEMES.find((theme) => theme.id === current.wellnessTheme)
                            || WELLNESS_LANDING_THEMES.find((theme) => theme.id === current.wellnessCustomBaseThemeId)
                            || WELLNESS_LANDING_THEMES.find((theme) => theme.id === DEFAULT_WELLNESS_LANDING_THEME);
                          return event.target.checked
                            ? { ...current, wellnessTheme: 'custom', wellnessCustomBaseThemeId: baseTheme.id, wellnessCustomColors: current.wellnessCustomColors || getWellnessColorOverrides(baseTheme) }
                            : { ...current, wellnessTheme: baseTheme.id, wellnessCustomBaseThemeId: baseTheme.id, wellnessCustomColors: null };
                        })}
                      />
                      Use custom colors
                    </label>
                    {form.wellnessTheme === 'custom' ? (
                      <WellnessPaletteEditor
                        vertical={isWellnessTenant ? 'wellness' : 'generic'}
                        theme={resolveWellnessLandingTheme('custom', form.wellnessCustomColors)}
                        baseThemeId={form.wellnessCustomBaseThemeId || (isWellnessTenant ? DEFAULT_WELLNESS_LANDING_THEME : DEFAULT_GENERIC_LANDING_THEME)}
                        onChange={(nextTheme) => setForm((current) => ({ ...current, wellnessTheme: 'custom', wellnessCustomColors: getWellnessColorOverrides(nextTheme) }))}
                        onReset={() => setForm((current) => ({ ...current, wellnessCustomColors: getWellnessColorOverrides(WELLNESS_LANDING_THEMES.find((theme) => theme.id === (current.wellnessCustomBaseThemeId || DEFAULT_WELLNESS_LANDING_THEME))) }))}
                      />
                    ) : (
                      <div style={{ border: '1px dashed var(--border-color)', borderRadius: 8, padding: '0.65rem 0.8rem', background: 'rgba(255,255,255,0.45)', fontSize: '0.75rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                        {isWellnessTenant
                          ? 'Turn this on to fine-tune the wellness palette by color role before generating the campaign.'
                          : 'Turn this on to fine-tune the campaign palette by color role before generating the page.'}
                      </div>
                    )}
                  </div>
                  <div style={{ fontSize: '0.8rem', fontWeight: 700, margin: '0.9rem 0 0.25rem' }}>Campaign layout</div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginBottom: '0.65rem' }}>Choose the page composition that best fits this campaign.</div>
                  <div className="landing-site-generate-layout-grid" style={{ display: 'grid', gap: '0.7rem' }}>
                    {layoutOptions.map((layout) => {
                      const selected = form.wellnessLayout === layout.id;
                      return (
                        <button
                          key={layout.id}
                          className="landing-site-generate-layout-card"
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setForm((current) => ({ ...current, wellnessLayout: layout.id }))}
                          style={{ border: `1px solid ${selected ? 'var(--accent-color)' : 'var(--border-color)'}`, borderRadius: 10, padding: '0.7rem 0.75rem', background: selected ? 'rgba(31,138,112,0.10)' : 'var(--surface-color)', cursor: 'pointer', textAlign: 'left', color: 'var(--text-primary)' }}
                        >
                          <strong style={{ display: 'block', fontSize: '0.76rem', lineHeight: 1.25 }}>{layout.label}</strong>
                          <span style={{ display: 'block', marginTop: 5, fontSize: '0.7rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>{layout.description}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>

                <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>{isWellnessTenant ? 'Business name' : 'Business or organization'} <span style={{ color: '#ef4444' }}>*</span></span>

                <input className="input-field" value={form.businessName} onChange={(e) => setForm((s) => ({ ...s, businessName: e.target.value }))} placeholder={isWellnessTenant ? 'Glow Hair Studio' : 'Northstar Digital'} />

              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>

                <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>{isWellnessTenant ? 'Campaign goal' : 'Campaign objective'} <span style={{ color: '#ef4444' }}>*</span></span>

                <input className="input-field" value={form.campaignGoal} onChange={(e) => setForm((s) => ({ ...s, campaignGoal: e.target.value }))} placeholder={isWellnessTenant ? 'collect enquiries' : 'capture qualified leads'} />

              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>

                <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>{isWellnessTenant ? 'Audience' : 'Target audience'} <span style={{ color: '#ef4444' }}>*</span></span>

                <input className="input-field" value={form.audience} onChange={(e) => setForm((s) => ({ ...s, audience: e.target.value }))} placeholder={isWellnessTenant ? 'people exploring hair treatment options' : 'decision-makers comparing solutions'} />

              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>

                <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>{isWellnessTenant ? 'Location' : 'Market or service area'}</span>

                <input className="input-field" value={form.location} onChange={(e) => setForm((s) => ({ ...s, location: e.target.value }))} placeholder={isWellnessTenant ? 'Koramangala' : 'Bengaluru or online'} />

              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>

                <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>{isWellnessTenant ? 'Event date' : 'Launch date'}</span>

                <input type="date" min={todayDateValue} className="input-field" value={normalizeDateInputValue(form.eventDate)} onChange={(e) => setForm((s) => ({ ...s, eventDate: e.target.value }))} />

              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>

                <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>{isWellnessTenant ? 'Event time' : 'Launch time'}</span>

                <input
                  type="time"
                  min={normalizeDateInputValue(form.eventDate) === todayDateValue ? todayTimeValue : undefined}
                  className="input-field"
                  value={normalizeTimeInputValue(form.eventTime)}
                  aria-invalid={Boolean(liveEventSlotError)}
                  onChange={(e) => setForm((s) => ({ ...s, eventTime: e.target.value }))}
                />
                {normalizeDateInputValue(form.eventDate) === todayDateValue && (
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                    Earliest allowed time today: {todayTimeValue}
                  </span>
                )}
                {liveEventSlotError && (
                  <span style={{ fontSize: '0.72rem', color: '#ef4444', marginTop: '0.15rem' }}>
                    Live check: {liveEventSlotError}
                  </span>
                )}

              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>

                <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>{isWellnessTenant ? 'Event venue' : 'Campaign location'}</span>

                <input className="input-field" value={form.eventLocation} onChange={(e) => setForm((s) => ({ ...s, eventLocation: e.target.value }))} placeholder={isWellnessTenant ? 'Main clinic branch' : 'Office, venue, or online'} />

              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>

                <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>{isWellnessTenant ? 'Tone' : 'Brand voice'}</span>

                <input className="input-field" value={form.tone} onChange={(e) => setForm((s) => ({ ...s, tone: e.target.value }))} placeholder={isWellnessTenant ? 'calm, professional, and reassuring' : 'clear, confident, and practical'} />

              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>

                <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>{isWellnessTenant ? 'CTA label' : 'Primary CTA'}</span>

                <input className="input-field" value={form.ctaText} onChange={(e) => setForm((s) => ({ ...s, ctaText: e.target.value }))} placeholder="Get Started" />

              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>

                <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>Image mode</span>

                <select value={form.imageMode} onChange={(e) => setForm((s) => ({ ...s, imageMode: e.target.value }))} className="input-field">

                  <option value="auto">Auto images when available</option>

                  <option value="manual">Manual images only</option>

                </select>

              </label>

            </div>



            {genError && (
              <div
                role="alert"
                aria-live="assertive"
                style={{ marginTop: '1.1rem', padding: '0.8rem 0.9rem', borderRadius: '9px', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.22)', color: '#dc2626', fontSize: '0.85rem', lineHeight: 1.45 }}
              >
                {genError}
              </div>
            )}
            </div>

            <div className="landing-site-generate-modal__footer" style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.65rem', marginTop: '1.2rem' }}>

              <button type="button" onClick={() => setShowGenerateModal(false)} style={{ padding: '0.55rem 1rem', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--surface-color)', color: 'var(--text-primary)', cursor: 'pointer' }} disabled={generating}>Cancel</button>

              <button type="button" onClick={handleGenerate} className="btn-primary" disabled={generating} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>

                <Sparkles size={16} /> {generating ? 'Generating...' : 'Generate'}

              </button>

            </div>

          </div>

        </div>

      )}

    </div>

  );

}











