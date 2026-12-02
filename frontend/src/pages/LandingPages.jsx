import './LandingPagesList.css';
import './LandingPageGenerator.css';
import { createPortal } from 'react-dom';
import CreatedDateFilter from '../components/landing-pages/CreatedDateFilter';
import IconTooltipScope from '../components/ui/IconTooltipScope';
import { useState, useEffect, useMemo, useRef } from 'react';
import { PanelTop, Plus, Copy, Check, Link as LinkIcon, Trash2, Globe, FileEdit, EyeOff, Sparkles, AlertCircle, ExternalLink, Search, X, LoaderCircle } from 'lucide-react';
import { fetchApi } from '../utils/api';
import { formatPercent } from '../utils/percent';
import { formatLandingPageDate, getLandingPageSharePath, getLandingPageShareUrl } from '../utils/landingPageUtils';
import { listWanderluxThemePresets, resolveWanderluxThemePreset } from '../utils/wanderluxThemePresets';
import { THEME_COLOR_FIELDS, createThemeDraft } from '../components/landing-pages/ThemePaletteEditor';
import { useNotify } from '../utils/notify';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { resolveDateRange, EMPTY_DATE_FILTER } from '../components/wellness/DateRangeFilter';

const LANDING_PAGES_PUBLIC_EXPERIENCE_LABEL = 'Public experience';
const tripTypeLabels = { international: 'International trip', domestic: 'Domestic trip', day_trip: 'Day trip' };
const subBrandLabels = { tmc: 'TMC (school trips)', rfu: 'RFU (Umrah)', travelstall: 'Travel Stall (family / holidays)', visasure: 'Visa Sure' };
function paletteGradient(theme) {
  return `linear-gradient(135deg, ${theme.brandColor}, color-mix(in srgb, ${theme.darkColor} 55%, ${theme.accentColor}), ${theme.accentColor})`;
}

function isDarkDocumentTheme() {
  if (typeof document === 'undefined') return false;
  return document.documentElement.getAttribute('data-theme') === 'dark';
}

function useDocumentTheme() {
  const [theme, setTheme] = useState(() => (isDarkDocumentTheme() ? 'dark' : 'light'));

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return undefined;
    }

    const root = document.documentElement;
    const syncTheme = () => {
      setTheme(root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
    };

    syncTheme();

    const observer = new MutationObserver(syncTheme);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });

    return () => observer.disconnect();
  }, []);

  return theme;
}

function getLandingPageCardStyle(isDarkTheme) {
  return {
    background: isDarkTheme
      ? 'linear-gradient(180deg, rgba(17, 20, 27, 0.98), rgba(10, 12, 16, 0.95))'
      : 'linear-gradient(180deg, rgba(255, 255, 255, 0.98), rgba(247, 250, 255, 0.96))',
    border: isDarkTheme
      ? '1px solid rgba(255, 255, 255, 0.08)'
      : '1px solid rgba(148, 163, 184, 0.22)',
    boxShadow: isDarkTheme
      ? '0 20px 50px rgba(0, 0, 0, 0.42)'
      : '0 18px 42px rgba(15, 23, 42, 0.08)',
    backdropFilter: 'blur(12px)',
    WebkitBackdropFilter: 'blur(12px)',
    borderRadius: '14px',
  };
}

function friendlyAiError(rawError) {
  if (!rawError) return null;
  const m = String(rawError).toLowerCase();
  if (/(?:gemini).*limit has been exhausted|quota exceeded|exceeded.*quota|rate limit|too many requests|resource[_ -]?exhausted/.test(m)) {
    return "Gemini limit has been exhausted. Please try again later.";
  }
  return null;
}

function createGenFormDefaults(tripContext = null, overrides = {}) {
  const defaultTheme = resolveWanderluxThemePreset({
    destination: tripContext?.destination || '',
    subBrand: tripContext?.subBrand || 'tmc',
  });
  return {
    destination: tripContext?.destination || '',
    durationDays: tripContext?.durationDays || 7,
    audience: '',
    tripType: tripContext?.tripType || 'international',
    subBrand: tripContext?.subBrand || 'tmc',
    themeId: defaultTheme.id,
    style: 'premium',
    ...overrides,
  };
}

function createBlockId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function buildMarketingPageContent(tripContext = null) {
  const destinationLabel = tripContext?.destination || 'your next trip';

  return [
    {
      id: createBlockId('marketing-heading'),
      type: 'heading',
      props: {
        text: 'Before the trip is confirmed',
        level: 'h1',
        align: 'center',
        color: '#1e293b',
      },
    },
    {
      id: createBlockId('marketing-copy'),
      type: 'text',
      props: {
        text: `Use this page to show a glimpse of ${destinationLabel}, highlight ongoing and completed trips, and point visitors to the diagnostic form and catalogue PDFs.`,
        align: 'center',
        color: '#64748b',
        fontSize: '1.02rem',
      },
    },
    {
      id: createBlockId('marketing-highlights'),
      type: 'highlightsGrid',
      props: {
        title: 'Trip overview',
        subtitle: 'Give travellers a quick snapshot before they decide.',
        items: [
          {
            icon: '1',
            title: 'Latest ongoing trips',
            body: 'Share the departures that are currently open for booking.',
          },
          {
            icon: '2',
            title: 'Completed trips',
            body: 'Show recent journeys and build trust with social proof.',
          },
          {
            icon: '3',
            title: 'Ready for diagnostics',
            body: 'Invite visitors to qualify themselves before the trip is confirmed.',
          },
        ],
      },
    },
    {
      id: createBlockId('marketing-widgets'),
      type: 'columns',
      props: {
        gap: '1.5rem',
        columns: [
          {
            components: [
              {
                id: createBlockId('marketing-diagnostic-title'),
                type: 'heading',
                props: {
                  text: 'Diagnostic form',
                  level: 'h2',
                  align: 'left',
                  color: '#1f2f2c',
                },
              },
              {
                id: createBlockId('marketing-diagnostic-copy'),
                type: 'text',
                props: {
                  text: 'Send visitors to the public diagnostic form so your team can qualify interest before the trip is confirmed.',
                  align: 'left',
                  color: '#5f6c67',
                  fontSize: '0.96rem',
                },
              },
              {
                id: createBlockId('marketing-diagnostic-cta'),
                type: 'button',
                props: {
                  text: 'Open diagnostic form',
                  url: '/p/tmc/readiness',
                  bgColor: '#b8893b',
                  color: '#ffffff',
                  align: 'left',
                  size: 'medium',
                },
              },
            ],
          },
          {
            components: [
              {
                id: createBlockId('marketing-catalogue'),
                type: 'brochureDownload',
                props: {
                  title: 'TMC catalogue PDFs',
                  subtitle: 'Attach brochures and downloadable PDFs here so visitors can browse the latest material.',
                  ctaText: 'Open catalogue PDFs',
                  fileUrl: null,
                  formFields: [
                    { label: 'Full name', name: 'name', type: 'text', required: true },
                    { label: 'Email', name: 'email', type: 'email', required: true },
                    { label: 'Phone', name: 'phone', type: 'tel', required: false },
                  ],
                },
              },
            ],
          },
        ],
      },
    },
    {
      id: createBlockId('marketing-footer'),
      type: 'text',
      props: {
        text: 'Use the confirmed-trip page for locked departures and the marketing page for pre-trip discovery.',
        align: 'center',
        color: '#64748b',
        fontSize: '0.93rem',
      },
    },
  ];
}

function isExploreMarketingPage(page) {
  if (!page || page.tripId) return false;
  // The explore page is a singleton. Newer records identify it by their
  // canonical slug/template, while older records used the title/content
  // markers below. Keep all shapes recognised so its manage actions remain
  // available without introducing an explore-specific create action.
  const slug = String(page.slug || '').trim().toLowerCase();
  if (slug === 'explore' || slug.endsWith('/explore') || slug.endsWith('-explore')) return true;
  if (String(page.templateType || '').toLowerCase() === 'explore') return true;
  if (/\bexplore\b|pre-trip marketing page|before the trip is confirmed/i.test(String(page.title || ''))) return true;
  const content = typeof page.content === 'string' ? page.content : JSON.stringify(page.content || '');
  return content.includes('marketing-heading') || content.includes('Before the trip is confirmed');
}

export default function LandingPages() {
  const notify = useNotify();
  const location = useLocation();
  const themeName = useDocumentTheme();
  const isDarkTheme = themeName === 'dark';
  const pageReturnState = location.state?.returnTo ? location.state : null;
  const tripLandingPageContext = pageReturnState?.tripContext || null;
  const [pages, setPages] = useState([]);
  const [duplicatingIds, setDuplicatingIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);
  // PR-B — AI Generate modal state.
  const [showGenerateModal, setShowGenerateModal] = useState(false);
  const handledTripEntry = useRef(null);
  const [draftChoices, setDraftChoices] = useState([]);
  const [readyDraft, setReadyDraft] = useState(null);
  const openBuilderButton = useRef(null);
  const generatorDialog = useRef(null);
  useEffect(() => {
    if (!showGenerateModal) return;
    const opener = document.activeElement;
    generatorDialog.current?.focus();
    return () => opener?.focus();
  }, [showGenerateModal]);
  useEffect(() => {
    if (readyDraft) openBuilderButton.current?.focus();
  }, [readyDraft]);
  const [genForm, setGenForm] = useState({
    destination: '',
    durationDays: 7,
    audience: '',
    tripType: 'international',
    subBrand: 'tmc',
    themeId: resolveWanderluxThemePreset({ subBrand: 'tmc' }).id,
    // AI flow only. Confirmed-trip drafts always open the AI generator
    // path first; the builder is where the operator edits the page.
    style: 'premium',
  });
  const [themeSelectionManual, setThemeSelectionManual] = useState(false);
  const [customColorsEnabled, setCustomColorsEnabled] = useState(false);
  const [customTheme, setCustomTheme] = useState(() => createThemeDraft(resolveWanderluxThemePreset({ subBrand: 'tmc' }).theme));
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState(null);
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState(() => {
    const requested = new URLSearchParams(location.search).get('status');
    return ['PUBLISHED', 'DRAFT'].includes(requested) ? requested : 'ALL';
  });
  const [dateFilter, setDateFilter] = useState(EMPTY_DATE_FILTER);
  const [copiedId, setCopiedId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [selectedIds, setSelectedIds] = useState([]);
  const [deleting, setDeleting] = useState(false);
  const deleteDialog = useRef(null);
  const [toast, setToast] = useState(null);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => { if (deleteTarget) deleteDialog.current?.showModal(); }, [deleteTarget]);
  const cardSurfaceStyle = getLandingPageCardStyle(isDarkTheme);

  useEffect(() => {
    const requested = new URLSearchParams(location.search).get('status');
    setStatusFilter(['PUBLISHED', 'DRAFT'].includes(requested) ? requested : 'ALL');
  }, [location.search]);
  const themeChoices = useMemo(() => listWanderluxThemePresets(genForm.subBrand), [genForm.subBrand]);
  const activeThemeChoice = useMemo(() => resolveWanderluxThemePreset({
    themeId: genForm.themeId,
    destination: genForm.destination,
    subBrand: genForm.subBrand,
  }), [genForm.themeId, genForm.destination, genForm.subBrand]);
  const suggestedTheme = useMemo(() => resolveWanderluxThemePreset({
    destination: genForm.destination,
    subBrand: genForm.subBrand,
  }), [genForm.destination, genForm.subBrand]);
  useEffect(() => {
    if (!tripLandingPageContext) {
      handledTripEntry.current = null;
      return;
    }
    if (!loading && handledTripEntry.current !== location.key) {
      handledTripEntry.current = location.key;
      const linked = pages.find(page => page.tripId != null && String(page.tripId) === String(tripLandingPageContext.tripId));
      if (linked) {
        navigate(`/landing-pages/builder/${linked.id}`, { replace: true, state: pageReturnState });
        return;
      }
      const destination = tripLandingPageContext.destination?.trim().toLowerCase();
      setDraftChoices(pages.filter(page => destination && page.status === 'DRAFT' && page.tripId == null &&
        page.subBrand === 'tmc' && page.destination?.trim().toLowerCase() === destination));
      const nextForm = createGenFormDefaults(tripLandingPageContext);
      setGenForm(nextForm);
      setThemeSelectionManual(false);
      setCustomColorsEnabled(false);
      setCustomTheme(createThemeDraft(resolveWanderluxThemePreset({
        themeId: nextForm.themeId,
        destination: nextForm.destination,
        subBrand: nextForm.subBrand,
      }).theme));
      setGenError(null);
      setShowGenerateModal(true);
    }
  }, [loading, location.key, navigate, pageReturnState, pages, tripLandingPageContext]);
  const openGenerateModal = () => {
    const nextForm = tripLandingPageContext ? createGenFormDefaults(tripLandingPageContext) : createGenFormDefaults();
    setGenForm(nextForm);
    setThemeSelectionManual(false);
    const baseTheme = resolveWanderluxThemePreset({
      themeId: nextForm.themeId,
      destination: nextForm.destination,
      subBrand: nextForm.subBrand,
    });
    setCustomColorsEnabled(false);
    setCustomTheme(createThemeDraft(baseTheme.theme));
    setGenError(null);
    setShowGenerateModal(true);
  };
  const openGenerateModalFromConfirmedTrip = () => {
    setShowTemplatePicker(false);
    openGenerateModal();
  };
  const updateGenField = (field, value) => {
    setGenForm((current) => {
      const next = { ...current, [field]: value };
      if ((field === 'destination' || field === 'subBrand') && !themeSelectionManual) {
        const suggested = resolveWanderluxThemePreset({
          destination: field === 'destination' ? value : next.destination,
          subBrand: field === 'subBrand' ? value : next.subBrand,
        });
        next.themeId = suggested.id;
        if (!customColorsEnabled) {
          setCustomTheme(createThemeDraft(suggested.theme));
        }
      }
      return next;
    });
  };
  const handleThemeChoice = (themeId) => {
    const selected = resolveWanderluxThemePreset({
      themeId,
      destination: genForm.destination,
      subBrand: genForm.subBrand,
    });
    setThemeSelectionManual(selected.id !== suggestedTheme.id || customColorsEnabled);
    setGenForm((current) => ({ ...current, themeId: selected.id }));
    if (!customColorsEnabled) {
      setCustomTheme(createThemeDraft(selected.theme));
    }
  };
  const handleCustomColorsToggle = (enabled) => {
    const nextEnabled = Boolean(enabled);
    setCustomColorsEnabled(nextEnabled);
    if (nextEnabled) {
      const currentTheme = resolveWanderluxThemePreset({
        themeId: genForm.themeId,
        destination: genForm.destination,
        subBrand: genForm.subBrand,
      });
      setCustomTheme(createThemeDraft(currentTheme.theme));
      setThemeSelectionManual(true);
    } else {
      setThemeSelectionManual(genForm.themeId !== suggestedTheme.id);
    }
  };
  const summaryAndVisiblePages = useMemo(() => {
    const [rangeStart, rangeEnd] = resolveDateRange(dateFilter);
    // Explore is intentionally disabled. Preserve its database row but keep it
    // out of the manager, counters, search results, and operator actions.
    const managedPages = pages.filter((page) => !isExploreMarketingPage(page));
    const term = searchQuery.trim().toLowerCase();
    const filtered = managedPages.filter((page) => {
      if (rangeStart && rangeEnd) {
        const ts = new Date(page.createdAt).getTime();
        if (ts < rangeStart.getTime() || ts > rangeEnd.getTime()) return false;
      }
      if (term) {
        const haystack = [page.title, page.slug, page.status].filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(term)) return false;
      }
      return true;
    });
    const counts = filtered.reduce((acc, page) => {
      acc.total += 1;
      if (page.status === 'PUBLISHED') acc.published += 1;
      else if (page.status === 'DRAFT') acc.draft += 1;
      else if (page.status === 'ARCHIVED') acc.archived += 1;
      return acc;
    }, { total: 0, published: 0, draft: 0, archived: 0 });

    const visiblePages = filtered.filter(page => statusFilter === 'ALL' || page.status === statusFilter).sort((a, b) => {
      // Pin: featured+published always first, then published, then drafts.
      const rank = (p) => (p.isFeatured && p.status === 'PUBLISHED') ? 0 : p.status === 'PUBLISHED' ? 1 : 2;
      return rank(a) - rank(b);
    });

    return {
      counts,
      visiblePages, managedCount: managedPages.length,
    };
  }, [dateFilter, pages, searchQuery, statusFilter]);
  const { counts, managedCount, visiblePages: filteredPages } = summaryAndVisiblePages;
  const visiblePages = filteredPages;
  const selectedDrafts = visiblePages.filter(page => page.status === 'DRAFT' && selectedIds.includes(page.id));
  const builderNavigationState = pageReturnState || undefined;
  const statusFilterOptions = [
    { value: 'ALL', label: 'All', count: counts.total },
    { value: 'PUBLISHED', label: 'Published', count: counts.published },
    { value: 'DRAFT', label: 'Drafts', count: counts.draft },
  ];

  const loadPages = () => {
    setLoading(true);
    fetchApi('/api/landing-pages')
      .then((data) => {
        setPages(Array.isArray(data) ? data : []);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  };

  useEffect(() => {
    loadPages();
  }, []);

  const handleCreate = async (pageKind) => {
    const isMarketingPage = pageKind === 'marketing';
    const destination = tripLandingPageContext?.destination || '';
    const title = isMarketingPage
      ? (destination ? `${destination} Pre-Trip Marketing Page` : 'Pre-Trip Marketing Page')
      : (destination ? `${destination} Confirmed Trip Landing Page` : 'Confirmed Trip Landing Page');

    const payload = {
      title,
      templateType: 'travel_destination',
    };

    if (destination) {
      payload.destination = destination;
    }

    if (tripLandingPageContext?.subBrand) {
      payload.subBrand = tripLandingPageContext.subBrand;
    }

    if (isMarketingPage) {
      payload.content = JSON.stringify(buildMarketingPageContent(tripLandingPageContext));
    }

    try {
      const page = await fetchApi('/api/landing-pages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        silent: true,
      });
      setShowTemplatePicker(false);
      if (builderNavigationState) navigate(`/landing-pages/builder/${page.id}`, { state: builderNavigationState });
      else navigate(`/landing-pages/builder/${page.id}`);
    } catch (err) {
      if (err?.status === 409 && err?.data?.existingId) {
        const ok = await notify.confirm(
          `${err.message}\n\nOpen the existing draft?`,
        );
        if (ok) {
          if (builderNavigationState) navigate(`/landing-pages/builder/${err.data.existingId}`, { state: builderNavigationState });
          else navigate(`/landing-pages/builder/${err.data.existingId}`);
        }
        return;
      }
      notify.error(err?.message || 'Failed to create page');
    }
  };

  const handlePublish = async (id, action) => {
    try {
      await fetchApi(`/api/landing-pages/${id}/${action}`, { method: 'POST' });
      const currentPage = pages.find((p) => p.id === id) || {};
      const publishPath = getLandingPageSharePath({
        ...currentPage,
        status: 'PUBLISHED',
        isFeatured: Boolean(currentPage.isFeatured),
      });
      if (action === 'publish') notify.success(`Published — page is live at ${publishPath}.`);
      else notify.success('Unpublished — page is no longer live.');
      loadPages();
    } catch (err) {
      // Publish gate (travel pages with missing content) returns 409 +
      // a structured issues array. Route the operator into the builder
      // where the same gate UI surfaces each issue with a click-to-jump
      // affordance. Other errors (auth / 500) surface as toasts.
      if (err?.status === 409 && err?.code === 'PUBLISH_GATE_FAILED') {
        const issueCount = Array.isArray(err.data?.issues) ? err.data.issues.length : 0;
        const ok = await notify.confirm(
          `Publish blocked — page is not ready (${issueCount} issue${issueCount === 1 ? '' : 's'} to fix).\n\nOpen the builder to see what's missing?`
        );
        if (ok) {
          if (builderNavigationState) navigate(`/landing-pages/builder/${id}`, { state: builderNavigationState });
          else navigate(`/landing-pages/builder/${id}`);
        }
      } else {
        notify.error(err?.message || 'Publish failed.');
      }
    }
  };

  const handleDuplicate = async (id) => {
    if (duplicatingIds.includes(id)) return;
    setDuplicatingIds(ids => [...ids, id]);
    try {
      const copy = await fetchApi(`/api/landing-pages/${id}/duplicate`, { method: 'POST', silent: true });
      setPages(current => [copy, ...current.filter(page => page.id !== copy.id)]);
      notify.success('Page duplicated. Copy saved as a draft.');
    } catch (error) {
      notify.error(error?.message || 'Could not duplicate the page.');
    } finally {
      setDuplicatingIds(ids => ids.filter(pending => pending !== id));
    }
  };

  const handleCopyUrl = (page) => {
    const url = getLandingPageShareUrl(page);
    navigator.clipboard.writeText(url).then(() => {
      setToast({ text: 'Link copied' });
      setCopiedId(page.id);
      setTimeout(() => setCopiedId(null), 2000);
    });
  };


  const dismissGenerator = () => {
    if (generating) return;
    setShowGenerateModal(false);
    setDraftChoices([]);
    if (readyDraft) {
      setReadyDraft(null);
      notify.success('Draft saved to Landing Pages');
    }
    if (tripLandingPageContext && pageReturnState?.returnTo?.path) {
      navigate(pageReturnState.returnTo.path, { replace: true, state: pageReturnState });
    } else if (readyDraft) {
      loadPages();
    }
  };
  const generatorKeys = (event) => {
    if (event.key === 'Escape') dismissGenerator();
    if (event.key !== 'Tab') return;
    const controls = [...generatorDialog.current.querySelectorAll('button:enabled,input:enabled,select:enabled,summary')]
      .filter(node => node.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (!first || (event.shiftKey && [first, generatorDialog.current].includes(document.activeElement)) ||
        (!event.shiftKey && document.activeElement === last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  };
  const audienceField = <label className="dg-audience">Audience *
    <input value={genForm.audience} onChange={e => updateGenField('audience', e.target.value)} maxLength={200}
      required disabled={generating}/>
  </label>;
  const explainTripField = () => notify.info('This comes from the trip, so it can’t be edited here. Edit the trip to change it.');
  const tripCode = tripLandingPageContext?.tripCode;
  const linkDraftToOrigin = async (id) => {
    const tripId = tripLandingPageContext.tripId;
    const updated = await fetchApi(`/api/landing-pages/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tripId, linkIfUnassigned: true }),
    });
    if (Number(updated?.tripId) !== Number(tripId)) throw new Error('The draft could not be linked to this trip.');
  };
  const openDraftForTrip = async (id) => {
    setGenerating(true);
    setGenError(null);
    try {
      await linkDraftToOrigin(id);
      navigate(`/landing-pages/builder/${id}`, { state: pageReturnState });
    } catch (err) {
      setGenError(err.message || 'Unable to link this draft.');
    } finally {
      setGenerating(false);
    }
  };
  const renderColorField = ({key, label}) => (
    <div className="dg-color" key={key}>
      <input type="color" value={customTheme[key]} aria-label={label + ' picker'} disabled={generating}
        onChange={e => setCustomTheme(createThemeDraft({...customTheme, [key]: e.target.value}))}/>
      <span>{{brandColor:'Primary',darkColor:'Secondary',accentColor:'Accent'}[key] || label}
        <input type="text" aria-label={label + ' hex value'} value={customTheme[key]} maxLength={9} disabled={generating}
          onChange={e => setCustomTheme(createThemeDraft({...customTheme, [key]: e.target.value}))}/>
      </span>
    </div>
  );
  const handleGenerate = async () => {
    const dest = genForm.destination.trim();
    const days = parseInt(genForm.durationDays, 10);
    const aud = genForm.audience.trim();
    const sb = genForm.subBrand || null;
    if (!dest) {
      setGenError('Destination is required.');
      return;
    }
    if (!Number.isFinite(days) || days < 1 || days > 60) {
      setGenError('Duration must be between 1 and 60 days.');
      return;
    }
    if (!aud) {
      setGenError('Audience is required (e.g. "Pilgrims", "Honeymooners", "School students").');
      return;
    }
    setGenError(null);
    setGenerating(true);
    try {
      const res = await fetchApi('/api/landing-pages/generate-from-destination', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          destination: dest,
          durationDays: days,
          audience: aud,
          tripType: genForm.tripType,
          subBrand: sb,
          themeId: genForm.themeId || suggestedTheme.id,
          themeOverrides: customColorsEnabled ? customTheme : null,
          autoCreate: true,
          ...(tripLandingPageContext?.tripId && { tripId: tripLandingPageContext.tripId }),
          style: genForm.style || 'premium',
        }),
      });
      if (!res?.page?.id) {
        throw new Error('Generation succeeded but no page was returned.');
      }
      if (res.existing) {
        navigate(`/landing-pages/builder/${res.page.id}`, { replace: true, state: builderNavigationState });
        return;
      }
      if (tripLandingPageContext?.tripId && Number(res.page.tripId) !== Number(tripLandingPageContext.tripId)) {
        // Older generators may return a saved draft without its trip association.
        // Retain its ID so a failed link can be retried without creating another draft.
        try {
          await linkDraftToOrigin(res.page.id);
        } catch (err) {
          setDraftChoices([res.page]);
          throw err;
        }
      }
      // Surface stub-mode + scrubbed verdicts to the operator so they
      // know whether the page is real-mode AI or a placeholder.
      if (res.generation?.realModeError) {
        const friendly = friendlyAiError(res.generation.realModeError);
        if (friendly) notify.error(friendly);
      }
      if (res.generation?.verdict === 'fallback') {
        notify.info('AI content failed validation; a deterministic placeholder draft was used. Edit before publishing.');
      } else if (res.generation?.verdict === 'scrubbed') {
        notify.info('AI content was generated but some fields were scrubbed by the safety guard. Review carefully.');
      }
      setReadyDraft(res.page.id);
    } catch (err) {
      if (err?.status === 429 && err?.code === 'LLM_BUDGET_EXCEEDED') {
        setGenError("This tenant has reached its monthly LLM spend cap. Try again next month or raise the cap in tenant settings.");
      } else if (err?.code === 'AI_NOT_CONFIGURED') {
        setGenError("AI provider is not configured. Configure an AI provider to generate this landing page.");
      } else {
        setGenError(err?.message || 'Generation failed. Please try again.');
      }
    } finally {
      setGenerating(false);
    }
  };

  const handleDelete = async () => {
    if (deleting || !deleteTarget) return;
    setDeleting(true);
    const deletedIds = new Set();
    const failed = [];
    let alreadyGone = 0;
    let cleanupFailed = false;
    for (const page of deleteTarget) {
      try {
        const result = await fetchApi(`/api/landing-pages/${page.id}`, {
          method: 'DELETE', silent: true, readDeleteResponse: true,
        });
        deletedIds.add(page.id);
        if (result?.promotionalWebsite?.removed === false) cleanupFailed = true;
      } catch (error) {
        if (error.status === 404 && !error.code && error.data?.error === 'Page not found') {
          deletedIds.add(page.id);
          alreadyGone++;
        } else {
          failed.push(page.title);
        }
      }
    }
    setDeleteTarget(null);
    setDeleting(false);
    setSelectedIds(ids => ids.filter(id => !deletedIds.has(id)));
    setPages(current => current.filter(page => !deletedIds.has(page.id)));
    if (deletedIds.size === 1) {
      setToast({ text: alreadyGone ? 'Landing page was already removed' : 'Landing page deleted' });
    } else if (deletedIds.size) {
      setToast({ text: `${deletedIds.size} drafts removed from the list` });
    }
    if (failed.length) notify.error(`Could not delete: ${failed.join(', ')}. Please try again.`);
    if (cleanupFailed) {
      notify.info('Landing page deleted from CRM. The promotional website copy could not be removed and will remain unavailable.');
    }
  };

  return (
    <IconTooltipScope className="landing-pages-page" style={{ padding: '1.5rem 0 0', width: '100%', minWidth: 0, boxSizing: 'border-box', animation: 'fadeIn 0.3s ease' }}>
      {pageReturnState && (
        <nav
          aria-label="Breadcrumb"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.45rem',
            flexWrap: 'wrap',
            marginBottom: '0.85rem',
            fontSize: '0.82rem',
            color: 'var(--text-secondary)',
          }}
        >
          <Link
            to={pageReturnState.returnTo.path}
            state={pageReturnState}
            style={{
              color: 'var(--primary-color, var(--accent-color))',
              fontWeight: 600,
              textDecoration: 'none',
            }}
          >
            {pageReturnState.returnTo.label}
          </Link>
          <span aria-hidden="true">/</span>
          <Link
            to={pageReturnState.currentPath || pageReturnState.returnTo.path}
            state={pageReturnState}
            style={{
              color: 'var(--text-primary)',
              textDecoration: 'none',
            }}
          >
            {pageReturnState.currentLabel || LANDING_PAGES_PUBLIC_EXPERIENCE_LABEL}
          </Link>
        </nav>
      )}
      <section className="lp-manager">
        <header className="lp-header">
          <span className="lp-tile"><PanelTop size={24}/></span>
          <div><h2>Landing Pages</h2><p>Manage pre-trip marketing and confirmed-trip landing pages</p></div>
          <button className="lp-primary" onClick={openGenerateModal}><Plus size={16}/> Create page</button>
        </header>
        {managedCount > 0 && <div className="lp-filter-grid">
          <div className="lp-search"><Search size={16}/>
            <input role="searchbox" aria-label="Search landing pages" placeholder="Search landing pages" value={searchQuery} onChange={e => setSearchQuery(e.target.value)}/>
            {searchQuery && <button aria-label="Clear search" data-icon-tip="Clear search" onClick={() => setSearchQuery('')}><X size={16}/></button>}
          </div>
          <CreatedDateFilter value={dateFilter} onChange={setDateFilter}/>
          <div className="lp-filters">{statusFilterOptions.map(option =>
            <button key={option.value} aria-pressed={option.value === statusFilter} onClick={() => setStatusFilter(option.value)}>{option.label} <span>{option.count}</span></button>)}</div>
        </div>}
        {!loading && selectedDrafts.length > 0 && <div className="lp-bulk-actions">
          <button className="lp-danger" onClick={() => setDeleteTarget(selectedDrafts)}>Delete selected ({selectedDrafts.length})</button>
          <button type="button" onClick={() => setSelectedIds([])}>Unselect all</button>
        </div>}
        {loading ? <p role="status">Loading...</p> : visiblePages.length === 0 ? <div className="lp-empty">
          <span className="lp-tile"><Search size={22}/></span>
          <h3>{managedCount ? 'No landing pages found' : 'No landing pages yet'}</h3>
          <p>{managedCount ? 'Try another search or clear your filters.' : 'Create a confirmed-trip landing page to start publishing the trip experience.'}</p>
          {managedCount ? <button onClick={() => { setSearchQuery(''); setDateFilter(EMPTY_DATE_FILTER); setStatusFilter('ALL'); }}>Clear filters</button> :
            <button className="lp-primary" onClick={openGenerateModal}><Plus size={16}/> Create page</button>}
        </div> : <div className="lp-grid">{visiblePages.map(page => {
          const published = page.status === 'PUBLISHED';
          const duplicating = duplicatingIds.includes(page.id);
          const conversion = page.visits > 0 ? page.submissions / page.visits * 100 : 0;
          return <article key={page.id} className="lp-card">
            <h3 className="lp-card-title" data-icon-tip={page.title} data-tip-wrap="true" tabIndex={0}>{page.title}</h3>
            <div className="lp-meta">{page.status === 'DRAFT' && <input type="checkbox" aria-label={`Select draft: ${page.title}`}
              checked={selectedIds.includes(page.id)} onChange={event => {
                const checked = event.target.checked;
                setSelectedIds(ids => checked ? [...ids, page.id] : ids.filter(id => id !== page.id));
              }}/>}<span data-status={page.status}>{page.status}</span>
              {page.createdAt && <time dateTime={page.createdAt}>Created {formatLandingPageDate(page.createdAt)}</time>}</div>
            <div className="lp-card-tools">
              <button className="lp-icon" onClick={() => handleDuplicate(page.id)} disabled={duplicating}
                aria-busy={duplicating} aria-label={duplicating ? 'Duplicating page' : 'Duplicate page'}
                data-icon-tip={duplicating ? 'Duplicating page' : 'Duplicate page'} data-tip-position="below">
                {duplicating ? <LoaderCircle size={18}/> : <Copy size={18}/>}
              </button>
              <button className="lp-icon lp-delete" onClick={() => setDeleteTarget([page])} aria-label="Delete page" data-icon-tip="Delete page" data-tip-position="below" data-tip-tone="danger"><Trash2 size={18}/></button>
            </div>
            <div className="lp-stats"><div><strong>{page.visits}</strong>Visits</div><div><strong>{page.submissions}</strong>Leads</div>
              <div><strong data-conversion={conversion >= 10 ? 'high' : conversion === 0 ? 'zero' : undefined}>{formatPercent(conversion)}</strong>Conversion</div></div>
            <div className="lp-actions"><Link className="lp-primary" data-icon-tip="Edit page" data-tip-position="below" to={`/landing-pages/builder/${page.id}`} state={builderNavigationState}><FileEdit size={16}/> Edit</Link>
              <button data-icon-tip={published ? 'Unpublish page' : `Publish page - make it live at ${getLandingPageSharePath({ ...page, status: 'PUBLISHED' })}`} data-tip-wrap="true" data-tip-position="below" onClick={() => handlePublish(page.id, published ? 'unpublish' : 'publish')}>{published ? <EyeOff size={16} color="#aa6410"/> : <Globe size={16} color="#16815b"/>}{published ? 'Unpublish' : 'Publish'}</button></div>
            <div className="lp-share"><div className="lp-caption">Public link</div>{published ? <div className="lp-url">
              <input readOnly aria-label="Public link" value={getLandingPageShareUrl(page)} onClick={e => e.target.select()}/>
              <button className="lp-icon" onClick={() => handleCopyUrl(page)} aria-label="Copy link" data-icon-tip="Copy link">{copiedId === page.id ? <Check size={18}/> : <LinkIcon size={18}/>}</button>
              <a className="lp-icon" href={getLandingPageShareUrl(page)} onClick={() => {
                          // Open live starts a new visitor session. Do not
                          // carry an abandoned or completed draft into it.
                          try {
                            Object.keys(window.localStorage)
                              .filter((key) => key.startsWith('landing-registration-draft:'))
                              .forEach((key) => window.localStorage.removeItem(key));
                            Object.keys(window.sessionStorage)
                              .filter((key) => key.startsWith('landing-registration-draft:'))
                              .forEach((key) => window.sessionStorage.removeItem(key));
                          } catch (_err) { /* storage may be unavailable */ }
                        }} target="_blank" rel="noreferrer" aria-label="Open page in new tab" data-icon-tip="Open page in new tab"><ExternalLink size={18}/></a>
            </div> : <div className="lp-unpublished">Publish this page to get a public link</div>}</div>
          </article>;
        })}</div>}
        {toast && <div role="status" className="lp-toast">{toast.text}</div>}
        {deleteTarget && <dialog className="lp-confirm" ref={deleteDialog} onCancel={event => { if (deleting) event.preventDefault(); }} onClose={() => setDeleteTarget(null)} aria-labelledby="lp-delete-title">
          <span className="lp-tile"><Trash2 size={22}/></span>
          <h3 id="lp-delete-title">{deleteTarget.length === 1 ? `Delete "${deleteTarget[0].title}"?` : `Delete ${deleteTarget.length} selected drafts?`}</h3>
          <p>{deleteTarget[0].status === 'PUBLISHED' ? 'This page is published. Deleting it takes its public link offline. ' : ''}This action cannot be undone.</p>
          {deleteTarget.some(page => page.submissions > 0) && <p>Existing submissions are kept in contacts and deals.</p>}
          <div className="lp-actions"><button autoFocus disabled={deleting} onClick={() => setDeleteTarget(null)}>Cancel</button>
            <button className="lp-danger" disabled={deleting} onClick={handleDelete}>{deleting ? 'Deleting…' : deleteTarget.length === 1 ? 'Delete page' : 'Delete drafts'}</button></div>
        </dialog>}
      </section>

      {showGenerateModal && createPortal(
        <div className="dg-overlay" data-ready={readyDraft ? true : undefined} onClick={e => { if (e.target === e.currentTarget) dismissGenerator(); }}>
          <section ref={generatorDialog} className={`dg-dialog${readyDraft ? ' dg-ready' : draftChoices.length ? ' dg-draft-choices' : ''}`} role="dialog"
            aria-modal="true" aria-labelledby="generate-modal-title" tabIndex={-1} onKeyDown={generatorKeys}>
            {draftChoices.length ? <>
              <h2 id="generate-modal-title">Existing drafts for {tripLandingPageContext.destination}</h2>
              <p>Opening a draft links it to {tripCode || 'this trip'}.</p>
              {genError && <p role="alert">{genError}</p>}
              {draftChoices.map(page => <button key={page.id} disabled={generating} onClick={() => openDraftForTrip(page.id)}>Open {page.title}</button>)}
              <div className="dg-buttons"><button disabled={generating} onClick={dismissGenerator}>Cancel</button>
                <button disabled={generating} onClick={() => { setDraftChoices([]); setGenError(null); }}>Create new draft</button></div>
            </> : readyDraft ? <>
              <span className="dg-check" aria-hidden="true"><Check size={28} strokeWidth={3}/></span>
              <h2 id="generate-modal-title">Your draft is ready</h2>
              <p>Review it in the builder before publishing.</p>
              <div className="dg-buttons"><button onClick={dismissGenerator}>Stay here</button>
                <button ref={openBuilderButton} className="dg-primary" onClick={() => {
                  const path = `/landing-pages/builder/${readyDraft}?ai=1`;
                  setShowGenerateModal(false);
                  setReadyDraft(null);
                  if (builderNavigationState) navigate(path, { state: builderNavigationState });
                  else navigate(path);
                }}>Open in builder</button></div>
            </> : <>
              <header className="dg-head"><span className="dg-spark"><Sparkles size={20}/></span>
                <div><h2 id="generate-modal-title">Generate destination landing page</h2>
                  <p>AI drafts the hero copy, highlights, city descriptions, inclusions, itinerary, FAQs and SEO meta. You review and edit every section before publishing.</p></div>
                <button className="dg-close" aria-label="Close dialog" onClick={dismissGenerator} disabled={generating}><X size={18}/></button>
              </header>
              <div className="dg-body">
                <div className="dg-notice"><AlertCircle size={18}/><span><strong>AI never generates</strong> pricing values, testimonials, ratings, discounts, vendor names or image URLs. You add those yourself in the builder.</span></div>
                {tripLandingPageContext ? <div className="dg-trip">
                  <button className="dg-banner" style={{backgroundImage:paletteGradient(customColorsEnabled ? customTheme : activeThemeChoice.theme)}}
                    onClick={explainTripField} aria-label={`Destination: ${genForm.destination}. Set by the trip.`}>
                    <small>Destination</small><strong>{genForm.destination}</strong>{tripCode && <span><LinkIcon size={14}/>{tripCode}</span>}
                  </button>
                  <div className="dg-tiles">
                    {[['Trip type',tripTypeLabels[genForm.tripType]],['Duration',genForm.durationDays + ' days'],['Sub-brand',subBrandLabels[genForm.subBrand]]].map(([label,value]) =>
                      <button key={label} aria-label={`${label}: ${value}. Set by the trip.`} onClick={explainTripField}><small>{label}</small><strong>{value}</strong></button>)}
                    {audienceField}
                  </div>
                </div> : <div className="dg-form">
                  <label className="dg-destination">Destination *<input value={genForm.destination} maxLength={80} placeholder="e.g. Umrah, Bali, Japan, Switzerland"
                    disabled={generating} onChange={e => updateGenField('destination',e.target.value)}/></label>
                  <label>Trip type *<select disabled={generating} value={genForm.tripType} onChange={e => updateGenField('tripType',e.target.value)}>
                    {Object.entries(tripTypeLabels).map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select></label>
                  <label>Duration (days) *<input type="number" min={1} max={60} value={genForm.durationDays} disabled={generating} onChange={e => updateGenField('durationDays',e.target.value)}/></label>
                  <label>Sub-brand<select disabled={generating} value={genForm.subBrand} onChange={e => updateGenField('subBrand',e.target.value)}>
                    {Object.entries(subBrandLabels).map(([id,label]) => <option key={id} value={id}>{label}</option>)}</select></label>
                  {audienceField}
                </div>}
                <section className="dg-palette">
                  <span className="dg-tag dg-suggestion">{themeSelectionManual || customColorsEnabled ? 'Chosen by you' : 'AI suggestion'}</span>
                  <small><Sparkles size={13}/> AI-generated template</small><h3>Pick a palette</h3>
                  <p>The suggestion follows the destination until you choose another.</p>
                  <div className="dg-choices">{themeChoices.map(({id,label,theme,description}) =>
                    <button key={id} className="dg-choice" aria-pressed={genForm.themeId === id} disabled={generating} onClick={() => handleThemeChoice(id)}>
                      <span className="dg-preview" style={{backgroundImage:paletteGradient(theme)}}>{genForm.themeId === id && <Check size={24}/>}</span>
                      <strong>{label}{id === suggestedTheme.id && <span className="dg-tag">AI</span>}</strong>
                      <span>{description}</span><span className="dg-bars">{[theme.brandColor,theme.accentColor,theme.softBg,theme.lightBg].map((color,i) => <i key={i} style={{background:color}}/>)}</span>
                    </button>)}</div>
                  <label className="dg-toggle"><span><strong>Use custom colours</strong><span>Adjust the palette colours for this draft.</span></span>
                    <input type="checkbox" checked={customColorsEnabled} disabled={generating} onChange={e => handleCustomColorsToggle(e.target.checked)}/></label>
                  {customColorsEnabled && <>
                    <div className="dg-colors">{['brandColor','darkColor','accentColor'].map(key => renderColorField(THEME_COLOR_FIELDS.find(f => f.key === key)))}</div>
                    <details><summary>More colours</summary><div className="dg-colors">{THEME_COLOR_FIELDS.filter(f => !['brandColor','darkColor','accentColor'].includes(f.key)).map(renderColorField)}</div></details>
                    <button disabled={generating} onClick={() => setCustomTheme(createThemeDraft(activeThemeChoice.theme))}>Reset colors</button>
                  </>}
                </section>
              </div>
              <footer className="dg-footer">
                {genError && <div role="alert">{genError}</div>}
                <span>{tripLandingPageContext ? `Trip details come from ${tripCode || 'the selected trip'}` : 'Fill in the trip details, then generate a draft'}</span>
                <div className="dg-buttons"><button disabled={generating} onClick={dismissGenerator}>Cancel</button>
                  <button className="dg-primary" disabled={generating} aria-busy={generating} onClick={handleGenerate}>
                    {generating ? <span role="status" aria-label="Generating landing page"><LoaderCircle size={17}/></span> : <Sparkles size={15}/>}
                    {generating ? 'Generating draft' : 'Generate draft'}
                  </button></div>
              </footer>
            </>}
          </section>
        </div>, document.body)}
        
      {/* Create Page Modal */}
      {showTemplatePicker && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-page-modal-title"
          style={{ position: 'fixed', inset: 0, background: 'var(--overlay-bg)', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200, padding: '1rem' }}
          onClick={(e) => { if (e.target === e.currentTarget && !generating) setShowTemplatePicker(false); }}
        >
          <div className="card" style={{ ...cardSurfaceStyle, padding: '2rem', width: '840px', maxWidth: '94vw', maxHeight: '88vh', overflowY: 'auto' }}>
            <h3 id="create-page-modal-title" style={{ fontWeight: 'bold', marginBottom: '0.4rem', fontSize: '1.25rem' }}>Choose a page type</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '1.25rem' }}>
              Pick a pre-trip marketing page to showcase live trips, diagnostics, and PDFs, or create a confirmed-trip page for a locked departure.
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', gap: '1rem' }}>
              <button
                type="button"
                onClick={() => handleCreate('marketing')}
                className="card"
                style={{ display: 'none' }}
                onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'rgba(59, 130, 246, 0.45)'; e.currentTarget.style.transform = 'translateY(-1px)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'rgba(59, 130, 246, 0.18)'; e.currentTarget.style.transform = 'translateY(0)'; }}
                aria-label="Create marketing page"
              >
                <div style={{ width: '100%', height: '88px', borderRadius: '14px', background: 'linear-gradient(135deg, rgba(59,130,246,0.18), rgba(13,148,136,0.16))', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Globe size={30} style={{ color: 'var(--accent-color)' }} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
                  <h4 style={{ fontWeight: 700, margin: 0, fontSize: '1rem' }}>Marketing Page</h4>
                  <span style={{ fontSize: '0.68rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: '#2563eb', background: 'rgba(37, 99, 235, 0.12)', padding: '0.18rem 0.45rem', borderRadius: 999, fontWeight: 700 }}>Before trip confirmed</span>
                </div>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', margin: 0, lineHeight: 1.5 }}>
                  Overview of ongoing and completed trips, plus quick access to the diagnostic form and TMC catalogue PDFs.
                </p>
              </button>

              <div
                className="card"
                style={{ padding: '1.2rem', border: '1px solid rgba(184, 137, 59, 0.2)', background: 'linear-gradient(180deg, rgba(184,137,59,0.12), rgba(15, 23, 42, 0.02))', textAlign: 'left', display: 'flex', flexDirection: 'column', gap: '0.9rem', transition: 'all 0.2s' }}
                onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'rgba(184, 137, 59, 0.48)'; e.currentTarget.style.transform = 'translateY(-1px)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'rgba(184, 137, 59, 0.2)'; e.currentTarget.style.transform = 'translateY(0)'; }}
              >
                <button
                  type="button"
                  onClick={openGenerateModalFromConfirmedTrip}
                  style={{ width: '100%', border: 'none', background: 'transparent', padding: 0, textAlign: 'left', cursor: 'pointer', color: 'inherit', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}
                  aria-label="Open confirmed trip AI flow"
                >
                  <div style={{ width: '100%', height: '88px', borderRadius: '14px', background: 'linear-gradient(135deg, rgba(184,137,59,0.2), rgba(192,57,43,0.14))', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <Sparkles size={30} style={{ color: '#b8893b' }} />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
                    <h4 style={{ fontWeight: 700, margin: 0, fontSize: '1rem' }}>Confirmed Trip Landing Page</h4>
                    <span style={{ fontSize: '0.68rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: '#b8893b', background: 'rgba(184, 137, 59, 0.12)', padding: '0.18rem 0.45rem', borderRadius: 999, fontWeight: 700 }}>Trip linked</span>
                  </div>
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', margin: 0, lineHeight: 1.5 }}>
                    Open the AI draft flow for a confirmed trip.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={openGenerateModalFromConfirmedTrip}
                  aria-label="Open AI-generated template"
                  style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.46rem 0.72rem', borderRadius: 999, border: '1px solid rgba(184, 137, 59, 0.32)', background: 'rgba(184, 137, 59, 0.08)', color: '#b8893b', fontWeight: 700, fontSize: '0.75rem', letterSpacing: '0.02em', cursor: 'pointer' }}
                >
                  <Sparkles size={13} /> AI-generated template
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '1.5rem' }}>
              <button onClick={() => setShowTemplatePicker(false)} style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </IconTooltipScope>
  );
}
