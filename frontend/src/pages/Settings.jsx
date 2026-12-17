import { formatDateMedium } from '../utils/date';
import SearchableSelect from "../components/ui/SearchableSelect";
import React, { useState, useEffect, useContext, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import {
  UserPlus,
  Trash2,
  Key,
  Sun,
  Moon,
  Plus,
  Building2,
  Image as ImageIcon,
  Palette,
  Monitor,
  Mail,
  FileSignature,
  Bell,
  Zap,
  Settings2,
  Eye,
  EyeOff,
  Check,
  X,
  Loader,
  PhoneCall,
  CreditCard,
  ArrowRight,
  Stethoscope,
  Sliders,
  Bot,
  Globe2,
  Server,
  Copy,
} from "lucide-react";
import { fetchApi, getAuthToken } from "../utils/api";
import { useNotify } from "../utils/notify";
import { usePermissions } from "../hooks/usePermissions";
import { ThemeContext, AuthContext } from "../App";
import PasswordInput from "../components/PasswordInput";
import LeadSourceAllowlistCard from "../components/LeadSourceAllowlistCard";
import WebhookSigningCredential from "../components/WebhookSigningCredential";
import OrganizationAiSettingsCard from "../components/OrganizationAiSettingsCard";
import WhatsAppMetaConfigCard from "../components/WhatsAppMetaConfigCard";
import RoleHistoryDialog from "../components/RoleHistoryDialog";
import { SUB_BRAND_IDS, subBrandShortLabel, subBrandBackground } from "../utils/travelSubBrand";
import { useActiveSubBrand } from "../utils/subBrand";
import { useEffectiveBrand, invalidateEffectiveBrandCache } from "../hooks/useEffectiveBrand";
import ProductTourSettings from "../components/ProductTourSettings";
import GoogleMapsSettingsCard from "../components/GoogleMapsSettingsCard";
import TwilioSettingsCard from "../components/TwilioSettingsCard";
import { buildGenericTrackingCookieSetupCode, normalizeTrackingCookieDomain } from "../utils/webForms";
import SettingsWorkspace, { SettingsSection } from "../components/settings/SettingsWorkspace";
import MySubscription from "../components/settings/MySubscription";
import SettingsHelp from "../components/settings/SettingsHelp";
import PageHeaderInfo from '../components/PageHeaderInfo';
import TravelIntegrationTiles from "../components/settings/TravelIntegrationTiles";
import NotificationEmailCcSettings from "../components/NotificationEmailCcSettings";
import GenericBillingSettingsCard from "../components/settings/GenericBillingSettingsCard";

// #391: single source of truth for the default brand color so the color
// picker swatch, the placeholder hint, and the color actually applied
// when no brand color is set all match. Mirrors --accent-color in
// index.css.
const DEFAULT_CALLIFIED_BASE_URL = "https://app.callified.ai";
const WORKSPACE_TIMEZONES = [...new Set([
  "UTC", "Asia/Kolkata",
  ...(Intl.supportedValuesOf?.("timeZone") || ["Asia/Dubai", "Europe/London", "America/New_York", "America/Los_Angeles", "Australia/Sydney"])
    .filter((zone) => zone !== "Asia/Calcutta"),
])];
const DEFAULT_BRAND_COLOR = "#3b82f6";
const DEFAULT_TRANSFER_PORT = { ftp: 21, ftps: 21, sftp: 22 };

function LandingSitesSettingsCard() {
  const [config, setConfig] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    fetchApi('/api/landing-sites/config', { silent: true })
      .then(setConfig)
      .catch((err) => setError(err?.message || 'Could not load landing-site configuration.'));
  }, []);
  return (
    <div className="card" style={{ padding: 'clamp(1.25rem, 3vw, 2rem)' }} data-testid="landing-sites-settings-card">
      <h3 style={{ fontSize: '1.25rem', fontWeight: 600, marginBottom: '0.6rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <Globe2 size={20} color="var(--accent-color)" /> Landing Sites
      </h3>
      <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem', marginBottom: '1rem' }}>
        Generic landing-site generation uses the organization AI provider below and Pexels for campaign imagery. Secrets are read server-side and are never exposed in the browser.
      </p>
      {error ? <p style={{ color: 'var(--danger-color)', fontSize: '0.85rem' }}>{error}</p> : config && (
        <div style={{ display: 'grid', gap: '0.55rem', fontSize: '0.85rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem' }}><span>AI generation</span><strong style={{ color: config.aiConfigured ? '#059669' : '#d97706' }}>{config.aiConfigured ? 'Configured' : 'Needs configuration'}</strong></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem' }}><span>Pexels images</span><strong style={{ color: config.pexelsConfigured ? '#059669' : '#d97706' }}>{config.pexelsConfigured ? 'Configured' : 'Missing backend key'}</strong></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem' }}><span>Image source</span><strong>{config.imageProvider}</strong></div>
        </div>
      )}
      <p style={{ color: 'var(--text-secondary)', fontSize: '0.78rem', marginTop: '1rem', marginBottom: 0 }}>
        Configure tenant AI access in AI Settings. Configure <code>PEXELS_API_KEY</code> in the backend environment before publishing image-rich pages.
      </p>
    </div>
  );
}

export default function Settings() {
  const notify = useNotify();
  const { theme, setTheme, toggleTheme } = useContext(ThemeContext);
  const { tenant: ctxTenant, setTenant, user: ctxUser } = useContext(AuthContext);
  const { permissions: permissionKeys, isOwner, hasPermission, isReady: permissionsReady } = usePermissions();

  // Branding refactor (2026-07-08): the Branding card follows whichever
  // sub-brand is currently selected in the sidebar dropdown — travel
  // tenants only; non-travel tenants always get activeSubBrand=null (the
  // context defaults to null anyway when unmounted, so this is a no-op
  // there) and the card behaves exactly as it always has (Tenant.logoUrl /
  // brandColor, edited via /api/wellness/branding*).
  const { activeSubBrand } = useActiveSubBrand();
  const brandingSubBrand = ctxTenant?.vertical === "travel" ? activeSubBrand : null;
  // Callified AI calling is a generic-CRM-only integration.
  // Treat an explicitly identified tenant as Generic CRM. Keeping the
  // undefined-context fallback non-generic preserves the legacy settings
  // contract used while tenant context is still loading (and by isolated
  // consumers/tests).
  // Before the tenant request resolves, keep the generic settings surface
  // mounted. This also prevents generic-only controls (including Callified)
  // from disappearing during the initial render.
  const isGenericVertical = !ctxTenant || !ctxTenant.vertical || ctxTenant.vertical === "generic";
  const supportsOrganizationTimezone = isGenericVertical || ctxTenant?.vertical === "wellness";
  const supportsTenantSendGrid = isGenericVertical || ["travel", "wellness"].includes(ctxTenant?.vertical);
  const emailProviderEndpoint = isGenericVertical
    ? "/api/generic/email-provider"
    : ctxTenant?.vertical === "wellness" ? "/api/wellness/email-provider" : "/api/travel/email-provider";
  const emailProviderScopeRef = useRef(null);
  emailProviderScopeRef.current = `${ctxTenant?.id ?? "pending"}:${emailProviderEndpoint}`;
  const emailProviderCrmLabel = isGenericVertical ? "Generic CRM" : ctxTenant?.vertical === "wellness" ? "Wellness CRM" : "Travel CRM";
  const hasSettingsWorkspace = ["generic", "travel", "wellness"].includes(ctxTenant?.vertical);
  const canManageSettings = hasPermission("settings", "manage");
  const canManageEmailRecipients = ctxTenant?.vertical === "wellness"
    ? permissionsReady && canManageSettings
    : ctxUser?.role === "ADMIN";
  const canSeeRecoverySection =
    hasPermission("roles", "read") || canManageSettings;
  const canViewTenantSettings = !permissionsReady || !ctxUser || isOwner
    || hasPermission("settings", "read")
    || canManageSettings;
  const canUseNotificationSettings = !permissionsReady || !ctxUser
    || hasPermission("notification_settings", "read");
  const configuredSettingsSurfaces = permissionKeys
    .filter((key) => key.startsWith("settings_sections."))
    .map((key) => key.slice("settings_sections.".length));
  const hasSectionConfiguration = configuredSettingsSurfaces.length > 0;
  // Once a role has nested Settings configuration, that list is authoritative
  // in every vertical. The role may still need settings.manage for save APIs,
  // but that broad action must not make unselected sections visible again.
  const hasExplicitSectionConfiguration = hasSectionConfiguration;
  const hasFullSettingsWorkspace = isOwner
    || (!hasExplicitSectionConfiguration && (
      canManageSettings
      || (canViewTenantSettings && !hasSectionConfiguration)
    ));
  const allowedSettingsSurfaces = hasFullSettingsWorkspace ? null : [
    ...configuredSettingsSurfaces,
    ...(ctxUser?.role === "ADMIN" ? ["my_subscription"] : []),
    ...(isGenericVertical && canManageSettings ? ["billing"] : []),
    ...(!hasExplicitSectionConfiguration && canUseNotificationSettings ? ["notification_settings"] : []),
    ...(!hasExplicitSectionConfiguration && canSeeRecoverySection ? ["role_recovery"] : []),
  ];
  const canUseGeneralSurface = hasFullSettingsWorkspace || configuredSettingsSurfaces.includes("general");
  const canUseBrandingSurface = hasFullSettingsWorkspace || configuredSettingsSurfaces.includes("branding");
  const canUseIntegrationsSurface = hasFullSettingsWorkspace || configuredSettingsSurfaces.includes("integrations");
  // Only `reload` is consumed here (busts the shared cache Sidebar also
  // reads from after a save/delete) — the card displays the brand's OWN
  // values via `branding` state, not the fallback-resolved `effective`.
  const { reload: reloadEffectiveBrand } = useEffectiveBrand(brandingSubBrand, ctxTenant?.id);

  // ── Role Recovery section ────────────────────────────────────────
  // Lockout-scenario recovery surface. Reuses the existing /api/roles
  // listing + /api/roles/:id/permissions/versions + /restore endpoints.
  // The OR-gate on those routes (roles.* OR settings.manage) means
  // this section works even after `roles.read` is lost — admins who
  // can administer settings can recover RBAC through here without
  // needing to first restore `roles.read`. See routes/roles.js +
  // backend/middleware/requirePermission.js requireAnyPermission().
  const [recoveryRoles, setRecoveryRoles] = useState([]);
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const [recoveryDialogRole, setRecoveryDialogRole] = useState(null);
  // Role Recovery pagination — 10 roles per page, paginated server-side
  // via GET /api/roles?page=&limit=.
  const RECOVERY_PAGE_SIZE = 10;
  const [recoveryPage, setRecoveryPage] = useState(1);
  const [recoveryTotal, setRecoveryTotal] = useState(0);
  const [recoveryTotalPages, setRecoveryTotalPages] = useState(1);
  const recoveryRequestId = useRef(0);
  const [inviteRoles, setInviteRoles] = useState([]);
  const [inviteRolesLoading, setInviteRolesLoading] = useState(true);
  const [inviteRolesError, setInviteRolesError] = useState("");
  const inviteRolesRequestId = useRef(0);
  const [newUser, setNewUser] = useState({
    name: "",
    email: "",
    password: "",
    rbacRoleId: "",
  });
  // Restore button visibility — gated on the same OR-pair the
  // backend POST /restore endpoint enforces. settings.manage admins
  // can restore even if they don't hold roles.manage (the recovery
  // path). roles.manage admins keep the same restore power they had
  // inside the Roles & Permissions page.
  const canRecover =
    hasPermission("roles", "manage") || canManageSettings;
  const loadRecoveryRoles = async (page = recoveryPage) => {
    const requestId = ++recoveryRequestId.current;
    setRecoveryLoading(true);
    setRecoveryError("");
    try {
      const res = await fetchApi(
        `/api/roles?page=${page}&limit=${RECOVERY_PAGE_SIZE}`,
      );
      if (requestId !== recoveryRequestId.current) return;
      setRecoveryRoles(Array.isArray(res?.roles) ? res.roles : []);
      const pagination = res?.pagination;
      if (pagination) {
        setRecoveryTotal(Number(pagination.total) || 0);
        setRecoveryTotalPages(Number(pagination.totalPages) || 0);
      } else {
        setRecoveryTotal(Array.isArray(res?.roles) ? res.roles.length : 0);
        setRecoveryTotalPages(1);
      }
    } catch (err) {
      if (requestId !== recoveryRequestId.current) return;
      setRecoveryError(err.message || "Could not load roles");
    } finally {
      if (requestId === recoveryRequestId.current) setRecoveryLoading(false);
    }
  };
  useEffect(() => {
    if (canSeeRecoverySection) loadRecoveryRoles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canSeeRecoverySection, recoveryPage]);
  const loadInviteRoles = useCallback(async () => {
    const requestId = ++inviteRolesRequestId.current;
    setInviteRolesLoading(true);
    setInviteRolesError("");
    try {
      const res = await fetchApi("/api/roles");
      if (requestId !== inviteRolesRequestId.current) return;
      const staffRoles = (Array.isArray(res?.roles) ? res.roles : []).filter(
        (role) =>
          role?.id != null &&
          role.userType === "STAFF" &&
          role.isActive !== false,
      );
      setInviteRoles(staffRoles);
      setNewUser((current) => {
        if (
          staffRoles.some(
            (role) => String(role.id) === String(current.rbacRoleId),
          )
        ) {
          return current;
        }
        const defaultRole =
          staffRoles.find((role) => role.key === "USER") || staffRoles[0];
        return { ...current, rbacRoleId: defaultRole ? String(defaultRole.id) : "" };
      });
    } catch (err) {
      if (requestId !== inviteRolesRequestId.current) return;
      setInviteRolesError(err.message || "Could not load organization roles.");
    } finally {
      if (requestId === inviteRolesRequestId.current) setInviteRolesLoading(false);
    }
  }, []);
  useEffect(() => {
    loadInviteRoles();
  }, [loadInviteRoles, ctxTenant?.id, ctxTenant?.vertical]);
  const [tenant, setTenantState] = useState(ctxTenant || null);
  const [tenantSaving, setTenantSaving] = useState(false);
  const [externalReviewUrl, setExternalReviewUrl] = useState("");
  const [companyProfile, setCompanyProfile] = useState({ address: "", gstin: "" });
  const [promotionalWebsite, setPromotionalWebsite] = useState("");
  const [promotionalSftp, setPromotionalSftp] = useState({
    protocol: "sftp",
    host: "",
    port: 22,
    username: "",
    password: "",
    privateKey: "",
    passphrase: "",
    hostKeyFingerprint: "",
    remotePath: "/",
  });
  const [promotionalWebsiteLoading, setPromotionalWebsiteLoading] = useState(false);
  const [promotionalWebsiteSaving, setPromotionalWebsiteSaving] = useState(false);
  const [promotionalWebsiteTesting, setPromotionalWebsiteTesting] = useState(false);
  const [promotionalWebsiteStatus, setPromotionalWebsiteStatus] = useState(null);
  const [travelEmail, setTravelEmail] = useState({ apiKey: "", fromEmail: "", fromName: "" });
  const [travelEmailStatus, setTravelEmailStatus] = useState(undefined);
  const [travelEmailLoading, setTravelEmailLoading] = useState(false);
  const [travelEmailSaving, setTravelEmailSaving] = useState(false);
  const [travelEmailRemoving, setTravelEmailRemoving] = useState(false);
  const [showTravelEmailKey, setShowTravelEmailKey] = useState(false);
  const hasEmailProviderChanges = Boolean(travelEmail.apiKey.trim())
    || travelEmail.fromEmail.trim() !== String(travelEmailStatus?.fromEmail || "").trim()
    || travelEmail.fromName.trim() !== String(travelEmailStatus?.fromName || "").trim();
  // #611: email-message retention toggle. Industry-default ON for any CRM
  // that claims to track customer comms. Pre-fix the default was OFF, sent
  // emails vanished, Sent folder stayed empty, threading broke.
  const [emailRetentionSaving, setEmailRetentionSaving] = useState(false);
  // Branding (logo + brand color + theme color) — backed by /api/wellness/branding
  const [branding, setBranding] = useState({ logoUrl: null, brandColor: "", themeColor: "" });
  const [brandingSaving, setBrandingSaving] = useState(false);
  const [themeColorSaving, setThemeColorSaving] = useState(false);
  // Logo upload UX: pick a file → preview it locally → click "Save logo"
  // to actually upload. Previously the upload fired on file-pick which
  // gave no way to review before commit + no preview of the picked file.
  const [stagedLogo, setStagedLogo] = useState(null); // File or null
  const [stagedPreviewUrl, setStagedPreviewUrl] = useState(null);
  const [logoBroken, setLogoBroken] = useState(false);
  const logoInputRef = useRef(null);
  const [logoUploading, setLogoUploading] = useState(false);
  const [brandingMsg, setBrandingMsg] = useState("");
  // Multi-brand (BrandKit) — travel-vertical only. "Your Brands" list below
  // the default-brand card, backed by the existing /api/brand-kits CRUD
  // (same system /admin/brand-kits already manages). Settings only ever
  // touches the ACTIVE kit per sub-brand; version history / advanced fields
  // stay on the dedicated admin page.
  const [brandKits, setBrandKits] = useState([]);
  const [brandKitsLoading, setBrandKitsLoading] = useState(false);
  const [showAddBrand, setShowAddBrand] = useState(false);
  const [addBrandForm, setAddBrandForm] = useState({ subBrand: "", logoUrl: "", primaryColor: "" });
  const [addBrandFile, setAddBrandFile] = useState(null);
  const [addBrandFilePreviewUrl, setAddBrandFilePreviewUrl] = useState(null);
  const pickAddBrandFile = (file) => {
    if (addBrandFilePreviewUrl) URL.revokeObjectURL(addBrandFilePreviewUrl);
    setAddBrandFile(file || null);
    setAddBrandFilePreviewUrl(file ? URL.createObjectURL(file) : null);
  };
  const [addBrandSaving, setAddBrandSaving] = useState(false);
  const [addBrandError, setAddBrandError] = useState("");
  // AdsGPT configuration
  const [adsgptLogin, setAdsgptLogin] = useState("");
  const [adsgptConnection, setAdsgptConnection] = useState({ ready: null, loading: true });
  const [cardConnections, setCardConnections] = useState({
    maps: { ready: null, loading: true },
    twilio: { ready: null, loading: true },
    whatsapp: { ready: null, loading: true },
  });
  const reportMapsConnection = useCallback((status) => setCardConnections((current) => ({ ...current, maps: status })), []);
  const reportTwilioConnection = useCallback((status) => setCardConnections((current) => ({ ...current, twilio: status })), []);
  const reportWhatsAppConnection = useCallback((status) => setCardConnections((current) => ({ ...current, whatsapp: status })), []);
  const [adsgptSaving, setAdsgptSaving] = useState(false);
  const [adsgptMsg, setAdsgptMsg] = useState("");
  // Callified integration
  const [callifiedApiKey, setCallifiedApiKey] = useState("");
  const [callifiedEmail, setCallifiedEmail] = useState("");
  const [callifiedPassword, setCallifiedPassword] = useState("");
  const [callifiedBaseUrl, setCallifiedBaseUrl] = useState(DEFAULT_CALLIFIED_BASE_URL);
  const [callifiedWebhookSecret, setCallifiedWebhookSecret] = useState("");
  const [callifiedShowKey, setCallifiedShowKey] = useState(false);
  const [callifiedShowPassword, setCallifiedShowPassword] = useState(false);
  const [callifiedShowWebhookSecret, setCallifiedShowWebhookSecret] = useState(false);
  const [callifiedLoading, setCallifiedLoading] = useState(true);
  const [callifiedSaving, setCallifiedSaving] = useState(false);
  const [callifiedConnected, setCallifiedConnected] = useState(false);
  const [callifiedStatusKnown, setCallifiedStatusKnown] = useState(false);
  const [callifiedMsg, setCallifiedMsg] = useState("");
  const [callifiedUpdatedAt, setCallifiedUpdatedAt] = useState(null);
  const [callifiedDirty, setCallifiedDirty] = useState(false);
  const MASKED_CALLIFIED_KEY = "••••••••••••••••";
  const isCallifiedKeyMasked = callifiedApiKey === MASKED_CALLIFIED_KEY;
  const leadSourceTenantId = tenant?.id ?? ctxTenant?.id ?? null;

  useEffect(() => {
    if (canUseGeneralSurface) {
      fetchApi("/api/tenant-settings/travel.externalReviewUrl", { silent: true })
        .then((res) => setExternalReviewUrl(res?.value || ""))
        .catch(() => {
          /* tenant setting may not be reachable */
        });
      if (ctxTenant?.vertical === "travel") fetchApi("/api/travel/company-profile", { silent: true }).then((res) => {
        setCompanyProfile({ address: res?.companyProfile?.address || "", gstin: res?.companyProfile?.gstin || "" });
      }).catch(() => {});
      fetchApi("/api/tenants/current", { silent: true })
        .then((res) => {
          setTenantState(res);
          if (setTenant) setTenant(res);
        })
        .catch(() => {
          /* tenant endpoint may not be reachable */
        });
    }
    // Branding lives under /api/wellness/branding (works for any tenant — only the
    // sidebar conditionally surfaces it on wellness verticals today).
    if (canUseBrandingSurface) {
      fetchApi("/api/wellness/branding", { silent: true })
        .then((res) =>
          setBranding({
            logoUrl: res.logoUrl || null,
            brandColor: res.brandColor || "",
            themeColor: res.themeColor || "",
          }),
        )
        .catch(() => {
          /* branding endpoint may be unavailable for non-wellness tenants */
        });
    }
    // Fetch AdsGPT login configuration
    if (canUseIntegrationsSurface) {
      fetchApi("/api/integrations/adsgpt/config", { silent: true })
        .then((res) => {
          setAdsgptLogin(res.adsgptLogin || "");
          setAdsgptConnection({ ready: typeof res.configured === "boolean" ? res.configured : Boolean(res.adsgptLogin?.trim()), loading: false });
        })
        .catch(() => {
          setAdsgptConnection({ ready: null, loading: false });
          /* adsgpt config may not be available */
        });
    }
  }, [canUseBrandingSurface, canUseGeneralSurface, canUseIntegrationsSurface, setTenant]);

  useEffect(() => {
    if (!canUseIntegrationsSurface) return undefined;
    // Fetch Callified integration status for all verticals; only base URL is
    // pre-filled. Sensitive values (API key, email, password, webhook secret) are
    // not restored into the form to avoid accidentally exposing them via the eye
    // toggle; the API key field shows a masked sentinel when a key is saved.
    fetchApi("/api/integrations/callified/config", { silent: true })
      .then((config) => {
        setCallifiedStatusKnown(typeof config?.isActive === "boolean");
        if (config) {
          setCallifiedConnected(!!config.isActive);
          setCallifiedUpdatedAt(config.updatedAt || null);
          const savedBaseUrl = config.isActive ? config.baseUrl?.trim() : "";
          setCallifiedBaseUrl(savedBaseUrl || DEFAULT_CALLIFIED_BASE_URL);
          setCallifiedApiKey(config.apiKey || "");
          // Do not pre-fill email/password/webhookSecret from the DB; keep them blank.
        }
        setCallifiedLoading(false);
      })
      .catch(() => setCallifiedLoading(false));
  }, [canUseIntegrationsSurface, isGenericVertical]);

  useEffect(() => {
    if (ctxTenant?.vertical !== "travel" || ctxUser?.role !== "ADMIN" || !canManageSettings) return undefined;
    setPromotionalWebsiteLoading(true);
    fetchApi("/api/travel/promotional-website")
      .then((res) => {
        setPromotionalWebsite(res?.websiteUrl || "");
        const protocol = res?.sftp?.protocol || "sftp";
        setPromotionalSftp((current) => ({
          ...current,
          protocol,
          host: res?.sftp?.host || "",
          port: res?.sftp?.port || DEFAULT_TRANSFER_PORT[protocol] || 22,
          username: res?.sftp?.username || "",
          hostKeyFingerprint: res?.sftp?.hostKeyFingerprint || "",
          remotePath: res?.sftp?.remotePath || "/",
        }));
        setPromotionalWebsiteStatus(res?.configured ? "configured" : null);
      })
      .catch(() => setPromotionalWebsiteStatus(null))
      .finally(() => setPromotionalWebsiteLoading(false));
  }, [ctxTenant?.vertical, ctxUser?.role, canManageSettings]);

  useEffect(() => {
    if (!supportsTenantSendGrid || ctxUser?.role !== "ADMIN" || !canManageSettings) {
      setTravelEmailStatus(undefined);
      setTravelEmail({ apiKey: "", fromEmail: "", fromName: "" });
      setShowTravelEmailKey(false);
      setTravelEmailLoading(false);
      setTravelEmailSaving(false);
      setTravelEmailRemoving(false);
      return undefined;
    }
    let active = true;
    setTravelEmailLoading(true);
    setTravelEmailStatus(undefined);
    setTravelEmail({ apiKey: "", fromEmail: "", fromName: "" });
    setShowTravelEmailKey(false);
    fetchApi(emailProviderEndpoint)
      .then((status) => {
        if (!active) return;
        setTravelEmailStatus(status || null);
        setTravelEmail((current) => ({
          ...current,
          apiKey: "",
          fromEmail: status?.fromEmail || "",
          fromName: status?.fromName || "",
        }));
      })
      .catch(() => {
        if (active) setTravelEmailStatus(null);
      })
      .finally(() => {
        if (active) setTravelEmailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [supportsTenantSendGrid, emailProviderEndpoint, ctxTenant?.id, ctxUser?.role, canManageSettings]);

  // Multi-brand (BrandKit) list — travel vertical only (sub-brands are a
  // travel-only concept; generic/wellness tenants only ever have the
  // tenant-wide default kit, which the Branding card above already covers).
  const loadBrandKits = () => {
    setBrandKitsLoading(true);
    fetchApi("/api/brand-kits?isActive=true", { silent: true })
      .then((res) => setBrandKits(Array.isArray(res?.brandKits) ? res.brandKits : []))
      .catch(() => setBrandKits([]))
      .finally(() => setBrandKitsLoading(false));
  };

  useEffect(() => {
    if (canUseBrandingSurface && ctxTenant?.vertical === "travel") loadBrandKits();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canUseBrandingSurface, ctxTenant?.vertical]);

  // The BrandKit row (if any) for whichever sub-brand is currently active —
  // this drives what the Branding card shows/edits when brandingSubBrand is
  // set. Sourced from the same brandKits list "Your Brands" already loads
  // (no extra fetch); its OWN logoUrl/primaryColor (not the fallback-
  // resolved effectiveBrand) are what "Save" should read/write, so an
  // unmodified save never accidentally writes a borrowed fallback value
  // onto this sub-brand.
  const activeBrandKitRow = brandingSubBrand
    ? brandKits.find((k) => k.subBrand === brandingSubBrand) || null
    : null;

  // Sync the editable branding fields whenever the selected brand changes
  // (dropdown switch, or the kit list finishes loading). Default-brand mode
  // (brandingSubBrand null) is untouched — it keeps loading from
  // /api/wellness/branding, exactly as before.
  useEffect(() => {
    if (!brandingSubBrand) return; // default-brand fetch effect handles this case
    setBranding({
      logoUrl: activeBrandKitRow?.logoUrl || null,
      brandColor: activeBrandKitRow?.primaryColor || "",
      themeColor: "",
    });
    setLogoBroken(false);
    setBrandingMsg("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brandingSubBrand, activeBrandKitRow?.id, activeBrandKitRow?.logoUrl, activeBrandKitRow?.primaryColor]);

  // Stage a picked file locally — render a preview, wait for the user to
  // hit "Save logo" before doing the actual upload. URL.createObjectURL
  // returns a blob: URL we must revoke when replacing or unmounting to
  // avoid leaking the blob.
  const handlePickLogo = (e) => {
    const file = e.target.files && e.target.files[0];
    // Reset the input so picking the same file twice fires onChange again.
    if (e.target) e.target.value = "";
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      setBrandingMsg("Image too large — max 20 MB.");
      return;
    }
    if (stagedPreviewUrl) URL.revokeObjectURL(stagedPreviewUrl);
    setStagedLogo(file);
    setStagedPreviewUrl(URL.createObjectURL(file));
    setBrandingMsg("");
  };

  const cancelStagedLogo = () => {
    if (stagedPreviewUrl) URL.revokeObjectURL(stagedPreviewUrl);
    setStagedLogo(null);
    setStagedPreviewUrl(null);
    setBrandingMsg("");
  };

  // Create-or-update the active sub-brand's BrandKit row with a patch of
  // asset fields. Shared by the logo save/delete and color save paths below
  // so there's exactly one place that knows "POST when no kit exists yet,
  // PUT when one does."
  const upsertActiveBrandKit = async (patch) => {
    if (activeBrandKitRow) {
      return fetchApi(`/api/brand-kits/${activeBrandKitRow.id}`, {
        method: "PUT",
        body: JSON.stringify(patch),
      });
    }
    return fetchApi("/api/brand-kits", {
      method: "POST",
      body: JSON.stringify({ subBrand: brandingSubBrand, isActive: true, ...patch }),
    });
  };

  const handleSaveLogo = async () => {
    if (!stagedLogo) return;
    setLogoUploading(true);
    setBrandingMsg("");
    try {
      let logoUrl;
      if (brandingSubBrand) {
        const fd = new FormData();
        fd.append("file", stagedLogo);
        fd.append("assetType", "logo");
        fd.append("subBrand", brandingSubBrand);
        const uploadRes = await fetchApi("/api/brand-kits/upload", { method: "POST", body: fd });
        logoUrl = uploadRes?.url || null;
        await upsertActiveBrandKit({ logoUrl });
        loadBrandKits();
        reloadEffectiveBrand();
      } else {
        const fd = new FormData();
        fd.append("logo", stagedLogo);
        const token = getAuthToken();
        const resp = await fetch("/api/wellness/branding/logo", {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body: fd,
        });
        const json = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(json.error || "Upload failed");
        logoUrl = json.logoUrl;
        // Reflect into sidebar instantly
        if (setTenant && ctxTenant) setTenant({ ...ctxTenant, logoUrl });
        reloadEffectiveBrand();
      }
      setBranding((b) => ({ ...b, logoUrl }));
      setLogoBroken(false);
      setBrandingMsg("Logo updated.");
      cancelStagedLogo();
    } catch (err) {
      setBrandingMsg(err?.body?.error || err?.message || "Logo upload failed");
    } finally {
      setLogoUploading(false);
    }
  };

  // Delete Logo (2026-07-08) — clears the current brand's logo (BrandKit.logoUrl
  // for a sub-brand, or Tenant.logoUrl for the default brand) and removes the
  // underlying file from S3/disk. Immediately falls back to whatever the next
  // link in the chain resolves to (default brand → system logo) with no
  // reload — reloadEffectiveBrand() busts the shared cache Sidebar reads too.
  const [logoDeleting, setLogoDeleting] = useState(false);
  const handleDeleteLogo = async () => {
    if (!branding.logoUrl) return;
    const ok = await notify.confirm("Delete this logo? This removes the file permanently.");
    if (!ok) return;
    setLogoDeleting(true);
    setBrandingMsg("");
    try {
      if (brandingSubBrand && activeBrandKitRow) {
        await fetchApi(`/api/brand-kits/${activeBrandKitRow.id}/logo`, { method: "DELETE" });
        loadBrandKits();
      } else if (!brandingSubBrand) {
        await fetchApi("/api/wellness/branding/logo", { method: "DELETE" });
        if (setTenant && ctxTenant) setTenant({ ...ctxTenant, logoUrl: null });
      }
      setBranding((b) => ({ ...b, logoUrl: null }));
      setLogoBroken(false);
      reloadEffectiveBrand();
      setBrandingMsg("Logo deleted.");
    } catch (err) {
      setBrandingMsg(err?.body?.error || err?.message || "Failed to delete logo");
    } finally {
      setLogoDeleting(false);
    }
  };

  // Revoke the staged blob URL on unmount so we don't leak it.
  useEffect(() => {
    return () => {
      if (stagedPreviewUrl) URL.revokeObjectURL(stagedPreviewUrl);
      if (addBrandFilePreviewUrl) URL.revokeObjectURL(addBrandFilePreviewUrl);
    };
  }, []);

  const handleSaveBrandColor = async () => {
    setBrandingSaving(true);
    setBrandingMsg("");
    try {
      const value = branding.brandColor || "";
      if (value && !/^#[0-9a-fA-F]{6}$/.test(value)) {
        throw new Error("Brand color must be a 6-digit hex (e.g. #265855).");
      }
      if (brandingSubBrand) {
        const updated = await upsertActiveBrandKit({ primaryColor: value || null });
        setBranding((b) => ({ ...b, brandColor: updated?.primaryColor || "" }));
        loadBrandKits();
      } else {
        const res = await fetchApi("/api/wellness/branding/color", {
          method: "PUT",
          body: JSON.stringify({ brandColor: value || null }),
        });
        setBranding((b) => ({ ...b, brandColor: res.brandColor || "" }));
        if (setTenant && ctxTenant)
          setTenant({ ...ctxTenant, brandColor: res.brandColor || null });
      }
      reloadEffectiveBrand();
      setBrandingMsg("Brand color saved.");
    } catch (err) {
      setBrandingMsg(err?.body?.error || err?.message || "Failed to save brand color");
    } finally {
      setBrandingSaving(false);
    }
  };

  const handleSaveThemeColor = async () => {
    setThemeColorSaving(true);
    setBrandingMsg("");
    try {
      const value = branding.themeColor || "";
      if (value && !/^#[0-9a-fA-F]{6}$/.test(value)) {
        throw new Error("Theme color must be a 6-digit hex (e.g. #C9A063).");
      }
      const res = await fetchApi("/api/wellness/branding/theme-color", {
        method: "PUT",
        body: JSON.stringify({ themeColor: value || null }),
      });
      setBranding((b) => ({ ...b, themeColor: res.themeColor || "" }));
      if (setTenant && ctxTenant)
        setTenant({ ...ctxTenant, themeColor: res.themeColor || null });
      setBrandingMsg("Theme color saved.");
    } catch (err) {
      setBrandingMsg(err?.body?.error || err?.message || "Failed to save theme color");
    } finally {
      setThemeColorSaving(false);
    }
  };

  // Sub-brands that don't yet have an active BrandKit — offered in the
  // "Add Another Brand" picker. Sub-brands that already have one are edited
  // in place (same modal, pre-filled, PUT instead of POST) rather than
  // re-created.
  const brandKitSubBrands = new Set(brandKits.map((k) => k.subBrand));
  const availableSubBrands = SUB_BRAND_IDS.filter((id) => !brandKitSubBrands.has(id));

  // `editingKit` is null when adding a brand new-to-this-tenant, or the
  // existing BrandKit row when editing one that already exists.
  const [editingKit, setEditingKit] = useState(null);

  const openAddBrand = () => {
    setEditingKit(null);
    setAddBrandForm({ subBrand: availableSubBrands[0] || "", logoUrl: "", primaryColor: "" });
    pickAddBrandFile(null);
    setAddBrandError("");
    setShowAddBrand(true);
  };

  const openEditBrand = (kit) => {
    setEditingKit(kit);
    setAddBrandForm({
      subBrand: kit.subBrand,
      logoUrl: kit.logoUrl || "",
      primaryColor: kit.primaryColor || "",
    });
    pickAddBrandFile(null);
    setAddBrandError("");
    setShowAddBrand(true);
  };

  const handleAddBrandSubmit = async (e) => {
    e.preventDefault();
    if (!addBrandForm.subBrand) {
      setAddBrandError("Brand name is required.");
      return;
    }
    setAddBrandSaving(true);
    setAddBrandError("");
    try {
      let logoUrl = editingKit ? addBrandForm.logoUrl || null : null;
      if (addBrandFile) {
        const form = new FormData();
        form.append("file", addBrandFile);
        form.append("assetType", "logo");
        form.append("subBrand", addBrandForm.subBrand);
        const uploadRes = await fetchApi("/api/brand-kits/upload", {
          method: "POST",
          body: form,
        });
        logoUrl = uploadRes?.url || null;
      }
      const color = addBrandForm.primaryColor || "";
      if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) {
        throw new Error("Brand color must be a 6-digit hex (e.g. #265855).");
      }
      if (editingKit) {
        await fetchApi(`/api/brand-kits/${editingKit.id}`, {
          method: "PUT",
          body: JSON.stringify({
            logoUrl,
            primaryColor: color || null,
          }),
        });
        notify.success(`${subBrandShortLabel(addBrandForm.subBrand)} brand updated.`);
      } else {
        await fetchApi("/api/brand-kits", {
          method: "POST",
          body: JSON.stringify({
            subBrand: addBrandForm.subBrand,
            logoUrl,
            primaryColor: color || null,
            isActive: true,
          }),
        });
        notify.success(`${subBrandShortLabel(addBrandForm.subBrand)} brand added.`);
      }
      setShowAddBrand(false);
      loadBrandKits();
      invalidateEffectiveBrandCache(addBrandForm.subBrand, ctxTenant?.id);
      reloadEffectiveBrand();
    } catch (err) {
      setAddBrandError(err?.body?.error || err?.message || "Failed to save brand.");
    } finally {
      setAddBrandSaving(false);
    }
  };

  // "Set as Default" (2026-07-08) — marks a sub-brand as the tenant-wide
  // fallback (Tenant.defaultSubBrand) that every consumer surface falls back
  // to before the system default, once its own sub-brand has no branding.
  // Only one brand can be default at a time; the backend clears
  // defaultSubBrand entirely to restore old behaviour if this ever needs
  // to point back at the plain default-brand card instead of a sub-brand.
  const [settingDefaultId, setSettingDefaultId] = useState(null);
  const handleSetDefaultBrand = async (kit) => {
    setSettingDefaultId(kit.id);
    try {
      await fetchApi(`/api/brand-kits/${kit.id}/set-default`, { method: "POST" });
      setTenantState((t) => (t ? { ...t, defaultSubBrand: kit.subBrand } : t));
      if (setTenant && ctxTenant) setTenant({ ...ctxTenant, defaultSubBrand: kit.subBrand });
      invalidateEffectiveBrandCache();
      reloadEffectiveBrand();
      notify.success(`${subBrandShortLabel(kit.subBrand)} is now the default brand.`);
    } catch (err) {
      notify.error(err?.body?.error || err?.message || "Failed to set default brand.");
    } finally {
      setSettingDefaultId(null);
    }
  };

  const handleSaveTenant = async (e) => {
    e.preventDefault();
    setTenantSaving(true);
    try {
      const updated = await fetchApi("/api/tenants/current", {
        method: "PUT",
        body: JSON.stringify({
          name: tenant.name,
          ownerEmail: tenant.ownerEmail,
          ...(supportsOrganizationTimezone ? { timezone: tenant.timezone || "Asia/Kolkata" } : {}),
        }),
      });
      // Shared date formatters read the cached tenant during render.
      if (supportsOrganizationTimezone) {
        try { localStorage.setItem("tenant", JSON.stringify(updated)); } catch { /* Keep the in-memory tenant current. */ }
      }
      setTenantState(updated);
      if (setTenant) setTenant(updated);
      const reviewUrl = externalReviewUrl.trim();
      if (reviewUrl) {
        await fetchApi("/api/tenant-settings/travel.externalReviewUrl", {
          method: "PUT",
          body: JSON.stringify({ value: reviewUrl }),
        });
      } else {
        try {
          await fetchApi("/api/tenant-settings/travel.externalReviewUrl", {
            method: "DELETE",
            silent: true,
          });
        } catch (settingErr) {
          if (settingErr?.status !== 404) throw settingErr;
        }
      }
      setExternalReviewUrl(reviewUrl);
      if (ctxTenant?.vertical === "travel") await fetchApi("/api/travel/company-profile", { method: "PUT", body: JSON.stringify({ companyName: tenant.name, address: companyProfile.address, gstin: companyProfile.gstin }) });
      notify.success("Organization details updated");
    } catch (err) {
      notify.error(err?.message || "Failed to update organization");
    }
    setTenantSaving(false);
  };

  const handleSavePromotionalWebsite = async (e) => {
    e.preventDefault();
    setPromotionalWebsiteSaving(true);
    setPromotionalWebsiteStatus(null);
    try {
      const websiteUrl = promotionalWebsite.trim();
      if (websiteUrl) {
        const parsed = new URL(websiteUrl);
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error("Promotional website must use http or https.");
      }
      const saved = await fetchApi("/api/travel/promotional-website", {
        method: "PUT",
        body: JSON.stringify({
          websiteUrl,
          sftp: {
            protocol: promotionalSftp.protocol,
            host: promotionalSftp.host,
            port: Number(promotionalSftp.port) || DEFAULT_TRANSFER_PORT[promotionalSftp.protocol] || 22,
            username: promotionalSftp.username,
            ...(promotionalSftp.protocol === "sftp" ? { hostKeyFingerprint: promotionalSftp.hostKeyFingerprint } : {}),
            remotePath: promotionalSftp.remotePath,
            ...(promotionalSftp.password ? { password: promotionalSftp.password } : {}),
            ...(promotionalSftp.privateKey ? { privateKey: promotionalSftp.privateKey } : {}),
            ...(promotionalSftp.passphrase ? { passphrase: promotionalSftp.passphrase } : {}),
          },
        }),
      });
      setPromotionalWebsite(saved?.websiteUrl || "");
      setPromotionalSftp((current) => ({
        ...current,
        protocol: saved?.sftp?.protocol || current.protocol,
        host: saved?.sftp?.host || current.host,
        port: saved?.sftp?.port || current.port,
        username: saved?.sftp?.username || current.username,
        remotePath: saved?.sftp?.remotePath || current.remotePath,
        password: "",
        privateKey: "",
        passphrase: "",
        hostKeyFingerprint: saved?.sftp?.hostKeyFingerprint || current.hostKeyFingerprint,
      }));
      setPromotionalWebsiteStatus(saved?.configured ? "configured" : null);
      notify.success(websiteUrl ? "Promotional website hosting settings saved." : "Promotional website hosting disabled.");
    } catch (err) {
      notify.error(err?.body?.error || err?.message || "Failed to save promotional website settings.");
    } finally {
      setPromotionalWebsiteSaving(false);
    }
  };

  const handleTestPromotionalWebsite = async () => {
    setPromotionalWebsiteTesting(true);
    try {
      await fetchApi("/api/travel/promotional-website/test", {
        method: "POST",
        body: JSON.stringify({
          sftp: {
            protocol: promotionalSftp.protocol,
            host: promotionalSftp.host,
            port: Number(promotionalSftp.port) || DEFAULT_TRANSFER_PORT[promotionalSftp.protocol] || 22,
            username: promotionalSftp.username,
            ...(promotionalSftp.protocol === "sftp" ? { hostKeyFingerprint: promotionalSftp.hostKeyFingerprint } : {}),
            remotePath: promotionalSftp.remotePath,
            ...(promotionalSftp.password ? { password: promotionalSftp.password } : {}),
            ...(promotionalSftp.privateKey ? { privateKey: promotionalSftp.privateKey } : {}),
            ...(promotionalSftp.passphrase ? { passphrase: promotionalSftp.passphrase } : {}),
          },
        }),
      });
      notify.success("Transfer connection successful.");
    } catch (err) {
      notify.error(err?.body?.error || err?.message || "Transfer connection failed.");
    } finally {
      setPromotionalWebsiteTesting(false);
    }
  };

  const handleSaveTravelEmail = async (e) => {
    e.preventDefault();
    if (isGenericVertical && travelEmailStatus?.configured && !hasEmailProviderChanges) return;
    const requestScope = emailProviderScopeRef.current;
    setTravelEmailSaving(true);
    try {
      const saved = await fetchApi(emailProviderEndpoint, {
        method: "PUT",
        body: JSON.stringify({
          ...(travelEmail.apiKey ? { apiKey: travelEmail.apiKey } : {}),
          fromEmail: travelEmail.fromEmail.trim(),
          fromName: travelEmail.fromName.trim(),
        }),
      });
      if (emailProviderScopeRef.current !== requestScope) return;
      setTravelEmailStatus(saved);
      setTravelEmail((current) => ({ ...current, apiKey: "", fromEmail: saved.fromEmail || "", fromName: saved.fromName || "" }));
      setShowTravelEmailKey(false);
      notify.success(`${emailProviderCrmLabel} SendGrid settings saved. Emails will now use this account.`);
    } catch (err) {
      if (emailProviderScopeRef.current !== requestScope) return;
      notify.error(err?.body?.error || err?.message || `Failed to save ${emailProviderCrmLabel} SendGrid settings.`);
    } finally {
      if (emailProviderScopeRef.current === requestScope) setTravelEmailSaving(false);
    }
  };

  const handleRemoveTravelEmail = async () => {
    const requestScope = emailProviderScopeRef.current;
    setTravelEmailRemoving(true);
    try {
      const status = await fetchApi(emailProviderEndpoint, { method: "DELETE" });
      if (emailProviderScopeRef.current !== requestScope) return;
      setTravelEmailStatus(status);
      setTravelEmail({ apiKey: "", fromEmail: "", fromName: "" });
      notify.success(`${emailProviderCrmLabel} SendGrid removed. Emails will use the backend default account.`);
    } catch (err) {
      if (emailProviderScopeRef.current !== requestScope) return;
      notify.error(err?.body?.error || err?.message || `Failed to remove ${emailProviderCrmLabel} SendGrid settings.`);
    } finally {
      if (emailProviderScopeRef.current === requestScope) setTravelEmailRemoving(false);
    }
  };

  // #611: toggle EmailMessage retention. Optimistic UI — we flip first, then
  // PUT; revert on failure so the toggle always matches what's persisted.
  const handleToggleEmailRetention = async (next) => {
    if (!tenant) return;
    const prevValue = tenant.emailRetention !== false; // default true
    setTenantState({ ...tenant, emailRetention: next });
    setEmailRetentionSaving(true);
    try {
      const updated = await fetchApi("/api/tenants/current", {
        method: "PUT",
        body: JSON.stringify({ emailRetention: next }),
      });
      setTenantState(updated);
      if (setTenant) setTenant(updated);
      notify.success(
        next
          ? "Sent emails will now be stored (Sent folder + audit trail)."
          : "Sent emails will not be stored. Threading will be limited.",
      );
    } catch (err) {
      // Revert optimistic flip
      setTenantState({ ...tenant, emailRetention: prevValue });
      notify.error("Failed to update email retention");
    } finally {
      setEmailRetentionSaving(false);
    }
  };

  const handleSaveAdsgptLogin = async () => {
    setAdsgptSaving(true);
    setAdsgptMsg("");
    try {
      if (!adsgptLogin.trim()) {
        throw new Error("Username or email is required");
      }
      await fetchApi("/api/integrations/adsgpt/config", {
        method: "PUT",
        body: JSON.stringify({ adsgptLogin: adsgptLogin.trim() }),
      });
      setAdsgptConnection({ ready: true, loading: false });
      notify.success("AdsGPT login updated");
      setAdsgptMsg("✓ Saved");
      // Notify other components to refetch the config
      window.dispatchEvent(
        new CustomEvent("adsgpt:config-updated", {
          detail: { adsgptLogin: adsgptLogin.trim() },
        }),
      );
    } catch (err) {
      const msg = err.message || "Failed to save AdsGPT login";
      setAdsgptMsg(msg);
      notify.error(msg);
    } finally {
      setAdsgptSaving(false);
    }
  };

  const handleSaveCallifiedKey = async (e) => {
    e.preventDefault();

    const hasNewApiKey = callifiedApiKey && callifiedApiKey.length >= 10 && callifiedApiKey !== MASKED_CALLIFIED_KEY;
    const hasPasswordAuth = callifiedEmail && callifiedEmail.includes("@") && callifiedPassword && callifiedPassword.length >= 4;

    if (!hasNewApiKey && !hasPasswordAuth && !callifiedConnected) {
      setCallifiedMsg("Please enter a valid API key or an email + password fallback");
      return;
    }

    setCallifiedSaving(true);
    setCallifiedMsg("");
    try {
      const credentialUpdates = {};
      if (callifiedEmail.trim()) credentialUpdates.email = callifiedEmail.trim();
      if (callifiedPassword && callifiedPassword !== MASKED_CALLIFIED_KEY) {
        credentialUpdates.password = callifiedPassword;
      }
      await fetchApi("/api/integrations/callified/config", {
        method: "PUT",
        body: JSON.stringify({
          apiKey: callifiedApiKey,
          ...credentialUpdates,
          baseUrl: callifiedBaseUrl,
          webhookSecret: callifiedWebhookSecret,
        }),
      });
      notify.success("Callified configuration saved successfully");
      setCallifiedConnected(true);
      setCallifiedStatusKnown(true);
      setCallifiedUpdatedAt(new Date().toISOString());
      if (hasNewApiKey) setCallifiedApiKey(MASKED_CALLIFIED_KEY);
      if (callifiedPassword) setCallifiedPassword(MASKED_CALLIFIED_KEY);
      if (callifiedWebhookSecret) setCallifiedWebhookSecret(MASKED_CALLIFIED_KEY);
      setCallifiedDirty(false);
      setCallifiedMsg("✓ Connected to Callified");
    } catch (err) {
      const msg = err.message || "Failed to save Callified configuration";
      setCallifiedMsg(msg);
      notify.error(msg);
    } finally {
      setCallifiedSaving(false);
    }
  };

  const handleDisconnectCallified = async () => {
    const ok = await notify.confirm({
      title: "Disconnect Callified",
      message: "Are you sure you want to disconnect Callified?",
      confirmText: "Disconnect",
      destructive: true,
    });
    if (!ok) return;
    setCallifiedSaving(true);
    try {
      await fetchApi("/api/integrations/disconnect", {
        method: "POST",
        body: JSON.stringify({ provider: "callified" }),
      });
      notify.success("Callified integration disconnected");
      setCallifiedConnected(false);
      setCallifiedStatusKnown(true);
      setCallifiedApiKey("");
      setCallifiedEmail("");
      setCallifiedPassword("");
      setCallifiedBaseUrl(DEFAULT_CALLIFIED_BASE_URL);
      setCallifiedWebhookSecret("");
      setCallifiedUpdatedAt(null);
      setCallifiedMsg("");
      setCallifiedDirty(false);
    } catch (err) {
      notify.error("Failed to disconnect Callified");
    } finally {
      setCallifiedSaving(false);
    }
  };

  const handleConnectSimpleCallified = async (e) => {
    e.preventDefault();
    const hasNewApiKey = callifiedApiKey && callifiedApiKey.length >= 10 && callifiedApiKey !== MASKED_CALLIFIED_KEY;
    if (!hasNewApiKey && !callifiedConnected) {
      setCallifiedMsg("Please enter a valid Callified API key");
      return;
    }
    setCallifiedSaving(true);
    setCallifiedMsg("");
    try {
      await fetchApi("/api/integrations/callified/config", {
        method: "PUT",
        body: JSON.stringify({
          apiKey: callifiedApiKey,
          baseUrl: callifiedBaseUrl,
        }),
      });
      notify.success("Callified connected successfully");
      setCallifiedConnected(true);
      setCallifiedStatusKnown(true);
      setCallifiedUpdatedAt(new Date().toISOString());
      if (hasNewApiKey) setCallifiedApiKey(MASKED_CALLIFIED_KEY);
      setCallifiedDirty(false);
      setCallifiedMsg("✓ Connected to Callified");
    } catch (err) {
      const msg = err.message || "Failed to connect Callified";
      setCallifiedMsg(msg);
      notify.error(msg);
    } finally {
      setCallifiedSaving(false);
    }
  };

  const handleCreateUser = async (e) => {
    e.preventDefault();
    const inviteRole = inviteRoles.find(
      (role) => String(role.id) === String(newUser.rbacRoleId),
    );
    if (!inviteRole) {
      notify.error("Select an active organization role.");
      return;
    }
    try {
      const legacyRole = ["ADMIN", "MANAGER", "USER"].includes(inviteRole.key)
        ? inviteRole.key
        : "USER";
      await fetchApi("/api/staff", {
        method: "POST",
        body: JSON.stringify({
          name: newUser.name,
          email: newUser.email,
          password: newUser.password,
          role: legacyRole,
          rbacRoleId: inviteRole.id,
        }),
      });
      setNewUser((current) => ({
        ...current,
        name: "",
        email: "",
        password: "",
      }));
      notify.success("Team member invited.");
    } catch (err) {
      notify.error("Failed to create user.");
    }
  };

  // #479/#484: clamp horizontal padding so narrow viewports get 1rem of
  // breathing room instead of the desktop 2rem (which eats ~64px of a
  // 425px viewport before any content gets to render).
  return (
    <div
      className={hasSettingsWorkspace ? "gs-page" : undefined}
      data-settings-vertical={ctxTenant?.vertical}
      style={{
        padding: "clamp(1rem, 4vw, 2rem)",
        height: "100%",
        overflowY: "auto",
        animation: "fadeIn 0.5s ease-out",
      }}
    >
      <header>
        <div className="gs-page-heading-row">
          <div>
            <h1 style={{ fontSize: "2rem", fontWeight: "bold", display: "flex", alignItems: "center", gap: 4 }}>
              {canViewTenantSettings ? "Organization Settings" : "Settings"}
              {isGenericVertical && <PageHeaderInfo popover description={canViewTenantSettings ? "Manage team members, roles, and administrative security." : "Manage your personal notification preferences and inbox."} />}
            </h1>
            {!isGenericVertical && <p style={{ color: "var(--text-secondary)", marginTop: "0.25rem" }}>
              {canViewTenantSettings
                ? "Manage team members, roles, and administrative security."
                : "Manage your personal notification preferences and inbox."}
            </p>}
          </div>
          {isOwner && <Link to="/manage-plans" className="gs-subscription-link">
            <CreditCard size={14} /> Manage Subscription Plans <ArrowRight size={13} />
          </Link>}
        </div>
        {/* The owner-only subscription catalog link is aligned with the heading. */}
        {/* Hidden
            for non-owners — the ManagePlans page itself also gates render
            on isOwner so a direct URL hit shows the access-denied panel. */}
        {/* Lead custom fields — generic vertical only. LeadFields.jsx itself
            also redirects a direct URL hit from wellness/travel tenants. */}
        {/* {ctxTenant?.vertical !== "wellness" && ctxTenant?.vertical !== "travel" && (
          <Link
            to="/settings/lead-fields"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              marginTop: "1rem",
              marginLeft: "0.75rem",
              padding: "8px 14px",
              fontSize: "0.85rem",
              fontWeight: 600,
              background: "var(--primary-color, var(--accent-color))",
              color: "#fff",
              borderRadius: 8,
              textDecoration: "none",
            }}
          >
            <Sliders size={14} /> Lead Fields <ArrowRight size={13} />
          </Link>
        )} */}
      </header>
      {/* Group only the cards already available to the current vertical.
          Keep sections mounted so navigation preserves form drafts and
          existing request lifecycles. Loading/legacy contexts retain the grid. */}
      <SettingsWorkspace enabled={hasSettingsWorkspace} vertical={ctxTenant?.vertical}
        allowedSurfaces={allowedSettingsSurfaces}
        integrationStatuses={{
          adsgpt: adsgptConnection,
          callified: { ready: callifiedStatusKnown ? callifiedConnected : null, loading: callifiedLoading },
          ...cardConnections,
          sendgrid: {
            ready: travelEmailStatus ? Boolean(travelEmailStatus.configured || travelEmailStatus.fallback?.configured) : null,
            loading: travelEmailLoading || travelEmailStatus === undefined,
            detail: travelEmailStatus?.configured ? "Using your organization's SendGrid account" : travelEmailStatus?.fallback?.configured ? "Using the backend default SendGrid account" : undefined,
          },
        }}
        integrationExtras={ctxTenant?.vertical === "travel" ? <TravelIntegrationTiles /> : null}>
          {ctxUser?.role === "ADMIN" && <SettingsSection section="subscription" surface="my_subscription"><MySubscription /></SettingsSection>}
          {isGenericVertical && <SettingsSection section="appearance" surface="product_tours"><ProductTourSettings /></SettingsSection>}
          {isGenericVertical && <SettingsSection section="billing" surface="billing"><GenericBillingSettingsCard /></SettingsSection>}
          {isGenericVertical && ctxUser?.role === "ADMIN" && hasPermission("settings", "manage") && <SettingsSection section="integrations" integration="maps"><GoogleMapsSettingsCard onConnectionStatusChange={reportMapsConnection} /></SettingsSection>}
          {/* Organization Card */}
          <SettingsSection section="general"><div
            className="card"
            data-tour="settings-organization"
            style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
          >
            <h3
              style={{
                fontSize: "1.25rem",
                fontWeight: "600",
                marginBottom: "1.5rem",
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
              }}
            >
              <Building2 size={20} color="var(--accent-color)" /> Organization
            </h3>
            {tenant ? (
              // #484: form grid uses auto-fit + minmax(min(100%, 240px)) so on
              // narrow viewports columns stack instead of squeezing inputs to
              // truncation width. min(100%, 240px) keeps the form single-column
              // on phones while staying two-column on tablets/desktop.
              <form
                onSubmit={handleSaveTenant}
                style={{
                  display: "grid",
                  gridTemplateColumns:
                    "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
                  gap: "1rem",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <label
                    style={{
                      display: "block",
                      marginBottom: "0.4rem",
                      fontSize: "0.875rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Organization Name
                  </label>
                  <input
                    type="text"
                    required
                    className="input-field"
                    value={tenant.name || ""}
                    onChange={(e) =>
                      setTenantState({ ...tenant, name: e.target.value })
                    }
                  />
                </div>
                {ctxTenant?.vertical === "travel" && <>
                  <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                    <label style={{ display: "block", marginBottom: "0.4rem", fontSize: "0.875rem", color: "var(--text-secondary)" }}>Company address for invoices</label>
                    <textarea className="input-field" rows={2} value={companyProfile.address} onChange={(e) => setCompanyProfile({ ...companyProfile, address: e.target.value })} placeholder="Company address" />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <label style={{ display: "block", marginBottom: "0.4rem", fontSize: "0.875rem", color: "var(--text-secondary)" }}>Company GSTIN</label>
                    <input className="input-field" maxLength={15} value={companyProfile.gstin} onChange={(e) => setCompanyProfile({ ...companyProfile, gstin: e.target.value.toUpperCase() })} placeholder="15-character GSTIN" />
                  </div>
                </>}
                <div style={{ minWidth: 0 }}>
                  <label
                    style={{
                      display: "block",
                      marginBottom: "0.4rem",
                      fontSize: "0.875rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Slug
                  </label>
                  {/* #715 — slug is read-only after organization creation. Render
                    with `readOnly` + muted background + cursor-not-allowed so
                    the input visibly signals the locked state; pre-fix the
                    `disabled` attr alone left users typing into a field
                    whose changes were silently stripped by the backend PUT
                    handler (routes/tenants.js doesn't accept `slug` in
                    update bodies). The helper text under the input makes
                    the read-only state explicit without requiring a hover
                    tooltip. */}
                  <input
                    type="text"
                    readOnly
                    className="input-field"
                    value={tenant.slug || ""}
                    title="Slug is read-only after organization creation."
                    aria-readonly="true"
                    style={{
                      background:
                        "var(--card-bg-secondary, rgba(255,255,255,0.05))",
                      cursor: "not-allowed",
                      opacity: 0.75,
                    }}
                  />
                  <p
                    style={{
                      marginTop: "0.4rem",
                      fontSize: "0.75rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Slug is read-only after organization creation.
                  </p>
                </div>
                {supportsOrganizationTimezone && <div style={{ minWidth: 0 }}>
                  <label htmlFor="workspace-timezone" style={{ display: "block", marginBottom: "0.4rem", fontSize: "0.875rem", color: "var(--text-secondary)" }}>{isGenericVertical ? "Workspace timezone" : "Organization timezone"}</label>
                  {isGenericVertical ? <select id="workspace-timezone" className="input-field" value={tenant.timezone || "Asia/Kolkata"} onChange={(event) => setTenantState({ ...tenant, timezone: event.target.value })}>
                    {[...new Set([...WORKSPACE_TIMEZONES, tenant.timezone || "Asia/Kolkata"])].map((zone) => (
                      <option key={zone} value={zone}>{zone === "Asia/Kolkata" ? "India (IST)" : zone}</option>
                    ))}
                  </select> : <SearchableSelect
                    id="workspace-timezone"
                    ariaLabel="Organization timezone"
                    placeholder="Search timezones…"
                    allowClear={false}
                    value={tenant.timezone || "Asia/Kolkata"}
                    onChange={timezone => setTenantState({ ...tenant, timezone })}
                    options={[...new Set([...WORKSPACE_TIMEZONES, tenant.timezone || "Asia/Kolkata"])].map(zone => ({
                      value: zone,
                      label: zone === "Asia/Kolkata" ? "India (IST)" : zone.replaceAll("_", " "),
                      keywords: zone,
                    }))}
                  />}
                  {isGenericVertical && <p style={{ fontSize: "0.75rem", color: "var(--text-secondary)", marginTop: "0.4rem" }}>Used for CRM timestamps and new dialing schedules.</p>}
                </div>}
                {/* #441: surface the public booking URL with a one-click copy
                  button. Pre-fix the owner had to view-source / DOM-inspect
                  to retrieve the URL — friction at the "send me your booking
                  link" moment. The URL is built from window.location.origin
                  + slug; SSR doesn't apply (Settings is auth-required, never
                  rendered server-side). */}
                {tenant.vertical === "wellness" && tenant.slug && (
                  // #484: gridColumn:'1 / -1' (full row) replaces 'span 2' so
                  // the cell still spans every column whether the auto-fit grid
                  // resolved to 1, 2, or more columns. flexWrap on the inner
                  // row lets the Copy URL button drop below the input on
                  // narrow viewports instead of squeezing the URL input.
                  <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                    <label
                      style={{
                        display: "block",
                        marginBottom: "0.4rem",
                        fontSize: "0.875rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      Public Booking URL
                    </label>
                    <div
                      style={{
                        display: "flex",
                        gap: "0.5rem",
                        flexWrap: "wrap",
                      }}
                    >
                      <input
                        type="text"
                        readOnly
                        className="input-field"
                        value={`${window.location.origin}/book/${tenant.slug}`}
                        style={{ flex: "1 1 200px", minWidth: 0 }}
                        onFocus={(e) => e.target.select()}
                      />
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          const url = `${window.location.origin}/book/${tenant.slug}`;
                          navigator.clipboard?.writeText(url).then(
                            () =>
                              notify.success(
                                "Public booking URL copied to clipboard",
                              ),
                            () =>
                              notify.error(
                                "Could not copy — please select and copy manually",
                              ),
                          );
                        }}
                        style={{ padding: "0.5rem 1rem", whiteSpace: "nowrap" }}
                      >
                        Copy URL
                      </button>
                    </div>
                    <p
                      style={{
                        marginTop: "0.4rem",
                        fontSize: "0.75rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      Share this with patients to let them self-book without
                      logging in.
                    </p>
                  </div>
                )}
                <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                  <label
                    style={{
                      display: "block",
                      marginBottom: "0.4rem",
                      fontSize: "0.875rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Review Redirect URL
                  </label>
                  <input
                    type="url"
                    className="input-field"
                    value={externalReviewUrl}
                    placeholder="https://search.google.com/local/writereview?placeid=..."
                    onChange={(e) => setExternalReviewUrl(e.target.value)}
                  />
                  <p
                    style={{
                      marginTop: "0.4rem",
                      fontSize: "0.75rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Optional. When set, positive trip reviews classified by real AI can open this page for posting. Leave blank to keep the current in-app thank-you flow only.
                  </p>
                </div>
                <div style={{ minWidth: 0 }}>
                  <label
                    style={{
                      display: "block",
                      marginBottom: "0.4rem",
                      fontSize: "0.875rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Owner Email
                  </label>
                  <input
                    type="email"
                    className="input-field"
                    value={tenant.ownerEmail || ""}
                    onChange={(e) =>
                      setTenantState({ ...tenant, ownerEmail: e.target.value })
                    }
                  />
                </div>
                <div style={{ minWidth: 0 }}>
                  <label
                    style={{
                      display: "block",
                      marginBottom: "0.4rem",
                      fontSize: "0.875rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    Plan
                  </label>
                  <input
                    type="text"
                    disabled
                    className="input-field"
                    value={tenant.plan || "starter"}
                  />
                </div>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={tenantSaving}
                  style={{ gridColumn: "1 / -1" }}
                >
                  {tenantSaving ? "Saving..." : "Save Organization Details"}
                </button>
              </form>
            ) : (
              <p style={{ color: "var(--text-secondary)" }}>
                Loading organization details…
              </p>
            )}
          </div></SettingsSection>

          {supportsTenantSendGrid && ctxUser?.role === "ADMIN" && hasPermission("settings", "manage") && (
            <SettingsSection section="integrations" integration="sendgrid"><div className="card" data-testid={isGenericVertical ? "generic-email-provider-card" : ctxTenant?.vertical === "wellness" ? "wellness-email-provider-card" : "travel-email-provider-card"} style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}>
              <h3 style={{ fontSize: "1.25rem", fontWeight: "600", marginBottom: "0.5rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <Mail size={20} color="var(--accent-color)" /> {emailProviderCrmLabel} Email Delivery (SendGrid)
              </h3>
              <p style={{ color: "var(--text-secondary)", margin: "0 0 1.25rem", lineHeight: 1.5 }}>
                Use your own SendGrid account for {emailProviderCrmLabel} emails and choose the sender recipients see. The API key is encrypted and never returned to the browser. If no tenant account is configured, the CRM uses its existing backend SendGrid account.
              </p>
              {travelEmailLoading ? <p style={{ color: "var(--text-secondary)" }}>Loading email settings…</p> : (
                <form onSubmit={handleSaveTravelEmail} autoComplete="off">
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: "1rem" }}>
                    <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                      <label className="form-label" htmlFor="travel-sendgrid-api-key">SendGrid API key</label>
                      <div style={{ display: "flex", gap: "0.5rem" }}>
                        <input id="travel-sendgrid-api-key" type={showTravelEmailKey ? "text" : "password"} className="input-field" value={travelEmail.apiKey} onChange={(e) => setTravelEmail((current) => ({ ...current, apiKey: e.target.value }))} placeholder={travelEmailStatus?.configured ? `Saved (${travelEmailStatus.apiKeyLast4 || "hidden"}) — leave blank to keep it` : "SG.xxxxx.yyyyy"} autoComplete="new-password" data-1p-ignore="true" />
                        <button type="button" className="btn-secondary" aria-label={showTravelEmailKey ? "Hide SendGrid API key" : "Show SendGrid API key"} onClick={() => setShowTravelEmailKey((shown) => !shown)} style={{ padding: "0.6rem 0.8rem" }}>{showTravelEmailKey ? <Eye size={18} /> : <EyeOff size={18} />}</button>
                      </div>
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <label className="form-label" htmlFor="travel-sendgrid-from-email">Verified sender email</label>
                      <input id="travel-sendgrid-from-email" type="email" required className="input-field" value={travelEmail.fromEmail} onChange={(e) => setTravelEmail((current) => ({ ...current, fromEmail: e.target.value }))} placeholder={isGenericVertical ? "sales@yourdomain.com" : ctxTenant?.vertical === "wellness" ? "hello@yourclinic.com" : "meetings@yourdomain.com"} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <label className="form-label" htmlFor="travel-sendgrid-from-name">Sender name</label>
                      <input id="travel-sendgrid-from-name" type="text" required maxLength="100" className="input-field" value={travelEmail.fromName} onChange={(e) => setTravelEmail((current) => ({ ...current, fromName: e.target.value }))} placeholder={isGenericVertical ? "Your Company" : ctxTenant?.vertical === "wellness" ? "Your Practice" : "Your Travel Company"} />
                    </div>
                  </div>
                  <p style={{ margin: "0.8rem 0 0", color: "var(--text-secondary)", fontSize: "0.8rem", lineHeight: 1.5 }}>
                    The sender email or its domain must be authenticated in this SendGrid account. Saving an unverified address may cause SendGrid to reject messages.
                  </p>
                  <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", alignItems: "center", marginTop: "1.25rem" }}>
                    <button type="submit" className="btn-primary" disabled={travelEmailSaving || travelEmailRemoving || (!travelEmailStatus?.configured && !travelEmail.apiKey) || (isGenericVertical && travelEmailStatus?.configured && !hasEmailProviderChanges)}>{travelEmailSaving ? "Saving…" : travelEmailStatus?.configured ? "Update SendGrid" : "Save SendGrid"}</button>
                    {travelEmailStatus?.configured && !isGenericVertical && <button type="button" className="btn-secondary" onClick={handleRemoveTravelEmail} disabled={travelEmailSaving || travelEmailRemoving}>{travelEmailRemoving ? "Removing…" : "Use Backend Default"}</button>}
                    {travelEmailStatus?.configured && <span style={{ color: "var(--success-color, #16a34a)", fontSize: "0.875rem" }}>
                      {`Tenant SendGrid active: ${travelEmailStatus.fromName} <${travelEmailStatus.fromEmail}>`}
                    </span>}
                  </div>
                </form>
              )}
            </div></SettingsSection>
          )}

          {ctxTenant?.vertical === "travel" && ctxUser?.role === "ADMIN" && hasPermission("settings", "manage") && (
            <SettingsSection section="hosting" surface="website_hosting"><div
              className="card"
              data-testid="travel-promotional-website-card"
              style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
            >
              <h3
                style={{
                  fontSize: "1.25rem",
                  fontWeight: "600",
                  marginBottom: "0.5rem",
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                }}
              >
                <Globe2 size={20} color="var(--accent-color)" /> Promotional Website Hosting
              </h3>
              <p style={{ color: "var(--text-secondary)", margin: "0 0 1.25rem", lineHeight: 1.5 }}>
                Optionally host published travel landing pages on your own website. The public URL remains
                <code style={{ marginLeft: "0.25rem" }}>/trips/&lt;landing-page-number&gt;</code>, while the
                file is uploaded as <code style={{ marginLeft: "0.25rem" }}>&lt;landing-page-number&gt;/index.html</code>
                inside the configured transfer directory.
              </p>
              {promotionalWebsiteLoading ? (
                <p style={{ color: "var(--text-secondary)" }}>Loading promotional website settings…</p>
              ) : (
                <form onSubmit={handleSavePromotionalWebsite}>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
                      gap: "1rem",
                    }}
                  >
                    <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                      <label className="form-label" htmlFor="promotional-website-url">Website URL</label>
                      <input
                        id="promotional-website-url"
                        type="url"
                        className="input-field"
                        placeholder="https://client.example.com"
                        value={promotionalWebsite}
                        onChange={(e) => setPromotionalWebsite(e.target.value)}
                      />
                    </div>
                    <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                      <p style={{ display: "flex", alignItems: "center", gap: "0.4rem", margin: 0, color: "var(--text-secondary)", fontSize: "0.875rem" }}>
                        <Server size={16} /> File transfer connection
                      </p>
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <label className="form-label" htmlFor="promotional-transfer-protocol">Transfer protocol</label>
                      <select
                        id="promotional-transfer-protocol"
                        className="input-field"
                        value={promotionalSftp.protocol}
                        onChange={(e) => {
                          const protocol = e.target.value;
                          setPromotionalSftp((current) => ({
                            ...current,
                            protocol,
                            port: DEFAULT_TRANSFER_PORT[protocol] || 22,
                          }));
                        }}
                      >
                        <option value="ftp">FTP</option>
                        <option value="ftps">FTPS (secure FTP)</option>
                        <option value="sftp">SFTP (SSH)</option>
                      </select>
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <label className="form-label" htmlFor="promotional-sftp-host">Host</label>
                      <input id="promotional-sftp-host" type="text" className="input-field" value={promotionalSftp.host} onChange={(e) => setPromotionalSftp((s) => ({ ...s, host: e.target.value }))} placeholder="ftp.client.example.com" />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <label className="form-label" htmlFor="promotional-sftp-port">Port</label>
                      <input id="promotional-sftp-port" type="number" min="1" max="65535" className="input-field" value={promotionalSftp.port} onChange={(e) => setPromotionalSftp((s) => ({ ...s, port: e.target.value }))} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <label className="form-label" htmlFor="promotional-sftp-username">Username</label>
                      <input id="promotional-sftp-username" type="text" className="input-field" value={promotionalSftp.username} onChange={(e) => setPromotionalSftp((s) => ({ ...s, username: e.target.value }))} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <label className="form-label" htmlFor="promotional-sftp-password">Password</label>
                      <input id="promotional-sftp-password" type="password" className="input-field" value={promotionalSftp.password} onChange={(e) => setPromotionalSftp((s) => ({ ...s, password: e.target.value }))} placeholder="Leave blank to keep saved password" autoComplete="new-password" />
                    </div>
                    {promotionalSftp.protocol === "sftp" ? (
                      <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                        <label className="form-label" htmlFor="promotional-sftp-remote-path">Existing website directory (already created)</label>
                        <input id="promotional-sftp-remote-path" type="text" className="input-field" value={promotionalSftp.remotePath} onChange={(e) => setPromotionalSftp((s) => ({ ...s, remotePath: e.target.value }))} placeholder="/home/modernclassroom/public_html/main-forms" />
                        <p style={{ margin: "0.4rem 0 0", fontSize: "0.75rem", color: "var(--text-secondary)" }}>Enter the existing directory supplied by your hosting provider. The parent is never created; only <code>&lt;trip-id&gt;/index.html</code> is created inside it.</p>
                      </div>
                    ) : (
                      <p style={{ gridColumn: "1 / -1", margin: 0, fontSize: "0.75rem", color: "var(--text-secondary)" }}>This FTP/FTPS account already opens in its assigned website folder. No remote path is used: publishing only creates <code>&lt;trip-id&gt;</code> and uploads <code>index.html</code> inside it.</p>
                    )}
                    {promotionalSftp.protocol === "sftp" && (
                      <>
                        <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                          <label className="form-label" htmlFor="promotional-sftp-private-key">Private key (optional)</label>
                          <textarea id="promotional-sftp-private-key" className="input-field" rows="4" value={promotionalSftp.privateKey} onChange={(e) => setPromotionalSftp((s) => ({ ...s, privateKey: e.target.value }))} placeholder="Leave blank to keep saved private key" autoComplete="off" />
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <label className="form-label" htmlFor="promotional-sftp-passphrase">Private key passphrase</label>
                          <input id="promotional-sftp-passphrase" type="password" className="input-field" value={promotionalSftp.passphrase} onChange={(e) => setPromotionalSftp((s) => ({ ...s, passphrase: e.target.value }))} placeholder="Optional" autoComplete="new-password" />
                        </div>
                        <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                          <label className="form-label" htmlFor="promotional-sftp-host-fingerprint">SSH host key fingerprint</label>
                          <input id="promotional-sftp-host-fingerprint" type="text" className="input-field" value={promotionalSftp.hostKeyFingerprint} onChange={(e) => setPromotionalSftp((s) => ({ ...s, hostKeyFingerprint: e.target.value }))} placeholder="SHA256:abcdefghijklmnopqrstuvwxyz1234567890ABCDE" />
                          <p style={{ margin: "0.4rem 0 0", fontSize: "0.75rem", color: "var(--text-secondary)" }}>Required for SFTP. Copy the SHA256 fingerprint from your hosting provider; it prevents connecting to an impersonated server.</p>
                        </div>
                      </>
                    )}
                    {promotionalSftp.protocol === "ftp" && (
                      <p style={{ gridColumn: "1 / -1", margin: 0, fontSize: "0.8rem", color: "var(--warning-color, #b45309)" }}>
                        FTP sends credentials without TLS. Use FTPS or SFTP when your hosting provider supports it.
                      </p>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", alignItems: "center", marginTop: "1.25rem" }}>
                    <button type="submit" className="btn-primary" disabled={promotionalWebsiteSaving || promotionalWebsiteTesting}>
                      {promotionalWebsiteSaving ? "Saving…" : "Save Hosting Settings"}
                    </button>
                    <button type="button" className="btn-secondary" onClick={handleTestPromotionalWebsite} disabled={promotionalWebsiteSaving || promotionalWebsiteTesting}>
                      {promotionalWebsiteTesting ? "Testing…" : "Test Transfer Connection"}
                    </button>
                    {promotionalWebsiteStatus === "configured" && <span style={{ color: "var(--success-color, #16a34a)", fontSize: "0.875rem" }}>Configured. New publishes will sync automatically.</span>}
                  </div>
                </form>
              )}
            </div></SettingsSection>
          )}

          {/* Appearance Card */}
          <SettingsSection section="appearance" surface="appearance"><div
            className="card"
            data-tour="settings-appearance"
            style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
          >
            <h3
              style={{
                fontSize: "1.25rem",
                fontWeight: "600",
                marginBottom: "1.5rem",
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
              }}
            >
              <Sun size={20} color="var(--warning-color)" /> Appearance
            </h3>
            <div style={{ minWidth: 0 }}>
              <p
                id="appearance-theme-label"
                style={{
                  fontWeight: "500",
                  fontSize: "1rem",
                  marginBottom: "1rem",
                }}
              >
                Theme
              </p>
              <p
                style={{
                  color: "var(--text-secondary)",
                  fontSize: "0.875rem",
                  marginBottom: "1rem",
                }}
              >
                Choose how the interface should appear.
              </p>
              {/* #874 — role="radiogroup" + aria-labelledby gives screen readers
                proper group semantics on the three theme options. Native
                same-name radio inputs already handle arrow-key navigation
                between options (one Tab stop into the group; arrows cycle). */}
              <div
                role="radiogroup"
                aria-labelledby="appearance-theme-label"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "0.75rem",
                }}
              >
                {[
                  { value: "light", label: "Light mode", icon: Sun },
                  { value: "dark", label: "Dark mode", icon: Moon },
                  {
                    value: "system",
                    label: "Based on system preference",
                    icon: Monitor,
                  },
                ].map(({ value, label, icon: IconComponent }) => (
                  <label
                    key={value}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "0.75rem",
                      padding: "0.75rem 1rem",
                      borderRadius: "8px",
                      border: `2px solid ${theme === value ? "var(--accent-color)" : "var(--border-color)"}`,
                      background:
                        theme === value
                          ? isGenericVertical
                            ? "color-mix(in srgb, var(--primary-color, var(--accent-color)) 10%, transparent)"
                            : "rgba(59, 130, 246, 0.1)"
                          : isGenericVertical
                            ? "color-mix(in srgb, var(--primary-color, var(--accent-color)) 2%, transparent)"
                            : "rgba(59, 130, 246, 0.02)",
                      cursor: "pointer",
                      transition: "all 0.2s ease",
                    }}
                    className="theme-option"
                    data-selected={theme === value}
                    onMouseEnter={(e) => {
                      if (theme !== value) {
                        e.currentTarget.style.borderColor = isGenericVertical
                          ? "var(--primary-color, var(--accent-color))"
                          : "#3b82f6";
                        e.currentTarget.style.background =
                          isGenericVertical
                            ? "color-mix(in srgb, var(--primary-color, var(--accent-color)) 8%, transparent)"
                            : "rgba(59, 130, 246, 0.08)";
                      }
                    }}
                    onMouseLeave={(e) => {
                      if (theme !== value) {
                        e.currentTarget.style.borderColor =
                          "var(--border-color)";
                        e.currentTarget.style.background =
                          isGenericVertical
                            ? "color-mix(in srgb, var(--primary-color, var(--accent-color)) 2%, transparent)"
                            : "rgba(59, 130, 246, 0.02)";
                      }
                    }}
                  >
                    <input
                      type="radio"
                      name="theme"
                      value={value}
                      checked={theme === value}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setTheme(value);
                          // #875 — confirm the preference landed. setTheme writes
                          // to local state + localStorage synchronously, so by the
                          // time this fires the choice is persisted.
                          notify.success(`Theme set to ${label}`);
                        }
                      }}
                      style={{ cursor: "pointer" }}
                    />
                    {IconComponent && <IconComponent size={18} />}
                    <span
                      style={{ fontWeight: theme === value ? "600" : "500" }}
                    >
                      {label}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          </div></SettingsSection>

          {/* Email Messages Card — #611 retention toggle */}
          {tenant && (
            <SettingsSection section="general"><div
              className="card"
              style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
              data-testid="email-retention-card"
            >
              <h3
                style={{
                  fontSize: "1.25rem",
                  fontWeight: "600",
                  marginBottom: "1rem",
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                }}
              >
                <Mail size={20} color="var(--accent-color)" /> Email Messages
              </h3>
              <p
                style={{
                  color: "var(--text-secondary)",
                  fontSize: "0.875rem",
                  marginBottom: "1.25rem",
                }}
              >
                Store sent messages so they appear in the Sent folder, the
                contact's activity timeline, and so reply threading works.
                Recommended for any team that needs an audit trail of customer
                comms.
              </p>
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.75rem",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={tenant.emailRetention !== false}
                  disabled={emailRetentionSaving}
                  onChange={(e) => handleToggleEmailRetention(e.target.checked)}
                  aria-label="Store sent email messages"
                  data-testid="email-retention-toggle"
                  style={{ width: 18, height: 18, cursor: "pointer" }}
                />
                <span style={{ fontWeight: 500 }}>
                  Store sent messages
                  {emailRetentionSaving && (
                    <span
                      style={{
                        marginLeft: "0.5rem",
                        color: "var(--text-secondary)",
                        fontSize: "0.8rem",
                      }}
                    >
                      (saving…)
                    </span>
                  )}
                </span>
              </label>
              {tenant.emailRetention === false && (
                <p
                  style={{
                    marginTop: "0.75rem",
                    padding: "0.6rem 0.85rem",
                    background: "rgba(245,158,11,0.1)",
                    border: "1px solid rgba(245,158,11,0.3)",
                    borderRadius: 8,
                    color: "#d97706",
                    fontSize: "0.8rem",
                  }}
                >
                  Retention is OFF. Sent emails won't appear in the Sent folder,
                  the contact timeline body will be blank, and reply threading
                  will not link replies to their parent.
                </p>
              )}
            </div></SettingsSection>
          )}

          {/* Consent Templates — wellness only (#612) */}
          {tenant && tenant.vertical === "wellness" && (
            <SettingsSection section="consent" surface="consent_templates"><ConsentTemplatesCard notify={notify} /></SettingsSection>
          )}

          {/* Wellness Role Types — wellness only (Option B) */}
          {tenant && tenant.vertical === "wellness" && (
            <SettingsSection section="clinicroles" surface="clinical_role_types"><WellnessRoleTypesCard notify={notify} /></SettingsSection>
          )}

          {/* Invite User Card */}
          <SettingsSection section="members"><div
            className="card"
            style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
          >
            <h3
              style={{
                fontSize: "1.25rem",
                fontWeight: "600",
                marginBottom: "1.5rem",
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
              }}
            >
              <UserPlus size={20} color="var(--accent-color)" /> Invite Team
              Member
            </h3>
            {/* #484: Invite form uses auto-fit + minmax so fields stack on
              narrow viewports rather than truncating placeholders/values. */}
            <form className={hasSettingsWorkspace ? "gs-invite" : undefined}
              onSubmit={handleCreateUser}
              style={{
                display: "grid",
                gridTemplateColumns:
                  "repeat(auto-fit, minmax(min(100%, 200px), 1fr))",
                gap: "1rem",
              }}
            >
              <input
                type="text"
                placeholder="Full Name"
                required
                className="input-field"
                style={{ minWidth: 0 }}
                value={newUser.name}
                onChange={(e) =>
                  setNewUser({ ...newUser, name: e.target.value })
                }
              />
              <input
                type="email"
                placeholder="Email Address"
                required
                className="input-field"
                style={{ minWidth: 0 }}
                value={newUser.email}
                onChange={(e) =>
                  setNewUser({ ...newUser, email: e.target.value })
                }
              />
              <PasswordInput className={hasSettingsWorkspace ? "input-field gs-pass" : "input-field"} wrapperStyle={hasSettingsWorkspace ? { minWidth: 0 } : undefined}
                placeholder="Temporary Password"
                required
                style={{ minWidth: 0 }}
                value={newUser.password}
                onChange={(e) =>
                  setNewUser({ ...newUser, password: e.target.value })
                }
                autoComplete="new-password"
              />
              <select
                className="input-field"
                aria-label="Initial role"
                data-testid="invite-role-select"
                value={newUser.rbacRoleId}
                onChange={(e) =>
                  setNewUser({ ...newUser, rbacRoleId: e.target.value })
                }
                disabled={inviteRolesLoading || inviteRoles.length === 0}
                style={{ background: "var(--input-bg)", minWidth: 0 }}
              >
                {inviteRolesLoading && <option value="">Loading roles…</option>}
                {!inviteRolesLoading && inviteRoles.length === 0 && (
                  <option value="">
                    {inviteRolesError
                      ? "Could not load organization roles"
                      : "No active staff roles available"}
                  </option>
                )}
                {inviteRoles.map((role) => (
                  <option key={role.id} value={String(role.id)}>
                    {role.name || role.key}
                  </option>
                ))}
              </select>
              {inviteRolesError && (
                <p
                  role="alert"
                  style={{ color: "var(--danger-color)", margin: 0 }}
                >
                  {inviteRolesError}
                </p>
              )}
              <button
                type="submit"
                className="btn-primary"
                disabled={
                  inviteRolesLoading ||
                  inviteRoles.length === 0 ||
                  !newUser.rbacRoleId
                }
                style={{ gridColumn: "1 / -1" }}
              >
                Send Invitation & Create Account
              </button>
            </form>
          </div></SettingsSection>

          {/* AdsGPT Configuration Card */}
          <SettingsSection section="integrations" integration="adsgpt"><div
            className="card"
            style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
          >
            <h3
              style={{
                fontSize: "1.25rem",
                fontWeight: "600",
                marginBottom: "1rem",
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
              }}
            >
              <Key size={20} color="var(--accent-color)" /> AdsGPT Login
            </h3>
            <p
              style={{
                color: "var(--text-secondary)",
                fontSize: "0.875rem",
                marginBottom: "1.25rem",
              }}
            >
              Enter your AdsGPT aMember username or email. Users will be
              auto-logged in via SSO when accessing AdsGPT.
            </p>
            <div
              style={{ display: "flex", gap: "0.75rem", marginBottom: "1rem" }}
            >
              <input
                type="text"
                className="input-field"
                placeholder="Username or email (e.g. enhanceranchi or user@email.com)"
                value={adsgptLogin}
                onChange={(e) => setAdsgptLogin(e.target.value)}
                disabled={adsgptSaving}
                style={{ flex: 1, minWidth: 0 }}
              />
              <button
                type="button"
                className="btn-primary"
                disabled={adsgptSaving || !adsgptLogin.trim()}
                onClick={handleSaveAdsgptLogin}
                style={{ whiteSpace: "nowrap" }}
              >
                {adsgptSaving ? "Saving..." : "Save"}
              </button>
            </div>
            {adsgptMsg && (
              <p
                style={{
                  fontSize: "0.85rem",
                  color: adsgptMsg.includes("✓")
                    ? "var(--accent-color)"
                    : "var(--danger-color)",
                }}
              >
                {adsgptMsg}
              </p>
            )}
          </div></SettingsSection>

          {isGenericVertical && (
            <SettingsSection section="integrations" integration="callified"><>
              {/* Callified Integration Card */}
              <div
                className="card"
                style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
              >
            <h3
              style={{
                fontSize: "1.25rem",
                fontWeight: "600",
                marginBottom: "1rem",
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
              }}
            >
              <PhoneCall size={20} color="var(--accent-color)" /> Callified
              Integration
            </h3>

            {/* Status Card */}
            {!callifiedLoading && (
              <div
                style={{
                  padding: "1rem",
                  marginBottom: "1.25rem",
                  borderRadius: "8px",
                  background: callifiedConnected
                    ? "rgba(16, 185, 129, 0.1)"
                    : "rgba(239, 68, 68, 0.1)",
                  border: `1px solid ${callifiedConnected ? "#10b981" : "#ef4444"}`,
                  display: "flex",
                  alignItems: "center",
                  gap: "0.75rem",
                }}
              >
                {callifiedConnected ? (
                  <>
                    <Check size={20} color="#10b981" />
                    <div style={{ flex: 1 }}>
                      <p
                        style={{
                          fontWeight: "500",
                          color: "#10b981",
                          margin: 0,
                        }}
                      >
                        ✓ Connected to Callified
                      </p>
                      {callifiedUpdatedAt && (
                        <p
                          style={{
                            color: "var(--text-secondary)",
                            fontSize: "0.75rem",
                            margin: "0.25rem 0 0 0",
                          }}
                        >
                          Connected since:{" "}
                          {formatDateMedium(callifiedUpdatedAt)}
                        </p>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <X size={20} color="#ef4444" />
                    <div style={{ flex: 1 }}>
                      <p
                        style={{
                          fontWeight: "500",
                          color: "#ef4444",
                          margin: 0,
                        }}
                      >
                        Not Connected
                      </p>
                      <p
                        style={{
                          color: "var(--text-secondary)",
                          fontSize: "0.75rem",
                          margin: "0.25rem 0 0 0",
                        }}
                      >
                        Add your API key to get started
                      </p>
                    </div>
                  </>
                )}
              </div>
            )}

            <p
              style={{
                color: "var(--text-secondary)",
                fontSize: "0.875rem",
                marginBottom: "1.25rem",
              }}
            >
              {callifiedConnected
                ? "Your Callified account is connected and ready to use."
                : "Enter your Callified API key (preferred) or email + password fallback to enable AI outbound calling."}
            </p>

            <form
              onSubmit={handleSaveCallifiedKey}
              autoComplete="off"
              data-form-type="other"
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "0.75rem",
              }}
            >
              {/* API Key */}
              <label style={{ fontSize: "0.875rem", color: "var(--text-secondary)" }}>
                API Key
              </label>
              <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
                <input
                  name="callified-api-key"
                  autoComplete="new-password"
                  data-1p-ignore
                  data-lpignore="true"
                  type={callifiedShowKey && !isCallifiedKeyMasked ? "text" : "password"}
                  className="input-field"
                  placeholder={isCallifiedKeyMasked ? "API key is saved" : "ck_..."}
                  value={callifiedApiKey}
                  onChange={(e) => { setCallifiedApiKey(e.target.value); setCallifiedDirty(true); }}
                  readOnly={isCallifiedKeyMasked}
                  disabled={callifiedSaving}
                  style={{ width: "100%", minWidth: 0, paddingRight: "40px" }}
                />
                {!isCallifiedKeyMasked && (
                  <button
                    type="button"
                    onClick={() => setCallifiedShowKey(!callifiedShowKey)}
                    disabled={callifiedSaving}
                    style={{
                      position: "absolute",
                      right: "0.75rem",
                      top: "50%",
                      transform: "translateY(-50%)",
                      background: "transparent",
                      border: "none",
                      color: "var(--text-secondary)",
                      cursor: "pointer",
                      padding: "0.25rem",
                      display: "flex",
                      alignItems: "center",
                    }}
                  >
                    {callifiedShowKey ? <Eye size={18} /> : <EyeOff size={18} />}
                  </button>
                )}
              </div>

              {/* Base URL */}
              <label style={{ fontSize: "0.875rem", color: "var(--text-secondary)", marginTop: "0.25rem" }}>
                Base URL
              </label>
              <input
                type="text"
                className="input-field"
                placeholder="Enter the URL"
                value={callifiedBaseUrl}
                onChange={(e) => { setCallifiedBaseUrl(e.target.value); setCallifiedDirty(true); }}
                disabled={callifiedSaving}
              />

              <div style={{ borderTop: "1px solid var(--border-color)", paddingTop: "0.75rem", marginTop: "0.25rem" }}>
                <p style={{ fontSize: "0.8125rem", color: "var(--text-secondary)", margin: "0 0 0.5rem 0" }}>
                  Fallback authentication (used only if API key is not set)
                </p>

                {/* Fallback Email */}
                <label htmlFor="callified-fallback-email" style={{ fontSize: "0.875rem", color: "var(--text-secondary)" }}>
                  Email
                </label>
                <input
                  id="callified-fallback-email"
                  name="callified-fallback-contact"
                  type="email"
                  autoComplete="off"
                  data-1p-ignore
                  data-lpignore="true"
                  data-form-type="other"
                  className="input-field"
                  placeholder=""
                  value={callifiedEmail}
                  onChange={(e) => { setCallifiedEmail(e.target.value); setCallifiedDirty(true); }}
                  disabled={callifiedSaving}
                  style={{ marginBottom: "0.5rem" }}
                />

                {/* Fallback Password */}
                <label htmlFor="callified-fallback-password" style={{ fontSize: "0.875rem", color: "var(--text-secondary)" }}>
                  Password
                </label>
                <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
                  <input
                    id="callified-fallback-password"
                    name="callified-fallback-secret"
                    type={callifiedShowPassword ? "text" : "password"}
                    autoComplete="new-password"
                    data-1p-ignore
                    data-lpignore="true"
                    data-form-type="other"
                    className="input-field"
                    placeholder="••••••••"
                    value={callifiedPassword}
                    onChange={(e) => { setCallifiedPassword(e.target.value); setCallifiedDirty(true); }}
                    disabled={callifiedSaving}
                    style={{ width: "100%", minWidth: 0, paddingRight: "40px" }}
                  />
                  <button
                    type="button"
                    onClick={() => setCallifiedShowPassword(!callifiedShowPassword)}
                    disabled={callifiedSaving}
                    style={{
                      position: "absolute",
                      right: "0.75rem",
                      top: "50%",
                      transform: "translateY(-50%)",
                      background: "transparent",
                      border: "none",
                      color: "var(--text-secondary)",
                      cursor: "pointer",
                      padding: "0.25rem",
                      display: "flex",
                      alignItems: "center",
                    }}
                  >
                    {callifiedShowPassword ? <Eye size={18} /> : <EyeOff size={18} />}
                  </button>
                </div>
              </div>

              {/* Webhook Secret */}
              <label style={{ fontSize: "0.875rem", color: "var(--text-secondary)", marginTop: "0.25rem" }}>
                Webhook Secret (optional)
              </label>
              <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
                <input
                  type={callifiedShowWebhookSecret ? "text" : "password"}
                  className="input-field"
                  placeholder="HMAC secret for inbound Callified webhooks"
                  value={callifiedWebhookSecret}
                  onChange={(e) => { setCallifiedWebhookSecret(e.target.value); setCallifiedDirty(true); }}
                  disabled={callifiedSaving}
                  style={{ width: "100%", minWidth: 0, paddingRight: "40px" }}
                />
                <button
                  type="button"
                  onClick={() => setCallifiedShowWebhookSecret(!callifiedShowWebhookSecret)}
                  disabled={callifiedSaving}
                  style={{
                    position: "absolute",
                    right: "0.75rem",
                    top: "50%",
                    transform: "translateY(-50%)",
                    background: "transparent",
                    border: "none",
                    color: "var(--text-secondary)",
                    cursor: "pointer",
                    padding: "0.25rem",
                    display: "flex",
                    alignItems: "center",
                  }}
                >
                  {callifiedShowWebhookSecret ? <Eye size={18} /> : <EyeOff size={18} />}
                </button>
              </div>

              <div style={{ display: "flex", gap: "0.75rem", alignItems: "center", marginTop: "0.5rem" }}>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={callifiedSaving || !callifiedDirty}
                  style={{ whiteSpace: "nowrap" }}
                >
                  {callifiedSaving ? (
                    <>
                      <Loader size={16} style={{ animation: "spin 1s linear infinite" }} />{" "}
                      Saving…
                    </>
                  ) : callifiedConnected ? (
                    "Update Configuration"
                  ) : (
                    "Connect to Callified"
                  )}
                </button>

                {callifiedConnected && (
                  <button
                    type="button"
                    onClick={handleDisconnectCallified}
                    disabled={callifiedSaving}
                    style={{
                      padding: "0.75rem 1rem",
                      borderRadius: "6px",
                      background: "rgba(239, 68, 68, 0.1)",
                      color: "#ef4444",
                      border: "1px solid #ef4444",
                      cursor: "pointer",
                      fontSize: "0.875rem",
                      fontWeight: "500",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {callifiedSaving ? "Disconnecting..." : "Disconnect"}
                  </button>
                )}
              </div>
            </form>

            {callifiedMsg && (
              <p
                style={{
                  marginTop: "1rem",
                  fontSize: "0.85rem",
                  color:
                    callifiedMsg.includes("✓") ||
                    callifiedMsg.includes("Connected") ||
                    callifiedMsg.includes("successfully")
                      ? "var(--accent-color)"
                      : "var(--danger-color)",
                }}
              >
                {callifiedMsg}
              </p>
            )}
          </div>
          </></SettingsSection>
          )}

          {/* Simple Callified connect card — wellness/legacy verticals keep
              the original single-API-key "Connect" experience. */}
          {!isGenericVertical && ctxTenant?.vertical !== "travel" && (
            <SettingsSection section="integrations" integration="callified" className="gs-legacy-callified"><div
              className="card"
              style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
            >
              <h3
                style={{
                  fontSize: "1.25rem",
                  fontWeight: "600",
                  marginBottom: "1rem",
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                }}
              >
                <PhoneCall size={20} color="var(--accent-color)" /> Callified
                Integration
              </h3>

              {!callifiedLoading && (
                <div
                  style={{
                    padding: "1rem",
                    marginBottom: "1.25rem",
                    borderRadius: "8px",
                    background: callifiedConnected
                      ? "rgba(16, 185, 129, 0.1)"
                      : "rgba(239, 68, 68, 0.1)",
                    border: `1px solid ${callifiedConnected ? "#10b981" : "#ef4444"}`,
                    display: "flex",
                    alignItems: "center",
                    gap: "0.75rem",
                  }}
                >
                  {callifiedConnected ? (
                    <>
                      <Check size={20} color="#10b981" />
                      <div style={{ flex: 1 }}>
                        <p style={{ fontWeight: "500", color: "#10b981", margin: 0 }}>
                          ✓ Connected to Callified
                        </p>
                      </div>
                    </>
                  ) : (
                    <>
                      <X size={20} color="#ef4444" />
                      <div style={{ flex: 1 }}>
                        <p style={{ fontWeight: "500", color: "#ef4444", margin: 0 }}>
                          Not Connected
                        </p>
                        <p
                          style={{
                            color: "var(--text-secondary)",
                            fontSize: "0.75rem",
                            margin: "0.25rem 0 0 0",
                          }}
                        >
                          Add your API key to get started
                        </p>
                      </div>
                    </>
                  )}
                </div>
              )}

              <p
                style={{
                  color: "var(--text-secondary)",
                  fontSize: "0.875rem",
                  marginBottom: "1.25rem",
                }}
              >
                Enter your Callified API key to enable voice and WhatsApp integration.
              </p>

              <form
                onSubmit={handleConnectSimpleCallified}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "0.75rem",
                }}
              >
                <label htmlFor="wellness-callified-api-key" style={{ fontSize: "0.875rem", color: "var(--text-secondary)" }}>
                  API Key
                </label>
                <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
                  <input
                    id="wellness-callified-api-key"
                    type={callifiedShowKey && !isCallifiedKeyMasked ? "text" : "password"}
                    className="input-field"
                    placeholder={isCallifiedKeyMasked ? "API key is saved" : "ck_..."}
                    value={callifiedApiKey}
                    onChange={(e) => { setCallifiedApiKey(e.target.value); setCallifiedDirty(true); }}
                    readOnly={isCallifiedKeyMasked}
                    disabled={callifiedSaving}
                    style={{ width: "100%", minWidth: 0, paddingRight: "40px" }}
                  />
                  {!isCallifiedKeyMasked && (
                    <button
                      type="button"
                      onClick={() => setCallifiedShowKey(!callifiedShowKey)}
                      disabled={callifiedSaving}
                      style={{
                        position: "absolute",
                        right: "0.75rem",
                        top: "50%",
                        transform: "translateY(-50%)",
                        background: "transparent",
                        border: "none",
                        color: "var(--text-secondary)",
                        cursor: "pointer",
                        padding: "0.25rem",
                        display: "flex",
                        alignItems: "center",
                      }}
                    >
                      {callifiedShowKey ? <Eye size={18} /> : <EyeOff size={18} />}
                    </button>
                  )}
                </div>

                <label htmlFor="wellness-callified-base-url" style={{ fontSize: "0.875rem", color: "var(--text-secondary)", marginTop: "0.25rem" }}>
                  Base URL
                </label>
                <input
                  id="wellness-callified-base-url"
                  type="text"
                  className="input-field"
                  placeholder={DEFAULT_CALLIFIED_BASE_URL}
                  value={callifiedBaseUrl}
                  onChange={(e) => { setCallifiedBaseUrl(e.target.value); setCallifiedDirty(true); }}
                  disabled={callifiedSaving}
                />

                <div style={{ display: "flex", gap: "0.75rem", alignItems: "center", marginTop: "0.5rem" }}>
                  <button
                    type="submit"
                    className="btn-primary"
                    disabled={callifiedSaving || (callifiedConnected && !callifiedDirty)}
                    style={{ whiteSpace: "nowrap" }}
                  >
                    {callifiedSaving ? (
                      <>
                        <Loader size={16} style={{ animation: "spin 1s linear infinite" }} />{" "}
                        Connecting…
                      </>
                    ) : (
                      "Connect to Callified"
                    )}
                  </button>

                  {callifiedConnected && (
                    <button
                      type="button"
                      onClick={handleDisconnectCallified}
                      disabled={callifiedSaving}
                      style={{
                        padding: "0.75rem 1rem",
                        borderRadius: "6px",
                        background: "rgba(239, 68, 68, 0.1)",
                        color: "#ef4444",
                        border: "1px solid #ef4444",
                        cursor: "pointer",
                        fontSize: "0.875rem",
                        fontWeight: "500",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {callifiedSaving ? "Disconnecting..." : "Disconnect"}
                    </button>
                  )}
                </div>
              </form>

              {callifiedMsg && (
                <p
                  style={{
                    marginTop: "1rem",
                    fontSize: "0.85rem",
                    color:
                      callifiedMsg.includes("✓") ||
                      callifiedMsg.includes("Connected") ||
                      callifiedMsg.includes("successfully")
                        ? "var(--accent-color)"
                        : "var(--danger-color)",
                  }}
                >
                  {callifiedMsg}
                </p>
              )}
            </div></SettingsSection>
          )}

          {/* Organization-wide AI settings. The card writes to the shared
              AI provider resolver state so every tenant can either configure
              BYOK or request CRM-managed AI access from one place. */}
          {hasPermission("settings", "manage") && <SettingsSection section="ai" surface="ai_generation"><OrganizationAiSettingsCard /></SettingsSection>}
          {hasPermission("settings", "manage") && isGenericVertical && <SettingsSection section="ai" surface="ai_generation"><LandingSitesSettingsCard /></SettingsSection>}

          {/* WhatsApp / Meta Configuration — per-tenant Meta Cloud API
              credentials. Generic and Wellness organizations connect their
              OWN WhatsApp Business account; there is no shared platform
              number. Credentials are validated against Meta before the
              integration activates, and the backend route is ADMIN-gated
              independently of this render guard. Travel (Wati) and
              WhatsApp-Web (QR) transports have separate surfaces. */}
          {hasPermission("settings", "manage") && isGenericVertical && (
            <SettingsSection section="integrations" integration="whatsapp" className="gs-wa"><WhatsAppMetaConfigCard compactHints onConnectionStatusChange={reportWhatsAppConnection} /></SettingsSection>
          )}
          {hasPermission("settings", "manage") && ctxTenant?.vertical === "wellness" && (
            <SettingsSection section="integrations" integration="whatsapp" className="gs-wa"><WhatsAppMetaConfigCard compactHints onConnectionStatusChange={reportWhatsAppConnection} /></SettingsSection>
          )}

          {/* Twilio remains available under Communication Channels; this is
              the same per-tenant configuration surfaced in Generic CRM
              Settings for administrators who manage integrations here. */}
          {hasPermission("settings", "manage") && isGenericVertical && (
            <SettingsSection section="integrations" integration="twilio"><TwilioSettingsCard portalDialogs={hasSettingsWorkspace} onConnectionStatusChange={reportTwilioConnection} /></SettingsSection>
          )}

          {hasPermission("settings", "manage") && (isGenericVertical || ctxTenant?.vertical === "travel") && (
            <SettingsSection section="leadcapture" surface="forms_tracking"><GenericRecaptchaSettingsCard notify={notify} isTravel={ctxTenant?.vertical === "travel"} /></SettingsSection>
          )}

          {hasPermission("settings", "manage") && isGenericVertical && (
            <SettingsSection section="leadcapture" surface="forms_tracking"><GenericWebFormAutomaticTrackingCard /></SettingsSection>
          )}

          {/* Webhook Signing Credential — per-tenant HMAC secret for outbound
              webhooks (GlobusPhone lead-sync). Permission-aware and
              subscription-gated server-side. */}
          <SettingsSection section="developer" surface="api_webhooks"><WebhookSigningCredential portalDialogs={hasSettingsWorkspace} /></SettingsSection>

          {/* External Lead Domains — partner origins allowed to embed lead
              capture surfaces. Shared across travel, wellness, and generic. */}
          {hasPermission("settings", "manage") && (
            <SettingsSection section="leadcapture" surface="forms_tracking"><LeadSourceAllowlistCard tenantId={leadSourceTenantId} /></SettingsSection>
          )}

          {/* Notification Preferences Card */}
          {canUseNotificationSettings && (
            <SettingsSection section="notifications" surface="notification_settings"><NotificationPreferencesCard notify={notify} isTravel={ctxTenant?.vertical === "travel"} isGeneric={ctxTenant?.vertical === "generic"} canManageEmailRecipients={canManageEmailRecipients} /></SettingsSection>
          )}

          {/* Branding Card */}
          <SettingsSection section="branding"><div
            className="card"
            style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
          >
            <h3
              style={{
                fontSize: "1.25rem",
                fontWeight: "600",
                marginBottom: "0.35rem",
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
              }}
            >
              <Palette size={20} color="var(--accent-color)" />
              {brandingSubBrand ? `Branding — ${subBrandShortLabel(brandingSubBrand)}` : ctxTenant?.vertical === "generic" ? "Brand assets" : "Branding"}
            </h3>
            <p
              style={{
                color: "var(--text-secondary)",
                fontSize: "0.875rem",
                marginBottom: "1.25rem",
              }}
            >
              {brandingSubBrand
                ? `Editing the logo and color for ${subBrandShortLabel(brandingSubBrand)}. Switch the Sub Brand dropdown in the sidebar to edit a different brand.`
                : ctxTenant?.vertical === "travel"
                  ? "Upload your default logo and pick a brand color. These are the company-wide fallback shown in the sidebar and on branded PDFs whenever a sub-brand has no branding of its own."
                  : "Set your organization logo and colors for a consistent look across the CRM and branded documents."}
            </p>

            {/* #479: Branding two-column (Logo | Brand color) collapses to
              single-column under ~360px-each via auto-fit + minmax, fixing
              the "B colo..." label clip + "Save c..." button-text clip on
              ~425px viewports. */}
            <div className={hasSettingsWorkspace ? "gs-br-grid" : undefined}
              style={{
                display: "grid",
                gridTemplateColumns:
                  "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
                gap: "2rem",
                alignItems: "start",
              }}
            >
              {/* Logo */}
              <div className={hasSettingsWorkspace ? "gs-br-logo" : undefined} style={{ minWidth: 0 }}>
                <div className={hasSettingsWorkspace ? "gs-field-label" : undefined} style={{ display: hasSettingsWorkspace ? "flex" : "contents" }}><label
                  style={{
                    display: "block",
                    marginBottom: "0.5rem",
                    fontSize: "0.875rem",
                    color: "var(--text-secondary)",
                    fontWeight: 500,
                  }}
                >
                  <ImageIcon
                    size={14}
                    style={{ verticalAlign: "middle", marginRight: "0.35rem" }}
                  />{" "}
                  Logo
                </label>{hasSettingsWorkspace && <SettingsHelp label="Logo">
                  PNG, JPG, GIF, WEBP or SVG. Max 20 MB. Square works best.
                </SettingsHelp>}</div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "1rem",
                    marginBottom: "0.75rem",
                    flexWrap: "wrap",
                  }}
                >
                  {/* Preview tile — staged file wins over saved logo so the
                    user can see what they're about to commit. Broken
                    logoUrl falls back to a dashed placeholder instead of
                    leaving the classic broken-image icon in place. */}
                  {stagedPreviewUrl ? (
                    <div style={{ position: "relative" }}>
                      <img
                        src={stagedPreviewUrl}
                        alt="New logo preview"
                        style={{
                          width: 80,
                          height: 80,
                          borderRadius: 8,
                          objectFit: "cover",
                          border: "2px solid var(--accent-color)",
                        }}
                      />
                      <span
                        style={{
                          position: "absolute",
                          bottom: -8,
                          left: "50%",
                          transform: "translateX(-50%)",
                          background: "var(--accent-color)",
                          color: "#fff",
                          fontSize: "0.65rem",
                          padding: "0.1rem 0.45rem",
                          borderRadius: 999,
                          whiteSpace: "nowrap",
                          fontWeight: 600,
                        }}
                      >
                        Pending
                      </span>
                    </div>
                  ) : branding.logoUrl && !logoBroken ? (
                    <img
                      src={branding.logoUrl}
                      alt="Current logo"
                      onError={() => setLogoBroken(true)}
                      style={{
                        width: 80,
                        height: 80,
                        borderRadius: 8,
                        objectFit: "cover",
                        border: "1px solid var(--border-color)",
                      }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 80,
                        height: 80,
                        borderRadius: 8,
                        border: "1px dashed var(--border-color)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        color: "var(--text-secondary)",
                        fontSize: "0.7rem",
                        textAlign: "center",
                        flexDirection: "column",
                        gap: "0.2rem",
                      }}
                    >
                      <ImageIcon size={22} />
                      <span>{logoBroken ? "Image broken" : "No logo"}</span>
                    </div>
                  )}

                  {/* Hidden native input; visible buttons trigger it. */}
                  <input
                    ref={logoInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
                    onChange={handlePickLogo}
                    style={{ display: "none" }}
                  />

                  <div
                    style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}
                  >
                    {stagedLogo ? (
                      <>
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={handleSaveLogo}
                          disabled={logoUploading}
                          style={{ whiteSpace: "nowrap" }}
                        >
                          {logoUploading ? "Uploading…" : "Save logo"}
                        </button>
                        <button
                          type="button"
                          onClick={() => logoInputRef.current?.click()}
                          disabled={logoUploading}
                          style={{
                            padding: "0.5rem 0.9rem",
                            background: "transparent",
                            border: "1px solid var(--border-color)",
                            borderRadius: 6,
                            color: "var(--text-primary)",
                            cursor: "pointer",
                            whiteSpace: "nowrap",
                          }}
                        >
                          Pick another
                        </button>
                        <button
                          type="button"
                          onClick={cancelStagedLogo}
                          disabled={logoUploading}
                          style={{
                            padding: "0.5rem 0.9rem",
                            background: "transparent",
                            border: "1px solid var(--border-color)",
                            borderRadius: 6,
                            color: "var(--danger-color, #ef4444)",
                            cursor: "pointer",
                            whiteSpace: "nowrap",
                          }}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => logoInputRef.current?.click()}
                          disabled={logoUploading}
                          style={{ whiteSpace: "nowrap" }}
                        >
                          {branding.logoUrl && !logoBroken
                            ? "Replace logo"
                            : "Upload logo"}
                        </button>
                        {branding.logoUrl && !logoBroken && (
                          <button
                            type="button"
                            onClick={handleDeleteLogo}
                            disabled={logoDeleting}
                            style={{
                              padding: "0.5rem 0.9rem",
                              background: "transparent",
                              border: "1px solid var(--border-color)",
                              borderRadius: 6,
                              color: "var(--danger-color, #ef4444)",
                              cursor: "pointer",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {logoDeleting ? "Deleting…" : "Delete logo"}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
                {!hasSettingsWorkspace && <p
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: "0.75rem",
                  }}
                >
                  PNG, JPG, GIF, WEBP or SVG. Max 20 MB. Square works best.
                </p>}
              </div>

              {/* Brand color — original; sidebar section labels + PDFs */}
              <div className={hasSettingsWorkspace ? "gs-br-color" : undefined} style={{ minWidth: 0 }}>
                <div className={hasSettingsWorkspace ? "gs-field-label" : undefined} style={{ display: hasSettingsWorkspace ? "flex" : "contents" }}><label
                  style={{
                    display: "block",
                    marginBottom: "0.5rem",
                    fontSize: "0.875rem",
                    color: "var(--text-secondary)",
                    fontWeight: 500,
                  }}
                >
                  <Palette
                    size={14}
                    style={{ verticalAlign: "middle", marginRight: "0.35rem" }}
                  />{" "}
                  Brand color
                </label>{hasSettingsWorkspace && <SettingsHelp label="Brand color">
                  6-digit hex. Leave blank to fall back to the default theme
                  accent.
                </SettingsHelp>}</div>
                {/* #479: flexWrap + whiteSpace:nowrap on the Save button so the
                  button stays as one piece ("Save c..." → "Save color") even
                  when wrapped to its own line. min-width:0 on the hex input
                  lets it shrink instead of pushing the button off-screen. */}
                <div className={hasSettingsWorkspace ? "gs-br-inputs" : undefined}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.75rem",
                    marginBottom: "0.75rem",
                    flexWrap: "wrap",
                  }}
                >
                  <input aria-label={hasSettingsWorkspace ? "Brand color picker" : undefined}
                    type="color"
                    value={
                      /^#[0-9a-fA-F]{6}$/.test(branding.brandColor || "")
                        ? branding.brandColor
                        : DEFAULT_BRAND_COLOR
                    }
                    onChange={(e) =>
                      setBranding({ ...branding, brandColor: e.target.value })
                    }
                    style={{
                      width: 48,
                      height: 40,
                      border: "1px solid var(--border-color)",
                      borderRadius: 8,
                      cursor: "pointer",
                      padding: 2,
                      background: "var(--input-bg)",
                    }}
                  />
                  <input aria-label={hasSettingsWorkspace ? "Brand color hex" : undefined}
                    type="text"
                    className="input-field"
                    placeholder={DEFAULT_BRAND_COLOR}
                    value={branding.brandColor || ""}
                    onChange={(e) =>
                      setBranding({ ...branding, brandColor: e.target.value })
                    }
                    style={{ flex: "1 1 120px", minWidth: 0 }}
                  />
                  <div className={hasSettingsWorkspace ? "gs-br-actions" : undefined} style={{ display: hasSettingsWorkspace ? "flex" : "contents" }}><button
                    type="button"
                    className="btn-primary"
                    disabled={brandingSaving}
                    onClick={handleSaveBrandColor}
                    style={{ whiteSpace: "nowrap" }}
                  >
                    {brandingSaving ? "Saving..." : "Save color"}
                  </button></div>
                </div>
                {!hasSettingsWorkspace && <p
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: "0.75rem",
                  }}
                >
                  6-digit hex. Leave blank to fall back to the default theme
                  accent.
                </p>}
              </div>

              {/* Theme color — controls the full UI: sidebar bg, buttons, tabs, focus rings */}
              <div className={hasSettingsWorkspace ? "gs-br-color" : undefined} style={{ minWidth: 0 }}>
                <div className={hasSettingsWorkspace ? "gs-field-label" : undefined} style={{ display: hasSettingsWorkspace ? "flex" : "contents" }}><label
                  style={{
                    display: "block",
                    marginBottom: "0.5rem",
                    fontSize: "0.875rem",
                    color: "var(--text-secondary)",
                    fontWeight: 500,
                  }}
                >
                  <Palette
                    size={14}
                    style={{ verticalAlign: "middle", marginRight: "0.35rem" }}
                  />{" "}
                  Theme color
                </label>{hasSettingsWorkspace && <SettingsHelp label="Theme color">
                  Changes buttons, tabs, highlights, and focus rings. Enter a 6-digit hex color,
                  or reset to your {ctxTenant?.vertical === "travel" ? "Travel CRM" : ctxTenant?.vertical === "wellness" ? "Wellness CRM" : "default"} theme.
                </SettingsHelp>}</div>
                <div className={hasSettingsWorkspace ? "gs-br-inputs" : undefined}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.75rem",
                    marginBottom: "0.75rem",
                    flexWrap: "wrap",
                  }}
                >
                  <input aria-label={hasSettingsWorkspace ? "Theme color picker" : undefined}
                    type="color"
                    value={
                      /^#[0-9a-fA-F]{6}$/.test(branding.themeColor || "")
                        ? branding.themeColor
                        : DEFAULT_BRAND_COLOR
                    }
                    onChange={(e) =>
                      setBranding({ ...branding, themeColor: e.target.value })
                    }
                    style={{
                      width: 48,
                      height: 40,
                      border: "1px solid var(--border-color)",
                      borderRadius: 8,
                      cursor: "pointer",
                      padding: 2,
                      background: "var(--input-bg)",
                    }}
                  />
                  <input aria-label={hasSettingsWorkspace ? "Theme color hex" : undefined}
                    type="text"
                    className="input-field"
                    placeholder={DEFAULT_BRAND_COLOR}
                    value={branding.themeColor || ""}
                    onChange={(e) =>
                      setBranding({ ...branding, themeColor: e.target.value })
                    }
                    style={{ flex: "1 1 120px", minWidth: 0 }}
                  />
                  <div className={hasSettingsWorkspace ? "gs-br-actions" : undefined} style={{ display: hasSettingsWorkspace ? "flex" : "contents" }}><button
                    type="button"
                    className="btn-primary"
                    disabled={themeColorSaving}
                    onClick={handleSaveThemeColor}
                    style={{ whiteSpace: "nowrap" }}
                  >
                    {themeColorSaving ? "Saving..." : "Save color"}
                  </button>
                  {branding.themeColor && (
                    <button
                      type="button"
                      disabled={themeColorSaving}
                      onClick={async () => {
                        setBranding((b) => ({ ...b, themeColor: "" }));
                        setThemeColorSaving(true);
                        setBrandingMsg("");
                        try {
                          await fetchApi("/api/wellness/branding/theme-color", {
                            method: "PUT",
                            body: JSON.stringify({ themeColor: null }),
                          });
                          if (setTenant && ctxTenant)
                            setTenant({ ...ctxTenant, themeColor: null });
                          setBrandingMsg("Reset to logo default.");
                        } catch (err) {
                          setBrandingMsg(err?.body?.error || err?.message || "Reset failed");
                        } finally {
                          setThemeColorSaving(false);
                        }
                      }}
                      style={{
                        whiteSpace: "nowrap",
                        background: "transparent",
                        border: "1px solid var(--border-color)",
                        borderRadius: 8,
                        padding: "0.45rem 0.85rem",
                        fontSize: "0.85rem",
                        color: "var(--text-secondary)",
                        cursor: "pointer",
                      }}
                    >
                      Reset to default
                    </button>
                  )}</div>
                </div>
                {!hasSettingsWorkspace && <p
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: "0.75rem",
                  }}
                >
                  {ctxTenant?.vertical === "generic"
                    ? "Changes buttons, tabs, highlights, and focus rings. Enter a 6-digit hex color, or reset to the default theme."
                    : "6-digit hex. Changes buttons, tabs, active highlights, and focus rings. Leave blank (or reset) to restore the Dr. Enhance gold palette."}
                </p>}
              </div>
            </div>

            {brandingMsg && (
              <p
                style={{
                  marginTop: "1rem",
                  fontSize: "0.85rem",
                  color: "var(--accent-color)",
                }}
              >
                {brandingMsg}
              </p>
            )}
          </div></SettingsSection>

          {/* Your Brands — multi-brand (BrandKit) management. Travel-vertical
              only: sub-brands (TMC / RFU / Travel Stall / Visa Sure) are a
              travel-only concept, so generic/wellness tenants never see this
              card and their experience is byte-for-byte unchanged (single
              default brand above, no "Add Another Brand" affordance). Reuses
              the same /api/brand-kits backend the full /admin/brand-kits
              page manages — this card only handles the common "add a new
              brand with a logo + color" path; version history / advanced
              fields (fonts, PDF headers, etc.) stay on the dedicated page. */}
          {ctxTenant?.vertical === "travel" && (
            <SettingsSection section="branding" className="gs-brands"><div className="card" style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: "1rem",
                  flexWrap: "wrap",
                  gap: "0.75rem",
                }}
              >
                <h3
                  style={{
                    fontSize: "1.25rem",
                    fontWeight: "600",
                    display: "flex",
                    alignItems: "center",
                    gap: "0.5rem",
                    margin: 0,
                  }}
                >
                  <Palette size={20} color="var(--accent-color)" /> Your Brands
                </h3>
                <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
                  <Link
                    to="/admin/brand-kits"
                    style={{ fontSize: "0.8rem", color: "var(--accent-color)", display: "inline-flex", alignItems: "center", gap: 4 }}
                  >
                    Manage all brands <ArrowRight size={13} />
                  </Link>
                  {availableSubBrands.length > 0 && (
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={openAddBrand}
                      style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}
                    >
                      <Plus size={15} /> Add Another Brand
                    </button>
                  )}
                </div>
              </div>
              <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginBottom: "1.25rem" }}>
                Give each sub-brand its own logo and color. The sidebar shows a brand's own
                logo when set, and falls back to the default brand above otherwise.
              </p>

              {brandKitsLoading ? (
                <p style={{ color: "var(--text-secondary)", fontSize: "0.85rem" }}>Loading…</p>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                  {SUB_BRAND_IDS.map((id) => {
                    const kit = brandKits.find((k) => k.subBrand === id);
                    return (
                      <div
                        key={id}
                        className="gs-brand-row"
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "0.75rem",
                          padding: "0.6rem 0.85rem",
                          borderRadius: 8,
                          border: "1px solid var(--border-color)",
                          background: subBrandBackground(id),
                        }}
                      >
                        {kit?.logoUrl ? (
                          <img
                            src={kit.logoUrl}
                            alt=""
                            style={{ width: 32, height: 32, borderRadius: 6, objectFit: "cover" }}
                          />
                        ) : (
                          <div
                            style={{
                              width: 32,
                              height: 32,
                              borderRadius: 6,
                              border: "1px dashed var(--border-color)",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              color: "var(--text-secondary)",
                            }}
                          >
                            <ImageIcon size={14} />
                          </div>
                        )}
                        <span style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontWeight: 500, fontSize: "0.9rem", flex: 1 }}>
                          {subBrandShortLabel(id)}
                          {ctxTenant?.defaultSubBrand === id && (
                            <span
                              style={{
                                fontSize: "0.65rem", fontWeight: 700, textTransform: "uppercase",
                                padding: "0.15rem 0.45rem", borderRadius: 999,
                                background: "var(--accent-color)", color: "#fff",
                              }}
                            >
                              Default
                            </span>
                          )}
                        </span>
                        {kit ? (
                          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
                            {ctxTenant?.defaultSubBrand !== id && (
                              <button
                                type="button"
                                onClick={() => handleSetDefaultBrand(kit)}
                                disabled={settingDefaultId === kit.id}
                                style={{ fontSize: "0.8rem", color: "var(--text-secondary)", background: "none", border: "none", cursor: "pointer", padding: 0 }}
                              >
                                {settingDefaultId === kit.id ? "Setting…" : "Set as Default"}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openEditBrand(kit)}
                              style={{ fontSize: "0.8rem", color: "var(--accent-color)", background: "none", border: "none", cursor: "pointer", padding: 0 }}
                            >
                              Edit logo / color
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingKit(null);
                              setAddBrandForm({ subBrand: id, logoUrl: "", primaryColor: "" });
                              pickAddBrandFile(null);
                              setAddBrandError("");
                              setShowAddBrand(true);
                            }}
                            style={{ fontSize: "0.8rem", color: "var(--accent-color)", background: "none", border: "none", cursor: "pointer", padding: 0 }}
                          >
                            + Set up
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div></SettingsSection>
          )}

          {/* Add Another Brand — compact modal. Uploads a logo (optional) via
              /api/brand-kits/upload, then creates the active BrandKit row.
              Advanced fields stay on /admin/brand-kits. */}
          {ctxTenant?.vertical === "travel" && showAddBrand && (
            createPortal(<div className="gs-dialog gs-brand-dialog" role="dialog" aria-modal="true" aria-label={editingKit ? "Edit brand" : "Add another brand"}
              onClick={() => !addBrandSaving && setShowAddBrand(false)}
              style={{
                position: "fixed",
                inset: 0,
                background: "rgba(0,0,0,0.5)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                zIndex: 1000,
              }}
            >
              <form
                onClick={(e) => e.stopPropagation()}
                onSubmit={handleAddBrandSubmit}
                className="card"
                style={{ width: "min(94vw, 420px)", padding: "1.5rem" }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "1rem" }}>
                  <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 600 }}>
                    {editingKit ? `Edit ${subBrandShortLabel(editingKit.subBrand)} branding` : "Add Another Brand"}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowAddBrand(false)}
                    disabled={addBrandSaving}
                    aria-label="Close brand dialog"
                    style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-secondary)" }}
                  >
                    <X size={18} />
                  </button>
                </div>

                <label style={{ display: "block", marginBottom: "0.4rem", fontSize: "0.85rem", fontWeight: 500 }}>
                  Brand Name *
                </label>
                {editingKit ? (
                  <input
                    className="input-field"
                    disabled
                    value={subBrandShortLabel(editingKit.subBrand)}
                    style={{ width: "100%", marginBottom: "1rem" }}
                  />
                ) : (
                  <select
                    className="input-field"
                    required
                    value={addBrandForm.subBrand}
                    onChange={(e) => setAddBrandForm({ ...addBrandForm, subBrand: e.target.value })}
                    style={{ width: "100%", marginBottom: "1rem" }}
                  >
                    {availableSubBrands.map((id) => (
                      <option key={id} value={id}>{subBrandShortLabel(id)}</option>
                    ))}
                  </select>
                )}

                <label style={{ display: "block", marginBottom: "0.4rem", fontSize: "0.85rem", fontWeight: 500 }}>
                  Brand Logo {editingKit ? "" : "(optional)"}
                </label>
                <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "1rem" }}>
                  {addBrandFilePreviewUrl ? (
                    <img
                      src={addBrandFilePreviewUrl}
                      alt="New logo preview"
                      style={{ width: 44, height: 44, borderRadius: 6, objectFit: "cover", border: "1px solid var(--accent-color)" }}
                    />
                  ) : addBrandForm.logoUrl ? (
                    <img
                      src={addBrandForm.logoUrl}
                      alt="Current logo"
                      style={{ width: 44, height: 44, borderRadius: 6, objectFit: "cover", border: "1px solid var(--border-color)" }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 44, height: 44, borderRadius: 6, border: "1px dashed var(--border-color)",
                        display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-secondary)",
                      }}
                    >
                      <ImageIcon size={16} />
                    </div>
                  )}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    onChange={(e) => pickAddBrandFile(e.target.files?.[0] || null)}
                    style={{ flex: 1, minWidth: 0, fontSize: "0.85rem" }}
                  />
                </div>

                <label style={{ display: "block", marginBottom: "0.4rem", fontSize: "0.85rem", fontWeight: 500 }}>
                  Brand Color (optional)
                </label>
                <div style={{ display: "flex", gap: "0.5rem", marginBottom: "1rem" }}>
                  <input
                    type="color"
                    value={/^#[0-9a-fA-F]{6}$/.test(addBrandForm.primaryColor) ? addBrandForm.primaryColor : DEFAULT_BRAND_COLOR}
                    onChange={(e) => setAddBrandForm({ ...addBrandForm, primaryColor: e.target.value })}
                    style={{ width: 44, height: 38, border: "1px solid var(--border-color)", borderRadius: 6, cursor: "pointer", padding: 2 }}
                  />
                  <input
                    type="text"
                    className="input-field"
                    placeholder={DEFAULT_BRAND_COLOR}
                    value={addBrandForm.primaryColor}
                    onChange={(e) => setAddBrandForm({ ...addBrandForm, primaryColor: e.target.value })}
                    style={{ flex: 1, minWidth: 0 }}
                  />
                </div>

                {addBrandError && (
                  <p style={{ color: "var(--danger-color, #ef4444)", fontSize: "0.8rem", marginBottom: "1rem" }}>
                    {addBrandError}
                  </p>
                )}

                <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    onClick={() => setShowAddBrand(false)}
                    disabled={addBrandSaving}
                    style={{ padding: "0.5rem 1rem", background: "transparent", border: "1px solid var(--border-color)", borderRadius: 6, color: "var(--text-primary)", cursor: "pointer" }}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn-primary" disabled={addBrandSaving}>
                    {addBrandSaving ? "Saving…" : editingKit ? "Save changes" : "Save Brand"}
                  </button>
                </div>
              </form>
            </div>, document.body)
          )}

          {/* Role Recovery — secondary entry point for the version-history /
              restore flow. Reuses the same backend endpoints the Roles &
              Permissions page uses; lives here so it stays reachable when
              `roles.read` has been lost on the user's role. Renders only
              when the user holds either roles.read OR settings.manage — the
              same OR-gate the backend endpoints enforce, so a render here
              and a successful API call always agree. */}
          {canSeeRecoverySection && (
            <SettingsSection section="roles" surface="role_recovery"><div
              className="card"
              data-testid="settings-role-recovery-card"
              style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
            >
              <h3
                style={{
                  fontSize: "1.25rem",
                  fontWeight: "600",
                  marginBottom: "0.5rem",
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                }}
              >
                <FileSignature size={18} /> Role Recovery
              </h3>
              <p
                style={{
                  color: "var(--text-secondary)",
                  fontSize: "0.85rem",
                  marginTop: 0,
                  marginBottom: "1rem",
                }}
              >
                Roll back a role's permissions to a previous saved version.
                Useful when a role's critical permissions are accidentally
                removed and the Roles &amp; Permissions page is no longer
                reachable.
                {!canRecover && (
                  <>
                    {" "}
                    You can review history here, but restoring a version
                    requires either <code>roles.manage</code> or{" "}
                    <code>settings.manage</code>.
                  </>
                )}
              </p>

              {recoveryLoading && (
                <p style={{ color: "var(--text-secondary)", fontSize: "0.85rem" }}>
                  Loading roles…
                </p>
              )}
              {recoveryError && !recoveryLoading && (
                <p
                  role="alert"
                  style={{
                    color: "#ef4444",
                    fontSize: "0.85rem",
                    background: "rgba(239,68,68,0.08)",
                    border: "1px solid rgba(239,68,68,0.4)",
                    borderRadius: 6,
                    padding: "0.5rem 0.7rem",
                  }}
                >
                  {recoveryError}
                </p>
              )}
              {!recoveryLoading && !recoveryError && recoveryRoles.length === 0 && (
                <p style={{ color: "var(--text-secondary)", fontSize: "0.85rem" }}>
                  No roles found for this tenant.
                </p>
              )}
              {!recoveryLoading && recoveryRoles.length > 0 && (
                <ul
                  data-testid="settings-role-recovery-list"
                  style={{
                    listStyle: "none",
                    padding: 0,
                    margin: 0,
                    display: "flex",
                    flexDirection: "column",
                    gap: "0.4rem",
                  }}
                >
                  {recoveryRoles.map((r) => (
                    <li
                      key={r.id}
                      style={{
                        padding: "0.55rem 0.7rem",
                        border: "1px solid var(--border-color)",
                        borderRadius: 8,
                        background: "var(--subtle-bg-1)",
                        display: "flex",
                        alignItems: "center",
                        gap: "0.75rem",
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600, fontSize: "0.9rem" }}>
                          {r.name}
                          <code
                            style={{
                              marginLeft: "0.5rem",
                              fontSize: "0.72rem",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {r.key}
                          </code>
                        </div>
                        {r.description && (
                          <div
                            style={{
                              fontSize: "0.75rem",
                              color: "var(--text-secondary)",
                              marginTop: "0.15rem",
                            }}
                          >
                            {r.description}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ fontSize: "0.78rem", padding: "0.3rem 0.7rem" }}
                        onClick={() => setRecoveryDialogRole(r)}
                        data-testid={`settings-role-recovery-open-${r.key}`}
                      >
                        View history
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {!recoveryLoading && !recoveryError && recoveryRoles.length > 0 && (
                <div
                  style={{
                    display: "flex",
                    justifyContent: "center",
                    alignItems: "center",
                    gap: "1rem",
                    marginTop: "0.75rem",
                    flexWrap: "wrap",
                  }}
                >
                  <button
                    type="button"
                    className="btn-secondary"
                    style={{ fontSize: "0.78rem", padding: "0.3rem 0.7rem" }}
                    onClick={() =>
                      setRecoveryPage((p) => Math.max(1, p - 1))
                    }
                    disabled={recoveryPage === 1}
                  >
                    Previous
                  </button>
                  <span
                    style={{
                      color: "var(--text-secondary)",
                      fontSize: "0.78rem",
                    }}
                  >
                    Page {recoveryPage} of {Math.max(recoveryTotalPages, 1)}
                    {recoveryTotal > 0 ? ` (${recoveryTotal} total)` : ""}
                  </span>
                  <button
                    type="button"
                    className="btn-secondary"
                    style={{ fontSize: "0.78rem", padding: "0.3rem 0.7rem" }}
                    onClick={() =>
                      setRecoveryPage((p) =>
                        Math.min(Math.max(recoveryTotalPages, 1), p + 1),
                      )
                    }
                    disabled={recoveryPage >= Math.max(recoveryTotalPages, 1)}
                  >
                    Next
                  </button>
                </div>
              )}

              <RoleHistoryDialog
                role={recoveryDialogRole}
                canManage={canRecover}
                open={!!recoveryDialogRole}
                onClose={() => setRecoveryDialogRole(null)}
                onRestored={() => {
                  setRecoveryDialogRole(null);
                  loadRecoveryRoles();
                }}
              />
            </div></SettingsSection>
          )}
      </SettingsWorkspace>
    </div>
  );
}

function GenericRecaptchaSettingsCard({ notify, isTravel = false }) {
  const siteKeySetting = isTravel ? "travel.webForm.recaptcha.siteKey" : "generic.webForm.recaptcha.siteKey";
  const secretKeySetting = isTravel ? "travel.webForm.recaptcha.secretKey" : "generic.webForm.recaptcha.secretKey";
  const verticalLabel = isTravel ? "Travel" : "Generic CRM";
  const [siteKey, setSiteKey] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [hasSecretKey, setHasSecretKey] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    fetchApi("/api/tenant-settings")
      .then((payload) => {
        if (!active) return;
        const rows = Array.isArray(payload?.settings) ? payload.settings : [];
        const site = rows.find((row) => row.key === siteKeySetting);
        const secret = rows.find((row) => row.key === secretKeySetting);
        setSiteKey(String(site?.value || payload?.defaults?.[siteKeySetting] || ""));
        setHasSecretKey(Boolean(
          secret?.hasValue || payload?.sensitiveDefaults?.[secretKeySetting],
        ));
      })
      .catch((error) => notify.error(error?.message || "Failed to load reCAPTCHA settings"))
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [notify, siteKeySetting, secretKeySetting]);

  const save = async (event) => {
    event.preventDefault();
    if (!siteKey.trim()) {
      notify.error("Enter the reCAPTCHA Site Key before saving.");
      return;
    }
    if (!secretKey.trim() && !hasSecretKey) {
      notify.error("Enter the reCAPTCHA Secret Key before saving.");
      return;
    }
    setSaving(true);
    try {
      await fetchApi(`/api/tenant-settings/${encodeURIComponent(siteKeySetting)}`, {
        method: "PUT",
        body: JSON.stringify({ value: siteKey.trim(), category: "general" }),
      });
      if (secretKey.trim()) {
        await fetchApi(`/api/tenant-settings/${encodeURIComponent(secretKeySetting)}`, {
          method: "PUT",
          body: JSON.stringify({ value: secretKey.trim(), category: "general" }),
        });
        setHasSecretKey(true);
        setSecretKey("");
      }
      notify.success("reCAPTCHA settings saved");
    } catch (error) {
      notify.error(error?.message || "Failed to save reCAPTCHA settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card" style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}>
      <h3 style={{ fontSize: "1.25rem", fontWeight: "600", marginBottom: "0.35rem" }}>
        Web Form reCAPTCHA
      </h3>
      <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginBottom: "1.25rem" }}>
        Configure Google reCAPTCHA v2 checkbox keys for {verticalLabel} web forms. The secret key is never displayed.
      </p>
      <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginBottom: "1.25rem" }}>
        Use a matching Site Key and Secret Key from the same “I’m not a robot” checkbox registration, with your form host domain allowed. v3 score-based, invisible, Android, and Enterprise keys are not compatible with this checkbox and can produce Google’s “Invalid key type” error.
      </p>
      <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginBottom: "1.25rem" }}>
        Register your website with Google reCAPTCHA to get the Site Key and Secret Key.{' '}
        <a
          href="https://www.google.com/recaptcha/admin/create"
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: "var(--primary-color, var(--accent-color, #6366f1))", textDecoration: "underline", fontWeight: "600" }}
        >
          Register with Google reCAPTCHA
        </a>
      </p>
      <form onSubmit={save}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: "1rem" }}>
          <label>
            <span style={{ display: "block", marginBottom: "0.35rem", fontWeight: "600" }}>Site Key</span>
            <input
              type="text"
              className="input-field"
              value={siteKey}
              onChange={(event) => setSiteKey(event.target.value)}
              placeholder="Google reCAPTCHA site key"
              disabled={loading || saving}
            />
          </label>
          <label>
            <span style={{ display: "block", marginBottom: "0.35rem", fontWeight: "600" }}>Secret Key</span>
            <input
              type="password"
              className="input-field"
              value={secretKey}
              onChange={(event) => setSecretKey(event.target.value)}
              placeholder={hasSecretKey ? "Secret key is configured" : "Google reCAPTCHA secret key"}
              autoComplete="new-password"
              disabled={loading || saving}
            />
          </label>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginTop: "1rem" }}>
          <button type="submit" className="btn-primary" disabled={loading || saving}>
            {saving ? "Saving..." : "Save reCAPTCHA settings"}
          </button>
          {hasSecretKey && <span style={{ color: "var(--text-secondary)", fontSize: "0.85rem" }}>Secret key configured</span>}
        </div>
      </form>
    </div>
  );
}

function GenericWebFormAutomaticTrackingCard() {
  const [showSetupModal, setShowSetupModal] = useState(false);
  const [domainInput, setDomainInput] = useState("");
  const [cookieDomain, setCookieDomain] = useState("");
  const [domainError, setDomainError] = useState("");
  const [savedDomains, setSavedDomains] = useState({});
  const [savingDomain, setSavingDomain] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const setupCode = buildGenericTrackingCookieSetupCode(cookieDomain);
  const cookieKeys = [
    ["UTM Source", "utm_source"],
    ["UTM Medium", "utm_medium"],
    ["UTM Campaign", "utm_campaign"],
    ["UTM ID", "utm_id"],
    ["UTM Term", "utm_term"],
    ["UTM Content", "utm_content"],
    ["Google Click ID", "gclid"],
    ["Google Braid ID", "gbraid"],
    ["Google Wbraid ID", "wbraid"],
    ["Meta Click ID", "fbclid"],
    ["Meta Click Cookie", "fbc"],
    ["Meta Browser ID", "fbp"],
    ["Campaign ID", "campaign_id"],
    ["Ad Set ID", "adset_id"],
    ["Ad ID", "ad_id"],
    ["Campaign Name", "campaign_name"],
    ["Ad Set Name", "adset_name"],
    ["Ad Name", "ad_name"],
    ["Placement", "placement"],
    ["Site Source Name", "site_source_name"],
    ["Landing Page", "landing_page"],
    ["Referrer", "referrer"],
  ];
  useEffect(() => {
    let active = true;
    fetchApi("/api/tenant-settings")
      .then((payload) => {
        if (!active) return;
        const row = (Array.isArray(payload?.settings) ? payload.settings : [])
          .find((entry) => entry.key === "generic.webForm.trackingCookieDomains");
        try {
          const parsed = JSON.parse(String(row?.value || "{}"));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) setSavedDomains(parsed);
        } catch {
          setSavedDomains({});
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!showSetupModal) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setShowSetupModal(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [showSetupModal]);
  const closeSetupModal = () => {
    setShowSetupModal(false);
    setCopied(false);
    setCopyError(false);
    setDomainError("");
  };
  const openSetupModal = () => {
    setDomainInput("");
    setCookieDomain("");
    setDomainError("");
    setShowSetupModal(true);
  };
  const generateSetupCode = async () => {
    const normalized = normalizeTrackingCookieDomain(domainInput);
    if (!normalized) {
      setDomainError("Enter a valid website domain or full website URL.");
      return;
    }
    setSavingDomain(true);
    try {
      const nextDomains = { ...savedDomains, selectedDomain: normalized, [normalized]: { domain: normalized, updatedAt: new Date().toISOString() } };
      await fetchApi("/api/tenant-settings/generic.webForm.trackingCookieDomains", {
        method: "PUT",
        body: JSON.stringify({ value: JSON.stringify(nextDomains), category: "general" }),
      });
      setSavedDomains(nextDomains);
      setCookieDomain(normalized);
      setDomainInput(normalized);
      setDomainError("");
    } catch (error) {
      setDomainError(error?.message || "Could not save the website domain.");
    } finally {
      setSavingDomain(false);
    }
  };
  const copySetupCode = async () => {
    try {
      await navigator.clipboard.writeText(setupCode);
      setCopyError(false);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
      setCopyError(true);
    }
  };
  return (
    <div
      className="card"
      data-testid="generic-web-form-automatic-tracking"
      style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
    >
      <h3 style={{ fontSize: "1.25rem", fontWeight: "600", marginBottom: "0.35rem" }}>
        Cookie Setup Required
      </h3>
      <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", lineHeight: 1.55, marginBottom: "1rem" }}>
        Add these keys to the page URL. Generic CRM saves their values to internal cookies and attaches them to the lead.
      </p>
      <div style={{ marginBottom: "1rem" }}>
        <button
          type="button"
          className="btn-primary"
          onClick={openSetupModal}
          style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem" }}
        >
          <Copy size={16} />
          Get cookie setup function
        </button>
        <p style={{ color: "var(--text-secondary)", fontSize: "0.8rem", lineHeight: 1.5, margin: "0.6rem 0" }}>
          Copy the ready-to-use function and add it once to your website header or footer.
        </p>
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
          gap: "0.6rem 1rem",
        }}
      >
        {cookieKeys.map(([label, key]) => (
          <div key={key} style={{ minWidth: 0, border: "1px solid var(--border-color)", borderRadius: "8px", padding: "0.75rem", background: "var(--bg-secondary)" }}>
            <code style={{ display: "block", color: "var(--text-primary)", fontSize: "0.85rem", fontWeight: 600, overflowWrap: "anywhere", marginBottom: "0.25rem" }}>{key}</code>
            <span style={{ color: "var(--text-secondary)", fontSize: "0.8rem" }}>{label}</span>
          </div>
        ))}
      </div>
      <p style={{ color: "var(--text-secondary)", fontSize: "0.8rem", lineHeight: 1.5, margin: "1rem 0 0" }}>
        Page URL, page source, current domain, form name, submission time, browser, operating system, device type,
        and permitted location are fetched automatically. Landing page and referrer are also detected automatically when their keys are absent.
      </p>
      {showSetupModal && createPortal(
        <div
          className="gs-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cookie-setup-modal-title"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeSetupModal();
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 60,
            display: "grid",
            placeItems: "center",
            padding: "20px",
            background: "rgba(3, 6, 16, 0.72)",
          }}
        >
          <div
            style={{
              width: "min(100%, 920px)",
              maxHeight: "90vh",
              overflow: "auto",
              color: "var(--text-primary)",
              background: "var(--surface-color, var(--bg-primary))",
              border: "1px solid var(--border-color)",
              borderRadius: "18px",
              boxShadow: "0 24px 80px rgba(0, 0, 0, 0.36)",
            }}
          >
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "18px", padding: "20px 22px 18px", borderBottom: "1px solid var(--border-color)" }}>
              <div>
                <h3 id="cookie-setup-modal-title" style={{ fontSize: "1.05rem", fontWeight: 800, margin: 0 }}>
                  Cookie setup function
                </h3>
                <p style={{ color: "var(--text-secondary)", fontSize: "0.85rem", lineHeight: 1.45, margin: "0.35rem 0 0" }}>
                  Choose the website domain first. The generated function replaces a campaign when a new tagged visit arrives and keeps it when the next page has no campaign parameters.
                </p>
              </div>
              <button type="button" className="btn-secondary" onClick={closeSetupModal} aria-label="Close cookie setup modal" style={{ minWidth: "42px", minHeight: "42px", padding: 0, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
                <X size={16} />
              </button>
            </div>
            <div style={{ display: "grid", gap: "16px", padding: "20px 22px 22px" }}>
              {!cookieDomain ? (
                <div style={{ display: "grid", gap: "10px" }}>
                  <label style={{ display: "grid", gap: "8px" }}>
                    <span style={{ color: "var(--text-secondary)", fontSize: "0.8rem", fontWeight: 700 }}>Website/cookie domain</span>
                    <input className="input-field" aria-label="Website cookie domain" value={domainInput} onChange={(event) => setDomainInput(event.target.value)} placeholder="poweradspy.com or https://poweradspy.com/" autoFocus />
                  </label>
                  <p style={{ color: "var(--text-secondary)", fontSize: "0.8rem", lineHeight: 1.45, margin: 0 }}>The hostname will be normalized and used exactly as entered. Cookies will be available on that hostname and its subdomains.</p>
                  {domainError && <p role="alert" style={{ color: "var(--danger-color)", fontSize: "0.8rem", margin: 0 }}>{domainError}</p>}
                  <div style={{ display: "flex", justifyContent: "flex-end" }}><button type="button" className="btn-primary" onClick={generateSetupCode} disabled={savingDomain}>{savingDomain ? "Saving..." : "Validate and generate"}</button></div>
                </div>
              ) : (
                <>
                  <div style={{ display: "grid", gap: "4px", padding: "10px 12px", borderRadius: "8px", background: "var(--bg-secondary)", border: "1px solid var(--border-color)" }}>
                    <span style={{ color: "var(--text-secondary)", fontSize: "0.78rem" }}>Selected cookie domain</span>
                    <code>{cookieDomain}</code>
                  </div>
                  <label style={{ display: "grid", gap: "8px" }}>
                    <span style={{ color: "var(--text-secondary)", fontSize: "0.8rem", fontWeight: 700 }}>Website cookie function</span>
                    <textarea className="input-field" readOnly aria-label="Cookie setup function" value={setupCode} onFocus={(event) => event.target.select()} rows={12} style={{ width: "100%", minHeight: "260px", resize: "vertical", fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace", fontSize: "0.82rem", lineHeight: 1.45 }} />
                  </label>
                </>
              )}
              {copyError && (
                <p role="alert" style={{ color: "var(--danger-color)", fontSize: "0.8rem", margin: 0 }}>
                  Clipboard access is unavailable. Select the code above and copy it manually.
                </p>
              )}
              <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", flexWrap: "wrap" }}>
                <button type="button" className="btn-secondary" onClick={copySetupCode} disabled={!cookieDomain} style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
                  {copied ? <Check size={16} /> : <Copy size={16} />}
                  {copied ? "Copied" : "Copy function"}
                </button>
                <button type="button" className="btn-primary" onClick={closeSetupModal}>Done</button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

// #612: per-tenant consent template CRUD. Wellness-only — gated by
// tenant.vertical === 'wellness' at the call site. Pre-fix the consent
// dropdown was hardcoded to 5 procedure types; clinics with paediatric or
// procedure-specific flows had no way to add their own legally-vetted
// wording. The first GET auto-seeds the 5 starter rows server-side.
function ConsentTemplatesCard({ notify }) {
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [newTemplate, setNewTemplate] = useState({
    key: "",
    label: "",
    body: "",
  });

  const load = () => {
    fetchApi("/api/wellness/consent-templates")
      .then((res) => {
        setTemplates(Array.isArray(res) ? res : []);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  };
  useEffect(() => {
    load();
  }, []);

  const create = async (e) => {
    e.preventDefault();
    if (!newTemplate.key.trim() || !newTemplate.label.trim()) return;
    setCreating(true);
    try {
      await fetchApi("/api/wellness/consent-templates", {
        method: "POST",
        body: JSON.stringify(newTemplate),
      });
      setNewTemplate({ key: "", label: "", body: "" });
      load();
      notify.success("Consent template created");
    } catch (err) {
      notify.error(err?.message || "Failed to create template");
    } finally {
      setCreating(false);
    }
  };

  const toggleActive = async (t) => {
    try {
      await fetchApi(`/api/wellness/consent-templates/${t.id}`, {
        method: "PUT",
        body: JSON.stringify({ isActive: !t.isActive }),
      });
      load();
    } catch {
      notify.error("Failed to update template");
    }
  };

  const remove = async (t) => {
    if (
      !(await notify.confirm({
        title: "Delete consent template?",
        message: `"${t.label}" will be removed from the dropdown. Already-signed forms keep their original template name.`,
        confirmText: "Delete",
        destructive: true,
      }))
    )
      return;
    try {
      await fetchApi(`/api/wellness/consent-templates/${t.id}`, {
        method: "DELETE",
      });
      load();
    } catch {
      notify.error("Failed to delete template");
    }
  };

  return (
    <div
      className="card"
      style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
      data-testid="consent-templates-card"
    >
      <h3
        style={{
          fontSize: "1.25rem",
          fontWeight: "600",
          marginBottom: "1rem",
          display: "flex",
          alignItems: "center",
          gap: "0.5rem",
        }}
      >
        <FileSignature size={20} color="var(--accent-color)" /> Consent
        Templates
      </h3>
      <p
        style={{
          color: "var(--text-secondary)",
          fontSize: "0.875rem",
          marginBottom: "1.25rem",
        }}
      >
        Manage the consent forms shown when capturing patient signatures. Add
        procedure-specific or paediatric variants. Templates are tenant-scoped.
      </p>
      {loading ? (
        <p>Loading…</p>
      ) : (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "0.5rem",
            marginBottom: "1.5rem",
          }}
        >
          {templates.length === 0 && (
            <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
              No templates yet.
            </p>
          )}
          {templates.map((t) => (
            <div
              key={t.id}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "0.75rem",
                padding: "0.75rem 1rem",
                background: "var(--surface-color)",
                border: "1px solid var(--border-color)",
                borderRadius: 8,
                opacity: t.isActive ? 1 : 0.55,
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 500 }}>
                  {t.label}{" "}
                  {t.isSeed && (
                    <span
                      style={{
                        fontSize: "0.7rem",
                        color: "var(--text-secondary)",
                        marginLeft: "0.5rem",
                      }}
                    >
                      (starter)
                    </span>
                  )}
                </div>
                <div
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: "0.75rem",
                  }}
                >
                  key: {t.key}
                </div>
              </div>
              <button
                type="button"
                onClick={() => toggleActive(t)}
                style={{
                  background: "transparent",
                  border: "1px solid var(--border-color)",
                  color: "var(--text-secondary)",
                  padding: "0.3rem 0.65rem",
                  borderRadius: 6,
                  cursor: "pointer",
                  fontSize: "0.75rem",
                }}
              >
                {t.isActive ? "Disable" : "Enable"}
              </button>
              <button
                type="button"
                onClick={() => remove(t)}
                aria-label={`Delete template ${t.label}`}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "var(--danger-color)",
                  cursor: "pointer",
                  padding: "0.25rem",
                }}
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </div>
      )}
      <form
        onSubmit={create}
        style={{
          display: "grid",
          gridTemplateColumns:
            "repeat(auto-fit, minmax(min(100%, 200px), 1fr))",
          gap: "0.75rem",
        }}
      >
        <input
          type="text"
          placeholder="Key (e.g. paediatric)"
          required
          className="input-field"
          value={newTemplate.key}
          onChange={(e) =>
            setNewTemplate({ ...newTemplate, key: e.target.value })
          }
        />
        <input
          type="text"
          placeholder="Label (e.g. Paediatric Consent)"
          required
          className="input-field"
          value={newTemplate.label}
          onChange={(e) =>
            setNewTemplate({ ...newTemplate, label: e.target.value })
          }
        />
        <button
          type="submit"
          className="btn-primary"
          disabled={creating}
          style={{
            gridColumn: "1 / -1",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "0.5rem",
            whiteSpace: "nowrap",
          }}
        >
          <Plus size={16} /> {creating ? "Adding…" : "Add Template"}
        </button>
      </form>
    </div>
  );
}

// Option B: per-tenant wellness role catalog. Admins add roles like
// "nurse" or "physiotherapist" here; the Calendar grid + Staff edit form
// read from this catalog so a new role surfaces immediately without a
// code change. canTakeVisits controls whether the role appears as a
// column on the Calendar (doctors/nurses yes, telecallers/helpers no).
function WellnessRoleTypesCard({ notify }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [newRow, setNewRow] = useState({
    key: "",
    label: "",
    canTakeVisits: true,
  });

  const load = () => {
    fetchApi("/api/wellness/role-types")
      .then((res) => {
        setRows(Array.isArray(res) ? res : []);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  };
  useEffect(() => {
    load();
  }, []);

  const create = async (e) => {
    e.preventDefault();
    const key = newRow.key.trim();
    const label = newRow.label.trim();
    if (!key || !label) return;
    setCreating(true);
    try {
      await fetchApi("/api/wellness/role-types", {
        method: "POST",
        body: JSON.stringify({
          key,
          label,
          canTakeVisits: newRow.canTakeVisits,
        }),
      });
      setNewRow({ key: "", label: "", canTakeVisits: true });
      load();
      notify.success(`Role "${label}" added`);
    } catch (err) {
      notify.error(err?.message || "Failed to add role");
    } finally {
      setCreating(false);
    }
  };

  const toggleActive = async (r) => {
    try {
      await fetchApi(`/api/wellness/role-types/${r.id}`, {
        method: "PUT",
        body: JSON.stringify({ isActive: !r.isActive }),
      });
      load();
    } catch {
      notify.error("Failed to update role");
    }
  };

  const toggleCanTakeVisits = async (r) => {
    try {
      await fetchApi(`/api/wellness/role-types/${r.id}`, {
        method: "PUT",
        body: JSON.stringify({ canTakeVisits: !r.canTakeVisits }),
      });
      load();
    } catch {
      notify.error("Failed to update role");
    }
  };

  const remove = async (r) => {
    if (
      !(await notify.confirm({
        title: "Delete role?",
        message: `"${r.label}" will be removed from the catalog. Staff currently assigned to this role will block the delete.`,
        confirmText: "Delete",
        destructive: true,
      }))
    )
      return;
    try {
      await fetchApi(`/api/wellness/role-types/${r.id}`, { method: "DELETE" });
      load();
    } catch (err) {
      // Backend returns 409 ROLE_IN_USE with an "in use by N staff" message
      // when applicable — surface that directly so the admin knows what to
      // do next (reassign or deactivate instead).
      notify.error(err?.message || "Failed to delete role");
    }
  };

  return (
    <div
      className="card"
      style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
      data-testid="wellness-role-types-card"
    >
      <h3
        style={{
          fontSize: "1.25rem",
          fontWeight: "600",
          marginBottom: "1rem",
          display: "flex",
          alignItems: "center",
          gap: "0.5rem",
        }}
      >
        <Stethoscope size={20} color="var(--accent-color)" /> Wellness Role
        Types
      </h3>
      <p
        style={{
          color: "var(--text-secondary)",
          fontSize: "0.875rem",
          marginBottom: "1.25rem",
        }}
      >
        Define the staff roles available in your clinic (doctor, nurse,
        telecaller, etc.). Roles with <strong>Takes visits</strong> appear as
        columns on the Calendar grid.
      </p>
      {loading ? (
        <p>Loading…</p>
      ) : (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "0.5rem",
            marginBottom: "1.5rem",
          }}
        >
          {rows.length === 0 && (
            <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
              No roles yet.
            </p>
          )}
          {rows.map((r) => (
            <div
              key={r.id}
              className="wellness-role-type-row"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "0.75rem",
                padding: "0.75rem 1rem",
                background: "var(--surface-color)",
                border: "1px solid var(--border-color)",
                borderRadius: 8,
                opacity: r.isActive ? 1 : 0.55,
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 500 }}>{r.label}</div>
                <div
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: "0.75rem",
                  }}
                >
                  key: {r.key}
                  {r.canTakeVisits
                    ? " · takes visits"
                    : " · operational (no calendar column)"}
                </div>
              </div>
              <button
                type="button"
                onClick={() => toggleCanTakeVisits(r)}
                style={{
                  background: "transparent",
                  border: "1px solid var(--border-color)",
                  color: "var(--text-secondary)",
                  padding: "0.3rem 0.65rem",
                  borderRadius: 6,
                  cursor: "pointer",
                  fontSize: "0.75rem",
                }}
              >
                {r.canTakeVisits ? "Hide from calendar" : "Show on calendar"}
              </button>
              <button
                type="button"
                onClick={() => toggleActive(r)}
                style={{
                  background: "transparent",
                  border: "1px solid var(--border-color)",
                  color: "var(--text-secondary)",
                  padding: "0.3rem 0.65rem",
                  borderRadius: 6,
                  cursor: "pointer",
                  fontSize: "0.75rem",
                }}
              >
                {r.isActive ? "Deactivate" : "Activate"}
              </button>
              <button
                type="button"
                onClick={() => remove(r)}
                aria-label={`Delete role ${r.label}`}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "var(--danger-color)",
                  cursor: "pointer",
                  padding: "0.25rem",
                }}
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </div>
      )}
      <form
        onSubmit={create}
        style={{
          display: "grid",
          gridTemplateColumns:
            "repeat(auto-fit, minmax(min(100%, 200px), 1fr))",
          gap: "0.75rem",
          alignItems: "center",
        }}
      >
        <input
          type="text"
          placeholder="Key (e.g. nurse)"
          required
          pattern="^[a-z][a-z0-9]*(-[a-z0-9]+)*$"
          title="Lowercase letters, digits, hyphens. Must start with a letter."
          className="input-field"
          value={newRow.key}
          onChange={(e) => setNewRow({ ...newRow, key: e.target.value })}
        />
        <input
          type="text"
          placeholder="Label (e.g. Nurse)"
          required
          className="input-field"
          value={newRow.label}
          onChange={(e) => setNewRow({ ...newRow, label: e.target.value })}
        />
        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.5rem",
            fontSize: "0.85rem",
            color: "var(--text-primary)",
          }}
        >
          <input
            type="checkbox"
            checked={newRow.canTakeVisits}
            onChange={(e) =>
              setNewRow({ ...newRow, canTakeVisits: e.target.checked })
            }
          />
          Takes visits
        </label>
        <button
          type="submit"
          className="btn-primary"
          disabled={creating}
          style={{
            gridColumn: "1 / -1",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "0.5rem",
            whiteSpace: "nowrap",
          }}
        >
          <Plus size={16} /> {creating ? "Adding…" : "Add Role"}
        </button>
      </form>
    </div>
  );
}

// ─── AI Provider (Support Chatbot) ──────────────────────────────────────────
// BYOK management for the Wellness Admin Support Chatbot. Backs
// /api/wellness/ai-provider-config (GET/POST/POST test/DELETE). The stored
// apiKey is AES-256-GCM encrypted server-side; this card only ever sees the
// masked form (sk-...XXXX). Saving with the masked placeholder still in the
// key field keeps the stored key (server-side behaviour), so model/baseUrl
// can be edited without re-entering the secret.
function AiProviderConfigCard({ notify }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [fallback, setFallback] = useState(null); // 'internal' | 'none' when unconfigured
  const [maskedKey, setMaskedKey] = useState(null);
  const [provider, setProvider] = useState("gemini");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [msg, setMsg] = useState("");

  const load = async () => {
    try {
      const res = await fetchApi("/api/wellness/ai-provider-config");
      if (res.configured) {
        setConfigured(true);
        setProvider(res.provider || "gemini");
        setModel(res.model || "");
        setBaseUrl(res.baseUrl || "");
        setMaskedKey(res.maskedApiKey || null);
        setApiKey(res.maskedApiKey || "");
      } else {
        setConfigured(false);
        setFallback(res.fallback || "none");
      }
    } catch (_err) {
      setMsg("Could not load the current AI provider config.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setMsg("");
    try {
      const res = await fetchApi("/api/wellness/ai-provider-config", {
        method: "POST",
        body: JSON.stringify({
          provider,
          apiKey: apiKey.trim(),
          model: model.trim(),
          baseUrl: baseUrl.trim(),
        }),
      });
      setConfigured(true);
      setMaskedKey(res.maskedApiKey || null);
      setApiKey(res.maskedApiKey || "");
      setMsg("✓ AI provider saved — the support chatbot will use it for new chats.");
    } catch (err) {
      setMsg(err.message || "Failed to save AI provider config.");
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setMsg("");
    try {
      const res = await fetchApi("/api/wellness/ai-provider-config/test", {
        method: "POST",
        body: JSON.stringify(
          apiKey.trim() && !apiKey.includes("...")
            ? { provider, apiKey: apiKey.trim(), model: model.trim(), baseUrl: baseUrl.trim() }
            : {},
        ),
      });
      setMsg(`✓ Connection OK (${res.provider} / ${res.model}, ${res.latencyMs} ms).`);
    } catch (err) {
      setMsg(err.message || "Provider test failed.");
    } finally {
      setTesting(false);
    }
  };

  const handleRemove = async () => {
    setRemoving(true);
    setMsg("");
    try {
      await fetchApi("/api/wellness/ai-provider-config", { method: "DELETE" });
      setConfigured(false);
      setMaskedKey(null);
      setApiKey("");
      setModel("");
      setBaseUrl("");
      setMsg("✓ AI provider removed.");
      await load();
    } catch (err) {
      setMsg(err.message || "Failed to remove AI provider config.");
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div
      className="card"
      data-testid="ai-provider-config-card"
      style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}
    >
      <h3
        style={{
          fontSize: "1.25rem",
          fontWeight: "600",
          marginBottom: "1rem",
          display: "flex",
          alignItems: "center",
          gap: "0.5rem",
        }}
      >
        <Bot size={20} color="var(--accent-color)" /> AI Provider (Support
        Chatbot)
      </h3>

      {!loading && (
        <div
          style={{
            padding: "1rem",
            marginBottom: "1.25rem",
            borderRadius: "8px",
            background: configured ? "rgba(16, 185, 129, 0.1)" : "rgba(245, 158, 11, 0.1)",
            border: `1px solid ${configured ? "#10b981" : "#f59e0b"}`,
            display: "flex",
            alignItems: "center",
            gap: "0.75rem",
          }}
        >
          {configured ? (
            <>
              <Check size={20} color="#10b981" />
              <div style={{ flex: 1 }}>
                <p style={{ fontWeight: "500", color: "#10b981", margin: 0 }}>
                  ✓ {provider === "gemini" ? "Gemini" : "OpenAI-compatible"} key configured
                </p>
                <p style={{ color: "var(--text-secondary)", fontSize: "0.75rem", margin: "0.25rem 0 0 0" }}>
                  {maskedKey ? `Key: ${maskedKey}` : ""}
                  {model ? `${maskedKey ? " · " : ""}Model: ${model}` : ""}
                </p>
              </div>
            </>
          ) : (
            <>
              <X size={20} color="#f59e0b" />
              <div style={{ flex: 1 }}>
                <p style={{ fontWeight: "500", color: "#f59e0b", margin: 0 }}>
                  {fallback === "internal"
                    ? "Using the shared internal provider (non-production fallback)"
                    : "No AI provider configured"}
                </p>
                <p style={{ color: "var(--text-secondary)", fontSize: "0.75rem", margin: "0.25rem 0 0 0" }}>
                  {fallback === "internal"
                    ? "Add your own key below to take control of model and spend."
                    : "The support chatbot is disabled until a provider key is added."}
                </p>
              </div>
            </>
          )}
        </div>
      )}

      <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginBottom: "1.25rem" }}>
        Powers the floating support assistant for clinic staff. The key is
        stored encrypted and never shown again after saving.
      </p>

      <form onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
        <select
          className="input-field"
          data-testid="ai-provider-select"
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
          disabled={saving}
          style={{ background: "var(--input-bg)" }}
        >
          <option value="gemini">Gemini (Google generateContent)</option>
          <option value="openai-compatible">OpenAI-compatible (chat completions)</option>
        </select>

        <div style={{ position: "relative" }}>
          <input
            type={showKey ? "text" : "password"}
            className="input-field"
            data-testid="ai-provider-key-input"
            placeholder={provider === "gemini" ? "AIza..." : "sk-..."}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            disabled={saving}
            autoComplete="new-password"
            style={{ width: "100%", minWidth: 0, paddingRight: "40px" }}
          />
          <button
            type="button"
            onClick={() => setShowKey(!showKey)}
            disabled={saving}
            aria-label={showKey ? "Hide API key" : "Show API key"}
            style={{
              position: "absolute",
              right: "0.75rem",
              top: "50%",
              transform: "translateY(-50%)",
              background: "transparent",
              border: "none",
              color: "var(--text-secondary)",
              cursor: "pointer",
              padding: "0.25rem",
              display: "flex",
              alignItems: "center",
            }}
          >
            {showKey ? <Eye size={18} /> : <EyeOff size={18} />}
          </button>
        </div>

        <input
          type="text"
          className="input-field"
          data-testid="ai-provider-model-input"
          placeholder={provider === "gemini" ? "Model (default: gemini-2.5-flash-lite)" : "Model (e.g. gpt-4o-mini)"}
          value={model}
          onChange={(e) => setModel(e.target.value)}
          disabled={saving}
        />
        <input
          type="text"
          className="input-field"
          placeholder="Base URL (optional — custom/proxy endpoint)"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          disabled={saving}
        />

        <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
          <button type="submit" className="btn-primary" disabled={saving || !apiKey.trim()} style={{ whiteSpace: "nowrap" }}>
            {saving ? "Saving..." : configured ? "Update Provider" : "Save Provider"}
          </button>
          <button
            type="button"
            className="btn-secondary"
            data-testid="ai-provider-test-btn"
            onClick={handleTest}
            disabled={testing || (!configured && !apiKey.trim())}
            style={{ whiteSpace: "nowrap" }}
          >
            {testing ? "Testing..." : "Test Connection"}
          </button>
          {configured && (
            <button
              type="button"
              onClick={handleRemove}
              disabled={removing}
              style={{
                padding: "0.75rem 1rem",
                borderRadius: "6px",
                background: "rgba(239, 68, 68, 0.1)",
                color: "#ef4444",
                border: "1px solid #ef4444",
                cursor: "pointer",
                fontSize: "0.875rem",
                fontWeight: "500",
                whiteSpace: "nowrap",
              }}
            >
              {removing ? "Removing..." : "Remove"}
            </button>
          )}
        </div>
      </form>

      {msg && (
        <p
          data-testid="ai-provider-msg"
          style={{
            marginTop: "1rem",
            fontSize: "0.85rem",
            color: msg.startsWith("✓") ? "var(--accent-color)" : "var(--danger-color)",
          }}
        >
          {msg}
        </p>
      )}
    </div>
  );
}

// Notification Preferences — per-user opt-in/out of categories, channels, and quiet hours
function NotificationPreferencesCard({ notify, isTravel = false, isGeneric = false, canManageEmailRecipients = false }) {
  const [prefs, setPrefs] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [channelSaving, setChannelSaving] = useState(null);
  const [emailSettingsOpen, setEmailSettingsOpen] = useState(false);
  const savedPrefsRef = useRef(null);

  // Category and channel options
  const categoryOptions = isTravel
    ? [
      { key: "lead", label: "Travel Leads" },
      { key: "travel_quote", label: "Travel Quotes" },
      { key: "travel_visa", label: "Visa & Passport Updates" },
      { key: "tmc_catalogue", label: "Diagnostic & Catalogue Requests" },
      { key: "meeting_booking", label: "Meeting Bookings" },
      { key: "task", label: "Tasks" },
      { key: "ticket", label: "Support Tickets" },
      { key: "approval", label: "Approvals" },
      { key: "expense", label: "Expense Reports" },
    ]
    : [
      { key: "deal", label: "Deals & Opportunities" },
      { key: "task", label: "Tasks" },
      { key: "ticket", label: "Support Tickets" },
      { key: "lead", label: "Leads" },
      { key: "approval", label: "Approvals" },
      { key: "leave", label: "Leave Requests" },
      { key: "expense", label: "Expense Reports" },
    ];

  const channelOptions = [
    { key: "db", label: "In-App Bell", shortLabel: "Bell", description: "CRM notification center", icon: Bell },
    { key: "socket", label: "Real-Time Updates", shortLabel: "Live", description: "Instant CRM updates", icon: Zap },
    { key: "push", label: "Browser Push", shortLabel: "Push", description: "Desktop notifications", icon: Monitor },
    { key: "email", label: "Email", shortLabel: "Mail", description: "Email notifications", icon: Mail },
  ];

  const withCategoryChannels = (data) => {
    const legacyChannels = data?.channels || {};
    const { byCategory: savedByCategory, ...globalChannels } = legacyChannels;
    const byCategory = Object.fromEntries(categoryOptions.map((category) => [
      category.key,
      {
        ...Object.fromEntries(channelOptions.map((channel) => [channel.key, globalChannels[channel.key] !== false])),
        ...(savedByCategory?.[category.key] || {}),
      },
    ]));
    return { ...data, channels: { ...legacyChannels, byCategory } };
  };

  // Timezone list
  const timezones = [
    "UTC",
    "Asia/Kolkata",
    "Asia/Dubai",
    "Asia/Bangkok",
    "Asia/Singapore",
    "Asia/Hong_Kong",
    "America/New_York",
    "America/Chicago",
    "America/Denver",
    "America/Los_Angeles",
    "Europe/London",
    "Europe/Paris",
    "Europe/Berlin",
    "Australia/Sydney",
  ];

  const load = async () => {
    try {
      const data = await fetchApi("/api/notifications/preferences");
      const normalized = withCategoryChannels(data);
      savedPrefsRef.current = normalized;
      setPrefs(normalized);
    } catch (err) {
      console.error("Failed to load preferences:", err);
      notify.error("Failed to load notification preferences");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleCategoryToggle = (category) => {
    setPrefs({
      ...prefs,
      categoryToggles: {
        ...prefs.categoryToggles,
        [category]: !prefs.categoryToggles[category],
      },
    });
  };

  const handleChannelToggle = async (channel) => {
    if (channelSaving) return;

    const previousValue = prefs.channels[channel] !== false;
    const nextValue = !previousValue;
    setPrefs((current) => ({
      ...current,
      channels: { ...current.channels, [channel]: nextValue },
    }));
    setChannelSaving(channel);

    // Keep category and quiet-hour edits as drafts until Save Preferences.
    const persisted = savedPrefsRef.current || prefs;
    const nextPersisted = {
      ...persisted,
      channels: { ...persisted.channels, [channel]: nextValue },
    };
    try {
      await fetchApi("/api/notifications/preferences", {
        method: "PUT",
        body: JSON.stringify(nextPersisted),
      });
      savedPrefsRef.current = nextPersisted;
    } catch {
      setPrefs((current) => ({
        ...current,
        channels: { ...current.channels, [channel]: previousValue },
      }));
      notify.error("Failed to update delivery channel");
    } finally {
      setChannelSaving(null);
    }
  };

  const handleCategoryChannelToggle = (category, channel) => {
    setPrefs({
      ...prefs,
      channels: {
        ...prefs.channels,
        byCategory: {
          ...prefs.channels.byCategory,
          [category]: {
            ...prefs.channels.byCategory[category],
            [channel]: !prefs.channels.byCategory[category][channel],
          },
        },
      },
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await fetchApi("/api/notifications/preferences", {
        method: "PUT",
        body: JSON.stringify(prefs),
      });
      savedPrefsRef.current = prefs;
      notify.success("Notification preferences saved");
    } catch (err) {
      notify.error("Failed to save notification preferences");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!(await notify.confirm("Reset notification preferences to defaults?")))
      return;
    setSaving(true);
    try {
      await fetchApi("/api/notifications/preferences/reset", {
        method: "POST",
      });
      load();
      notify.success("Preferences reset to defaults");
    } catch (err) {
      notify.error("Failed to reset preferences");
    } finally {
      setSaving(false);
    }
  };

  if (loading)
    return (
      <div className="card" style={{ padding: "1.5rem" }}>
        Loading preferences…
      </div>
    );
  // Defensive: existing Settings tests mock fetchApi to return `{}` or
  // `[]` for unrecognised URLs (most existing settings cards don't read
  // categoryToggles/channels). Without this guard, the render below
  // throws "Cannot read properties of undefined (reading 'deal')" inside
  // the categoryOptions.map. Treating a malformed prefs row as
  // not-yet-loaded matches the intent — show nothing until a real
  // preference shape arrives.
  if (!prefs || !prefs.categoryToggles || !prefs.channels) return null;

  return (
    <div className="card" style={{ padding: "clamp(1.25rem, 3vw, 2rem)" }}>
      <h3
        style={{
          fontSize: "1.25rem",
          fontWeight: "600",
          marginBottom: "1.5rem",
          display: "flex",
          alignItems: "center",
          gap: "0.5rem",
        }}
      >
        <Bell size={20} color="var(--accent-color)" /> Notification Preferences
      </h3>

      <div style={{ marginBottom: "2rem" }}>
        <h4
          style={{
            fontSize: "0.95rem",
            fontWeight: "600",
            marginBottom: "1rem",
            color: "var(--text-primary)",
          }}
        >
          Delivery Channels
        </h4>
        <p
          style={{
            color: "var(--text-secondary)",
            fontSize: "0.85rem",
            marginBottom: "1rem",
          }}
        >
          Enable or disable how notifications arrive. Changes save automatically.
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 245px), 1fr))", gap: "0.65rem", marginBottom: "1.25rem" }}>
          {channelOptions.map((channel) => {
            const Icon = channel.icon;
            const enabled = prefs.channels[channel.key] !== false;
            return (
              <div key={channel.key} style={{ display: "flex", alignItems: "center", gap: "0.5rem", minWidth: 0, padding: "0.7rem 0.65rem", border: "1px solid var(--border-color)", borderRadius: 8, background: "var(--surface-color)", opacity: channelSaving && channelSaving !== channel.key ? 0.7 : 1 }}>
                <label htmlFor={`settings-notification-channel-${channel.key}`} style={{ display: "flex", alignItems: "center", gap: "0.7rem", flex: 1, minWidth: 0, cursor: channelSaving ? "wait" : "pointer" }}>
                  <Icon size={18} strokeWidth={1.8} color="var(--text-secondary)" aria-hidden="true" />
                  <span style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: 1 }}>
                    <span style={{ fontSize: "0.85rem", fontWeight: 600, color: "var(--text-primary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{channel.label}</span>
                    <span style={{ fontSize: "0.72rem", color: "var(--text-secondary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{channel.description}</span>
                  </span>
                  <span style={{ position: "relative", width: 34, height: 20, flexShrink: 0 }}>
                    <input id={`settings-notification-channel-${channel.key}`} aria-label={channel.label} type="checkbox" checked={enabled} disabled={Boolean(channelSaving)} onChange={() => handleChannelToggle(channel.key)} style={{ opacity: 0, position: "absolute", inset: 0, margin: 0, cursor: channelSaving ? "wait" : "pointer", zIndex: 1 }} />
                    <span aria-hidden="true" style={{ display: "block", width: 34, height: 20, borderRadius: 999, background: enabled ? "var(--accent-color)" : "var(--border-color)", transition: "background 0.15s ease" }}>
                      <span style={{ display: "block", width: 14, height: 14, borderRadius: "50%", background: enabled && isGeneric ? "var(--accent-text, #fff)" : "#fff", transform: enabled ? "translate(17px, 3px)" : "translate(3px, 3px)", transition: "transform 0.15s ease", boxShadow: "0 1px 2px rgba(0,0,0,0.18)" }} />
                    </span>
                  </span>
                </label>
                {channel.key === "email" && canManageEmailRecipients && (
                  <button
                    type="button"
                    aria-label={emailSettingsOpen ? "Close email notification settings" : "Open email notification settings"}
                    aria-expanded={emailSettingsOpen}
                    title="Email notification settings"
                    onClick={() => setEmailSettingsOpen((open) => !open)}
                    style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 32, height: 32, flexShrink: 0, padding: 0, border: "1px solid var(--border-color)", borderRadius: 8, background: "transparent", color: "var(--text-secondary)", cursor: "pointer", lineHeight: 0, alignSelf: "center" }}
                  >
                    <Settings2 size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <span aria-live="polite" style={{ position: "absolute", width: 1, height: 1, padding: 0, margin: -1, overflow: "hidden", clip: "rect(0, 0, 0, 0)", whiteSpace: "nowrap", border: 0 }}>{channelSaving ? "Saving delivery channel" : ""}</span>
        {emailSettingsOpen && canManageEmailRecipients && (
          <NotificationEmailCcSettings canManage onClose={() => setEmailSettingsOpen(false)} />
        )}
        <div style={{ marginTop: "0.5rem" }}>
          <h4 style={{ fontSize: "0.95rem", fontWeight: 600, margin: "0 0 0.2rem", color: "var(--text-primary)" }}>Channel Preferences</h4>
          <p style={{ color: "var(--text-secondary)", fontSize: "0.78rem", margin: "0 0 0.7rem" }}>Customize notification methods for each type.</p>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(180px, 1.8fr) repeat(4, minmax(58px, 1fr))", border: "1px solid var(--border-color)", borderRadius: 8, overflow: "hidden" }}>
            <div style={{ padding: "0.55rem 0.7rem", fontSize: "0.68rem", fontWeight: 600, color: "var(--text-secondary)", background: "var(--surface-color)" }}>Notification type</div>
            {channelOptions.map((channel) => { const Icon = channel.icon; return <div key={channel.key} style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, padding: "0.35rem 0.15rem", fontSize: "0.64rem", color: "var(--text-secondary)", background: "var(--surface-color)" }}><Icon size={14} aria-hidden="true" /><span>{channel.shortLabel}</span></div>; })}
            {categoryOptions.map((category) => (
              <React.Fragment key={category.key}>
                <label style={{ display: "flex", alignItems: "center", gap: "0.45rem", minWidth: 0, padding: "0.48rem 0.7rem", borderTop: "1px solid var(--border-color)", fontSize: "0.78rem", color: "var(--text-primary)", cursor: "pointer" }}><input className={isGeneric ? "notification-preference-checkbox notification-preference-checkbox--workspace" : undefined} aria-label={`${category.label} enabled`} type="checkbox" checked={prefs.categoryToggles[category.key] !== false} onChange={() => handleCategoryToggle(category.key)} /><span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{category.label}</span></label>
                {channelOptions.map((channel) => { const globallyEnabled = prefs.channels[channel.key] !== false; const categoryEnabled = prefs.categoryToggles[category.key] !== false; return <label key={`${category.key}-${channel.key}`} style={{ display: "flex", alignItems: "center", justifyContent: "center", borderTop: "1px solid var(--border-color)", background: globallyEnabled && categoryEnabled ? "transparent" : "var(--surface-color)" }}><input className={isGeneric ? "notification-preference-checkbox notification-preference-checkbox--workspace" : undefined} aria-label={`${category.label} ${channel.label}`} type="checkbox" disabled={!globallyEnabled || !categoryEnabled} checked={prefs.channels.byCategory?.[category.key]?.[channel.key] !== false} onChange={() => handleCategoryChannelToggle(category.key, channel.key)} /></label>; })}
              </React.Fragment>
            ))}
          </div>
        </div>
      </div>

      <div style={{ marginBottom: "2rem" }}>
        <h4
          style={{
            fontSize: "0.95rem",
            fontWeight: "600",
            marginBottom: "1rem",
            color: "var(--text-primary)",
          }}
        >
          Quiet Hours
        </h4>
        <p
          style={{
            color: "var(--text-secondary)",
            fontSize: "0.85rem",
            marginBottom: "1rem",
          }}
        >
          Suppress notifications during these times in your timezone.
        </p>
        <div
          style={{
            display: "grid",
            gridTemplateColumns:
              "repeat(auto-fit, minmax(min(100%, 150px), 1fr))",
            gap: "1rem",
          }}
        >
          <div style={{ minWidth: 0 }}>
            <label htmlFor="quiet-hours-timezone"
              style={{
                display: "block",
                marginBottom: "0.4rem",
                fontSize: "0.875rem",
                color: "var(--text-secondary)",
              }}
            >
              Timezone
            </label>
            <select id="quiet-hours-timezone"
              className="input-field"
              value={prefs.timezone || ""}
              onChange={(e) =>
                setPrefs({ ...prefs, timezone: e.target.value || null })
              }
              style={{ background: "var(--input-bg)", minWidth: 0 }}
            >
              <option value="">—</option>
              {timezones.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
          <div style={{ minWidth: 0 }}>
            <label
              style={{
                display: "block",
                marginBottom: "0.4rem",
                fontSize: "0.875rem",
                color: "var(--text-secondary)",
              }}
            >
              Start Time (HH:MM)
            </label>
            <input
              type="time"
              className="input-field"
              value={prefs.quietHoursStart || ""}
              onChange={(e) =>
                setPrefs({ ...prefs, quietHoursStart: e.target.value || null })
              }
              style={{ minWidth: 0 }}
            />
          </div>
          <div style={{ minWidth: 0 }}>
            <label
              style={{
                display: "block",
                marginBottom: "0.4rem",
                fontSize: "0.875rem",
                color: "var(--text-secondary)",
              }}
            >
              End Time (HH:MM)
            </label>
            <input
              type="time"
              className="input-field"
              value={prefs.quietHoursEnd || ""}
              onChange={(e) =>
                setPrefs({ ...prefs, quietHoursEnd: e.target.value || null })
              }
              style={{ minWidth: 0 }}
            />
          </div>
        </div>
      </div>

      <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn-primary"
          onClick={handleSave}
          disabled={saving}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "0.5rem",
            whiteSpace: "nowrap",
          }}
        >
          {saving ? "Saving…" : "Save Preferences"}
        </button>
        <button
          type="button"
          className="btn-secondary"
          onClick={handleReset}
          disabled={saving}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "0.5rem",
            whiteSpace: "nowrap",
          }}
        >
          Reset to Defaults
        </button>
      </div>
    </div>
  );
}
