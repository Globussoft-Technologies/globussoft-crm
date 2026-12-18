import { createPortal } from 'react-dom';
import { useContext, useEffect, useState } from 'react';
import {
  CheckSquare,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Mail,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Phone,
  Plus,
  Search,
  StickyNote,
  Tag,
  Trash2,
  TrendingUp,
  Video,
  X,
} from 'lucide-react';
import { SOCIAL_NETWORKS } from './contactProfileConfig';
import { InlineField } from './ProfileWidgets';
import RichTextNotePreview from './RichTextNotePreview';
import TagPickerPopover from '../../pages/wellness/patients/TagPickerPopover';
import { fetchApi } from '../../utils/api';
import { useNotify } from '../../utils/notify';
import { AuthContext } from '../../appContexts';
import { formatGenericCrmDateTime, tenantTimezone } from '../../utils/date';
import {
  GENERIC_LEAD_STATUS_EDIT_OPTIONS,
  genericLeadStatusLabel,
  genericLeadStatusValue,
} from '../../utils/genericLeadStatus';
import {
  GENERIC_TAG_COLORS,
  fallbackTagColor,
  tagTextColor,
} from '../../utils/genericTagColors';
import './ContactDetailsDrawer.css';
import { useGenericLeadStatuses } from '../../hooks/useGenericLeadStatuses';

export { GENERIC_TAG_COLORS, fallbackTagColor, tagTextColor };

const GROUPS = [{ key: 'basic', label: 'Basic information', openByDefault: true }];

const expandScientificNotation = (value) => {
  const raw = String(value ?? '').trim();
  const match = raw.match(/^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if (!match) return raw;
  const [, sign, integerPart, fractionPart = '', exponentText] = match;
  const digits = integerPart + fractionPart;
  const decimalIndex = integerPart.length + Number(exponentText);
  if (decimalIndex <= 0) return `${sign}0.${'0'.repeat(-decimalIndex)}${digits}`;
  if (decimalIndex >= digits.length) return `${sign}${digits}${'0'.repeat(decimalIndex - digits.length)}`;
  return `${sign}${digits.slice(0, decimalIndex)}.${digits.slice(decimalIndex)}`;
};

const GENERIC_DETAIL_TABS = [
  { key: 'all', label: 'All details' },
  { key: 'basic', label: 'Basic information' },
  { key: 'utm', label: 'UTM Tracker' },
  { key: 'custom', label: 'Custom Tracking' },
  { key: 'ad', label: 'Ad Information' },
];

const GENERIC_TRACKING_KEYS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'utm_lander', 'utmLander', 'utm_keyword', 'utmKeyword', 'utm_id', 'utmId',
  'utm_click_id', 'utmClickId', 'gclid', 'gbraid', 'wbraid', 'fbclid', 'fbc', 'fbp',
  'metaEventId', 'meta_event_id', 'clientIp', 'client_ip', 'ipAddress',
  'userAgent', 'user_agent', 'eventSourceUrl', 'event_source_url',
  'pageUrl', 'pageTitle', 'pageSource', 'referrerUrl', 'landingPageUrl',
  'currentDomain', 'formName', 'submittedAt', 'browser', 'operatingSystem',
  'deviceType', 'location',
]);

const WELLNESS_LEAD_HIDDEN_DETAIL_KEYS = new Set([
  'account', 'company', 'companysize', 'description', 'firstName', 'industry',
  'jobtitle', 'keyword', 'lastName', 'linkedin', 'medium', 'monthlybudget',
  'note', 'statecode', 'title', 'website', 'websiteurl', 'whatsapp', 'whatsappphone',
  'telegram', 'teams', 'messenger', 'advertisingplatform', 'adplatform',
  'billingstatecode', 'gst', 'workphone',
].map((key) => key.replace(/[^a-z0-9]/gi, '').toLowerCase()));

const ACTIONS = [
  { key: 'email', label: 'Email', Icon: Mail },
  { key: 'call', label: 'Call', Icon: Phone },
  { key: 'sms', label: 'SMS', Icon: MessageSquare },
  { key: 'note', label: 'Note', Icon: StickyNote },
  { key: 'task', label: 'Task', Icon: CheckSquare },
  { key: 'meeting', label: 'Meeting', Icon: Video },
  { key: 'activities', label: 'Sales activities', Icon: TrendingUp },
  { key: 'deal', label: 'Add deal', Icon: Plus, primary: true },
];

export function tagKey(name) {
  return String(name || '').trim().toLowerCase();
}

export function normalizeTagRecords(data) {
  const values = Array.isArray(data) ? data : data?.tags || data?.data || [];
  const seen = new Set();
  return values.reduce((result, item) => {
    const name = typeof item === 'string' ? item.trim() : String(item?.name || '').trim();
    if (!name || seen.has(tagKey(name))) return result;
    seen.add(tagKey(name));
    result.push({ name, color: item?.color || fallbackTagColor(name) });
    return result;
  }, []);
}

export function dedupeTags(values) {
  const seen = new Set();
  return (Array.isArray(values) ? values : []).reduce((result, value) => {
    const name = String(value || '').trim();
    const key = tagKey(name);
    if (!name || seen.has(key)) return result;
    seen.add(key);
    result.push(name);
    return result;
  }, []);
}

function latestWebFormTracking(contact) {
  const raw = contact?.webFormSubmissions?.[0]?.payloadJson;
  try {
    const payload = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return payload?._meta?.tracking || {};
  } catch (_error) {
    return {};
  }
}

function latestTouchpointTracking(contact) {
  const touchpoint = contact?.touchpoints?.[0];
  if (!touchpoint) return {};
  return {
    utm_source: touchpoint.source,
    utm_medium: touchpoint.medium,
    utm_campaign: touchpoint.utmCampaign,
    utm_term: touchpoint.utmTerm,
    utm_content: touchpoint.utmContent,
    pageUrl: touchpoint.url,
    landingPageUrl: touchpoint.landingPage,
  };
}

function formatWorkflowLabel(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

export function ContactDetailsGroup({ label, open, onToggle, children, showHeader = true }) {
  return (
    <section className={`cd-group${open ? ' is-open' : ''}`}>
      {showHeader && <button type="button" className="cd-group-head" onClick={onToggle} aria-expanded={open}>
        <span className="cd-group-toggle" aria-hidden="true">{open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</span>
        <span>{label}</span>
      </button>}
      {open && <div className="cd-group-body">{children}</div>}
    </section>
  );
}

export default function ContactDetailsDrawer({ contact, latestNote, onClose, onAction, onFieldSave, onOwnerChange, staff = [], locations = [], inline = false, hideSms = false, hideAppointmentActions = false, wellnessLeadView = false, genericTagsEnabled = false, hideSeeAllDetails = false, hideActions = false, readOnly = false, genericLeadView = false }) {
  const { tenant } = useContext(AuthContext);
  const notify = useNotify();
  const isWellness = tenant?.vertical === 'wellness';
  const isTravel = tenant?.vertical === 'travel';
  const isGeneric = !isWellness && !isTravel;
  const leadStatuses = useGenericLeadStatuses(isGeneric && genericLeadView);
  const genericWorkspaceTimezone = tenantTimezone(tenant) || 'UTC';
  const isGenericTagManager = genericTagsEnabled && isGeneric;
  const isWellnessLeadTagManager = wellnessLeadView && isWellness;

  useEffect(() => {
    if (inline) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [inline, onClose]);
  const [openGroups, setOpenGroups] = useState(() => (
    Object.fromEntries(GROUPS.map((group) => [group.key, Boolean(group.openByDefault)]))
  ));
  const [showEmpty, setShowEmpty] = useState(() => !isGeneric);
  const [query, setQuery] = useState('');
  const [activeDetailTab, setActiveDetailTab] = useState('all');
  const [openDetailSections, setOpenDetailSections] = useState({ basic: true, utm: true, custom: true, ad: true });
  const [customDefinitions, setCustomDefinitions] = useState([]);
  const [genericWorkflowDetails, setGenericWorkflowDetails] = useState(null);
  const [tagDraft, setTagDraft] = useState('');
  const tags = Array.isArray(contact?.tags) ? contact.tags : [];
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [tagCatalog, setTagCatalog] = useState([]);
  const [tagCatalogLoading, setTagCatalogLoading] = useState(false);
  const [tagSearch, setTagSearch] = useState('');
  const [pendingTags, setPendingTags] = useState(tags);
  const [tagSelectionSaving, setTagSelectionSaving] = useState(false);
  const [tagMutationError, setTagMutationError] = useState('');
  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState(GENERIC_TAG_COLORS[0]);
  const [tagCreating, setTagCreating] = useState(false);
  const [tagDeleting, setTagDeleting] = useState('');
  const [deletedTagKeys, setDeletedTagKeys] = useState(() => new Set());
  const [tagRemoving, setTagRemoving] = useState('');
  const name = contact?.name || 'Unnamed contact';
  const initials = name.charAt(0).toUpperCase();
  const nameParts = name.split(' ').filter(Boolean);
  useEffect(() => {
    let active = true;
    fetchApi('/api/lead-custom-fields', { silent: true }).then((data) => {
      const fields = Array.isArray(data) ? data : data?.fields || data?.data || [];
      if (active) setCustomDefinitions(fields);
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!isGeneric || !contact?.id) {
      setGenericWorkflowDetails(null);
      return undefined;
    }
    let active = true;
    setGenericWorkflowDetails(null);
    fetchApi(`/api/pickup-plot-inventory/lead-status?contactIds=${contact.id}`, { silent: true })
      .then((data) => {
        const customers = Array.isArray(data?.customers) ? data.customers : [];
        const details = customers.find((customer) => (
          Number(customer?.contactId ?? customer?.contact?.id) === Number(contact.id)
        )) || null;
        if (active) setGenericWorkflowDetails(details);
      })
      .catch(() => {
        if (active) setGenericWorkflowDetails(null);
      });
    return () => { active = false; };
  }, [contact?.id, isGeneric]);

  useEffect(() => {
    setPendingTags(dedupeTags(contact?.tags));
    setDeletedTagKeys(new Set());
  }, [contact?.id, contact?.tags]);

  useEffect(() => {
    const endpoint = isGenericTagManager
      ? '/api/contacts/tags'
      : isWellnessLeadTagManager
        ? '/api/wellness/patients/tags'
        : null;
    if (!endpoint) return undefined;
    let active = true;
    setTagCatalogLoading(true);
    setTagMutationError('');
    fetchApi(endpoint, { silent: true }).then((data) => {
      if (active) setTagCatalog(isWellnessLeadTagManager
        ? (Array.isArray(data?.tags) ? data.tags : [])
        : normalizeTagRecords(data));
    }).catch(() => {
      if (active) setTagMutationError('Could not load tags.');
    }).finally(() => {
      if (active) setTagCatalogLoading(false);
    });
    return () => { active = false; };
  }, [isGenericTagManager, isWellnessLeadTagManager]);

  const customFields = contact?.customFields || {};
  const importedTracking = contact?.genericImportData && typeof contact.genericImportData === 'object'
    ? Object.fromEntries(Object.entries(contact.genericImportData).filter(([, value]) => value !== null && value !== undefined && value !== ''))
    : {};
  const webFormTracking = isGeneric
    ? { ...importedTracking, ...latestTouchpointTracking(contact), ...latestWebFormTracking(contact), ...(importedTracking.__restoreTracking || {}) }
    : {};
  const latestWebFormSubmission = contact?.webFormSubmissions?.[0];
  const customKey = (keys) => keys.find((key) => Object.prototype.hasOwnProperty.call(customFields, key));
  const trackingValue = (...keys) => {
    for (const key of keys) {
      if (webFormTracking[key] !== null && webFormTracking[key] !== undefined && webFormTracking[key] !== '') return webFormTracking[key];
      if (customFields[key] !== null && customFields[key] !== undefined && customFields[key] !== '') return customFields[key];
    }
    return undefined;
  };
  const standardBasicFields = [
    { label: 'Email', key: 'email', value: contact?.email },
    { label: 'First name', key: 'firstName', value: contact?.firstName || nameParts[0] },
    { label: 'Last name', key: 'lastName', value: contact?.lastName || nameParts.slice(1).join(' ') },
    { label: 'Account', key: 'company', value: contact?.company },
    { label: 'Job title', key: 'title', value: contact?.title },
    { label: isWellness ? 'Assigned staff' : 'Sales owner', key: 'assignedToId', value: contact?.assignedTo?.name || contact?.assignedTo?.email, owner: true },
    { label: 'Keyword', key: customKey(['keyword']) || 'keyword', value: contact?.keyword ?? customFields.keyword, custom: true, readOnly: true },
    { label: 'Note', key: customKey(['note']) || 'note', value: contact?.note ?? customFields.note, custom: true },
    { label: 'Medium', key: 'source', value: contact?.medium || contact?.source },
    { label: 'Description', key: customKey(['description']) || 'description', value: contact?.description ?? customFields.description, custom: true },
    ...(isGeneric ? [] : [
      { label: 'Website URL', key: 'website', value: contact?.website },
    ]),
    { label: 'Monthly Budget', key: customKey(['monthly_budget', 'monthlyBudget']) || 'monthly_budget', value: contact?.monthlyBudget ?? customFields.monthly_budget ?? customFields.monthlyBudget, custom: true, type: 'number' },
    { label: 'Telegram / WhatsApp / Teams', key: customKey(['telegram', 'whatsapp', 'teams', 'messenger']) || 'messenger', value: contact?.telegram || contact?.whatsapp || contact?.teams || contact?.messenger || customFields.telegram || customFields.whatsapp || customFields.teams || customFields.messenger, custom: true },
    { label: 'Advertising Platform', key: customKey(['advertising_platform', 'advertisingPlatform', 'ad_platform']) || 'advertising_platform', value: contact?.advertisingPlatform || contact?.adPlatform || customFields.advertising_platform || customFields.advertisingPlatform || customFields.ad_platform, custom: true },
  ];
  const wellnessLeadFields = [
    { label: 'Email', key: 'email', value: contact?.email },
    { label: 'Treatment of interest', key: 'treatmentOfInterest', value: contact?.treatmentOfInterest },
    { label: 'Preferred clinic', key: 'preferredLocationId', value: locations.find((location) => Number(location.id) === Number(contact?.preferredLocationId))?.name || (contact?.preferredLocationId ? `Clinic #${contact.preferredLocationId}` : 'Not set'), readOnly: true },
    { label: 'Preferred practitioner', key: 'preferredPractitionerId', value: staff.find((user) => Number(user.id) === Number(contact?.preferredPractitionerId))?.name || (contact?.preferredPractitionerId ? `Practitioner #${contact.preferredPractitionerId}` : 'Not set'), readOnly: true },
    { label: 'Source', key: 'source', value: contact?.source },
    { label: 'Assigned staff', key: 'assignedToId', value: contact?.assignedTo?.name || contact?.assignedTo?.email, owner: true },
    { label: 'Created', key: 'createdAt', value: contact?.createdAt, readOnly: true },
    { label: 'Lead score', key: 'aiScore', value: contact?.aiScore != null ? `${contact.aiScore}/100` : 'Not calculated', readOnly: true },
  ];
  const assignedPlots = Array.isArray(genericWorkflowDetails?.assignedPlots)
    ? genericWorkflowDetails.assignedPlots
    : genericWorkflowDetails?.assignedPlot
      ? [genericWorkflowDetails.assignedPlot]
      : Array.isArray(contact?.assignedPlots)
        ? contact.assignedPlots
        : contact?.assignedPlot
          ? [contact.assignedPlot]
          : [];
  const overallPickupStatus = genericWorkflowDetails?.currentStatus
    ? [formatWorkflowLabel(genericWorkflowDetails.currentStage), formatWorkflowLabel(genericWorkflowDetails.currentStatus)].filter(Boolean).join(': ')
    : contact?.overallPickupStatus || contact?.currentStatus || contact?.workflowStatus;
  const genericBasicFields = [
    { label: 'Lead ID', key: 'leadId', value: contact?.id, readOnly: true },
    { label: 'Name', key: 'name', value: contact?.name },
    { label: 'External ID', key: 'externalId', value: contact?.externalId, readOnly: true },
    { label: 'Email', key: 'email', value: contact?.email },
    { label: 'First Name', key: 'firstName', value: contact?.firstName || nameParts[0] },
    { label: 'Last Name', key: 'lastName', value: contact?.lastName || nameParts.slice(1).join(' ') },
    { label: 'WhatsApp Number', key: 'whatsappPhone', value: contact?.whatsappPhone, readOnly: true },
    { label: 'Company', key: 'company', value: contact?.company },
    { label: 'Lead Score', key: 'aiScore', value: contact?.aiScore, readOnly: true },
    { label: 'Source', key: 'source', value: contact?.source, readOnly: true },
    { label: 'Web Form', key: 'webForm', value: importedTracking.__restoreTracking?.webForm || latestWebFormSubmission?.webForm?.name || contact?.webFormName || importedTracking.webForm || importedTracking.formName || customFields.webForm, readOnly: true },
    { label: 'Medium', key: 'medium', value: contact?.medium },
    { label: 'Pickup Location', key: 'pickupLocation', value: genericWorkflowDetails?.pickupAddress || contact?.pickupAddress || contact?.pickupLocation || customFields.pickupLocation, readOnly: true },
    { label: 'Plot Assign', key: 'plotAssign', value: assignedPlots.map((plot) => plot?.plotNumber || plot?.name).filter(Boolean).join(', ') || contact?.plotAssign || customFields.plotAssign, readOnly: true },
    { label: 'Overall Status', key: 'overallPickupStatus', value: overallPickupStatus || customFields.overallPickupStatus, readOnly: true },
    { label: 'Sales owner', key: 'assignedToId', value: contact?.assignedTo?.name || contact?.assignedTo?.email || customFields.assignedTo, owner: true },
    { label: 'Created', key: 'createdAt', value: contact?.createdAt ? formatGenericCrmDateTime(contact.createdAt, genericWorkspaceTimezone) : contact?.createdAt, readOnly: true },
    { label: 'Callified Campaign', key: 'campaign', value: contact?.callifiedCampaignName || contact?.callifiedCampaign?.name || contact?.callifiedCampaignId || customFields.campaign, readOnly: true },
    { label: 'Call Status', key: 'callStatus', value: contact?.callifiedLeadStatus || customFields.callStatus, readOnly: true },
    { label: 'Callified Score', key: 'callifiedScore', value: contact?.callifiedScore ?? customFields.callifiedScore, readOnly: true },
    {
      label: 'Status',
      key: 'status',
      value: genericLeadStatusValue(contact?.status),
      display: genericLeadView ? leadStatuses.label(contact?.status) : genericLeadStatusLabel(contact?.status),
      type: 'select',
      options: genericLeadView ? leadStatuses.options : GENERIC_LEAD_STATUS_EDIT_OPTIONS,
      editOnDisplayClick: true,
      saveOnChange: true,
    },
    { label: 'Job Title', key: 'title', value: contact?.title },
    { label: 'Website URL', key: 'website', value: contact?.website },
    { label: 'LinkedIn', key: 'linkedin', value: contact?.linkedin },
    { label: 'Service Type', key: 'industry', value: contact?.industry },
    { label: 'No Of Employee', key: 'companySize', value: contact?.companySize },
    { label: 'Sub-brand', key: 'subBrand', value: contact?.subBrand },
    { label: 'Note', key: 'note', value: latestNote ?? contact?.note },
    { label: 'State', key: 'stateCode', value: contact?.stateCode },
    { label: 'Last Updated', key: 'lastUpdated', value: contact?.updatedAt ? formatGenericCrmDateTime(contact.updatedAt, genericWorkspaceTimezone) : contact?.updatedAt, readOnly: true },
    { label: 'First Touch Source', key: 'firstTouchSource', value: contact?.firstTouchSource },
    { label: 'Last Touch Source', key: 'lastTouchSource', value: contact?.lastTouchSource },
    { label: 'Treatment Of Interest', key: 'treatmentOfInterest', value: contact?.treatmentOfInterest },
    { label: 'Birth Date', key: 'birthDate', value: contact?.birthDate },
    { label: 'Anniversary', key: 'anniversary', value: contact?.anniversary },
    { label: 'GSTIN', key: 'gst', value: contact?.gst },
    { label: 'Billing State Code', key: 'billingStateCode', value: contact?.billingStateCode },
    { label: 'Keyword', key: customKey(['keyword']) || 'keyword', value: contact?.keyword ?? customFields.keyword, custom: true, readOnly: true },
    { label: 'Monthly Budget', key: customKey(['monthly_budget', 'monthlyBudget']) || 'monthly_budget', value: contact?.monthlyBudget ?? customFields.monthly_budget ?? customFields.monthlyBudget, custom: true, type: 'number' },
    { label: 'Telegram / WhatsApp / Teams', key: customKey(['telegram', 'whatsapp', 'teams', 'messenger']) || 'messenger', value: contact?.telegram || contact?.whatsapp || contact?.teams || contact?.messenger || customFields.telegram || customFields.whatsapp || customFields.teams || customFields.messenger, custom: true },
    { label: 'Advertising Platform', key: customKey(['advertising_platform', 'advertisingPlatform', 'ad_platform']) || 'advertising_platform', value: contact?.advertisingPlatform || contact?.adPlatform || customFields.advertising_platform || customFields.advertisingPlatform || customFields.ad_platform, custom: true },
  ];
  const basicFields = wellnessLeadView ? wellnessLeadFields : isGeneric ? genericBasicFields : standardBasicFields;
  const dynamicFields = customDefinitions
    .filter((definition) => !basicFields.some((field) => field.key === definition.fieldKey)
      && !(isGeneric && GENERIC_TRACKING_KEYS.has(definition.fieldKey))
      && !(wellnessLeadView && WELLNESS_LEAD_HIDDEN_DETAIL_KEYS.has(String(definition.fieldKey || '').replace(/[^a-z0-9]/gi, '').toLowerCase())))
    .map((definition) => {
      let options = definition.options;
      if (typeof options === 'string') {
        try { options = JSON.parse(options); } catch (_error) { options = []; }
      }
      return {
        label: definition.label,
        key: definition.fieldKey,
        value: customFields[definition.fieldKey],
        custom: true,
        type: ['dropdown', 'radio'].includes(definition.fieldType) ? 'select' : definition.fieldType,
        options: Array.isArray(options) ? options.map((option) => typeof option === 'object' ? option : ({ value: option, label: option })) : [],
      };
    });
  const utmFields = [
    { label: 'UTM Medium', key: 'utm_medium', value: trackingValue('utm_medium', 'utmMedium') || contact?.medium, readOnly: true },
    { label: 'UTM Source', key: 'utm_source', value: trackingValue('utm_source', 'utmSource'), readOnly: true },
    { label: 'UTM Lander', key: 'utm_lander', value: trackingValue('utm_lander', 'utmLander'), readOnly: true },
    { label: 'UTM Campaign', key: 'utm_campaign', value: trackingValue('utm_campaign', 'utmCampaign'), readOnly: true },
    { label: 'UTM Keyword', key: 'utm_keyword', value: trackingValue('utm_keyword', 'utmKeyword'), readOnly: true },
    { label: 'UTM ID', key: 'utm_id', value: trackingValue('utm_id', 'utmId'), readOnly: true },
    { label: 'UTM Term', key: 'utm_term', value: trackingValue('utm_term', 'utmTerm'), readOnly: true },
    { label: 'UTM Click ID', key: 'utm_click_id', value: trackingValue('utm_click_id', 'utmClickId'), readOnly: true },
    { label: 'UTM Content', key: 'utm_content', value: trackingValue('utm_content', 'utmContent'), readOnly: true },
    { label: 'Meta Event ID', key: 'metaEventId', value: trackingValue('metaEventId', 'meta_event_id'), readOnly: true },
    { label: 'FBP', key: 'fbp', value: trackingValue('fbp'), readOnly: true },
    { label: 'FBC', key: 'fbc', value: trackingValue('fbc'), readOnly: true },
    { label: 'Client IP', key: 'clientIp', value: trackingValue('clientIp', 'client_ip', 'ipAddress'), readOnly: true },
    { label: 'User Agent', key: 'userAgent', value: trackingValue('userAgent', 'user_agent'), readOnly: true },
    { label: 'Event Source URL', key: 'eventSourceUrl', value: trackingValue('eventSourceUrl', 'event_source_url'), readOnly: true },
    { label: 'Google Click ID', key: 'gclid', value: trackingValue('gclid'), readOnly: true },
    { label: 'Google Braid ID', key: 'gbraid', value: trackingValue('gbraid'), readOnly: true },
    { label: 'Google Wbraid ID', key: 'wbraid', value: trackingValue('wbraid'), readOnly: true },
    { label: 'Meta Click ID', key: 'fbclid', value: trackingValue('fbclid'), readOnly: true },
  ];
  const adFields = [
    { label: 'Page URL', key: 'pageUrl', value: trackingValue('pageUrl'), readOnly: true },
    { label: 'Page Title', key: 'pageTitle', value: trackingValue('pageTitle'), readOnly: true },
    { label: 'Page Source', key: 'pageSource', value: trackingValue('pageSource'), readOnly: true },
    { label: 'Referrer URL', key: 'referrerUrl', value: trackingValue('referrerUrl'), readOnly: true },
    { label: 'Landing Page URL', key: 'landingPageUrl', value: trackingValue('landingPageUrl'), readOnly: true },
    { label: 'Current Domain', key: 'currentDomain', value: trackingValue('currentDomain'), readOnly: true },
    { label: 'Form Name / ID', key: 'formName', value: trackingValue('formName'), readOnly: true },
    { label: 'Location', key: 'location', value: trackingValue('location'), readOnly: true },
    { label: 'Submission Timestamp', key: 'submittedAt', value: trackingValue('submittedAt') || contact?.webFormSubmissions?.[0]?.submittedAt, readOnly: true },
    { label: 'Browser', key: 'browser', value: trackingValue('browser'), readOnly: true },
    { label: 'Operating System', key: 'operatingSystem', value: trackingValue('operatingSystem'), readOnly: true },
    { label: 'Device Type', key: 'deviceType', value: trackingValue('deviceType'), readOnly: true },
  ];
  const normalizedQuery = query.trim().toLowerCase();
  const fieldIsVisible = (field) => (showEmpty || field.value !== null && field.value !== undefined && field.value !== '')
    && (!normalizedQuery || field.label.toLowerCase().includes(normalizedQuery));
  const visibleBasicFields = [...basicFields, ...(isGeneric ? [] : dynamicFields)].filter((field) => !(isTravel && field.key === 'keyword') && fieldIsVisible(field));
  const visibleUtmFields = utmFields.filter(fieldIsVisible);
  const visibleCustomFields = dynamicFields.filter(fieldIsVisible);
  const visibleAdFields = adFields.filter(fieldIsVisible);
  const displayValue = (value) => value === null || value === undefined || value === ''
    ? <span className="cd-empty-value">Click to add</span>
    : <span className="cd-filled-value">{expandScientificNotation(value)}</span>;

  const toggleGroup = (key) => setOpenGroups((current) => ({ ...current, [key]: !current[key] }));
  const runAction = (key) => onAction?.(key);

  const allTagRecords = tagCatalog.filter((record) => !deletedTagKeys.has(tagKey(record.name)));
  tags.forEach((tag) => {
    const nameValue = String(tag || '').trim();
    if (nameValue && !deletedTagKeys.has(tagKey(nameValue)) && !allTagRecords.some((record) => tagKey(record.name) === tagKey(nameValue))) {
      allTagRecords.push({ name: nameValue, color: fallbackTagColor(nameValue) });
    }
  });
  const filteredTagRecords = allTagRecords.filter((record) => !tagSearch.trim() || record.name.toLowerCase().includes(tagSearch.trim().toLowerCase()));
  const tagColorMap = new Map(allTagRecords.map((record) => [tagKey(record.name), record.color || fallbackTagColor(record.name)]));
  const isPendingTag = (nameValue) => pendingTags.some((tag) => tagKey(tag) === tagKey(nameValue));
  const selectedWellnessTagIds = tagCatalog
    .filter((record) => tags.some((tag) => tagKey(tag) === tagKey(record.name)))
    .map((record) => record.id);

  const openTagPicker = () => {
    setPendingTags(dedupeTags(tags));
    setTagSearch('');
    setNewTagName('');
    setNewTagColor(GENERIC_TAG_COLORS[0]);
    setTagMutationError('');
    setTagPickerOpen(true);
  };

  const togglePendingTag = (nameValue) => {
    setPendingTags((current) => current.some((tag) => tagKey(tag) === tagKey(nameValue))
      ? current.filter((tag) => tagKey(tag) !== tagKey(nameValue))
      : [...current, nameValue]);
  };

  const applyPendingTags = async () => {
    const next = dedupeTags(pendingTags);
    setTagSelectionSaving(true);
    setTagMutationError('');
    try {
      await onFieldSave?.({ key: 'tags' }, next);
      setTagPickerOpen(false);
    } catch (_error) {
      setTagMutationError('Could not save tags.');
    } finally {
      setTagSelectionSaving(false);
    }
  };

  const saveWellnessLeadTags = async (nextTags) => {
    setTagSelectionSaving(true);
    try {
      await onFieldSave?.({ key: 'tags' }, dedupeTags(nextTags));
      setTagPickerOpen(false);
    } catch (_error) {
      // fetchApi surfaces the save failure through the app notification UI.
    } finally {
      setTagSelectionSaving(false);
    }
  };

  const addWellnessLeadTag = async (tag) => {
    const nameValue = String(tag?.name || '').trim();
    if (!nameValue) return;
    if (tags.some((item) => tagKey(item) === tagKey(nameValue))) {
      setTagPickerOpen(false);
      return;
    }
    await saveWellnessLeadTags([...tags, nameValue]);
  };

  const createWellnessLeadTag = async (nameValue) => {
    const normalizedName = String(nameValue || '').trim();
    if (!normalizedName) return;
    setTagCreating(true);
    try {
      const response = await fetchApi('/api/wellness/patients/tags', {
        method: 'POST',
        body: JSON.stringify({ name: normalizedName }),
      });
      const createdTag = response?.tag || response;
      if (!createdTag?.id || !createdTag?.name) return;
      setTagCatalog((current) => current.some((tag) => tag.id === createdTag.id)
        ? current
        : [...current, createdTag].sort((left, right) => left.name.localeCompare(right.name)));
      await addWellnessLeadTag(createdTag);
    } catch (_error) {
      // fetchApi surfaces the catalog creation failure through app notifications.
    } finally {
      setTagCreating(false);
    }
  };

  const removeGenericTag = async (nameValue) => {
    const next = tags.filter((tag) => tagKey(tag) !== tagKey(nameValue));
    setTagRemoving(nameValue);
    setTagMutationError('');
    try {
      await onFieldSave?.({ key: 'tags' }, next);
    } catch (_error) {
      setTagMutationError('Could not remove tag.');
    } finally {
      setTagRemoving('');
    }
  };

  const createGenericTag = async () => {
    const nameValue = newTagName.trim();
    if (!nameValue) {
      setTagMutationError('Enter a tag name.');
      return;
    }
    if (allTagRecords.some((record) => tagKey(record.name) === tagKey(nameValue))) {
      setTagMutationError('That tag already exists.');
      return;
    }
    setTagMutationError('');
    setTagCreating(true);
    try {
      const created = await fetchApi('/api/contacts/tags', {
        method: 'POST',
        body: JSON.stringify({ name: nameValue, color: newTagColor }),
      });
      const record = normalizeTagRecords([created])[0] || { name: nameValue, color: newTagColor };
      setTagCatalog((current) => [...current, record]);
      setDeletedTagKeys((current) => {
        const next = new Set(current);
        next.delete(tagKey(record.name));
        return next;
      });
      setPendingTags((current) => [...current, record.name]);
      setNewTagName('');
    } catch (_error) {
      setTagMutationError('Could not create tag.');
    } finally {
      setTagCreating(false);
    }
  };

  const deleteGenericTag = async (nameValue) => {
    const key = tagKey(nameValue);
    if (!key || tagDeleting) return;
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
      const nextTags = pendingTags.filter((tag) => tagKey(tag) !== key);
      setDeletedTagKeys((current) => new Set(current).add(key));
      setTagCatalog((current) => current.filter((record) => tagKey(record.name) !== key));
      setPendingTags(nextTags);
      await onFieldSave?.({ key: 'tags' }, nextTags);
      notify.success(`Deleted "${nameValue}" from ${result?.updatedContacts ?? 0} lead${(result?.updatedContacts ?? 0) === 1 ? '' : 's'}`);
    } catch (_error) {
      setTagMutationError('Could not delete tag.');
    } finally {
      setTagDeleting('');
    }
  };

  const renderDetailField = (field) => <div className="cd-basic-field" key={field.key}><span>{field.label}</span>{field.key === 'tags' ? (
    <div className="cd-tag-values">
      {tags.map((tag) => {
        const nameValue = String(tag);
        const color = tagColorMap.get(tagKey(nameValue)) || fallbackTagColor(nameValue);
        return <span className="cd-tag-chip" key={nameValue} style={{ background: color, borderColor: color, color: tagTextColor(color) }}>{nameValue}{!readOnly && <button type="button" aria-label={`Remove tag ${nameValue}`} onClick={() => removeGenericTag(nameValue)} disabled={tagRemoving === nameValue}>×</button>}</span>;
      })}
    </div>
  ) : isGeneric && field.key === 'note' ? (
    field.value ? <RichTextNotePreview value={field.value} /> : displayValue(field.value)
  ) : readOnly ? (
    displayValue(field.display ?? field.value)
  ) : field.owner ? (
    <InlineField
      value={contact?.assignedToId ?? ''}
      display={field.value || <span className="cd-empty-value">Unassigned</span>}
      type="select"
      options={staff.map((user) => ({ value: user.id, label: user.name || user.email }))}
      onSave={(value) => onOwnerChange?.(value)}
    />
  ) : field.readOnly ? (
    displayValue(field.value)
  ) : (
    <InlineField
      value={field.value ?? ''}
      display={displayValue(field.display ?? field.value)}
      type={field.key === 'status' ? 'select' : field.type === 'number' ? 'number' : 'text'}
      options={field.options || []}
      onSave={(value) => onFieldSave?.(field, value)}
      editOnDisplayClick={field.editOnDisplayClick}
      editLabel={field.label}
      saveOnChange={field.saveOnChange}
    />
  )}</div>;

  const renderFieldSection = (key, label, fields, { telephone = false } = {}) => {
    const mobileVisible = !normalizedQuery || 'mobile'.includes(normalizedQuery);
    const workPhoneValue = contact?.workPhone ?? customFields.workPhone;
    const workPhoneVisible = (!normalizedQuery || 'work phone'.includes(normalizedQuery)) && (showEmpty || workPhoneValue !== null && workPhoneValue !== undefined && workPhoneValue !== '');
    const filteredMobileVisible = mobileVisible && (showEmpty || contact?.phone !== null && contact?.phone !== undefined && contact?.phone !== '');
    const hasVisibleFields = fields.length > 0 || (telephone && (filteredMobileVisible || workPhoneVisible));
    const open = openDetailSections[key] !== false;
    return <section className={`cd-detail-section${open ? ' is-open' : ''}`} data-detail-section={key} key={key}>
      <h4><button
        type="button"
        className="cd-detail-section-toggle"
        aria-expanded={open}
        aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`}
        onClick={() => setOpenDetailSections((current) => ({ ...current, [key]: !open }))}
      >
        <span className="cd-group-toggle" aria-hidden="true">{open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</span>
        <span>{label}</span>
      </button></h4>
      {open && !hasVisibleFields && <div className="cd-detail-empty">No data available</div>}
      {open && fields.length > 0 && <div className="cd-basic-grid">{fields.map(renderDetailField)}</div>}
      {open && telephone && (filteredMobileVisible || workPhoneVisible) && <div className="cd-telephone-group">
        <div className="cd-telephone-label">Telephone numbers</div>
        <div className="cd-basic-grid">
          {filteredMobileVisible && <div className="cd-basic-field"><span>Mobile</span>{readOnly ? displayValue(contact?.phone) : <InlineField value={contact?.phone ?? ''} display={displayValue(contact?.phone)} onSave={(value) => onFieldSave?.({ key: 'phone' }, value)} />}</div>}
          {workPhoneVisible && <div className="cd-basic-field"><span>Work phone</span>{readOnly ? displayValue(workPhoneValue) : <InlineField value={workPhoneValue ?? ''} display={displayValue(workPhoneValue)} onSave={(value) => onFieldSave?.({ key: customKey(['workPhone', 'work_phone']) || 'workPhone', custom: true }, value)} />}</div>}
        </div>
      </div>}
    </section>;
  };

  const drawer = (
    <div className={inline ? `cd-inline${wellnessLeadView ? ' cd-inline--wellness-lead' : ''}` : 'cd-overlay'} role={inline ? undefined : 'dialog'} aria-modal={inline ? undefined : 'true'} aria-label={inline ? undefined : (isWellness ? 'Patient details' : 'Contact details')} onMouseDown={(event) => { if (!inline && event.target === event.currentTarget) onClose(); }}>
      <aside className="cd-drawer">
        <header className="cd-header">
          <div className="cd-header-top">
            <div className="cd-identity">
              <div className="cd-avatar" aria-hidden="true">{initials}</div>
              <div className="cd-identity-copy">
                <h2>{name}</h2>
                <p>{[contact?.title, contact?.company].filter(Boolean).join(' · ') || 'Contact'}</p>
                <div className="cd-socials">
                  {SOCIAL_NETWORKS.map(({ key, label, icon: Icon }) => contact?.[key] ? (
                    <a key={key} href={contact[key]} target="_blank" rel="noreferrer" aria-label={`${label} profile`} title={`${label} profile`}>
                      <Icon size={13} />
                    </a>
                  ) : null)}
                </div>
              </div>
            </div>
            <div className="cd-header-summary" aria-label="Lead score summary">
              <div><span>Score</span><strong>{Number(contact?.aiScore) || 0}</strong></div>
              <div><span>Customer fit</span><div className="cd-stars" aria-label="Customer fit rating">★ ★ ★ ☆ ☆</div></div>
            </div>
            <div className="cd-header-actions">
              {!hideSeeAllDetails && <button type="button" className="cd-secondary-btn" onClick={() => onAction?.('see-all-details')}>
                <ExternalLink size={13} /> See all details
              </button>}
              <button type="button" className="cd-icon-btn" onClick={onClose} aria-label="Close contact details" title="Close">
                <X size={18} />
              </button>
            </div>
          </div>

          {!hideActions && <div className="cd-actions" aria-label="Contact actions">
              {ACTIONS.filter(({ key }) => !(hideSms && key === 'sms') && !(hideAppointmentActions && (key === 'meeting' || key === 'deal'))).map(({ key, label, Icon, primary }) => (
                <button key={key} type="button" className={`cd-action-btn${primary ? ' is-primary' : ''}`} onClick={() => runAction(key)}>
                  <Icon size={13} /> {label}
                </button>
              ))}
              <button type="button" className="cd-action-btn" onClick={() => runAction('more')} aria-label="More actions" title="More actions"><MoreHorizontal size={14} /></button>
            </div>}
        </header>

        <div className="cd-content">
          <div className="cd-content-toolbar">
            <div className="cd-title-row">
              <h3>{isWellness ? 'Patient details' : genericLeadView ? 'Lead details' : 'Contact details'}</h3>
            </div>

            {isGeneric ? (
              <div className="cd-tabs" role="tablist" aria-label="Contact detail groups">
                {GENERIC_DETAIL_TABS.map((tab) => <button
                  type="button"
                  className={activeDetailTab === tab.key ? 'is-active' : ''}
                  role="tab"
                  aria-selected={activeDetailTab === tab.key}
                  key={tab.key}
                  onClick={() => setActiveDetailTab(tab.key)}
                >{tab.label}</button>)}
              </div>
            ) : !isTravel && (
              <div className="cd-tabs" role="tablist" aria-label="Contact detail groups">
                <button type="button" className="is-active" role="tab" aria-selected="true">All details</button>
              </div>
            )}

            <div className="cd-tools">
              {!wellnessLeadView && <label className="cd-search">
                <Search size={14} />
                <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search fields" aria-label="Search fields" />
              </label>}
              <label className="cd-toggle"><input type="checkbox" checked={showEmpty} onChange={(event) => setShowEmpty(event.target.checked)} /><span aria-hidden="true" /> Show empty fields</label>
            </div>
          </div>

          {(!isGeneric || activeDetailTab === 'all') && <section className="cd-all-details">
            <h4>All details</h4>
            {isWellnessLeadTagManager ? (
              <div className="cd-tags cd-wellness-lead-tag-manager">
                <Tag size={13} />
                <span>Tags</span>
                <div className="cd-tag-values">
                  {tags.map((tag) => {
                    const nameValue = String(tag);
                    const color = tagColorMap.get(tagKey(nameValue)) || fallbackTagColor(nameValue);
                    return (
                      <span className="cd-tag-chip" key={nameValue} style={{ background: color, borderColor: color, color: tagTextColor(color) }}>
                        <span>{nameValue}</span>
                        <button
                          type="button"
                          aria-label={`Remove tag ${nameValue}`}
                          title={`Remove ${nameValue}`}
                          disabled={tagSelectionSaving}
                          onClick={() => saveWellnessLeadTags(tags.filter((item) => tagKey(item) !== tagKey(nameValue)))}
                        >×</button>
                      </span>
                    );
                  })}
                  <div className="cd-wellness-lead-tag-control">
                    <button
                      type="button"
                      className="cd-wellness-lead-tag-select"
                      onClick={() => setTagPickerOpen((current) => !current)}
                      disabled={tagCatalogLoading || tagSelectionSaving || tagCreating}
                      aria-haspopup="dialog"
                      aria-expanded={tagPickerOpen}
                    >
                      {tagCatalogLoading ? 'Loading tags…' : 'Select tags…'} <ChevronDown size={13} />
                    </button>
                    {tagPickerOpen && (
                      <TagPickerPopover
                        allTags={tagCatalog}
                        onPick={addWellnessLeadTag}
                        onClose={() => setTagPickerOpen(false)}
                        onCreate={createWellnessLeadTag}
                        excludeIds={selectedWellnessTagIds}
                        showCreate
                        title="Select patient tags"
                      />
                    )}
                  </div>
                </div>
              </div>
            ) : isGenericTagManager && !readOnly ? (
              <div className="cd-tags cd-tag-manager cd-generic-tags-card">
                <Tag size={13} />
                <span>Tags</span>
                <button type="button" className="cd-generic-tag-edit" onClick={openTagPicker} aria-label="Edit tags" title="Edit tags"><Pencil size={14} /></button>
                <div className="cd-tag-values">
                  {tags.map((tag) => {
                    const nameValue = String(tag);
                    const color = tagColorMap.get(tagKey(nameValue)) || fallbackTagColor(nameValue);
                    return (
                      <span className="cd-tag-chip" key={nameValue} style={{ background: color, borderColor: color, color: tagTextColor(color) }}>
                        <span>{nameValue}</span>
                        <button type="button" aria-label={`Remove tag ${nameValue}`} onClick={() => removeGenericTag(nameValue)} disabled={tagRemoving === nameValue}>×</button>
                      </span>
                    );
                  })}
                  <button type="button" className="cd-add-tag-btn" onClick={openTagPicker}>+ Add tag</button>
                  {tagPickerOpen && (
                    <div className="cd-tag-picker" role="dialog" aria-label="Tag selector">
                      <div className="cd-tag-picker-head"><strong>Add tags</strong><button type="button" className="cd-tag-picker-close" onClick={() => setTagPickerOpen(false)} aria-label="Close tag selector"><X size={14} /></button></div>
                      <label className="cd-tag-picker-search"><Search size={13} /><input value={tagSearch} onChange={(event) => setTagSearch(event.target.value)} placeholder="Search tags" aria-label="Search tags" /></label>
                      <div className="cd-tag-picker-list" role="listbox" aria-multiselectable="true">
                        {tagCatalogLoading ? <div className="cd-tag-picker-message">Loading tags...</div> : filteredTagRecords.length ? filteredTagRecords.map((record) => (
                          <div className={`cd-tag-option${isPendingTag(record.name) ? ' is-selected' : ''}`} key={record.name}>
                            <button type="button" role="option" aria-selected={isPendingTag(record.name)} onClick={() => togglePendingTag(record.name)}>
                              <span className="cd-tag-option-check">{isPendingTag(record.name) ? '✓' : ''}</span>
                              <span className="cd-tag-chip" style={{ background: record.color, borderColor: record.color, color: tagTextColor(record.color) }}>{record.name}</span>
                            </button>
                            <button
                              type="button"
                              className="cd-tag-option-delete"
                              onClick={() => deleteGenericTag(record.name)}
                              disabled={Boolean(tagDeleting)}
                              aria-label={`Delete saved tag ${record.name}`}
                              title={`Delete ${record.name}`}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        )) : <div className="cd-tag-picker-message">No tags available.</div>}
                      </div>
                      <form className="cd-create-tag" onSubmit={(event) => { event.preventDefault(); createGenericTag(); }}>
                        <strong>Create new tag</strong>
                        <div className="cd-create-tag-row"><input value={newTagName} onChange={(event) => setNewTagName(event.target.value)} placeholder="Tag name" aria-label="New tag name" /><label className="cd-tag-color cd-create-tag-color"><input type="color" value={newTagColor} onChange={(event) => setNewTagColor(event.target.value)} aria-label="New tag color" /><span className="cd-tag-color-swatch" style={{ backgroundColor: newTagColor }} aria-hidden="true" /></label><button type="submit" disabled={tagCreating}>{tagCreating ? 'Creating...' : 'Create'}</button></div>
                      </form>
                      {tagMutationError && <div className="cd-tag-picker-error" role="alert">{tagMutationError}</div>}
                      <div className="cd-tag-picker-actions"><button type="button" className="cd-tag-picker-cancel" onClick={() => setTagPickerOpen(false)}>Cancel</button><button type="button" className="cd-tag-picker-apply" onClick={applyPendingTags} disabled={tagSelectionSaving || tagCreating}>{tagSelectionSaving ? 'Applying...' : 'Apply tags'}</button></div>
                    </div>
                  )}
                </div>
              </div>
            ) : readOnly ? (
              <div className="cd-tags"><Tag size={13} /><span>Tags</span><div className="cd-tag-values">{tags.map((tag) => <span className="cd-tag-chip" key={String(tag)}>{String(tag)}</span>)}</div></div>
            ) : (
              <div className="cd-tags"><Tag size={13} /><span>Tags</span><div className="cd-tag-values">{tags.map((tag) => <button type="button" className="cd-tag-value" key={String(tag)} onClick={() => onFieldSave?.({ key: 'tags' }, tags.filter((item) => String(item) !== String(tag)))} title={`Remove ${String(tag)}`}>{String(tag)} ×</button>)}<form className="cd-tag-form" onSubmit={(event) => { event.preventDefault(); const next = tagDraft.trim(); if (!next || tags.some((tag) => String(tag).toLowerCase() === next.toLowerCase())) return; onFieldSave?.({ key: 'tags' }, [...tags, next]); setTagDraft(''); }}><input className={wellnessLeadView ? 'wellness-lead-tag-input' : undefined} value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} placeholder="Add tag" aria-label="Add tag" /></form></div></div>
            )}
          </section>}

          {isGeneric ? <div className="cd-generic-sections">
            {(activeDetailTab === 'all' || activeDetailTab === 'basic') && renderFieldSection('basic', 'Basic information', visibleBasicFields, { telephone: true })}
            {(activeDetailTab === 'all' || activeDetailTab === 'utm') && renderFieldSection('utm', 'UTM Tracker', visibleUtmFields)}
            {(activeDetailTab === 'all' || activeDetailTab === 'custom') && renderFieldSection('custom', 'Custom Tracking', visibleCustomFields)}
            {(activeDetailTab === 'all' || activeDetailTab === 'ad') && renderFieldSection('ad', 'Ad Information', visibleAdFields)}
          </div> : <div className="cd-groups">
            {GROUPS.map((group) => (
              <div id={`cd-${group.key}`} key={group.key}>
                <ContactDetailsGroup label={group.label} open={openGroups[group.key]} onToggle={() => toggleGroup(group.key)} showHeader={false}>
                  <div className="cd-basic-fields" aria-label={`${group.label} fields`}>
                    <div className="cd-basic-grid">
                      {visibleBasicFields.map((field) => <div className="cd-basic-field" key={field.key}><span>{field.label}</span>{field.key === 'tags' ? (
                        <div className="cd-tag-values">
                          {tags.map((tag) => {
                            const nameValue = String(tag);
                            const color = tagColorMap.get(tagKey(nameValue)) || fallbackTagColor(nameValue);
                            return <span className="cd-tag-chip" key={nameValue} style={{ background: color, borderColor: color, color: tagTextColor(color) }}>{nameValue}<button type="button" aria-label={`Remove tag ${nameValue}`} onClick={() => removeGenericTag(nameValue)} disabled={tagRemoving === nameValue}>×</button></span>;
                          })}
                        </div>
                      ) : readOnly ? (
                        displayValue(field.value || 'Unassigned')
                      ) : field.owner ? (
                        onOwnerChange ? <InlineField
                          value={contact?.assignedToId ?? ''}
                          display={field.value || <span className="cd-empty-value">Unassigned</span>}
                          type="select"
                          options={staff.map((user) => ({ value: user.id, label: user.name || user.email }))}
                          onSave={(value) => onOwnerChange?.(value)}
                        /> : displayValue(field.value || 'Unassigned')
                      ) : field.readOnly ? (
                        displayValue(field.value)
                      ) : (
                        <InlineField value={field.value ?? ''} display={displayValue(field.value)} type={field.type === 'number' ? 'number' : 'text'} options={field.options || []} onSave={(value) => onFieldSave?.(field, value)} />
                      )}</div>)}
                    </div>
                    <div className="cd-telephone-group">
                      <div className="cd-telephone-label">Telephone numbers</div>
                      <div className="cd-basic-grid">
                        {(!normalizedQuery || 'mobile'.includes(normalizedQuery)) && <div className="cd-basic-field"><span>Mobile</span>{readOnly ? displayValue(contact?.phone) : <InlineField value={contact?.phone ?? ''} display={displayValue(contact?.phone)} onSave={(value) => onFieldSave?.({ key: 'phone' }, value)} />}</div>}
                        {!wellnessLeadView && (!normalizedQuery || 'work phone'.includes(normalizedQuery)) && <div className="cd-basic-field"><span>Work phone</span>{readOnly ? displayValue(contact?.workPhone ?? customFields.workPhone) : <InlineField value={contact?.workPhone ?? customFields.workPhone ?? ''} display={displayValue(contact?.workPhone ?? customFields.workPhone)} onSave={(value) => onFieldSave?.({ key: customKey(['workPhone', 'work_phone']) || 'workPhone', custom: true }, value)} />}</div>}
                      </div>
                    </div>
                  </div>
                </ContactDetailsGroup>
              </div>
            ))}
          </div>}
        </div>
      </aside>
    </div>
  );

  return inline ? drawer : createPortal(drawer, document.body);
}
